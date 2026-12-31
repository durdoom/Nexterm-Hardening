const { Router } = require("express");
const Agent = require("../models/Agent");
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

// AG-1 hardening (FINDING-3): tenant context comes ONLY from query/path.
// req.body.organizationId is deliberately not consulted: the organization is
// request context, not business payload. Body-supplied ids must never select
// the tenant that authorization is checked against.
const orgFromRequest = (req) => req.query.organizationId || req.params.organizationId;

// Strict positive-integer validation: "1abc" and "1.5" are rejected.
const parseOrgId = (value) => {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const str = String(value);
    if (!/^\d+$/.test(str)) return null;
    const id = parseInt(str, 10);
    return Number.isInteger(id) && id > 0 ? id : null;
};

const publicAgent = (a) => ({
    id: a.id, name: a.name, status: a.status, hostname: a.hostname, os: a.os,
    agentVersion: a.agentVersion, lastSeenAt: a.lastSeenAt, enrolledAt: a.enrolledAt,
    createdAt: a.createdAt, organizationId: a.organizationId,
    ...(a.health ? { health: a.health, lastSeenAgeSeconds: a.lastSeenAgeSeconds } : {}),
    // boundEntryId intentionally NOT exposed: entry binding is not implemented (AG-1 §D).
});

// AG-1 hardening (FINDING-3): reject malformed organizationId with 400
// BEFORE permission resolution, so invalid ids are validation errors, not
// authorization failures.
const rejectInvalidOrgId = (req, res, next) => {
    // Tenant context must come from query/path only: body.organizationId is
    // rejected outright, including the case where no query/path context is
    // provided at all.
    if (req.body && req.body.organizationId !== undefined) {
        return res.status(400).json({ success: false, message: "organizationId is not accepted in the request body; use the query parameter" });
    }
    const raw = orgFromRequest(req);
    if (raw !== undefined && raw !== null && raw !== "" && !parseOrgId(raw)) {
        return res.status(400).json({ success: false, message: "organizationId must be a positive integer" });
    }
    next();
};

const getOrgIdOr400 = (req, res) => {
    const raw = orgFromRequest(req);
    if (raw === undefined || raw === null || raw === "") {
        res.status(400).json({ success: false, message: "organizationId is required" });
        return null;
    }
    const orgId = parseOrgId(raw);
    if (!orgId) {
        res.status(400).json({ success: false, message: "organizationId must be a positive integer" });
        return null;
    }
    return orgId;
};

// Guard against tenant selection via body: body.organizationId must not be
// present at all when it could be confused with the tenant context.
const rejectBodyOrgId = (req, res) => {
    if (req.body && req.body.organizationId !== undefined) {
        res.status(400).json({ success: false, message: "organizationId is not accepted in the request body; use the query parameter" });
        return false;
    }
    return true;
};

