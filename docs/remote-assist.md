# Remote Assist — Authorization (E3)

Server-side authorization for Remote Assist requests and WebSocket joins.

## Flow

1. **Request** — viewer sends `POST /api/assist/request { entryId }`. The server checks
   entry visibility with the existing `validateEntryAccess` (includes E1 entry grant gate).
   The consent target (owner) is resolved from an explicit per-account `entry_shares` grant;
   with **zero** or **more than one** distinct candidate the request is rejected (422/409).
   Organizational membership alone never designates a target.
2. **Consent** — owner lists `GET /api/assist/pending`, then `POST /api/assist/:id/decision
   { decision: "grant", sessionId }`. The grant binds the assist to the owner's *live*
   session, verified to belong to the owner and to the assisted entry.
3. **Ticket** — viewer exchanges an active assist for a one-time WS ticket:
   `POST /api/assist/:id/ws-ticket` → `{ ticket, expiresIn: 120 }`. Ticket TTL is 120 s
   (assist-specific `ttlMs` on `issueTicket`; the global oneTimeTicket TTL stays 30 s).
   The ticket is bound to requester, assistId, entryId, targetSessionId and the
   `assist-viewer` role; it is single-use.
4. **Join** — WS `/api/ws/term?ticket=...&sessionId=...`: the assist must still be active,
   the requested session must match the bound target session, and identity resolution uses
   the consent owner's scope.
5. **Revoke** — owner `POST /api/assist/:id/revoke` immediately invalidates outstanding
   tickets and join rights.

## Audit

`assist.request`, `assist.consent`, `assist.deny`, `assist.join`, `assist.revoke`,
`assist.end` are recorded in `audit_logs`.

## Ticket leakage note

The ticket travels as a query parameter. Nexterm itself does not keep an access log and
never logs request URLs, and the ticket is not written to audit records. A fronting
reverse proxy (e.g. NPM) MUST scrub query strings for `/api/ws/*` paths.

## Known limitation (accepted for MVP / lab)

Remote Assist state (active requests, consent bindings) and issued tickets live in
process memory and do **not** survive a server restart. Viewers must re-run the
request → consent → ticket flow after a restart. Persistence is intentionally out of
scope for the current phase.
