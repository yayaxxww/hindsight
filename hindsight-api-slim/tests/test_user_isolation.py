"""Unit tests for schema-per-user isolation extensions.

Verifies the password hashing, API-key and schema-name generation, and the
tenant extension's api-key → schema mapping (with a mocked pool). The actual
schema provisioning (`run_migration`) is exercised in the integration suite;
here we assert the lookup and the boundary decisions without a live database.
"""

import re

import pytest

from hindsight_api.extensions.builtin.user_auth import (
    generate_api_key,
    generate_schema_name,
    hash_password,
    verify_password,
)
from hindsight_api.extensions.builtin.user_isolation import UserTenantExtension
from hindsight_api.extensions.tenant import AuthenticationError
from hindsight_api.models import RequestContext


class TestPasswordHashing:
    def test_hash_and_verify_roundtrip(self):
        h = hash_password("correct horse battery staple")
        assert verify_password("correct horse battery staple", h)

    def test_wrong_password_rejected(self):
        h = hash_password("correct horse battery staple")
        assert not verify_password("wrong password", h)

    def test_hash_is_salted(self):
        assert hash_password("same") != hash_password("same")

    def test_malformed_hash_returns_false(self):
        assert not verify_password("x", "not-a-valid-hash")
        assert not verify_password("x", "")


class TestKeyAndSchemaGeneration:
    def test_api_key_format(self):
        key = generate_api_key()
        assert key.startswith("hk_")
        assert len(key) > 32

    def test_schema_name_format(self):
        name = generate_schema_name("user")
        assert name.startswith("user_")
        # Valid PostgreSQL identifier + 16 hex chars suffix
        assert re.match(r"^user_[0-9a-f]{16}$", name)

    def test_schema_name_prefix_rejected_if_invalid(self):
        with pytest.raises(ValueError):
            UserTenantExtension({"schema_prefix": "bad-name"})


class _FakePool:
    """Minimal asyncpg.Pool stand-in returning a canned row."""

    def __init__(self, row: dict | None):
        self._row = row

    class _Conn:
        def __init__(self, row):
            self._row = row

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def fetchrow(self, query, *args):
            return self._row

        async def fetch(self, query):
            return [self._row] if self._row else []

    def acquire(self):
        return self._Conn(self._row)


class _FakeEngine:
    def __init__(self, row):
        self._row = row

    async def _get_pool(self):
        return _FakePool(self._row)


class _FakeContext:
    def __init__(self, row):
        self._engine = _FakeEngine(row)
        self.migrated = []

    def get_memory_engine(self):
        return self._engine

    async def run_migration(self, schema):
        self.migrated.append(schema)


class TestUserTenantExtension:
    def _make_ext(self, row):
        ext = UserTenantExtension({})
        ext._context = _FakeContext(row)  # type: ignore[assignment]
        return ext

    async def test_valid_key_returns_schema(self):
        ext = self._make_ext({"schema_name": "user_abc123"})
        ctx = RequestContext(api_key="hk_test")
        result = await ext.authenticate(ctx)
        assert result.schema_name == "user_abc123"

    async def test_invalid_key_rejected(self):
        ext = self._make_ext(None)  # no row → key not found
        ctx = RequestContext(api_key="hk_bogus")
        with pytest.raises(AuthenticationError):
            await ext.authenticate(ctx)

    async def test_missing_key_rejected(self):
        ext = self._make_ext({"schema_name": "user_abc123"})
        with pytest.raises(AuthenticationError):
            await ext.authenticate(RequestContext(api_key=None))

    async def test_schema_provisioned_on_first_access(self):
        ext = self._make_ext({"schema_name": "user_abc123"})
        ctx = RequestContext(api_key="hk_test")
        await ext.authenticate(ctx)
        assert "user_abc123" in ext._context.migrated  # type: ignore[union-attr]
