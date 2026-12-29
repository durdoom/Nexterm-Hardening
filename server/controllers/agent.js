const { Op } = require("sequelize");

const crypto = require("crypto");
const Agent = require("../models/Agent");
const { generateEnrollCode } = require("../models/Agent");
const { createAuditLog, AUDIT_ACTIONS } = require("./audit");

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

const AGENT_ENROLL_CODE_TTL_MS = parseInt(process.env.AGENT_ENROLL_CODE_TTL_M || '15', 10) * 60 * 1000;

// AG-1 hardening (FINDING-1): supports { transaction, strict }.
// strict mode returns the audit outcome ({status:"created"|"skipped_by_policy"})
// and throws on technical failure, letting callers enforce operation/audit
// consistency (rollback together in one DB transaction).
const logAgentEvent = async ({ accountId, organizationId, action, agentId, details = {}, ipAddress = null, userAgent = null, transaction = null, strict = false }) => {
    return createAuditLog({
        accountId, organizationId, action,
        resource: "agent", resourceId: agentId ? parseInt(agentId, 10) : null,
        details, ipAddress, userAgent, transaction, strict,
    });
};

module.exports.logAgentEvent = logAgentEvent;

const createAgentEnrollment = async ({ name, organizationId, createdByAccountId = null, transaction = null }) => {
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
    }, transaction ? { transaction } : undefined);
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

module.exports.deleteAgent = async (agent, transaction = null) => {
    await Agent.destroy({ where: { id: agent.id }, transaction: transaction || undefined });
    return agent;
};

module.exports.revokeAgent = async (agent, transaction = null) => {
    await Agent.update({ status: "revoked", tokenHash: null }, { where: { id: agent.id }, transaction: transaction || undefined });
    return true;
};

// Agent-side enrollment: exchange a valid enrollment code for a persistent agent token.
// No organization argument: the tenant is resolved server-side from the code record.
module.exports.enrollByCode = async (code, meta = {}, transaction = null) => {
    if (typeof code !== "string" || !code.trim()) return { error: "invalid_code" };
    const agent = await Agent.findOne({ where: { enrollCodeHash: hashToken(code.trim()) } });
    if (!agent) return { error: "invalid_code" };
    if (agent.codeExpiresAt && new Date(agent.codeExpiresAt) < new Date()) return { error: "code_expired" };
    const token = crypto.randomBytes(32).toString("hex");
    // AG-1 hardening (FINDING-2): atomic compare-and-swap claim of the one-time
    // code. The UPDATE itself enforces status=pending + same code hash + not
    // expired, so only one concurrent request can win; the loser updates zero
    // rows and gets a controlled error. No second valid token can exist.
    const [affected] = await Agent.update({
        tokenHash: hashToken(token),
        status: "enrolled",
        enrolledAt: new Date(),
        lastSeenAt: new Date(),
        hostname: String(meta.hostname || "").slice(0, 255) || null,
        os: String(meta.os || "").slice(0, 64) || null,
        agentVersion: String(meta.agentVersion || "").slice(0, 32) || null,
    }, {
        transaction: transaction || undefined,
        where: {
            id: agent.id,
            status: "pending",
            enrollCodeHash: hashToken(code.trim()),
            codeExpiresAt: { [Op.or]: [{ [Op.gte]: new Date() }, null] },
        },
    });
    if (affected === 0) {
        // Lost the race or state changed between SELECT and UPDATE.
        const fresh = await Agent.findByPk(agent.id);
        if (!fresh || fresh.status !== "pending") return { error: "already_enrolled" };
        return { error: "code_expired" };
    }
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

module.exports.regenerateEnrollCode = async (agent, transaction = null) => {
    // AG-1 hardening review fix (F6): regenerate supports BOTH agent states.
    //
    // - pending:  CAS on (id, status=pending, current enrollCodeHash) - the new
    //   code replaces the old one; the agent stays pending, tokenHash stays
    //   null. An expired code (codeExpiresAt in the past) may still be
    //   regenerated by its owner: expiry invalidates enrollment, not the
    //   management operation, and expiry is re-checked via CAS on the hash
    //   itself (an expired code hash is still the current hash).
    // - enrolled: CAS on (id, status=enrolled, current tokenHash) - the agent
    //   transitions to pending, the old token is voided (tokenHash = null) and
    //   a new enrollment code is issued.
    //
    // Concurrency: each CAS matches the exact pre-operation state, so only one
    // concurrent operation (enroll or regenerate) can win; the loser updates
    // zero rows and receives a controlled conflict. A fresh valid tokenHash is
    // never destroyed: a losing regenerate cannot match the post-enroll state.
    const opts = { transaction: transaction || undefined };
    if (agent.status === "pending") {
        const code = generateEnrollCode();
        const [affected] = await Agent.update({
            enrollCodeHash: hashToken(code),
            status: "pending",
            tokenHash: null,
            codeExpiresAt: new Date(Date.now() + AGENT_ENROLL_CODE_TTL_MS),
        }, { ...opts, where: { id: agent.id, status: "pending", enrollCodeHash: agent.enrollCodeHash } });
        if (affected === 0) {
            const fresh = await Agent.findByPk(agent.id);
            return { agent: fresh, code: null, conflict: true };
        }
        return { agent: await Agent.findByPk(agent.id), code };
    }
    if (agent.status === "enrolled") {
        const code = generateEnrollCode();
        const [affected] = await Agent.update({
            enrollCodeHash: hashToken(code),
            status: "pending",
            tokenHash: null,
            codeExpiresAt: new Date(Date.now() + AGENT_ENROLL_CODE_TTL_MS),
        }, { ...opts, where: { id: agent.id, status: "enrolled", tokenHash: agent.tokenHash, enrolledAt: agent.enrolledAt } });
        if (affected === 0) {
            const fresh = await Agent.findByPk(agent.id);
            return { agent: fresh, code: null, conflict: true };
        }
        const fresh = await Agent.findByPk(agent.id);
        if (fresh && fresh.status !== "pending") fresh.status = "pending"; // CAS above guarantees the transition
        return { agent: fresh, code };
    }
    // revoked / orphaned: regeneration is not a supported transition.
    const fresh = await Agent.findByPk(agent.id);
    return { agent: fresh, code: null, conflict: true };
};
