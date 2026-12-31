
const { Router } = require("express");
const { authenticate } = require("../middlewares/auth");
const Entry = require("../models/Entry");
const remoteAssist = require("../lib/remoteAssist");
const { ASSIST_TICKET_TTL_MS } = remoteAssist;
const { validateEntryAccess } = require("../controllers/entry");
const { issueTicket } = require("../utils/oneTimeTicket");
const logger = require("../utils/logger");


const app = Router();
app.use(authenticate);

// Requester asks for assistance on an entry owned by someone else.
// E3/F1: server-side visibility check via the existing validateEntryAccess (includes E1 grant-gate).
app.post("/request", async (req, res) => {
    const { entryId, reason } = req.body || {};
    if (!entryId) return res.status(400).json({ message: "entryId required" });
    const entry = await Entry.findByPk(entryId);
    if (!entry) return res.status(404).json({ message: "Entry not found" });
    const access = await validateEntryAccess(req.user.id, entry);
    if (!access.valid) return res.status(403).json({ message: "You don't have access to this entry" });
    if (entry.accountId === req.user.id) return res.status(400).json({ message: "Own entry does not need assistance" });
    const result = await remoteAssist.requestAssist({
        requesterId: req.user.id, entry, organizationId: entry.organizationId,
        reason, ipAddress: req.ip, userAgent: req.headers["user-agent"],
    });
    if (result.code) return res.status(result.code).json({ message: result.message });
    res.status(201).json(result);
});

// E3/F3: scoped one-time WebSocket ticket for an ACTIVE assist (no long-lived sessionToken in URL).
// NOTE: the ticket travels as a query param. Nexterm itself never logs req URLs (no access log),
// but a fronting reverse proxy MUST scrub query strings ($args) for /api/ws/* to avoid ticket leakage.
app.post("/:assistId/ws-ticket", async (req, res) => {
    const a = remoteAssist.getState(req.params.assistId);
    if (!a || a.requesterId !== req.user.id) return res.status(404).json({ message: "Not found" });
    if (a.status !== "active") return res.status(409).json({ message: `Assist is ${a.status}` });
    // The session's liveness is re-checked at WS join; here we verify the binding recorded at grant time.
    const targetSessionId = a.targetSessionId;
    if (!targetSessionId || a.sessionEntryId !== a.entryId || a.sessionAccountId !== a.ownerId)
        return res.status(409).json({ message: "Assist target session not bound" });
    try {
        const ticket = issueTicket({
            accountId: req.user.id,
            sessionDbId: req.session.id,
            path: "/api/ws/term",
            entryId: a.entryId,
            sessionId: targetSessionId,
            data: { assistId: a.assistId, role: "assist-viewer" },
            ttlMs: ASSIST_TICKET_TTL_MS,
        });
        res.json({ ticket, expiresIn: ASSIST_TICKET_TTL_MS / 1000, path: "/api/ws/term" });
    } catch (err) {
        res.status(429).json({ message: err.message });
    }
});

// Requester cancels their own PENDING request (keeps /active revoke owner-only).
app.delete("/:assistId", async (req, res) => {
    const result = remoteAssist.cancelAssist({ assistId: req.params.assistId, requesterId: req.user.id });
    if (result.code) return res.status(result.code).json({ message: result.message });
    res.json(result);
});

// Owner revokes an ACTIVE assist — invalidates tickets and join rights immediately.
app.post("/:assistId/revoke", async (req, res) => {
    let result;
    try {
        result = await remoteAssist.revokeAssist({ assistId: req.params.assistId, ownerId: req.user.id });
    } catch (err) {
        logger.error("assist revoke failed", { stack: err.stack });
        return res.status(500).json({ message: "Internal error" });
    }
    if (result.code) return res.status(result.code).json({ message: result.message });
    res.json(result);
});

// Owner: pending consent requests for my entries.
app.get("/pending", (req, res) => {
    res.json(remoteAssist.getPendingForOwner(req.user.id));
});


// Owner: active assistance sessions granted by me (for the Revoke UI).
app.get("/active", (req, res) => {
    res.json(remoteAssist.getActiveForOwner(req.user.id));
});

// Owner grants/denies. Grant binds the active assist to the owner's live session (viewer joins read-only).
app.post("/:assistId/decision", async (req, res) => {
    const { decision, sessionId } = req.body || {};
    if (!["grant", "deny"].includes(decision)) return res.status(400).json({ message: "decision must be grant|deny" });
    let result;
    try {
        result = await remoteAssist.decideAssist({ assistId: req.params.assistId, ownerId: req.user.id, decision, sessionId });
    } catch (err) {
        logger.error("assist decision failed", { stack: err.stack });
        return res.status(500).json({ message: "Internal error" });
    }
    if (result.code) return res.status(result.code).json({ message: result.message });
    res.json(result);
});

// Requester polls state.
app.get("/:assistId", (req, res) => {
    const a = remoteAssist.getState(req.params.assistId);
    if (!a || a.requesterId !== req.user.id) return res.status(404).json({ message: "Not found" });
    res.json({ assistId: a.assistId, status: a.status, entryId: a.entryId, targetSessionId: a.targetSessionId || null });
});

module.exports = app;
