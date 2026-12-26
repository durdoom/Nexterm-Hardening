
// Remote Assistance MVP (lab PoC) — consent-gated assisted viewing.
// Directive 25.12: TTL ticket 120s / consent 120s / session max 2h / idle 15m; event audit only, NO video recording.
const crypto = require("crypto");
const logger = require("../utils/logger");
const { createAuditLog } = require("../controllers/audit");

const CONSENT_TTL_MS = 120 * 1000;
const ASSIST_TICKET_TTL_MS = 120 * 1000;
const MAX_SESSION_MS = 2 * 60 * 60 * 1000;
const IDLE_TIMEOUT_MS = 15 * 60 * 1000;

const assists = new Map(); // assistId -> state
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

const requestAssist = async ({ requesterId, entry, organizationId, reason, ipAddress, userAgent }) => {
    ensureTimer();
    const assistId = crypto.randomBytes(12).toString("base64url");
    const state = {
        assistId, requesterId, ownerId: entry.accountId, entryId: entry.id,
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

const getPendingForOwner = (ownerId) =>
    [...assists.values()].filter(a => a.status === "pending" && a.ownerId === ownerId)
        .map(({ assistId, requesterId, entryId, reason, consentExpiresAt }) =>
            ({ assistId, requesterId, entryId, reason, consentExpiresAt: new Date(consentExpiresAt).toISOString() }));

const decideAssist = async ({ assistId, ownerId, decision, sessionId, organizationId }) => {
    const a = assists.get(assistId);
    if (!a || a.ownerId !== ownerId) return { code: 404, message: "Assist request not found" };
    if (a.status !== "pending") return { code: 409, message: `Request is ${a.status}` };
    if (Date.now() > a.consentExpiresAt) { a.status = "expired"; return { code: 410, message: "Consent window expired" }; }
    a.status = decision === "grant" ? "active" : "denied";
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
    return { targetSessionId: a.targetSessionId, entryId: a.entryId, assistId };
};

module.exports = { requestAssist, getPendingForOwner, decideAssist, checkActive, getState, checkAssistJoin, ASSIST_TICKET_TTL_MS, CONSENT_TTL_MS };
