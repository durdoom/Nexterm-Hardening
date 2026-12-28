const crypto = require("crypto");
const Agent = require("../models/Agent");
const { generateEnrollCode } = require("../models/Agent");
const { createAuditLog, AUDIT_ACTIONS } = require("./audit");

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

const AGENT_ENROLL_CODE_TTL_MS = parseInt(process.env.AGENT_ENROLL_CODE_TTL_M || '15', 10) * 60 * 1000;

const logAgentEvent = async ({ accountId, organizationId, action, agentId, details = {}, ipAddress = null, userAgent = null }) => {
    try {
        await createAuditLog({
            accountId, organizationId, action,
            resource: "agent", resourceId: agentId ? parseInt(agentId, 10) : null,
            details, ipAddress, userAgent,
        });
    } catch (e) {
        // audit failure must not silently pass critical state changes (AG-1 §F)
        throw e;
    }
};

module.exports.logAgentEvent = logAgentEvent;

const createAgentEnrollment = async ({ name, organizationId, createdByAccountId = null }) => {
    if (!organizationId || !Number.isInteger(parseInt(organizationId, 10))) {
        throw new Error("organization_required");
    }
    const code = generateEnrollCode();
    const now = new Date();
    const agent = await Agent.create({
        name,
        organizationId: parseInt(organizationId, 10),
        createdByAccountId,
        enrollCodeHash: hashToken(code),
        status: "pending",
        codeExpiresAt: new Date(now.getTime() + AGENT_ENROLL_CODE_TTL_MS),
    });
    return { agent, code };
};

module.exports.createAgentEnrollment = createAgentEnrollment;

// Tenant-scoped list: only agents of the given organization.
module.exports.listAgents = async (organizationId) => {
    return Agent.findAll({
        where: { organizationId: parseInt(organizationId, 10) },
        order: [["createdAt", "ASC"]],
    });
};

// Tenant-scoped lookup: agent must belong to the organization.
module.exports.getAgentForOrganization = async (id, organizationId) => {
    return Agent.findOne({
        where: { id: parseInt(id, 10), organizationId: parseInt(organizationId, 10) },
    });
};

module.exports.deleteAgent = async (agent) => {
    await Agent.destroy({ where: { id: agent.id } });
    return agent;
};

module.exports.revokeAgent = async (agent) => {
    await Agent.update({ status: "revoked", tokenHash: null }, { where: { id: agent.id } });
    return true;
};

// Agent-side enrollment: exchange a valid enrollment code for a persistent agent token.
// No organization argument: the tenant is resolved server-side from the code record.
module.exports.enrollByCode = async (code, meta = {}) => {
    if (typeof code !== "string" || !code.trim()) return { error: "invalid_code" };
    const agent = await Agent.findOne({ where: { enrollCodeHash: hashToken(code.trim()) } });
    if (!agent) return { error: "invalid_code" };
    if (agent.codeExpiresAt && new Date(agent.codeExpiresAt) < new Date()) return { error: "code_expired" };
    if (agent.status !== "pending") return { error: "already_enrolled" };
    const token = crypto.randomBytes(32).toString("hex");
    await Agent.update({
        tokenHash: hashToken(token),
        status: "enrolled",
        enrolledAt: new Date(),
        lastSeenAt: new Date(),
        hostname: String(meta.hostname || "").slice(0, 255) || null,
        os: String(meta.os || "").slice(0, 64) || null,
        agentVersion: String(meta.agentVersion || "").slice(0, 32) || null,
    }, { where: { id: agent.id } });
    return { agent: await Agent.findByPk(agent.id), token };
};

// Authenticate an agent by bearer token; returns the agent row or null.
// Orphaned (pre-migration) agents are not authenticatable.
module.exports.authenticateAgent = async (token) => {
    if (typeof token !== "string" || !token) return null;
    const agent = await Agent.findOne({ where: { tokenHash: hashToken(token) } });
    if (!agent || agent.status !== "enrolled") return null;
    await Agent.update({ lastSeenAt: new Date() }, { where: { id: agent.id } });
    return agent;
};

module.exports.regenerateEnrollCode = async (agent) => {
    const code = generateEnrollCode();
    await Agent.update({
        enrollCodeHash: hashToken(code),
        status: "pending",
        tokenHash: null,
        codeExpiresAt: new Date(Date.now() + AGENT_ENROLL_CODE_TTL_MS),
    }, { where: { id: agent.id } });
    return { agent: await Agent.findByPk(agent.id), code };
};
