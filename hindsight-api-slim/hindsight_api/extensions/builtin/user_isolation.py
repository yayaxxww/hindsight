"""Schema-per-user isolation tenant extension for Hindsight.

Authenticates an API key against the ``users`` table and maps it to the user's
own PostgreSQL schema. Each user's banks and memory units live inside their
schema, so isolation is enforced by PostgreSQL's schema namespace — the same
physical-isolation model as the official ``SupabaseTenantExtension``, but with
API-key authentication instead of a Supabase JWT.

The schema is provisioned lazily on first access (via ``context.run_migration``),
matching the official extension's behavior.

Configuration:
    HINDSIGHT_API_TENANT_EXTENSION=hindsight_api.extensions.builtin.user_isolation:UserTenantExtension
    HINDSIGHT_API_TENANT_SCHEMA_PREFIX=user   # optional, schema prefix (default "user")

Agents present the user's API key in the Authorization header:
    curl -H "Authorization: Bearer <user-api-key>" \\
        https://your-hindsight-server/v1/default/banks/<bank>/memories/recall
"""

from __future__ import annotations

import logging
import re

from hindsight_api.extensions.tenant import (
    AuthenticationError,
    Tenant,
    TenantContext,
    TenantExtension,
)
from hindsight_api.models import RequestContext

logger = logging.getLogger(__name__)

__all__ = ["UserTenantExtension"]

# PostgreSQL schema names must be valid identifiers: letters, digits,
# underscores, starting with a letter or underscore.
_SCHEMA_NAME_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")


class UserTenantExtension(TenantExtension):
    """Authenticate an API key and map it to the user's schema.

    The API key is looked up in the ``users`` table (populated by the auth
    endpoint at registration time, which also generates the ``schema_name``).
    The schema is provisioned on first access.
    """

    def __init__(self, config: dict[str, str]) -> None:
        super().__init__(config)
        self.schema_prefix = config.get("schema_prefix", "user")
        if not _SCHEMA_NAME_RE.match(self.schema_prefix):
            raise ValueError(
                f"Invalid schema_prefix '{self.schema_prefix}'. "
                "Must be a valid Postgres identifier (letters, digits, underscores)."
            )
        # api_key -> schema_name cache.
        self._schema_cache: dict[str, str] = {}
        # Schemas already provisioned (avoids redundant migrations).
        self._initialized_schemas: set[str] = set()

    async def authenticate(self, context: RequestContext) -> TenantContext:
        if not context.api_key:
            raise AuthenticationError("No API key provided")

        schema_name = await self._lookup_schema(context.api_key)
        if schema_name is None:
            raise AuthenticationError("Invalid API key")

        # Provision the schema on first access (lazy, matching the official
        # SupabaseTenantExtension behavior).
        if schema_name not in self._initialized_schemas:
            await self._initialize_schema(schema_name)

        context.tenant_id = schema_name
        return TenantContext(schema_name=schema_name)

    async def _lookup_schema(self, api_key: str) -> str | None:
        cached = self._schema_cache.get(api_key)
        if cached is not None:
            return cached

        engine = self.context.get_memory_engine()
        # Access the pool directly. Using _get_pool() here would recurse into
        # MemoryEngine.initialize() while _initialized is still False (the
        # migration step inside initialize() calls list_tenants()/authenticate()),
        # causing an infinite init loop. _pool is only set after initialize()
        # completes, so None here means "not ready yet" — fail auth.
        pool = getattr(engine, "_pool", None)
        if pool is None:
            return None

        async with pool.acquire() as conn:
            row = await conn.fetchrow(
                "SELECT schema_name FROM users WHERE api_key = $1", api_key
            )

        schema_name: str | None = row["schema_name"] if row else None
        if schema_name is not None:
            self._schema_cache[api_key] = schema_name
        return schema_name

    async def _initialize_schema(self, schema_name: str) -> None:
        """Run migrations for the user's schema and cache the result."""
        logger.info("Initializing schema: %s", schema_name)
        try:
            await self.context.run_migration(schema_name)
            self._initialized_schemas.add(schema_name)
            logger.info("Schema ready: %s", schema_name)
        except Exception as e:
            logger.error("Schema initialization failed for %s: %s", schema_name, e)
            raise AuthenticationError(f"Failed to initialize schema: {e!s}")

    async def list_tenants(self) -> list[Tenant]:
        """Return all schemas workers should process: the base schema plus
        every user schema.

        The base schema (``public``) must ALWAYS be included — the official
        default tenant extension returns ``[Tenant(schema="public")]`` for
        single-tenant setups, and ``MemoryEngine.initialize()`` skips ALL
        migrations when this list is empty. Without the base entry, the
        ``users`` table (and every other base table) would never be created.

        Reads the ``users`` table directly rather than relying on the in-memory
        ``_initialized_schemas`` set, so a fresh worker can discover all
        tenants after a restart. Uses ``engine._pool`` directly (not
        ``_get_pool()``) to avoid recursing into ``MemoryEngine.initialize()``
        while it is still in progress — the migration step inside
        ``initialize()`` calls this method.
        """
        engine = self.context.get_memory_engine()
        pool = getattr(engine, "_pool", None)
        tenants = [Tenant(schema="public")]
        if pool is not None:
            async with pool.acquire() as conn:
                rows = await conn.fetch("SELECT schema_name FROM users")
            tenants += [Tenant(schema=row["schema_name"]) for row in rows]
        return tenants
