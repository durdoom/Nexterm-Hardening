const { Router } = require("express");
const { route } = require("../utils/route");
const { objectList } = require("../validations/common");
const { Permission } = require("../permissions/registry");
const { requirePermission, requireOrgPermission } = require("../middlewares/permission");
const { authenticate } = require("../middlewares/auth");
const {
    createAgentEnrollment, listAgents, getAgentForOrganization, deleteAgent,
    revokeAgent, regenerateEnrollCode, logAgentEvent,
} = require("../controllers/agent");

const app = Router();

const orgFromRequest = (req) => req.query.organizationId || (req.body && req.body.organizationId) || req.params.organizationId;

const parseOrgId = (value) => {
    const id = parseInt(value, 10);
    if (!Number.isInteger(id) || id <= 0) return null;
    return id;
};

const publicAgent = (a) => ({
    id: a.id, name: a.name, status: a.status, hostname: a.hostname, os: a.os,
    agentVersion: a.agentVersion, lastSeenAt: a.lastSeenAt, enrolledAt: a.enrolledAt,
    createdAt: a.createdAt, organizationId: a.organizationId,
    // boundEntryId intentionally NOT exposed: entry binding is not implemented (AG-1 §D).
});

const getOrgIdOr400 = (req, res) => {
    const orgId = parseOrgId(orgFromRequest(req));
    if (!orgId) {
        res.status(400).json({ success: false, message: "organizationId is required" });
        return null;
    }
    return orgId;
};

app.get("/", authenticate, requireOrgPermission(Permission.ORG_MANAGE, orgFromRequest), route({
    summary: "List agents",
    description: "Lists agents of the caller's organization (tenant-scoped).",
    returns: objectList,
}), async (req, res) => {
    try {
        const orgId = getOrgIdOr400(req, res);
        if (!orgId) return;
        const agents = await listAgents(orgId);
        res.json(agents.map(publicAgent));
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.put("/", authenticate, requireOrgPermission(Permission.ORG_MANAGE, orgFromRequest), route({
    summary: "Create agent enrollment",
    description: "Creates an agent enrollment entry in the caller's organization and returns a one-time enrollment code (TTL 15 minutes). The organization context is taken from the authenticated request, never trusted from the enrollment payload.",
}), async (req, res) => {
    try {
        const orgId = getOrgIdOr400(req, res);
        if (!orgId) return;
        const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
        if (!name || name.length > 255) {
            return res.status(400).json({ success: false, message: "name is required (max 255 chars)" });
        }
        if (req.body?.boundEntryId !== undefined) {
            return res.status(400).json({ success: false, message: "boundEntryId is not supported: entry binding is not implemented" });
        }
        const { agent, code } = await createAgentEnrollment({
            name,
            organizationId: orgId,
            createdByAccountId: req.user.id,
        });
        await logAgentEvent({
            accountId: req.user.id, organizationId: orgId,
            action: "agent.enrollment_create", agentId: agent.id,
            details: { name: agent.name }, ipAddress: req.ip, userAgent: req.get("user-agent"),
        });
        res.json({ id: agent.id, name: agent.name, enrollCode: code, codeExpiresAt: agent.codeExpiresAt, status: agent.status, organizationId: agent.organizationId });
    } catch (err) {
        if (err.message === "organization_required") {
            return res.status(400).json({ success: false, message: "organizationId is required" });
        }
        res.status(500).json({ success: false, message: err.message });
    }
});

const agentScoped = async (req, res) => {
    const orgId = getOrgIdOr400(req, res);
    if (!orgId) return null;
    const agent = await getAgentForOrganization(req.params.id, orgId);
    if (!agent) {
        // Consistent 404: foreign-tenant agents are indistinguishable from missing ones.
        res.status(404).json({ success: false, message: "Agent not found" });
        return null;
    }
    return agent;
};

const mutate = (action, fn) => async (req, res) => {
    try {
        const agent = await agentScoped(req, res);
        if (!agent) return;
        const result = await fn(agent);
        await logAgentEvent({
            accountId: req.user.id, organizationId: agent.organizationId,
            action, agentId: agent.id, details: { name: agent.name },
            ipAddress: req.ip, userAgent: req.get("user-agent"),
        });
        res.json(result);
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};

app.post("/:id/regenerate", authenticate, requireOrgPermission(Permission.ORG_MANAGE, orgFromRequest), route({
    summary: "Regenerate enrollment code",
    description: "Invalidates the previous enrollment code/token and issues a new enrollment code.",
}), mutate("agent.enrollment_regenerate", async (agent) => {
    const { agent: updated, code } = await regenerateEnrollCode(agent);
    return { id: updated.id, enrollCode: code, codeExpiresAt: updated.codeExpiresAt, status: updated.status };
}));

app.post("/:id/revoke", authenticate, requireOrgPermission(Permission.ORG_MANAGE, orgFromRequest), route({
    summary: "Revoke agent token",
    description: "Revokes the agent token. The agent can no longer authenticate until re-enrollment.",
}), mutate("agent.revoke", async (agent) => {
    await revokeAgent(agent);
    return { success: true };
}));

app.delete("/:id", authenticate, requireOrgPermission(Permission.ORG_MANAGE, orgFromRequest), route({
    summary: "Delete agent",
    description: "Permanently removes the agent registration.",
}), mutate("agent.delete", async (agent) => {
    await deleteAgent(agent);
    return { success: true };
}));

module.exports = app;
