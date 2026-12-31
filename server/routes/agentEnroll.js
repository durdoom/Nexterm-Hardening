const express = require("express");
const { Router } = require("express");
const rateLimit = require("express-rate-limit");
const { enrollByCode, authenticateAgent } = require("../controllers/agent");
const Agent = require("../models/Agent");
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
        const result = await require("../models/Agent").sequelize.transaction(async (t) => {
            const enrolled = await enrollByCode(code, { hostname, os, agentVersion }, t);
            if (enrolled.error) return enrolled;
            // AG-1 hardening (FINDING-1): enroll_success is a critical event;
            // operation and audit commit/roll back together. Technical audit
            // failure fails the response so the agent retries; policy-disabled
            // audit (skipped_by_policy) is intentional and commits fine.
            const audit = await logAgentEvent({
                accountId: SYSTEM_ACCOUNT_ID, organizationId: enrolled.agent.organizationId,
                action: "agent.enroll_success", agentId: enrolled.agent.id,
                details: { name: enrolled.agent.name }, ipAddress: req.ip, userAgent: req.get("user-agent"),
                transaction: t, strict: true,
            });
            enrolled.audit = audit;
            return enrolled;
        });
        if (result.error) {
            // No enrollment code material in audit details - only outcome + IP.
            // AG-1 hardening (FINDING-1): failures of this best-effort audit
            // event are logged, not silently dropped (no .catch(() => {})).
            try {
                await logAgentEvent({
                    accountId: SYSTEM_ACCOUNT_ID, organizationId: null,
                    action: "agent.enroll_failure", agentId: null,
                    details: { reason: result.error }, ipAddress: req.ip, userAgent: req.get("user-agent"),
                });
            } catch (auditErr) {
                console.error("audit failure (enroll_failure):", auditErr.message);
            }
            const status = result.error === "code_expired" ? 410 : 400;
            return res.status(status).json({ success: false, message: result.error });
        }
        // AG-1 hardening (FINDING-1): enroll_success is a critical event;
        // a technical audit failure must fail the response so the agent
        // retries instead of running unaudited. Policy-disabled audit is
        // intentional (skipped_by_policy) and does not fail the response.
        res.json({ success: true, agentId: result.agent.id, name: result.agent.name, token: result.token });
    } catch (err) {
        if (err.auditFailure) {
            return res.status(500).json({ success: false, message: "enrollment succeeded but audit recording failed; retry enrollment" });
        }
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post("/heartbeat", agentAuth, async (req, res) => {
    const { evaluateAgent } = require("../utils/agentTelemetry");
    const { hostname, os, agentVersion } = req.body || {};
    const patch = { lastSeenAt: new Date() };
    if (typeof hostname === "string" && hostname.trim()) patch.hostname = hostname.trim().slice(0, 255);
    if (typeof os === "string" && os.trim()) patch.os = os.trim().slice(0, 64);
    if (typeof agentVersion === "string" && agentVersion.trim()) patch.agentVersion = agentVersion.trim().slice(0, 32);
    await Agent.update(patch, { where: { id: req.agent.id } });
    const fresh = await Agent.findByPk(req.agent.id, { raw: true });
    const telemetry = await evaluateAgent(fresh, "heartbeat");
    res.json({ success: true, agentId: req.agent.id, status: req.agent.status, health: telemetry.health });
});

module.exports = app;
