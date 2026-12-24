
const express = require("express");
const router = express.Router();
const { authenticate } = require("../middlewares/auth");
const { issueTicket } = require("../utils/oneTimeTicket");

// Issue a one-time ticket for a WebSocket connection.
// POST /api/tickets { path: "/api/ws/term", sessionId?, entryId?, joinSessionId? }
router.post("/", authenticate, async (req, res) => {
    const { path, entryId, sessionId, joinSessionId } = req.body || {};

    if (typeof path !== "string" || !path.startsWith("/api/ws/"))
        return res.status(400).json({ message: "Invalid 'path'" });

    try {
        const ticket = issueTicket({
            accountId: req.user.id,
            sessionDbId: req.session.id,
            path,
            entryId,
            sessionId,
            joinSessionId,
        });
        res.json({ ticket, expiresIn: 30 });
    } catch (err) {
        res.status(429).json({ message: err.message });
    }
});

module.exports = router;
