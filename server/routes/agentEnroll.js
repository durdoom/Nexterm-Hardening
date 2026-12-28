const express = require("express");
const { Router } = require("express");
const rateLimit = require("express-rate-limit");
const { enrollByCode, authenticateAgent } = require("../controllers/agent");
const { logAgentEvent } = require("../controllers/agent");

const app = Router();
app.use(express.json());

// AG-1 §E: public enrollment endpoint is brute-forceable (8-char code space,
// one-time codes, 15 min TTL). Per-IP limiter, generous enough for a legitimate
// agent retrying on transient errors, tight enough to stop bulk guessing.
// express-rate-limit keyGenerator uses req.ip, which respects the app-level
// trust proxy configuration; no client-supplied headers are trusted directly.
const enrollRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: { success: false, message: "Too many enrollment attempts. Please try again later." },
    standardHeaders: true,
    legacyHeaders: false,
});

const SYSTEM_ACCOUNT_ID = 0; // anonymous agent-side actor

const agentAuth = async (req, res, next) => {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    const agent = await authenticateAgent(token);
    if (!agent) return res.status(401).json({ success: false, message: "Invalid agent token" });
    req.agent = agent;
    next();
};

app.post("/enroll", enrollRateLimiter, async (req, res) => {
    try {
        const { code, hostname, os, agentVersion } = req.body || {};
        const result = await enrollByCode(code, { hostname, os, agentVersion });
        if (result.error) {
            // No enrollment code material in audit details - only outcome + IP.
            await logAgentEvent({
                accountId: SYSTEM_ACCOUNT_ID, organizationId: null,
                action: "agent.enroll_failure", agentId: null,
                details: { reason: result.error }, ipAddress: req.ip, userAgent: req.get("user-agent"),
            }).catch(() => {});
            const status = result.error === "code_expired" ? 410 : 400;
            return res.status(status).json({ success: false, message: result.error });
        }
        await logAgentEvent({
            accountId: SYSTEM_ACCOUNT_ID, organizationId: result.agent.organizationId,
            action: "agent.enroll_success", agentId: result.agent.id,
            details: { name: result.agent.name }, ipAddress: req.ip, userAgent: req.get("user-agent"),
        }).catch(() => {});
        res.json({ success: true, agentId: result.agent.id, name: result.agent.name, token: result.token });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post("/heartbeat", agentAuth, async (req, res) => {
    res.json({ success: true, agentId: req.agent.id, status: req.agent.status });
});

module.exports = app;
