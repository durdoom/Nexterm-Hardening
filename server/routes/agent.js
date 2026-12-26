const { Router } = require("express");
const { route } = require("../utils/route");
const { objectList } = require("../validations/common");
const { createAgentEnrollment, listAgents, deleteAgent, revokeAgent, regenerateEnrollCode } = require("../controllers/agent");

const app = Router();

app.get("/", route({
    summary: "List agents",
    description: "Retrieves all registered agents with enrollment and heartbeat status.",
    returns: objectList,
}), async (req, res) => {
    try {
        const agents = await listAgents();
        res.json(agents.map(a => ({
            id: a.id, name: a.name, status: a.status, hostname: a.hostname, os: a.os,
            agentVersion: a.agentVersion, boundEntryId: a.boundEntryId,
            lastSeenAt: a.lastSeenAt, enrolledAt: a.enrolledAt, createdAt: a.createdAt,
        })));
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.put("/", route({
    summary: "Create agent enrollment",
    description: "Creates an agent enrollment entry and returns a one-time enrollment code (TTL 15 minutes). The code is stored hashed and cannot be retrieved again.",
}), async (req, res) => {
    try {
        const { agent, code } = await createAgentEnrollment(req.body.name, req.body.boundEntryId || null);
        res.json({ id: agent.id, name: agent.name, enrollCode: code, codeExpiresAt: agent.codeExpiresAt, status: agent.status });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post("/:id/regenerate", route({
    summary: "Regenerate enrollment code",
    description: "Invalidates the previous enrollment/token and issues a new enrollment code.",
}), async (req, res) => {
    try {
        const result = await regenerateEnrollCode(req.params.id);
        if (!result) return res.status(404).json({ success: false, message: "Agent not found" });
        res.json({ id: result.agent.id, enrollCode: result.code, codeExpiresAt: result.agent.codeExpiresAt, status: result.agent.status });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post("/:id/revoke", route({
    summary: "Revoke agent token",
    description: "Revokes the agent token. The agent can no longer authenticate until re-enrollment.",
}), async (req, res) => {
    try {
        const agent = await revokeAgent(req.params.id);
        if (!agent) return res.status(404).json({ success: false, message: "Agent not found" });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.delete("/:id", route({
    summary: "Delete agent",
    description: "Permanently removes the agent registration.",
}), async (req, res) => {
    try {
        const agent = await deleteAgent(req.params.id);
        if (!agent) return res.status(404).json({ success: false, message: "Agent not found" });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = app;
