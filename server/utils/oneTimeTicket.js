
// One-time short-lived tickets for WebSocket authentication (H2 hardening).
// Client obtains a ticket via authenticated HTTP POST, then opens WS with ?ticket=...
// Tickets are single-use, expire in TICKET_TTL_MS, and are bound to
// accountId + path (+ entryId/sessionId when provided) to prevent ticket swapping.

const crypto = require("crypto");

const TICKET_TTL_MS = 30 * 1000;
const MAX_TICKETS_PER_ACCOUNT = 50;
const MAX_TOTAL_TICKETS = 1000;

const tickets = new Map();

const prune = () => {
    const now = Date.now();
    for (const [key, t] of tickets) {
        if (t.expiresAt <= now || t.used) tickets.delete(key);
    }
};

const issueTicket = ({ accountId, sessionDbId, path, entryId, sessionId, joinSessionId, shareId, data, ttlMs }) => {
    prune();
    const lifeMs = Number.isFinite(ttlMs) && ttlMs > 0 && ttlMs <= 10 * 60 * 1000 ? ttlMs : TICKET_TTL_MS;
    if (tickets.size >= MAX_TOTAL_TICKETS) throw new Error("Ticket rate limit exceeded");

    let accountCount = 0;
    for (const t of tickets.values()) if (t.accountId === accountId) accountCount++;
    if (accountCount >= MAX_TICKETS_PER_ACCOUNT) throw new Error("Ticket rate limit exceeded");

    const ticket = crypto.randomBytes(32).toString("base64url");
    tickets.set(ticket, {
        accountId, sessionDbId: sessionDbId || null, path, entryId: entryId || null, sessionId: sessionId || null,
        joinSessionId: joinSessionId || null, shareId: shareId || null, data: data || null,
        expiresAt: Date.now() + lifeMs, used: false,
    });
    return ticket;
};


// Inspects a ticket without redeeming it (for close-code diagnostics).
const diagnoseTicket = (ticket, { path }) => {
    const t = tickets.get(ticket);
    if (!t) return { reason: "invalid" };
    if (t.used) return { reason: "used" };
    if (t.expiresAt <= Date.now()) return { reason: "expired" };
    if (t.path !== path) return { reason: "path" };
    return { reason: "ok" };
};

// Redeems a ticket. Returns bound claims or null.
const redeemTicket = (ticket, { path }) => {
    const t = tickets.get(ticket);
    if (!t || t.used || t.expiresAt <= Date.now()) return null;
    if (t.path !== path) return null;
    t.used = true;
    setTimeout(() => tickets.delete(ticket), Math.max(t.expiresAt - Date.now(), 0) + 1000).unref?.();
    return {
        accountId: t.accountId, sessionDbId: t.sessionDbId, entryId: t.entryId, sessionId: t.sessionId,
        joinSessionId: t.joinSessionId, shareId: t.shareId, data: t.data,
    };
};

module.exports = { issueTicket, redeemTicket, diagnoseTicket, TICKET_TTL_MS };
