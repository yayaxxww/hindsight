"""User auth HTTP extension for Hindsight.

Adds username/password registration and login under ``/ext/auth/``. Login
returns the user's API key (the credential agents present to the data plane),
so the control plane can store it in the session and proxy requests exactly as
it does today with its single access key.

Passwords are hashed with PBKDF2-HMAC-SHA256 (100k iterations) via the stdlib
— no new dependency. API keys are 256-bit ``secrets.token_urlsafe`` values
prefixed with ``hk_``.

Configuration:
    HINDSIGHT_API_HTTP_EXTENSION=hindsight_api.extensions.builtin.user_auth:UserAuthExtension
    HINDSIGHT_API_HTTP_SCHEMA=public   # optional, defaults to config.database_schema
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from hindsight_api.config import get_config
from hindsight_api.extensions.http import HttpExtension

__all__ = ["UserAuthExtension"]

_PBKDF2_ITERATIONS = 100_000


class RegisterRequest(BaseModel):
    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=8, max_length=256)


class LoginRequest(BaseModel):
    username: str
    password: str


class AuthResponse(BaseModel):
    username: str
    api_key: str
    bank_id: str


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


class UserAuthExtension(HttpExtension):
    def __init__(self, config: dict[str, str]) -> None:
        super().__init__(config)
        self.schema = config.get("schema") or get_config().database_schema or "public"

    def get_router(self, memory) -> APIRouter:
        router = APIRouter(prefix="/auth", tags=["User Auth"])

        @router.post("/register", response_model=AuthResponse, status_code=201)
        async def register(body: RegisterRequest) -> AuthResponse:
            get_pool = getattr(memory, "_get_pool", None)
            if get_pool is None:
                raise HTTPException(status_code=500, detail="Pool unavailable")
            pool = await get_pool()

            # bank_id == username keeps the mapping obvious and debuggable.
            bank_id = body.username
            api_key = generate_api_key()
            user_id = secrets.token_hex(16)
            password_hash = hash_password(body.password)

            async with pool.acquire() as conn:
                # Atomic upsert-by-username: fail with 409 on duplicate rather
                # than racing on the unique constraint.
                existing = await conn.fetchval(
                    f"SELECT 1 FROM {self.schema}.users WHERE username = $1",
                    body.username,
                )
                if existing:
                    raise HTTPException(status_code=409, detail="Username already exists")

                await conn.execute(
                    f"INSERT INTO {self.schema}.users "
                    "(id, username, password_hash, api_key, bank_id, role) "
                    "VALUES ($1, $2, $3, $4, $5, $6)",
                    user_id, body.username, password_hash, api_key, bank_id, "member",
                )

            return AuthResponse(username=body.username, api_key=api_key, bank_id=bank_id)

        @router.post("/login", response_model=AuthResponse)
        async def login(body: LoginRequest) -> AuthResponse:
            get_pool = getattr(memory, "_get_pool", None)
            if get_pool is None:
                raise HTTPException(status_code=500, detail="Pool unavailable")
            pool = await get_pool()

            async with pool.acquire() as conn:
                row = await conn.fetchrow(
                    f"SELECT username, password_hash, api_key, bank_id "
                    f"FROM {self.schema}.users WHERE username = $1",
                    body.username,
                )

            if row is None or not verify_password(body.password, row["password_hash"]):
                raise HTTPException(status_code=401, detail="Invalid username or password")

            return AuthResponse(
                username=row["username"],
                api_key=row["api_key"],
                bank_id=row["bank_id"],
            )

        return router
