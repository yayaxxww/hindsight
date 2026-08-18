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
        self.schema_prefix = config.get("schema_prefix", "user")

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
                if caller is None or caller["role"] != "admin":
                    raise HTTPException(status_code=403, detail="Admin role required")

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

        return router
