"""Add the ``users`` table for schema-per-user isolation.

Each user owns one API key and one PostgreSQL schema. The schema is the
physical isolation boundary: every bank and memory unit a user creates lives
inside their schema, and PostgreSQL's schema namespace makes cross-user access
impossible at the database level. This mirrors the official
``SupabaseTenantExtension`` design (schema-per-user), but authenticates via an
API key against this table instead of a Supabase JWT.

The table is *global* (provisioned once in the shared/control schema) and is
read by the tenant extension (api-key → schema lookup).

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
        sa.Column("schema_name", sa.Text(), nullable=False),
        sa.Column("role", sa.Text(), nullable=False, server_default=sa.text("'member'")),
        sa.Column(
            "created_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.func.now(),
        ),
        sa.UniqueConstraint("username", name="uq_users_username"),
        sa.UniqueConstraint("api_key", name="uq_users_api_key"),
        sa.UniqueConstraint("schema_name", name="uq_users_schema_name"),
    )
    op.create_index("idx_users_api_key", "users", ["api_key"])
    op.create_index("idx_users_schema_name", "users", ["schema_name"])


def downgrade() -> None:
    op.drop_index("idx_users_schema_name", table_name="users")
    op.drop_index("idx_users_api_key", table_name="users")
    op.drop_table("users")
