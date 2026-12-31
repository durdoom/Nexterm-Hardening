
// Remote Assistance MVP (lab PoC) — consent-gated assisted viewing.
// Directive 25.12: TTL ticket 120s / consent 120s / session max 2h / idle 15m; event audit only, NO video recording.
const crypto = require("crypto");
const logger = require("../utils/logger");
const { createAuditLog } = require("../controllers/audit");

const CONSENT_TTL_MS = parseInt(process.env.ASSIST_CONSENT_TTL_MS || "120000", 10);
const ASSIST_TICKET_TTL_MS = 120 * 1000;
const MAX_SESSION_MS = 2 * 60 * 60 * 1000;
const IDLE_TIMEOUT_MS = 15 * 60 * 1000;

const assists = new Map(); // assistId -> state

// D-3: live assist-viewer WebSockets per assistId. Registered at WS authentication,
// removed on close/error. Used to terminate established viewers on revoke/expire.
const assistSockets = new Map(); // assistId -> Set<ws>

const registerAssistSocket = (assistId, ws) => {
    if (!assistSockets.has(assistId)) assistSockets.set(assistId, new Set());
    assistSockets.get(assistId).add(ws);
    // D-3 race: a revoke that ran before registration still terminates this socket:
    // re-check the assist state now that we are tracked; if it is no longer active,
    // close immediately so no target-stream data ever reaches the requester.
    const a = assists.get(assistId);
    if (!a || a.status !== "active") {
        try { ws.close(4017, "Assist session is not active"); } catch {}
        return false;
    }
    return true;
};

const unregisterAssistSocket = (assistId, ws) => {
    const set = assistSockets.get(assistId);
    if (!set) return;
    set.delete(ws);
    if (!set.size) assistSockets.delete(assistId);
};

// D-3: close every established viewer WS bound to assistId. Never touches the
// owner terminal session or any other assistance record.
const closeAssistSockets = (assistId, code = 4017, reason = "Assist session ended by owner") => {
    const set = assistSockets.get(assistId);
    if (!set) return 0;
    let closed = 0;
    for (const ws of set) {
        try { if (ws.readyState <= 1) { ws.close(code, reason); closed++; } } catch {}
    }
    assistSockets.delete(assistId);
    return closed;
};

let cleanupTimer = null;


const prune = () => {
    const now = Date.now();
    for (const [id, a] of assists) {
        if (a.status === "pending" && now > a.consentExpiresAt) {
            a.status = "expired";
            a.closedAt = now;
            createAuditLog({ accountId: a.requesterId, organizationId: a.organizationId,
                action: "assist.expire", resource: "entry", resourceId: a.entryId,
                details: { assistId: id, stage: "consent" } }).catch(() => {});
        }
        if (a.status === "active") {
            const idle = now - (a.lastActivityAt || a.startedAt);
            if (idle > IDLE_TIMEOUT_MS || now - a.startedAt > MAX_SESSION_MS) {
                a.status = now - a.startedAt > MAX_SESSION_MS ? "max_duration" : "idle_timeout";
                a.closedAt = now;
                closeAssistSockets(id, 4017, `Assist session ${a.status}`);
                createAuditLog({ accountId: a.requesterId, organizationId: a.organizationId,
                    action: "assist.end", resource: "entry", resourceId: a.entryId,
                    details: { assistId: id, reason: a.status } }).catch(() => {});
            }
        }
    }
};

const ensureTimer = () => {
    if (!cleanupTimer) cleanupTimer = setInterval(() => { prune(); if (!assists.size) { clearInterval(cleanupTimer); cleanupTimer = null; } }, 30 * 1000).unref?.();
};

// E3/F2: resolve the assist target (consent owner) — entry.accountId is NOT reliable for
// organizational entries. Priority: explicit per-account entry_shares grant, else scope owner
// (folder.accountId / entry.accountId via getEntryScope). Group grants do NOT designate a person.
const resolveAssistOwner = async (entry, requesterId) => {
    const EntryShare = require("../models/EntryShare");
    const shares = await EntryShare.findAll({ where: { entryId: entry.id, subjectType: "account" }, raw: true });
    // Candidates must be unambiguous: exactly one account grant distinct from the requester.
    const candidates = [...new Set(shares.map(sh => sh.subjectId).filter(id => id !== requesterId))];
    if (candidates.length > 1) return { ambiguous: true };
    if (candidates.length === 1) return candidates[0];
    const { getEntryScope } = require("../utils/resourceValidation");
    const { accountId } = await getEntryScope(entry);
    return accountId || null;
};

