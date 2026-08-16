# User-Level Bank Isolation

Strict one-user-one-bank isolation on top of a **single** Hindsight schema.
Each user owns one API key and one bank; the key is what agents (Claude /
Hermes / Codex) present to the data plane, and the bank is where all of that
user's memories land. Cross-bank access is rejected at the operation level.

This is the *bank-level* isolation variant — the right granularity for "one
bank per employee inside one company". For schema-per-user isolation (one
PostgreSQL schema per tenant), see the built-in `SupabaseTenantExtension`.

## Components

| Component | Class | Purpose |
|---|---|---|
| User table | `User` (models.py) | username / password_hash / api_key / bank_id / role |
| Migration | `u51v2l3s4o5t6_add_users_table.py` | creates the `users` table |
| Tenant extension | `UserTenantExtension` | api_key → bank binding on every request |
| Operation validator | `UserBankIsolationValidator` | rejects any bank_id outside the bound bank |
| Auth endpoints | `UserAuthExtension` | `/ext/auth/register` + `/ext/auth/login` |

## Configuration

```bash
# 1. Tenant extension — resolves the API key to the user's bank
HINDSIGHT_API_TENANT_EXTENSION=hindsight_api.extensions.builtin.user_isolation:UserTenantExtension

# 2. Operation validator — enforces the bank boundary (fail-closed)
HINDSIGHT_API_OPERATION_VALIDATOR_EXTENSION=hindsight_api.extensions.builtin.user_isolation:UserBankIsolationValidator

# 3. Auth endpoints — username/password register + login
HINDSIGHT_API_HTTP_EXTENSION=hindsight_api.extensions.builtin.user_auth:UserAuthExtension

# Optional: schema for the users table (defaults to config.database_schema)
HINDSIGHT_API_TENANT_SCHEMA=public
```

## Usage

```bash
# Register a user (creates user + api_key + bank "zhangsan")
curl -X POST http://localhost:8888/ext/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username": "zhangsan", "password": "secret123"}'
# → {"username": "zhangsan", "api_key": "hk_...", "bank_id": "zhangsan"}

# Login (returns the same api_key for the control plane to store)
curl -X POST http://localhost:8888/ext/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username": "zhangsan", "password": "secret123"}'

# Agents use the user's api_key — isolation is enforced automatically
curl -H "Authorization: Bearer hk_..." \
  http://localhost:8888/v1/default/banks/zhangsan/memories/recall

# Cross-bank access is rejected (403)
curl -H "Authorization: Bearer hk_zhangsan..." \
  http://localhost:8888/v1/default/banks/lisi/memories/recall
# → 403 "Bank not owned by this user"
```

## Security model

- **Fail-closed**: when the validator is configured but a request carries no
  bound bank, it is rejected (not silently allowed).
- **Internal / MCP bypass**: background workers and MCP-authenticated requests
  were authorized at submission/transport time and are exempt from the
  per-request binding.
- **Passwords**: PBKDF2-HMAC-SHA256, 100k iterations, per-password salt, no
  new dependency.
- **API keys**: 256-bit `secrets.token_urlsafe` values prefixed `hk_`.

## Not yet implemented

- `public` shared bank (consensus bank) — the validator currently allows only
  the user's own bank; a public read-only bank needs an explicit allow rule.
- Control-plane login page still uses the single access key; wiring the
  Next.js control plane to `/ext/auth/login` for per-user sessions is the
  next phase.
