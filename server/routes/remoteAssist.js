
const { Router } = require("express");
const { authenticate } = require("../middlewares/auth");
const Entry = require("../models/Entry");
const remoteAssist = require("../lib/remoteAssist");

const app = Router();
app.use(authenticate);

// Requester asks for assistance on an entry owned by someone else.
app.post("/request", async (req, res) => {
    const { entryId, reason } = req.body || {};
    if (!entryId) return res.status(400).json({ message: "entryId required" });
    const entry = await Entry.findByPk(entryId);
    if (!entry) return res.status(404).json({ message: "Entry not found" });
    if (entry.accountId === req.user.id) return res.status(400).json({ message: "Own entry does not need assistance" });
    const result = await remoteAssist.requestAssist({
        requesterId: req.user.id, entry, organizationId: entry.organizationId,
        reason, ipAddress: req.ip, userAgent: req.headers["user-agent"],
    });
    res.status(201).json(result);
});

// Owner: pending consent requests for my entries.
app.get("/pending", (req, res) => {
    res.json(remoteAssist.getPendingForOwner(req.user.id));
});

// Owner grants/denies. Grant binds the active assist to the owner's live session (viewer joins read-only).
app.post("/:assistId/decision", async (req, res) => {
    const { decision, sessionId } = req.body || {};
    if (!["grant", "deny"].includes(decision)) return res.status(400).json({ message: "decision must be grant|deny" });
    const result = await remoteAssist.decideAssist({ assistId: req.params.assistId, ownerId: req.user.id, decision, sessionId });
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
