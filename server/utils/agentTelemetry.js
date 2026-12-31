const Agent = require("../models/Agent");
const AgentStateHistory = require("../models/AgentStateHistory");
const logger = require("./logger");

// Agent Telemetry & Health (ATE-1).
// Computed health state derived from lastSeenAt + optional version expectation.
// Thresholds are env-tunable; defaults suit a 30s heartbeat cadence.
const ONLINE_AFTER_MS = parseInt(process.env.AGENT_TELEMETRY_ONLINE_MS || "90000", 10);   // seen within 1.5x heartbeat window
const DEGRADED_AFTER_MS = parseInt(process.env.AGENT_TELEMETRY_DEGRADED_MS || "300000", 10); // stale but not yet offline

// SQLite raw rows carry UTC datetimes without a TZ suffix; JS Date would
// parse them as local time. Normalize: bare "YYYY-MM-DD[ T]HH:MM:SS" => UTC.
const parseSeen = (v) => {
    if (v instanceof Date) return v.getTime();
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(v))
        return new Date(v.replace(" ", "T") + "Z").getTime();
    return new Date(v).getTime();
};

const computeState = (lastSeenAt) => {
    if (!lastSeenAt) return "offline";
    const age = Date.now() - parseSeen(lastSeenAt);
    if (age <= ONLINE_AFTER_MS) return "online";
    if (age <= DEGRADED_AFTER_MS) return "degraded";
    return "offline";
};

// Record a state transition (idempotent: same state does not append a row).
// Per-agent serialization: parallel heartbeats must not race the
// last-state check and append duplicate transition rows.
const transitionQueues = new Map();
const enqueueTransition = (agentId, fn) => {
    const prev = transitionQueues.get(agentId) || Promise.resolve();
    const next = prev.then(fn, fn);
    transitionQueues.set(agentId, next.catch(() => {}));
    next.finally(() => { if (transitionQueues.get(agentId) === next) transitionQueues.delete(agentId); });
    return next;
};

const writeTransition = async (agent, newState, reason) => {
    const last = await AgentStateHistory.findOne({
        where: { agentId: agent.id }, order: [["createdAt", "DESC"], ["id", "DESC"]],
    });
    if (last && last.state === newState) return null;
    return AgentStateHistory.create({
        agentId: agent.id, organizationId: agent.organizationId,
        state: newState, reason: reason || null, agentVersion: agent.agentVersion || null,
    });
};

const recordTransition = async (agent, newState, reason) => {
    try {
        return await enqueueTransition(agent.id, () => writeTransition(agent, newState, reason));
    } catch (e) {
        logger.error("agent telemetry transition failed", { agentId: agent.id, error: e.message });
        return null;
    }
};

// Compute + persist transitions for one agent row (plain object or model).
// reason "heartbeat"|"sweep" persists a transition; "list"/"telemetry" are read-only.
const evaluateAgent = async (agent, reason = "heartbeat") => {
    const state = computeState(agent.lastSeenAt);
    if (agent.status === "enrolled" && (reason === "heartbeat" || reason === "sweep"))
        await recordTransition(agent, state, reason);
    return { ...agent, health: state, lastSeenAgeSeconds: agent.lastSeenAt ? Math.floor((Date.now() - parseSeen(agent.lastSeenAt)) / 1000) : null };
};

// Sweep: called from the status checker cadence; evaluates all enrolled agents
// and appends history rows for silent transitions (e.g. online -> offline).
// Retention: cap history rows per agent (env-tunable). Runs as part of sweep.
const HISTORY_PER_AGENT_LIMIT = parseInt(process.env.AGENT_TELEMETRY_HISTORY_LIMIT || "1000", 10);
const pruneHistory = async () => {
    if (!HISTORY_PER_AGENT_LIMIT || HISTORY_PER_AGENT_LIMIT <= 0) return;
    const agents = await Agent.findAll({ where: { status: "enrolled" }, attributes: ["id"] });
    for (const { id } of agents) {
        const cnt = await AgentStateHistory.count({ where: { agentId: id } });
        const excess = cnt - HISTORY_PER_AGENT_LIMIT;
        if (excess > 0) {
            const oldest = await AgentStateHistory.findAll({
                where: { agentId: id }, order: [["createdAt", "ASC"], ["id", "ASC"]],
                limit: excess, attributes: ["id"],
            });
            if (oldest.length) await AgentStateHistory.destroy({ where: { id: oldest.map((r) => r.id) } });
        }
    }
};

const sweepAgentStates = async () => {
    try {
        const agents = await Agent.findAll({ where: { status: "enrolled" } });
        for (const agent of agents) {
            const state = computeState(agent.lastSeenAt);
            await recordTransition(agent, state, state === "online" ? "heartbeat" : "stale");
        }
        await pruneHistory();
    } catch (e) {
        logger.error("agent telemetry sweep failed", { error: e.message });
    }
};

const start = (intervalMs) => {
    const iv = setInterval(sweepAgentStates, intervalMs || 60000);
    iv.unref();
    return iv;
};

module.exports = { computeState, evaluateAgent, sweepAgentStates, start, ONLINE_AFTER_MS, DEGRADED_AFTER_MS };
