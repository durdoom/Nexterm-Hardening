const crypto = require("crypto");
const Agent = require("../models/Agent");
const { generateEnrollCode } = require("../models/Agent");

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

const AGENT_ENROLL_CODE_TTL_MS = parseInt(process.env.AGENT_ENROLL_CODE_TTL_M || '15', 10) * 60 * 1000;

const createAgentEnrollment = async (name, boundEntryId = null) => {
    const code = generateEnrollCode();
    const now = new Date();
    const agent = await Agent.create({
        name,
        enrollCodeHash: hashToken(code),
        boundEntryId,
        status: "pending",
        codeExpiresAt: new Date(now.getTime() + AGENT_ENROLL_CODE_TTL_MS),
    });
    return { agent, code };
};

module.exports.createAgentEnrollment = createAgentEnrollment;

module.exports.listAgents = async () => {
    return Agent.findAll({ order: [["createdAt", "ASC"]] });
};

module.exports.getAgent = async (id) => {
    return Agent.findByPk(id);
};

module.exports.deleteAgent = async (id) => {
    const agent = await Agent.findByPk(id);
    if (!agent) return null;
    await Agent.destroy({ where: { id } });
    return agent;
};

module.exports.revokeAgent = async (id) => {
    const agent = await Agent.findByPk(id);
    if (!agent) return null;
    await Agent.update({ status: "revoked", tokenHash: null }, { where: { id } });
    return { ...agent.toJSON(), status: "revoked", tokenHash: null };
};

// Agent-side enrollment: exchange a valid enrollment code for a persistent agent token.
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
module.exports.authenticateAgent = async (token) => {
    if (typeof token !== "string" || !token) return null;
    const agent = await Agent.findOne({ where: { tokenHash: hashToken(token) } });
    if (!agent || agent.status !== "enrolled") return null;
    await Agent.update({ lastSeenAt: new Date() }, { where: { id: agent.id } });
    return agent;
};

module.exports.regenerateEnrollCode = async (id) => {
    const agent = await Agent.findByPk(id);
    if (!agent) return null;
    const code = generateEnrollCode();
    await Agent.update({
        enrollCodeHash: hashToken(code),
        status: "pending",
        tokenHash: null,
        codeExpiresAt: new Date(Date.now() + AGENT_ENROLL_CODE_TTL_MS),
    }, { where: { id } });
    return { agent: await Agent.findByPk(id), code };
};
