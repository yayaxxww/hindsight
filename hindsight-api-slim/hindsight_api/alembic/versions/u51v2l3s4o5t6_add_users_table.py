"""Add the ``users`` table for user-level bank isolation.

Each user owns one API key and one bank. The table is *global* (not
bank-scoped): it lives in the tenant schema alongside ``banks`` but is read
by the tenant extension (api-key → user lookup) and the operation validator
(api-key → bank boundary), never by the memory engine's bank-scoped paths.

Revision ID: u51v2l3s4o5t6
Revises: c4f7a91b2d38
Create Date: 2026-08-13
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "u51v2l3s4o5t6"
down_revision: str | Sequence[str] | None = "c4f7a91b2d38"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.Text(), primary_key=True),
        sa.Column("username", sa.Text(), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("api_key", sa.Text(), nullable=False),
        sa.Column("bank_id", sa.Text(), nullable=False),
        sa.Column("role", sa.Text(), nullable=False, server_default=sa.text("'member'")),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
        ),
        sa.UniqueConstraint("username", name="uq_users_username"),
        sa.UniqueConstraint("api_key", name="uq_users_api_key"),
        sa.UniqueConstraint("bank_id", name="uq_users_bank_id"),
    )
    op.create_index("idx_users_api_key", "users", ["api_key"])
    op.create_index("idx_users_bank_id", "users", ["bank_id"])


def downgrade() -> None:
    op.drop_index("idx_users_bank_id", table_name="users")
    op.drop_index("idx_users_api_key", table_name="users")
    op.drop_table("users")
