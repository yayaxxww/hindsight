"""User auth HTTP extension for Hindsight.

Adds username/password registration and login under ``/ext/auth/``. Login
returns the user's API key (the credential agents present to the data plane),
so the control plane can store it in the session and proxy requests exactly as
it does today with its single access key.

Registration generates the user's schema name (``user_<hex>``) and records it
in the ``users`` table; the schema itself is provisioned lazily by
``UserTenantExtension`` on the first authenticated request.

Passwords are hashed with PBKDF2-HMAC-SHA256 (100k iterations) via the stdlib
— no new dependency. API keys are 256-bit ``secrets.token_urlsafe`` values
prefixed with ``hk_``.

Configuration:
    HINDSIGHT_API_HTTP_EXTENSION=hindsight_api.extensions.builtin.user_auth:UserAuthExtension
    HINDSIGHT_API_HTTP_SCHEMA=public   # optional, schema of the users table (default config.database_schema)
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from hindsight_api.config import get_config
from hindsight_api.extensions.http import HttpExtension

__all__ = ["UserAuthExtension"]

_PBKDF2_ITERATIONS = 100_000


class RegisterRequest(BaseModel):
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=8, max_length=256)
    role: str = Field(default="member", pattern="^(member|admin)$")


class LoginRequest(BaseModel):
    username: str
    password: str


class AuthResponse(BaseModel):
    username: str
    api_key: str
    schema_name: str


class UserInfoResponse(BaseModel):
    username: str
    role: str
    schema_name: str
    api_key: str | None = None


class UpdateRoleRequest(BaseModel):
    role: str = Field(pattern="^(member|admin)$")


class ResetPasswordRequest(BaseModel):
    password: str = Field(min_length=8, max_length=256)


# Role hierarchy for password/key-reset scope: higher number = higher privilege.
_ROLE_LEVELS = {"member": 1, "admin": 2, "superadmin": 3}


def _can_reset(caller_role: str, target_role: str, is_self: bool) -> bool:
    """Reset scope: yourself, or anyone with a strictly lower role level."""
    if is_self:
        return True
    return _ROLE_LEVELS[target_role] < _ROLE_LEVELS[caller_role]


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, _PBKDF2_ITERATIONS)
    return base64.b64encode(salt).decode() + ":" + base64.b64encode(dk).decode()


def verify_password(password: str, stored: str) -> bool:
    try:
        salt_b64, dk_b64 = stored.split(":", 1)
        salt = base64.b64decode(salt_b64)
        dk = base64.b64decode(dk_b64)
    except (ValueError, TypeError):
        return False
    candidate = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, _PBKDF2_ITERATIONS)
    return hmac.compare_digest(candidate, dk)


def generate_api_key() -> str:
    return "hk_" + secrets.token_urlsafe(32)


def generate_schema_name(prefix: str) -> str:
    # 16 hex chars: safe PostgreSQL identifier, collision-resistant.
    return f"{prefix}_{secrets.token_hex(8)}"


class UserAuthExtension(HttpExtension):
    def __init__(self, config: dict[str, str]) -> None:
        super().__init__(config)
        self.schema = config.get("schema") or get_config().database_schema or "public"
        self.schema_prefix = config.get("schema_prefix", "ht")

    def get_router(self, memory) -> APIRouter:
        router = APIRouter(prefix="/auth", tags=["User Auth"])

        @router.post("/register", response_model=AuthResponse, status_code=201)
        async def register(body: RegisterRequest, request: Request) -> AuthResponse:
            # Admin-only: the caller must present an API key whose role is
            # 'admin'. Open self-registration is intentionally NOT supported.
            auth = request.headers.get("Authorization", "")
            caller_key = auth[7:].strip() if auth.startswith("Bearer ") else ""
            if not caller_key:
                raise HTTPException(status_code=403, detail="Admin API key required")

            get_pool = getattr(memory, "_get_pool", None)
            if get_pool is None:
                raise HTTPException(status_code=500, detail="Pool unavailable")
            pool = await get_pool()

            api_key = generate_api_key()
            user_id = secrets.token_hex(16)
            schema_name = generate_schema_name(self.schema_prefix)
            password_hash = hash_password(body.password)

            async with pool.acquire() as conn:
                caller = await conn.fetchrow(
                    f"SELECT role FROM {self.schema}.users WHERE api_key = $1",
                    caller_key,
                )
                if caller is None or caller["role"] not in ("admin", "superadmin"):
                    raise HTTPException(status_code=403, detail="Admin role required")
                # Superadmin accounts cannot be created via registration — they
                # are provisioned directly (there is exactly one, the bootstrap
                # account), so this guard also blocks accidental duplicates.

                existing = await conn.fetchval(
                    f"SELECT 1 FROM {self.schema}.users WHERE username = $1",
                    body.username,
                )
                if existing:
                    raise HTTPException(status_code=409, detail="Username already exists")

                await conn.execute(
                    f"INSERT INTO {self.schema}.users "
                    "(id, username, password_hash, api_key, schema_name, role) "
                    "VALUES ($1, $2, $3, $4, $5, $6)",
                    user_id, body.username, password_hash, api_key, schema_name, body.role,
                )

            return AuthResponse(username=body.username, api_key=api_key, schema_name=schema_name)

        @router.post("/login", response_model=AuthResponse)
        async def login(body: LoginRequest) -> AuthResponse:
            get_pool = getattr(memory, "_get_pool", None)
            if get_pool is None:
                raise HTTPException(status_code=500, detail="Pool unavailable")
            pool = await get_pool()

            async with pool.acquire() as conn:
                row = await conn.fetchrow(
                    f"SELECT username, password_hash, api_key, schema_name "
                    f"FROM {self.schema}.users WHERE username = $1",
                    body.username,
                )

            if row is None or not verify_password(body.password, row["password_hash"]):
                raise HTTPException(status_code=401, detail="Invalid username or password")

            return AuthResponse(
                username=row["username"],
                api_key=row["api_key"],
                schema_name=row["schema_name"],
            )

        def _extract_bearer(request: Request) -> str:
            auth = request.headers.get("Authorization", "")
            return auth[7:].strip() if auth.startswith("Bearer ") else ""

        async def _require_role(
            request: Request, allowed_roles: tuple[str, ...]
        ) -> dict:
            """Authenticate the caller's API key and require one of the roles."""
            api_key = _extract_bearer(request)
            if not api_key:
                raise HTTPException(status_code=401, detail="API key required")
            get_pool = getattr(memory, "_get_pool", None)
            if get_pool is None:
                raise HTTPException(status_code=500, detail="Pool unavailable")
            pool = await get_pool()
            async with pool.acquire() as conn:
                row = await conn.fetchrow(
                    f"SELECT username, role, schema_name, api_key "
                    f"FROM {self.schema}.users WHERE api_key = $1",
                    api_key,
                )
            if row is None:
                raise HTTPException(status_code=401, detail="Invalid API key")
            if row["role"] not in allowed_roles:
                raise HTTPException(status_code=403, detail="Insufficient permissions")
            return dict(row)

        @router.get("/me", response_model=UserInfoResponse)
        async def me(request: Request) -> UserInfoResponse:
            """Return the calling user's own info (username, role, schema)."""
            caller = await _require_role(request, ("member", "admin", "superadmin"))
            return UserInfoResponse(**caller)

        @router.get("/users", response_model=list[UserInfoResponse])
        async def list_users(request: Request) -> list[UserInfoResponse]:
            """List all users. Visible to admin and superadmin."""
            await _require_role(request, ("admin", "superadmin"))
            get_pool = getattr(memory, "_get_pool", None)
            if get_pool is None:
                raise HTTPException(status_code=500, detail="Pool unavailable")
            pool = await get_pool()
            async with pool.acquire() as conn:
                rows = await conn.fetch(
                    f"SELECT username, role, schema_name, api_key FROM {self.schema}.users "
                    "ORDER BY username"
                )
            return [UserInfoResponse(**dict(r)) for r in rows]

        @router.patch("/users/{username}", response_model=UserInfoResponse)
        async def update_user_role(
            username: str, body: UpdateRoleRequest, request: Request
        ) -> UserInfoResponse:
            """Change a user's role (promote/demote). SUPERADMIN ONLY.

            Guards: cannot change your own role; a superadmin can never be
            demoted (protects the top-level account).
            """
            caller = await _require_role(request, ("superadmin",))
            get_pool = getattr(memory, "_get_pool", None)
            if get_pool is None:
                raise HTTPException(status_code=500, detail="Pool unavailable")
            pool = await get_pool()
            async with pool.acquire() as conn:
                target = await conn.fetchrow(
                    f"SELECT username, role, schema_name, api_key FROM {self.schema}.users "
                    "WHERE username = $1",
                    username,
                )
                if target is None:
                    raise HTTPException(status_code=404, detail="User not found")
                if target["username"] == caller["username"]:
                    raise HTTPException(
                        status_code=400, detail="Cannot change your own role"
                    )
                # A superadmin can never be demoted.
                if target["role"] == "superadmin" and body.role != "superadmin":
                    raise HTTPException(
                        status_code=403, detail="Superadmin cannot be demoted"
                    )
                await conn.execute(
                    f"UPDATE {self.schema}.users SET role = $1 WHERE username = $2",
                    body.role,
                    username,
                )
            return UserInfoResponse(
                username=username, role=body.role, schema_name=target["schema_name"]
            )

        @router.post("/users/{username}/password", response_model=UserInfoResponse)
        async def reset_password(
            username: str, body: ResetPasswordRequest, request: Request
        ) -> UserInfoResponse:
            """Reset a user's password.

            Scope: yourself, or anyone with a strictly lower role level
            (admin → member, member → self only).
            """
            caller = await _require_role(request, ("member", "admin", "superadmin"))
            get_pool = getattr(memory, "_get_pool", None)
            if get_pool is None:
                raise HTTPException(status_code=500, detail="Pool unavailable")
            pool = await get_pool()
            async with pool.acquire() as conn:
                target = await conn.fetchrow(
                    f"SELECT username, role, schema_name, api_key FROM {self.schema}.users "
                    "WHERE username = $1",
                    username,
                )
                if target is None:
                    raise HTTPException(status_code=404, detail="User not found")
                is_self = target["username"] == caller["username"]
                if not _can_reset(caller["role"], target["role"], is_self):
                    raise HTTPException(
                        status_code=403,
                        detail="Cannot reset password of a user with equal or higher role",
                    )
                new_hash = hash_password(body.password)
                await conn.execute(
                    f"UPDATE {self.schema}.users SET password_hash = $1 "
                    "WHERE username = $2",
                    new_hash,
                    username,
                )
            return UserInfoResponse(
                username=username, role=target["role"], schema_name=target["schema_name"]
            )

        @router.post("/users/{username}/key", response_model=AuthResponse)
        async def reset_api_key(username: str, request: Request) -> AuthResponse:
            """Rotate a user's API key.

            Same scope as password reset: yourself, or anyone with a strictly
            lower role level. The new key is returned once — the previous key
            is invalidated immediately.
            """
            caller = await _require_role(request, ("member", "admin", "superadmin"))
            get_pool = getattr(memory, "_get_pool", None)
            if get_pool is None:
                raise HTTPException(status_code=500, detail="Pool unavailable")
            pool = await get_pool()
            async with pool.acquire() as conn:
                target = await conn.fetchrow(
                    f"SELECT username, role, schema_name, api_key FROM {self.schema}.users "
                    "WHERE username = $1",
                    username,
                )
                if target is None:
                    raise HTTPException(status_code=404, detail="User not found")
                is_self = target["username"] == caller["username"]
                if not _can_reset(caller["role"], target["role"], is_self):
                    raise HTTPException(
                        status_code=403,
                        detail="Cannot reset key of a user with equal or higher role",
                    )
                new_key = generate_api_key()
                await conn.execute(
                    f"UPDATE {self.schema}.users SET api_key = $1 WHERE username = $2",
                    new_key,
                    username,
                )
            return AuthResponse(
                username=username, api_key=new_key, schema_name=target["schema_name"]
            )

        return router
