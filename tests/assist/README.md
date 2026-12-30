# Remote Assist E2E

Isolated-environment API lifecycle tests for Remote Assist (consent, RBAC/IDOR,
ticket gating, deny/revoke semantics). Requires an isolated Nexterm server
(never the active dev instance):

- `RA_URL` — base API URL (default http://127.0.0.1:6997/api)
- Accounts used: requester (org member), owner (entry owner), foreign (other org)

Run: `RA_URL=http://127.0.0.1:6997/api node tests/assist/ra_e2e.cjs`

The test cancels its leftover pending requests at startup (idempotent re-runs).
Auth rate limit is 20/15min per IP — keep runs below that or restart the
isolated server between batches.

## W-1 write-guard regression

`server/utils/sessionParticipant.js` unit check (assist viewers strictly
read-only) is covered inline in the audit report; the ticket path now returns
`isShared/isAssistJoin/shareWritable:false` from wsAuth (see wsAuth.js RA-hardening
comment), so `/api/ws/term?ticket=...` assist joins are routed through the shared
session branch with `createWriteGuard() === false`.
