# Configuration Reference (Phase 7)

All configuration is read from environment variables after `.env` is loaded
(server/index.js loads dotenv BEFORE requiring any env-dependent module).

## Variables

| Variable | Default | Description |
|---|---|---|
| `SERVER_PORT` | `6989` | Main HTTP/WebSocket port. |
| `CONTROL_PLANE_PORT` | `7800` | Control-plane TLS listener (localhost). Must be integer in [1,65535]; invalid values fail startup with a clear error. |
| `DB_TYPE` | `sqlite` | `sqlite` or `mysql`. Unsupported values fail startup. |
| `DB_STORAGE_PATH` | `<repo>/data/nexterm.db` | SQLite file path. Resolved from repo root, NOT process cwd. |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | — | MySQL settings (only for `DB_TYPE=mysql`). |
| `NODE_ENV` | `development` | `production` enables strict startup checks. |
| `BOOTSTRAP_ALLOW_CREATE` | unset | `1` allows SQLite DB creation in production (first-time install only). |
| `ENCRYPTION_KEY` | required | 64-char hex string. Missing/invalid key fails startup. Never logged. |
| `LOG_LEVEL` | `system` | Winston log level. |
| `LOG_DIR` | `<repo>/data/logs` | Log directory. Resolved from repo root, NOT cwd. |
| `SECRETS_DIR` | `/run/secrets` | Docker-secret mount point read by `loadSecrets()`. |

## Production startup safety (P7)

- A missing SQLite DB file or directory in production aborts startup with an
  explicit error; no empty database is ever autocreated.
- Set `BOOTSTRAP_ALLOW_CREATE=1` only for a deliberate first-time production
  install (fresh-install procedure).
- On DB connect failure the server runs `PRAGMA integrity_check` and reports
  corruption explicitly before exiting (code 111).

## Frontend artifact contract (P7)

- Build: `cd client && yarn build` -> output at `<repo>/dist` (vite `outDir: "../dist"`).
- Server (production mode) serves exactly `<repo>/dist` and refuses to start
  if `dist/index.html` is missing.
- No dependency on the process working directory.

## Secrets

Secrets (`ENCRYPTION_KEY`, DB password) are never written to logs. Invalid
configuration errors name the variable and the expected format only.