app.get("/", authenticate, rejectInvalidOrgId, requireOrgPermission(Permission.ORG_MANAGE, orgFromRequest), route({
    summary: "List agents",
    description: "Lists agents of the caller's organization (tenant-scoped).",
    returns: objectList,
}), async (req, res) => {
    const orgId = getOrgIdOr400(req, res);
    if (!orgId) return;
    if (!rejectBodyOrgId(req, res)) return;
    try {
        const agents = await listAgents(orgId);
        const { evaluateAgent } = require("../utils/agentTelemetry");
        const enriched = await Promise.all(agents.map((a) => evaluateAgent(a.get ? a.get({ plain: true }) : a, "list")));
        res.json(enriched.map(publicAgent));
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.put("/", authenticate, rejectInvalidOrgId, requireOrgPermission(Permission.ORG_MANAGE, orgFromRequest), route({
    summary: "Create agent enrollment",
    description: "Creates an agent enrollment entry in the caller's organization and returns a one-time enrollment code (TTL 15 minutes). The organization context is taken from the authenticated request query, never trusted from the enrollment payload.",
}), async (req, res) => {
    if (!rejectBodyOrgId(req, res)) return;
    const orgId = getOrgIdOr400(req, res);
    if (!orgId) return;
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (!name || name.length > 255) {
        return res.status(400).json({ success: false, message: "name is required (max 255 chars)" });
    }
    if (req.body?.boundEntryId !== undefined) {
        return res.status(400).json({ success: false, message: "boundEntryId is not supported: entry binding is not implemented" });
    }
    try {
        // AG-1 hardening (FINDING-1): enrollment creation and its critical
        // audit event share one DB transaction - they commit together or roll
        // back together. Policy-disabled audit (skipped_by_policy) is an
        // explicit owner decision and commits fine.
        const result = await Agent.sequelize.transaction(async (t) => {
            const created = await createAgentEnrollment({
                name,
                organizationId: orgId,
                createdByAccountId: req.user.id,
                transaction: t,
            });
            await logAgentEvent({
                accountId: req.user.id, organizationId: orgId,
                action: "agent.enrollment_create", agentId: created.agent.id,
                details: { name: created.agent.name }, ipAddress: req.ip, userAgent: req.get("user-agent"),
                transaction: t, strict: true,
            });
            return created;
        });
        res.json({ id: result.agent.id, name: result.agent.name, enrollCode: result.code, codeExpiresAt: result.agent.codeExpiresAt, status: result.agent.status, organizationId: result.agent.organizationId });
    } catch (err) {
        if (err.message === "organization_required") {
            return res.status(400).json({ success: false, message: "organizationId is required" });
        }
        return res.status(500).json({ success: false, message: err.message });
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

// AG-1 hardening (FINDING-1): mutate wraps the operation and its audit event
// so a technical audit failure is surfaced (500) instead of a silently
// unaudited critical change. Policy-disabled audit (skipped_by_policy) is an
// explicit owner decision and does not fail the operation.
// AG-1 hardening (FINDING-1): the mutation and its critical audit event share
// one DB transaction - they commit together or roll back together. A technical
// audit failure fails the request (500) instead of leaving an unaudited
// critical change. Policy-disabled audit (skipped_by_policy) is an explicit
// owner decision and commits fine.
const mutate = (action, fn) => async (req, res) => {
    try {
        const agent = await agentScoped(req, res);
        if (!agent) return;
        const sequelize = Agent.sequelize;
        const result = await sequelize.transaction(async (t) => {
            const op = await fn(agent, t);
            await logAgentEvent({
                accountId: req.user.id, organizationId: agent.organizationId,
                action, agentId: agent.id, details: { name: agent.name },
                ipAddress: req.ip, userAgent: req.get("user-agent"),
                transaction: t, strict: true,
            });
            return op;
        });
        res.json(result);
    } catch (err) {
        const status = err.status || 500;
        res.status(status).json({ success: false, message: err.message });
    }
};

app.post("/:id/regenerate", authenticate, rejectInvalidOrgId, requireOrgPermission(Permission.ORG_MANAGE, orgFromRequest), route({
    summary: "Regenerate enrollment code",
    description: "Invalidates the previous enrollment code/token and issues a new enrollment code.",
}), mutate("agent.enrollment_regenerate", async (agent, t) => {
    const { agent: updated, code, conflict } = await regenerateEnrollCode(agent, t);
    if (conflict) {
        // Concurrent enroll won: a fresh valid token already exists on the agent.
        // Do not return a code (there is none); report the conflict explicitly.
        const err = new Error("agent_reenrolled_concurrently");
        err.status = 409;
        throw err;
    }
    return { id: updated.id, enrollCode: code, codeExpiresAt: updated.codeExpiresAt, status: updated.status };
}));

app.post("/:id/revoke", authenticate, rejectInvalidOrgId, requireOrgPermission(Permission.ORG_MANAGE, orgFromRequest), route({
    summary: "Revoke agent token",
    description: "Revokes the agent token. The agent can no longer authenticate until re-enrollment.",
}), mutate("agent.revoke", async (agent, t) => {
    await revokeAgent(agent, t);
    return { success: true };
}));

app.delete("/:id", authenticate, rejectInvalidOrgId, requireOrgPermission(Permission.ORG_MANAGE, orgFromRequest), route({
    summary: "Delete agent",
    description: "Permanently removes the agent registration.",
}), mutate("agent.delete", async (agent, t) => {
    await deleteAgent(agent, t);
    return { success: true };
}));

app.get("/:id/telemetry", authenticate, requireOrgPermission(Permission.ORG_MANAGE, orgFromRequest), route({
    summary: "Agent telemetry state history",
}), async (req, res) => {
    try {
        const orgId = getOrgIdOr400(req, res);
        if (!orgId) return;
        const agent = await getAgentForOrganization(parseInt(req.params.id, 10), orgId);
        if (!agent) return res.status(404).json({ success: false, message: "Agent not found" });
        const AgentStateHistory = require("../models/AgentStateHistory");
        const { evaluateAgent } = require("../utils/agentTelemetry");
        const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
        const rows = await AgentStateHistory.findAll({
            where: { agentId: agent.id }, order: [["createdAt", "DESC"], ["id", "DESC"]], limit,
        });
        const current = await evaluateAgent(agent.get ? agent.get({ plain: true }) : agent, "telemetry");
        res.json({ current: { health: current.health, lastSeenAgeSeconds: current.lastSeenAgeSeconds }, history: rows });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = app;
