"""Unit tests for user-level isolation extensions.

Verifies the strict one-key-one-bank boundary without a live database:
the validator's allow/deny decisions and the auth extension's password
hashing. Tenant-extension DB lookups are exercised in the integration suite
(they require a pool), but the pure isolation logic is covered here.
"""

import pytest

from hindsight_api.extensions.builtin.user_auth import (
    generate_api_key,
    hash_password,
    verify_password,
)
from hindsight_api.extensions.builtin.user_isolation import (
    UserBankIsolationValidator,
)
from hindsight_api.extensions.operation_validator import (
    BankListContext,
    BankReadContext,
    BankReadOperation,
    BankWriteContext,
    BankWriteOperation,
    CreateBankContext,
)
from hindsight_api.models import RequestContext


def _ctx(bank: str, allowed: list[str] | None, **kw) -> RequestContext:
    return RequestContext(api_key="hk_test", allowed_bank_ids=allowed, **kw)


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

    def test_api_key_format(self):
        key = generate_api_key()
        assert key.startswith("hk_")
        assert len(key) > 32


class TestBankIsolation:
    validator = UserBankIsolationValidator({})

    def test_own_bank_accepted(self):
        result = self.validator._check(_ctx("zhangsan", ["zhangsan"]), "zhangsan")
        assert result.allowed

    def test_other_bank_rejected(self):
        # 张三不能访问李四的 bank
        result = self.validator._check(_ctx("zhangsan", ["zhangsan"]), "lisi")
        assert not result.allowed
        assert result.status_code == 403

    def test_no_binding_rejected_fail_closed(self):
        # validator 配了但 key 没绑定任何 bank → 拒绝
        result = self.validator._check(_ctx("zhangsan", None), "zhangsan")
        assert not result.allowed

    def test_empty_binding_rejected(self):
        result = self.validator._check(_ctx("zhangsan", []), "zhangsan")
        assert not result.allowed

    def test_internal_request_bypasses(self):
        # 后台任务在提交时已认证，放行
        rc = _ctx("zhangsan", None, internal=True)
        assert self.validator._check(rc, "any-bank").allowed

    def test_mcp_authenticated_bypasses(self):
        rc = _ctx("zhangsan", None, mcp_authenticated=True)
        assert self.validator._check(rc, "any-bank").allowed


class TestBankValidatorHooks:
    async def test_create_bank_rejects_foreign_bank(self):
        v = UserBankIsolationValidator({})
        rc = _ctx("zhangsan", ["zhangsan"])
        result = await v.validate_create_bank(CreateBankContext(bank_id="lisi", request_context=rc))
        assert not result.allowed

    async def test_bank_read_rejects_foreign_bank(self):
        v = UserBankIsolationValidator({})
        rc = _ctx("zhangsan", ["zhangsan"])
        ctx = BankReadContext(
            bank_id="lisi",
            operation=BankReadOperation.GET_MEMORY_UNIT,
            request_context=rc,
        )
        result = await v.validate_bank_read(ctx)
        assert not result.allowed

    async def test_bank_write_rejects_foreign_bank(self):
        v = UserBankIsolationValidator({})
        rc = _ctx("zhangsan", ["zhangsan"])
        ctx = BankWriteContext(
            bank_id="lisi",
            operation=BankWriteOperation.DELETE_BANK,
            request_context=rc,
        )
        result = await v.validate_bank_write(ctx)
        assert not result.allowed

    async def test_filter_bank_list_hides_foreign_banks(self):
        v = UserBankIsolationValidator({})
        rc = _ctx("zhangsan", ["zhangsan"])
        banks = [
            {"bank_id": "zhangsan"},
            {"bank_id": "lisi"},
            {"bank_id": "wangwu"},
        ]
        result = await v.filter_bank_list(BankListContext(banks=banks, request_context=rc))
        assert [b["bank_id"] for b in result.banks] == ["zhangsan"]

    async def test_filter_bank_list_empty_when_no_binding(self):
        v = UserBankIsolationValidator({})
        rc = _ctx("zhangsan", None)
        result = await v.filter_bank_list(
            BankListContext(banks=[{"bank_id": "zhangsan"}], request_context=rc)
        )
        assert result.banks == []
