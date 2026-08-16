# Schema-Per-User Isolation

Each user owns one API key and one **PostgreSQL schema**. The schema is the
physical isolation boundary — every bank and memory unit a user creates lives
inside their schema, and PostgreSQL's schema namespace makes cross-user access
impossible at the database level. This mirrors the official
`SupabaseTenantExtension` design (schema-per-user), but authenticates via an
API key against the `users` table instead of a Supabase JWT.

Suited to small-to-medium user populations (hundreds) on a single PostgreSQL
instance. For large multi-tenant SaaS, prefer the official `SupabaseTenantExtension`.

## Components

| Component | Class | Purpose |
|---|---|---|
| User table | `User` (models.py) | username / password_hash / api_key / schema_name / role |
| Migration | `u51v2l3s4o5t6_add_users_table.py` | creates the `users` table |
| Tenant extension | `UserTenantExtension` | api_key → schema mapping + lazy schema provisioning |
| Auth endpoints | `UserAuthExtension` | `/ext/auth/register` + `/ext/auth/login` |

## Configuration

```bash
# Tenant extension — resolves the API key to the user's schema
HINDSIGHT_API_TENANT_EXTENSION=hindsight_api.extensions.builtin.user_isolation:UserTenantExtension

# Auth endpoints — username/password register + login
HINDSIGHT_API_HTTP_EXTENSION=hindsight_api.extensions.builtin.user_auth:UserAuthExtension

# Optional: schema of the users table (default config.database_schema)
HINDSIGHT_API_TENANT_SCHEMA_PREFIX=user
```

## How it works

```
register(username, password)
  → generate api_key + schema_name ("user_<hex>")
  → INSERT INTO users (username, password_hash, api_key, schema_name)
  → schema NOT provisioned yet

authenticate(api_key)
  → SELECT schema_name FROM users WHERE api_key = $1
  → if schema not yet provisioned: run_migration(schema_name)   # lazy
  → return TenantContext(schema_name=user_<hex>)
  → all subsequent queries are fully-qualified to that schema
```

Isolation is PostgreSQL's schema namespace: user A's queries hit
`user_aaa.memory_units`, user B's hit `user_bbb.memory_units` — they can never
reference each other's tables.

## Usage

```bash
# Register a user (creates user + api_key + schema name)
curl -X POST http://localhost:8888/ext/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username": "zhangsan", "password": "secret123"}'
# → {"username": "zhangsan", "api_key": "hk_...", "schema_name": "user_a1b2c3d4e5f6a7b8"}

# Login (returns the same api_key for the control plane to store)
curl -X POST http://localhost:8888/ext/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username": "zhangsan", "password": "secret123"}'

# Agents use the user's api_key — every request is scoped to their schema
curl -H "Authorization: Bearer hk_..." \
  http://localhost:8888/v1/default/banks/my-bank/memories/recall
```

## Security model

- **Physical isolation**: PostgreSQL schema namespace, not application-level
  filtering. A user cannot reference another user's tables at all.
- **Lazy provisioning**: each user's schema is migrated on first authenticated
  request (`context.run_migration`), matching the official extension.
- **Passwords**: PBKDF2-HMAC-SHA256, 100k iterations, per-password salt, no
  new dependency.
- **API keys**: 256-bit `secrets.token_urlsafe` values prefixed `hk_`.

## Notes

- The `users` table itself lives in the shared/control schema (default
  `public`); user data lives in the per-user schemas.
- Worker discovery uses `list_tenants()`, which reads all `schema_name`
  values from the `users` table so a fresh worker can find every tenant after
  a restart.
- The control-plane login page still uses its single access key; wiring the
  Next.js control plane to `/ext/auth/login` for per-user sessions is the
  next phase.
