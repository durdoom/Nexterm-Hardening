const express = require("express");
const { Router } = require("express");
const { enrollByCode, authenticateAgent } = require("../controllers/agent");

const app = Router();
app.use(express.json());

const agentAuth = async (req, res, next) => {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    const agent = await authenticateAgent(token);
    if (!agent) return res.status(401).json({ success: false, message: "Invalid agent token" });
    req.agent = agent;
    next();
};

app.post("/enroll", async (req, res) => {
    try {
        const { code, hostname, os, agentVersion } = req.body || {};
        const result = await enrollByCode(code, { hostname, os, agentVersion });
        if (result.error) return res.status(result.error === "code_expired" ? 410 : 400).json({ success: false, message: result.error });
        res.json({ success: true, agentId: result.agent.id, name: result.agent.name, token: result.token });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post("/heartbeat", agentAuth, async (req, res) => {
    res.json({ success: true, agentId: req.agent.id, status: req.agent.status });
});

module.exports = app;