const requestAssist = async ({ requesterId, entry, organizationId, reason, ipAddress, userAgent }) => {
    ensureTimer();
    const assistId = crypto.randomBytes(12).toString("base64url");
    // RA-hardening R2: one live request per requester per entry — prevents pending spam
    const live = [...assists.values()].find(a =>
        a.requesterId === requesterId && a.entryId === entry.id && (a.status === "pending" || a.status === "active"));
    if (live) return { code: 409, message: live.status === "pending" ? "Assistance request already pending" : "Assistance session already active" };
    const resolved = await resolveAssistOwner(entry, requesterId);
    if (resolved && resolved.ambiguous) return { code: 409, message: "Multiple account grants on this entry; assist target is ambiguous" };
    const ownerId = resolved;
    if (!ownerId || ownerId === requesterId) return { code: 422, message: "No assist target user resolvable for this entry" };
    const state = {
        assistId, requesterId, ownerId, entryId: entry.id,
        organizationId: organizationId || null, reason: reason || null,
        status: "pending", createdAt: Date.now(), consentExpiresAt: Date.now() + CONSENT_TTL_MS,
        ipAddress, userAgent,
    };
    assists.set(assistId, state);
    await createAuditLog({
        accountId: requesterId, organizationId: state.organizationId,
        action: "assist.request", resource: "entry", resourceId: entry.id,
        details: { assistId, reason: state.reason, ownerId: state.ownerId },
        ipAddress, userAgent,
    });
    return { assistId, consentExpiresIn: CONSENT_TTL_MS / 1000 };
};

const cancelAssist = ({ assistId, requesterId }) => {
    const a = assists.get(assistId);
    if (!a || a.requesterId !== requesterId) return { code: 404, message: "Assist request not found" };
    if (a.status !== "pending") return { code: 409, message: `Request is ${a.status}` };
    a.status = "cancelled";
    a.decidedAt = Date.now();
    return { assistId, status: "cancelled" };
};

const revokeAssist = async ({ assistId, ownerId }) => {
    const a = assists.get(assistId);
    if (!a || a.ownerId !== ownerId) return { code: 404, message: "Assist request not found" };
    if (a.status !== "active") return { code: 409, message: `Request is ${a.status}` };
    a.status = "ended";
    a.decidedAt = Date.now();
    // D-3: terminate established viewer WebSockets immediately; new tickets are
    // already rejected by the status check. Owner session stays untouched.
    closeAssistSockets(assistId);
    await createAuditLog({
        accountId: ownerId, organizationId: a.organizationId,
        action: "assist.revoke", resource: "entry", resourceId: a.entryId,
        details: { assistId, requesterId: a.requesterId },
    });
    return { assistId, status: "ended" };
};

const getPendingForOwner = (ownerId) =>
    [...assists.values()].filter(a => a.status === "pending" && a.ownerId === ownerId)
        .map(({ assistId, requesterId, entryId, reason, consentExpiresAt }) =>
            ({ assistId, requesterId, entryId, reason, consentExpiresAt: new Date(consentExpiresAt).toISOString() }));


const getActiveForOwner = (ownerId) =>
    [...assists.values()].filter(a => a.status === "active" && a.ownerId === ownerId)
        .map(({ assistId, requesterId, entryId, startedAt }) =>
            ({ assistId, requesterId, entryId, startedAt: new Date(startedAt).toISOString() }));

const decideAssist = async ({ assistId, ownerId, decision, sessionId, organizationId }) => {
    const a = assists.get(assistId);
    if (!a || a.ownerId !== ownerId) return { code: 404, message: "Assist request not found" };
    if (a.status !== "pending") return { code: 409, message: `Request is ${a.status}` };
    if (Date.now() > a.consentExpiresAt) { a.status = "expired"; return { code: 410, message: "Consent window expired" }; }
    // E3/F2: the granted session must belong to the consent owner and to the assisted entry.
    if (decision === "grant") {
        if (!sessionId) return { code: 400, message: "sessionId required for grant" };
        const SessionManager = require("./SessionManager");
        const s = SessionManager.get(sessionId);
        if (!s || s.accountId !== ownerId) return { code: 403, message: "Session does not belong to the consent owner" };
        if (s.entryId !== a.entryId) return { code: 403, message: "Session does not belong to the assisted entry" };
        a.sessionEntryId = s.entryId; a.sessionAccountId = s.accountId;
    }
    a.status = decision === "grant" ? "active" : "denied";
    if (decision === "grant") a.startedAt = Date.now();
    a.decidedAt = Date.now();
    a.lastActivityAt = a.decidedAt;
    if (sessionId) a.targetSessionId = sessionId;
    await createAuditLog({
        accountId: ownerId, organizationId: a.organizationId,
        action: decision === "grant" ? "assist.consent" : "assist.deny",
        resource: "entry", resourceId: a.entryId,
        details: { assistId, requesterId: a.requesterId, sessionId: sessionId || null },
    });
    return decision === "grant" ? { assistId, status: "active" } : { assistId, status: "denied" };
};

const checkActive = ({ assistId, requesterId, entryId }) => {
    const a = assists.get(assistId);
    if (!a || a.requesterId !== requesterId) return null;
    if (a.status !== "active") return null;
    if (entryId && a.entryId !== entryId) return null;
    a.lastActivityAt = Date.now();
    return a;
};

const getState = (assistId) => assists.get(assistId) || null;


const checkAssistJoin = (accountId, assistId) => {
    const a = assists.get(assistId);
    if (!a || a.requesterId !== accountId || a.status !== "active") return null;
    a.lastActivityAt = Date.now();
    return { targetSessionId: a.targetSessionId, entryId: a.entryId, assistId, ownerId: a.ownerId };
};

module.exports = { cancelAssist, requestAssist, getPendingForOwner, getActiveForOwner, decideAssist, revokeAssist, checkActive, getState, checkAssistJoin, registerAssistSocket, unregisterAssistSocket, closeAssistSockets, ASSIST_TICKET_TTL_MS, CONSENT_TTL_MS };
