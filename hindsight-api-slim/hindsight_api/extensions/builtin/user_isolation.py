"""User-level isolation extensions for Hindsight.

Two cooperating extensions that together implement strict one-key-one-bank
isolation on top of a SINGLE schema:

* ``UserTenantExtension`` — authenticates an API key against the ``users``
  table and binds the request to the user's ``bank_id`` via
  ``RequestContext.allowed_bank_ids``.

* ``UserBankIsolationValidator`` — reads that binding and rejects any
  bank-scoped or core-memory operation whose ``bank_id`` falls outside it.

Unlike ``SupabaseTenantExtension`` (schema-per-user), this keeps one shared
schema and isolates at the bank level — the right granularity for "one bank
per employee inside one company" deployments.

Configuration:
    HINDSIGHT_API_TENANT_EXTENSION=hindsight_api.extensions.builtin.user_isolation:UserTenantExtension
    HINDSIGHT_API_OPERATION_VALIDATOR_EXTENSION=hindsight_api.extensions.builtin.user_isolation:UserBankIsolationValidator
    HINDSIGHT_API_TENANT_SCHEMA=public   # optional, defaults to config.database_schema

Agents present the user's API key in the Authorization header:
    curl -H "Authorization: Bearer <user-api-key>" \\
        https://your-hindsight-server/v1/default/banks/<bank>/memories/recall
"""

from __future__ import annotations

import logging

from hindsight_api.config import get_config
from hindsight_api.extensions.operation_validator import (
    BankListContext,
    BankListResult,
    BankReadContext,
    BankWriteContext,
    CreateBankContext,
    OperationValidatorExtension,
    RecallContext,
    ReflectContext,
    RetainContext,
    ValidationResult,
)
from hindsight_api.extensions.tenant import (
    AuthenticationError,
    Tenant,
    TenantContext,
    TenantExtension,
)
from hindsight_api.models import RequestContext

logger = logging.getLogger(__name__)

__all__ = ["UserTenantExtension", "UserBankIsolationValidator"]


class UserTenantExtension(TenantExtension):
    """Authenticate a user API key and bind it to the user's bank.

    The API key is looked up in the ``users`` table (populated by the auth
    endpoints added in the same change). On success the user's ``bank_id`` is
    written to ``context.allowed_bank_ids`` so the operation validator can
    enforce strict bank isolation without its own DB round-trip.
    """

    def __init__(self, config: dict[str, str]) -> None:
        super().__init__(config)
        # Single-schema deployment: bank-level isolation, not schema-level.
        self.schema_name = config.get("schema") or get_config().database_schema or "public"
        # api_key -> bank_id cache. Small user populations make an unbounded
        # cache fine; a TTL/eviction pass is a future optimisation if the
        # population grows into the tens of thousands.
        self._bank_cache: dict[str, str] = {}

    async def authenticate(self, context: RequestContext) -> TenantContext:
        if not context.api_key:
            raise AuthenticationError("No API key provided")

        bank_id = await self._lookup_bank(context.api_key)
        if bank_id is None:
            raise AuthenticationError("Invalid API key")

        # Bind the request to exactly one bank. The operation validator reads
        # this and rejects any bank_id that isn't in the list.
        context.allowed_bank_ids = [bank_id]
        context.tenant_id = bank_id
        return TenantContext(schema_name=self.schema_name)

    async def _lookup_bank(self, api_key: str) -> str | None:
        cached = self._bank_cache.get(api_key)
        if cached is not None:
            return cached

        engine = self.context.get_memory_engine()
        get_pool = getattr(engine, "_get_pool", None)
        if get_pool is None:
            raise AuthenticationError("Memory engine does not expose a connection pool")
        pool = await get_pool()
        async with pool.acquire() as conn:
            row = await conn.fetchrow(
                "SELECT bank_id FROM users WHERE api_key = $1", api_key
            )

        bank_id: str | None = row["bank_id"] if row else None
        if bank_id is not None:
            self._bank_cache[api_key] = bank_id
        return bank_id

    async def list_tenants(self) -> list[Tenant]:
        # Single-schema: workers only ever poll the one shared schema.
        return [Tenant(schema=self.schema_name)]


class UserBankIsolationValidator(OperationValidatorExtension):
    """Strict one-key-one-bank isolation.

    Every bank-scoped operation (read, write, create) and every core memory
    operation (retain, recall, reflect) is gated on the bank_id matching the
    caller's bound bank.
    """

    def _check(self, rc: RequestContext, bank_id: str) -> ValidationResult:
        # Background workers and MCP-authenticated requests were authorized at
        # submission/transport time; they carry no per-request bank binding.
        if rc.internal or rc.mcp_authenticated:
            return ValidationResult.accept()

        allowed = rc.allowed_bank_ids
        if not allowed:
            # Validator configured but no bank bound to this request.
            return ValidationResult.reject("No bank bound to this API key", 403)

        if bank_id in allowed:
            return ValidationResult.accept()

        return ValidationResult.reject("Bank not owned by this user", 403)

    # --- Core memory operations (abstract in the base) ---

    async def validate_retain(self, ctx: RetainContext) -> ValidationResult:
        return self._check(ctx.request_context, ctx.bank_id)

    async def validate_recall(self, ctx: RecallContext) -> ValidationResult:
        return self._check(ctx.request_context, ctx.bank_id)

    async def validate_reflect(self, ctx: ReflectContext) -> ValidationResult:
        return self._check(ctx.request_context, ctx.bank_id)

    # --- Bank-scoped operations (default accept in the base) ---

    async def validate_bank_read(self, ctx: BankReadContext) -> ValidationResult:
        return self._check(ctx.request_context, ctx.bank_id)

    async def validate_bank_write(self, ctx: BankWriteContext) -> ValidationResult:
        return self._check(ctx.request_context, ctx.bank_id)

    async def validate_create_bank(self, ctx: CreateBankContext) -> ValidationResult:
        # A user may only auto-create the bank bound to their key; any other
        # bank_id is rejected before the bank row is inserted.
        return self._check(ctx.request_context, ctx.bank_id)

    async def filter_bank_list(self, ctx: BankListContext) -> BankListResult:
        rc = ctx.request_context
        if rc.internal or rc.mcp_authenticated:
            return BankListResult(banks=ctx.banks)

        allowed = rc.allowed_bank_ids
        if not allowed:
            return BankListResult(banks=[])

        return BankListResult(
            banks=[b for b in ctx.banks if b.get("bank_id") in allowed]
        )
