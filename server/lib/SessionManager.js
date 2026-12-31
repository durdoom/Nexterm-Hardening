const fs = require("node:fs");
const { v4: uuidv4 } = require("uuid");
const logger = require("../utils/logger");
const AuditLog = require("../models/AuditLog");
const { isRecordingEnabled, getRecordingPath, compressRecording, writeManifestAtomic } = require("../utils/recordingService");
const stateBroadcaster = require("./StateBroadcaster");
const { TRUST_CLOSE_CODE, TRUST_CLOSE_REASON } = require("../utils/hostTrust");
const { stripTerminalQueries, isTerminalReply } = require("../utils/terminalQueries");

const MAX_LOG_BUFFER_SIZE = 200 * 1024;
const sessions = new Map();
// F13/F17: termination registry. Keyed by sessionId; entries survive
// sessions.delete() so a fast reconnect of the SAME sessionId can observe the
// outcome and avoid treating a new replacement session as the terminated one.
const terminations = new Map();
const shareIndex = new Map();
const CONTROL_PLANE_TYPES = new Set(["ssh", "telnet", "sftp", "stream", "pve-lxc"]);

const TYPING_DURATION_MS = 1500;
const PRESENCE_THROTTLE_MS = 250;
const AGENT_PARTICIPANT = Symbol("agent");

const createAgentParticipant = (session, origin = session.origin) => ({
    viewerId: `agent-${session.sessionId}`,
    accountId: null,
    username: null,
    firstName: null,
    lastName: null,
    avatarHash: null,
    kind: "agent",
    origin: origin || "mcp",
    writable: true,
    typingUntil: 0,
    typingTimer: null,
    busy: 0,
});

module.exports.create = ({
    accountId,
    entryId,
    configuration,
    connectionReason = null,
    tabId = null,
    browserId = null,
    auditLogId = null,
    organizationId = null,
    sessionId = uuidv4(),
    connectionGeneration = 0,
    automated = false,
    origin = null,
    apiKeyId = null,
    watchable = true,
    watermark = false,
}) => {
    const session = {
        sessionId, accountId, entryId, configuration, connectionReason,
        tabId, browserId, auditLogId, organizationId, connectionGeneration,
        automated: Boolean(automated),
        origin: origin || null,
        apiKeyId: apiKeyId || null,
        watchable: watchable !== false,
        watermark: Boolean(watermark),
        isHibernated: false,
        createdAt: new Date(),
        lastActivity: new Date(),
        masterConnection: null,
        logBuffer: "",
        activeWs: null,
        connectedWs: new Set(),
        sharedWs: new Set(),
        participants: new Map(),
        shareId: null,
        shareWritable: false,
    };
    sessions.set(sessionId, session);
    if (session.automated) session.participants.set(AGENT_PARTICIPANT, createAgentParticipant(session));
    logger.info(`Session created`, { sessionId, accountId, entryId, organizationId, automated: session.automated, origin: session.origin });
    return session;
};

module.exports.get = (sessionId) => sessions.get(sessionId) || null;

module.exports.getAll = (accountId, tabId = undefined, browserId = undefined) => {
    const results = [];
    for (const session of sessions.values()) {
        if (session.accountId !== accountId) continue;
        if (session._removing) continue;
        if (session.isHibernated || session.automated) {
            results.push(session);
            continue;
        }
        if (tabId !== undefined && session.tabId !== tabId) continue;
        if (browserId !== undefined && session.browserId !== browserId) continue;
        results.push(session);
    }
    return results;
};

const sessionsOfOrganization = function* (organizationId) {
    const numericOrgId = Number(organizationId);
    for (const session of sessions.values()) {
        if (Number(session.organizationId) === numericOrgId) yield session;
    }
};

module.exports.getAutomated = (accountId) => {
    const results = [];
    for (const session of sessions.values()) {
        if (session.accountId === accountId && session.automated) results.push(session);
    }
    return results;
};

module.exports.getOrganizationSessions = (organizationId, excludeAccountId = null) => {
    const results = [];
    for (const session of sessionsOfOrganization(organizationId)) {
        if (session.isHibernated) continue;
        if (excludeAccountId !== null && session.accountId === excludeAccountId) continue;
        results.push(session);
    }
    return results;
};

module.exports.setConnection = (sessionId, connection) => {
    const session = module.exports.get(sessionId);
    if (!session) return false;
    if (session.masterConnection) {
        logger.warn(`Session already has master connection`, { sessionId });
        return false;
    }
    session.masterConnection = connection;
    return true;
};

module.exports.setDisplayReady = (sessionId) => {
    const session = module.exports.get(sessionId);
    if (!session) return;
    session.displayReady = true;
    if (session._displayReadyWaiters) {
        for (const resolve of session._displayReadyWaiters) resolve();
        delete session._displayReadyWaiters;
    }
};

module.exports.waitForDisplayReady = (sessionId, timeoutMs = 30000) => {
    const session = module.exports.get(sessionId);
    if (!session) return Promise.reject(new Error("Session not found"));
    if (session.displayReady) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Display ready timeout")), timeoutMs);
        if (!session._displayReadyWaiters) session._displayReadyWaiters = [];
        session._displayReadyWaiters.push((error) => {
            clearTimeout(timeout);
            if (error) reject(error);
            else resolve();
        });
    });
};

const TRUST_CHALLENGE_TTL_MS = 10 * 60 * 1000;

module.exports.setTrustChallenge = (sessionId, challenge) => {
    const session = module.exports.get(sessionId);
    if (!session) return false;
    session.trustChallenge = challenge;
    session.displayReady = false;
    stateBroadcaster.broadcast("CONNECTIONS", { accountId: session.accountId });
    return true;
};

module.exports.isTrustPending = (sessionId) => {
    const session = module.exports.get(sessionId);
    if (!session) return false;
    return !!session.trustChallenge || require("./controlPlane/ControlPlaneServer").isTrustFailure(sessionId);
};

module.exports.detachConnection = async (sessionId) => {
    const session = module.exports.get(sessionId);
    if (!session) return;
    session.displayReady = false;
    closeAllWebSockets(sessionId, TRUST_CLOSE_CODE, TRUST_CLOSE_REASON);
    const connection = session.masterConnection;
    session.masterConnection = null;
    if (connection) await cleanupConnection(connection, sessionId);
};

module.exports.clearTrustChallenge = (sessionId) => {
    const session = module.exports.get(sessionId);
    if (!session?.trustChallenge) return null;
    const challenge = session.trustChallenge;
    session.trustChallenge = null;
    require("./controlPlane/ControlPlaneServer").clearTrustFailure(sessionId);
    return challenge;
};

module.exports.getConnection = (sessionId) => module.exports.get(sessionId)?.masterConnection || null;

module.exports.isAlive = (sessionId) => {
    const session = module.exports.get(sessionId);
    return Boolean(session?.masterConnection) && !session._removing && !session.trustChallenge;
};

module.exports.onMasterConnectionClosed = (sessionId, reason = "closed") => {
    const session = module.exports.get(sessionId);
    if (!session) return;
    if (module.exports.isTrustPending(sessionId)) return;
    logger.info(`Master connection ${reason}, terminating session`, { sessionId });
    if (reason.startsWith("error:")) {
        module.exports.markFailed(sessionId, reason);
        module.exports.remove(sessionId, { code: 4017, reason });
    } else {
        module.exports.remove(sessionId, { outcome: "ENGINE_CLOSED" });
    }
};

module.exports.initRecording = async (sessionId, organizationId, cols = 80, rows = 24) => {
    const session = module.exports.get(sessionId);
    if (!session?.auditLogId) return false;

    const enabled = await isRecordingEnabled(organizationId);
    if (!enabled) return false;

    const castPath = getRecordingPath(session.auditLogId, "cast", false);
    const stream = fs.createWriteStream(castPath, { flags: "w" });
    const startTime = Date.now();
    stream.write(JSON.stringify({ version: 2, width: cols, height: rows, timestamp: Math.floor(startTime / 1000), env: { SHELL: "/bin/bash", TERM: "xterm-256color" } }) + "\n");
    session.recording = { stream, startTime, path: castPath, cols, rows };
    logger.info("Recording started", { sessionId, auditLogId: session.auditLogId });
    return true;
};

module.exports.recordResize = (sessionId, cols, rows) => {
    const rec = module.exports.get(sessionId)?.recording;
    if (!rec?.stream || (rec.cols === cols && rec.rows === rows)) return;
    rec.cols = cols;
    rec.rows = rows;
    rec.stream.write(JSON.stringify([(Date.now() - rec.startTime) / 1000, "r", `${cols}x${rows}`]) + "\n");
};

module.exports.appendLog = (sessionId, data) => {
    const session = module.exports.get(sessionId);
    if (!session) return;
    session.logBuffer += data;
    if (session.logBuffer.length > MAX_LOG_BUFFER_SIZE) {
        session.logBuffer = session.logBuffer.slice(-MAX_LOG_BUFFER_SIZE);
    }
    session.recording?.stream?.write(JSON.stringify([(Date.now() - session.recording.startTime) / 1000, "o", data]) + "\n");
};

const markRecordingComplete = async (auditLogId, recordingType, { manifestOk = true } = {}) => {
    if (!auditLogId) return;
    const log = await AuditLog.findByPk(auditLogId);
    if (!log) return;
    const details = log.details || {};
    // R2: a recording without a valid integrity manifest is flagged instead of
    // silently passing as clean (playback then reports verified:null).
    await AuditLog.update({ details: { ...details, hasRecording: true, recordingType, integrityFailed: !manifestOk } }, { where: { id: auditLogId } });
};

const finalizeTerminalRecording = async (sessionId) => {
    const rec = module.exports.get(sessionId)?.recording;
    if (!rec?.stream) return;
    const { stream, path } = rec;
    const auditLogId = module.exports.get(sessionId).auditLogId;
    module.exports.get(sessionId).recording = null;
    stream.end();
    await new Promise(r => stream.on("finish", r));
    // RE-1 G2/R2: integrity manifest - streamed sha256 of the RAW recording,
    // written atomically (tmp + rename). A failed manifest must not silently
    // degrade integrity control: the recording is still compressed for forensics,
    // but marked integrityFailed instead of clean, and no manifest => playback
    // reports verified:null (treated as unverified, not trusted).
    let manifestOk = false;
    try {
        await writeManifestAtomic(auditLogId, "cast", path);
        manifestOk = true;
    } catch (e) {
        logger.error("Failed to write recording integrity manifest", { auditLogId, error: e.message });
    }
    await compressRecording(path, getRecordingPath(auditLogId, "cast", true));
    await markRecordingComplete(auditLogId, "cast", { manifestOk });
};

module.exports.getLogBuffer = (sessionId) => module.exports.get(sessionId)?.logBuffer || "";

module.exports.getReplayBuffer = (sessionId) => stripTerminalQueries(module.exports.getLogBuffer(sessionId));

module.exports.injectTerminalOutput = (sessionId, text) => {
    const session = module.exports.get(sessionId);
    if (!session || !text) return;
    module.exports.appendLog(sessionId, text);
    for (const ws of [...session.connectedWs, ...session.sharedWs]) {
        if (ws.readyState === ws.OPEN) ws.send(text);
    }
};

module.exports.setActiveWs = (sessionId, ws) => {
    const session = module.exports.get(sessionId);
    if (session) session.activeWs = ws;
};

module.exports.isActiveWs = (sessionId, ws) => module.exports.get(sessionId)?.activeWs === ws;

module.exports.isForeignTerminalReply = (sessionId, ws, input) =>
    isTerminalReply(input) && !module.exports.isActiveWs(sessionId, ws);

const collectParticipants = (session) => {
    const now = Date.now();
    const byKey = new Map();
    for (const participant of session.participants.values()) {
        const key = participant.accountId ? `a:${participant.accountId}` : `w:${participant.viewerId}`;
        const typing = participant.typingUntil > now;
        const existing = byKey.get(key);
        if (existing) {
            existing.typing ||= typing;
            existing.writable ||= participant.writable;
            continue;
        }
        byKey.set(key, {
            viewerId: participant.viewerId,
            accountId: participant.accountId,
            username: participant.username,
            firstName: participant.firstName,
            lastName: participant.lastName,
            avatarHash: participant.avatarHash,
            kind: participant.kind,
            writable: participant.writable,
            typing,
            ...(participant.origin && { origin: participant.origin }),
        });
    }
    return [...byKey.values()];
};

module.exports.getParticipants = (sessionId) => {
    const session = module.exports.get(sessionId);
    return session ? collectParticipants(session) : [];
};

const emitPresence = (session) => {
    const participants = collectParticipants(session);
    const accountIds = new Set([session.accountId, ...participants.map(p => p.accountId).filter(Boolean)]);
    stateBroadcaster.push([...accountIds], "SESSION_PRESENCE", { sessionId: session.sessionId, participants });
};

const schedulePresence = (session, immediate = false) => {
    if (immediate) {
        if (session._presenceTimer) {
            clearTimeout(session._presenceTimer);
            session._presenceTimer = null;
        }
        emitPresence(session);
        return;
    }
    if (session._presenceTimer) return;
    session._presenceTimer = setTimeout(() => {
        session._presenceTimer = null;
        if (sessions.has(session.sessionId)) emitPresence(session);
    }, PRESENCE_THROTTLE_MS);
};

module.exports.markTyping = (sessionId, ws) => {
    const session = module.exports.get(sessionId);
    const participant = session?.participants.get(ws);
    if (!participant) return;
    const wasTyping = participant.typingUntil > Date.now();
    participant.typingUntil = Date.now() + TYPING_DURATION_MS;
    if (!wasTyping) schedulePresence(session);

    clearTimeout(participant.typingTimer);
    participant.typingTimer = setTimeout(() => {
        if (sessions.has(sessionId)) schedulePresence(session, true);
    }, TYPING_DURATION_MS + 50);
};

module.exports.beginAgentActivity = (sessionId, origin) => {
    const session = module.exports.get(sessionId);
    if (!session) return () => {};

    let participant = session.participants.get(AGENT_PARTICIPANT);
    if (!participant) {
        participant = createAgentParticipant(session, origin);
        session.participants.set(AGENT_PARTICIPANT, participant);
    }
    const wasTyping = participant.typingUntil > Date.now();
    participant.busy++;
    participant.typingUntil = Infinity;
    clearTimeout(participant.typingTimer);
    if (!wasTyping) schedulePresence(session, true);

    let ended = false;
    return () => {
        if (ended) return;
        ended = true;
        participant.busy--;
        if (participant.busy > 0) return;
        participant.typingUntil = Date.now() + TYPING_DURATION_MS;
        participant.typingTimer = setTimeout(() => {
            if (!sessions.has(sessionId) || participant.busy > 0) return;
            if (!session.automated) session.participants.delete(AGENT_PARTICIPANT);
            schedulePresence(session, true);
        }, TYPING_DURATION_MS + 50);
    };
};

module.exports.addWebSocket = (sessionId, ws, isShared = false, participant = null) => {
    const session = module.exports.get(sessionId);
    if (!session) return;
    if (isShared) session.sharedWs.add(ws);
    else session.connectedWs.add(ws);

    if (participant) {
        session.participants.set(ws, {
            viewerId: uuidv4(),
            accountId: participant.accountId || null,
            username: participant.username || null,
            firstName: participant.firstName || null,
            lastName: participant.lastName || null,
            avatarHash: participant.avatarHash || null,
            kind: participant.kind || (isShared ? "link" : "owner"),
            writable: participant.writable !== false,
            typingUntil: 0,
            typingTimer: null,
        });
        schedulePresence(session, true);
    }
};

module.exports.removeWebSocket = (sessionId, ws, isShared = false) => {
    const session = module.exports.get(sessionId);
    if (!session) return;
    if (isShared) session.sharedWs.delete(ws);
    else session.connectedWs.delete(ws);
    if (session.activeWs === ws) session.activeWs = [...session.connectedWs].at(-1) || null;
    if (session.connectedWs.size + session.sharedWs.size === 0) session.lastActivity = new Date();

    const participant = session.participants.get(ws);
    if (participant) {
        clearTimeout(participant.typingTimer);
        session.participants.delete(ws);
        schedulePresence(session, true);
    }
};

const closeAllWebSockets = (sessionId, code = 1000, reason = "Session terminated") => {
    const session = module.exports.get(sessionId);
    if (!session) return;
    const sharedCode = code === 1000 ? 4016 : code;
    for (const ws of session.connectedWs) {
        try { if (ws.readyState <= 1) ws.close(code, reason); } catch {}
    }
    for (const ws of session.sharedWs) {
        try { if (ws.readyState <= 1) ws.close(sharedCode, reason); } catch {}
    }
    session.connectedWs.clear();
    session.sharedWs.clear();
    session.activeWs = null;
};

const FAILED_SESSION_TTL_MS = 30000;
const failedSessions = new Map();

module.exports.markFailed = (sessionId, reason) => {
    const existing = failedSessions.get(sessionId);
    if (existing) clearTimeout(existing.timeout);
    const timeout = setTimeout(() => failedSessions.delete(sessionId), FAILED_SESSION_TTL_MS);
    failedSessions.set(sessionId, { reason: reason || "Connection failed", timeout });
};

module.exports.clearFailedReason = (sessionId) => {
    const entry = failedSessions.get(sessionId);
    if (!entry) return;
    clearTimeout(entry.timeout);
    failedSessions.delete(sessionId);
};

module.exports.getFailedReason = (sessionId) => failedSessions.get(sessionId)?.reason || null;

module.exports.hibernate = (sessionId) => {
    const session = module.exports.get(sessionId);
    if (!session) return false;
    session.isHibernated = true;
    session.lastActivity = new Date();
    logger.info(`Session hibernated`, { sessionId });
    return true;
};

module.exports.resume = (sessionId, tabId = null, browserId = null) => {
    const session = module.exports.get(sessionId);
    if (!session) return false;
    session.isHibernated = false;
    session.lastActivity = new Date();
    if (tabId !== null) session.tabId = tabId;
    if (browserId !== null) session.browserId = browserId;
    logger.info(`Session resumed`, { sessionId });
    return true;
};

const cleanupConnection = async (conn, sessionId) => {
    if (CONTROL_PLANE_TYPES.has(conn.type)) {
        try { await require("./controlPlane/ControlPlaneServer").closeSessionAndWait(sessionId); } catch {}
    }
    for (const s of [conn.dataSocket, conn.socket]) {
        if (!s) continue;
        try { s.removeAllListeners(); } catch {}
        try { s.end(); } catch {}
        try { s.destroy(); } catch {}
    }
    if (conn.keepAliveTimer) clearInterval(conn.keepAliveTimer);
    try { conn.sftpClient?.close(); } catch {}
    try { conn.transferClient?.close(); } catch {}
    try { conn.backgroundClient?.close(); } catch {}
    try { conn.agentClient?.close(); } catch {}
    try { conn.agentTerminal?.close(); } catch {}
    if (CONTROL_PLANE_TYPES.has(conn.type)) {
        for (const auxSessionId of conn.auxSessionIds || []) {
            try { require("./controlPlane/ControlPlaneServer").closeSession(auxSessionId); } catch {}
        }
    }
};

// F13: single lifecycle mutex. remove(), adminDisconnect(), onMasterConnectionClosed,
// the idle sweeper and reconnect cleanup all funnel through teardownSession and
// coalesce on session._removePromise - teardown never runs twice concurrently.
const teardownSession = (session, { code = 1000, reason = "Session terminated", broadcast = true, outcome = null, engineId = null, adminAccountId = null } = {}) => {
    if (session._removePromise) return session._removePromise;
    // F13/F16: an in-flight ADMIN operation owns the lifecycle; a plain remove
    // (or sweeper/master-close) joins it instead of starting a second teardown.
    if (session._adminReserved && session._adminPromise && !session._adminTeardownStarted) {
        return session._adminPromise;
    }
    session._removing = true;

    const sessionId = session.sessionId;
    session._removePromise = (async () => {
        for (const settle of session._displayReadyWaiters || []) settle(new Error(reason));
        delete session._displayReadyWaiters;
        closeAllWebSockets(sessionId, code, reason);
        if (session.recording) await finalizeTerminalRecording(sessionId);
        if (session.masterConnection) {
            await cleanupConnection(session.masterConnection, sessionId);
            session.masterConnection = null;
        }
        if (session.shareId) shareIndex.delete(session.shareId);

        if (session._presenceTimer) clearTimeout(session._presenceTimer);
        for (const participant of session.participants.values()) clearTimeout(participant.typingTimer);
        session.participants.clear();

        const { accountId, organizationId, connectionGeneration } = session;
        if (sessions.get(sessionId) === session) sessions.delete(sessionId);
        if (outcome) {
            terminations.set(sessionId, {
                outcome, engineId, adminAccountId, generation: connectionGeneration,
                accountId, organizationId, at: Date.now(),
            });
        }
        logger.info("Session removed", { sessionId, outcome: outcome || undefined });
        if (broadcast) {
            stateBroadcaster.broadcast("CONNECTIONS", { accountId });
            if (organizationId) stateBroadcaster.broadcast("LIVE_SESSIONS", { organizationId });
        }
        return true;
    })();
    return session._removePromise;
};

module.exports.remove = (sessionId, options = {}) => {
    const session = module.exports.get(sessionId);
    if (!session) return Promise.resolve(false);
    return teardownSession(session, options);
};

// F13/F17/F18: dedicated admin disconnect path.
// Contract: { code: 200 } confirmed close; { code: 202 } sent but unconfirmed
// within timeoutMs; { code: 503 } engine unreachable, command never sent and
// session record left intact; { code: 409 } another teardown owns the session.
module.exports.adminDisconnect = async (sessionId, options = {}) => {
    const session = module.exports.get(sessionId);
    if (!session) return { found: false, code: 404 };

    const { reason, adminAccountId = null, timeoutMs = 5000, beforeSend = null } = options;
    const cp = require("./controlPlane/ControlPlaneServer");
    const engineId = cp.getEngineIdForSession ? cp.getEngineIdForSession(sessionId) : null;

    // F13/F15: reserve the session lifecycle BEFORE anything observable happens
    // (audit beforeSend callback included). A plain remove() that arrives later
    // joins via _removePromise; a remove() that already owns the session makes
    // this a 409 WITHOUT any admin audit record (no spurious "requested").
    if (session._removePromise || session._removing) {
        const recorded = terminations.get(sessionId);
        if (recorded && String(recorded.outcome || "").startsWith("ADMIN_DISCONNECT")) {
            await session._removePromise; // admin-first: join the running admin teardown
            return { found: true, code: 200, joined: true, sent: false, closed: true };
        }
        return { found: true, code: 409, reservationKind: "taken-by-remove" };
    }
    session._removing = true;
    session._adminReserved = true;
    // F13/F16: publish the join handle BEFORE any await so a concurrent plain
    // remove() joins the admin operation for its entire duration.
    session._adminPromise = (async () => {
    try {
        // F15: mandatory audit ("requested") runs INSIDE the reservation via the
        // beforeSend callback, before any command is sent. On failure: release
        // the reservation, send nothing, change nothing.
        if (beforeSend) {
            const audit = await beforeSend({ sessionId, reservationKind: "admin-fresh" });
            if (!audit || audit.ok !== true) {
                session._removing = false;
                session._adminReserved = false;
                return { found: true, code: 500, sent: false, auditFailed: true };
            }
        }

        if (!engineId || !session.masterConnection) {
            session._removing = false;
            session._adminReserved = false;
            return { found: true, code: 503, sent: false };
        }

        const result = await cp.closeSessionWithResult(sessionId, engineId, timeoutMs);
        if (result.sent === false) {
            session._removing = false;
            session._adminReserved = false;
            return { found: true, code: 503, sent: false };
        }
        const closeOpts = {
            code: 4008,
            reason: reason ? `Disconnected by organization administrator: ${reason}` : "Disconnected by organization administrator",
            outcome: result.closed ? "ADMIN_DISCONNECT" : "ADMIN_DISCONNECT_UNCONFIRMED",
            engineId, adminAccountId,
        };
        session._adminTeardownStarted = true;
        await teardownSession(session, closeOpts);
        return { found: true, code: result.closed ? 200 : 202, sent: true, closed: result.closed };
    } catch (error) {
        // Never leave the reservation stuck on unexpected errors. Release only
        // if we still own the operation (a joined teardown may own the session).
        if (session._adminReserved) {
            session._removing = false;
            session._adminReserved = false;
        }
        logger.error("adminDisconnect failed", { sessionId, error: error.message });
        return { found: true, code: 500, sent: false, error: error.message };
    } finally {
        if (session._adminReserved) {
            session._removing = false;
            session._adminReserved = false;
            delete session._adminPromise;
            delete session._adminTeardownStarted;
        }
    }
    })();
    return session._adminPromise;
};

// F17: reconnect consistency - a termination recorded for a DIFFERENT generation
// does not apply to a new session created under the same sessionId.
module.exports.getTermination = (sessionId, generation = null) => {
    const t = terminations.get(sessionId);
    if (!t) return null;
    if (generation !== null && t.generation !== null && Number(t.generation) !== Number(generation)) return null;
    return t;
};

module.exports.clearTermination = (sessionId) => terminations.delete(sessionId);

module.exports.updateActivity = (sessionId) => {
    const session = module.exports.get(sessionId);
    if (session) session.lastActivity = new Date();
};

module.exports.setSftpPath = (sessionId, path) => {
    const session = module.exports.get(sessionId);
    if (!session) return;
    session.sftpPath = path;
    session.lastActivity = new Date();
};

module.exports.getSftpPath = (sessionId) => {
    return module.exports.get(sessionId)?.sftpPath || null;
};

module.exports.startSharing = (sessionId, writable = false) => {
    const session = module.exports.get(sessionId);
    if (!session) return null;
    if (session.shareId) return session.shareId;
    const shareId = uuidv4().replaceAll("-", "").substring(0, 16);
    session.shareId = shareId;
    session.shareWritable = writable;
    shareIndex.set(shareId, sessionId);
    logger.info(`Session sharing started`, { sessionId, shareId, writable });
    return shareId;
};

module.exports.stopSharing = (sessionId) => {
    const session = module.exports.get(sessionId);
    if (!session?.shareId) return false;
    shareIndex.delete(session.shareId);
    for (const ws of session.sharedWs) {
        if (session.activeWs === ws) session.activeWs = [...session.connectedWs].at(-1) || null;
        try { ws.close(4016, "Sharing stopped"); } catch {}
    }
    session.sharedWs.clear();
    session.shareId = null;
    session.shareWritable = false;
    logger.info(`Session sharing stopped`, { sessionId });
    return true;
};

module.exports.updateSharePermissions = (sessionId, writable) => {
    const session = module.exports.get(sessionId);
    if (!session?.shareId) return false;
    session.shareWritable = writable;
    for (const participant of session.participants.values()) {
        if (participant.kind === "link") participant.writable = writable;
    }
    schedulePresence(session, true);
    return true;
};

module.exports.disconnectOrganizationViewers = (organizationId, accountId = null) => {
    let disconnected = 0;
    for (const session of sessionsOfOrganization(organizationId)) {
        for (const [ws, participant] of session.participants) {
            if (participant.kind !== "organization") continue;
            if (accountId !== null && participant.accountId !== accountId) continue;
            try { ws.close(4016, "Live session sharing disabled"); } catch {}
            disconnected++;
        }
    }
    if (disconnected > 0) logger.info("Disconnected organization session viewers", { organizationId, disconnected });
    return disconnected;
};

module.exports.getByShareId = (shareId) => {
    const sessionId = shareIndex.get(shareId);
    return sessionId ? module.exports.get(sessionId) : null;
};

module.exports.removeAllByAccountId = async (accountId) => {
    const numericId = Number(accountId);
    const toRemove = [...sessions.entries()].filter(([, s]) => s.accountId === numericId).map(([id]) => id);
    for (const id of toRemove) await module.exports.remove(id);
    logger.info(`Removed all sessions for account`, { accountId, count: toRemove.length });
    return toRemove.length;
};

module.exports.removeAllByEntryId = async (entryId) => {
    const numericId = Number(entryId);
    const toRemove = [...sessions.entries()].filter(([, s]) => s.entryId === numericId).map(([id]) => id);
    for (const id of toRemove) await module.exports.remove(id);
    if (toRemove.length > 0) {
        logger.info(`Removed all sessions for entry`, { entryId, count: toRemove.length });
    }
    return toRemove.length;
};

const AUTOMATED_IDLE_MS = 60 * 60 * 1000;

const HIBERNATED_TTL_MS = parseInt(process.env.HIBERNATED_SESSION_TTL_MS || String(24 * 60 * 60 * 1000), 10);

const cleanupIdleSessions = () => {
    const now = Date.now();
    const sixHoursAgo = now - 6 * 60 * 60 * 1000;
    const automatedCutoff = now - AUTOMATED_IDLE_MS;
    const hibernatedCutoff = now - (Number.isFinite(HIBERNATED_TTL_MS) && HIBERNATED_TTL_MS > 0 ? HIBERNATED_TTL_MS : 24 * 60 * 60 * 1000);
    let removed = 0;
    for (const [sessionId, session] of sessions) {
        const lastActivity = new Date(session.lastActivity).getTime();
        const unanswered = session.trustChallenge && session.trustChallenge.createdAt < now - TRUST_CHALLENGE_TTL_MS;
        const attached = session.connectedWs.size + session.sharedWs.size > 0;
        const expired = unanswered || (session.automated
            ? lastActivity < automatedCutoff
            : session.isHibernated
                ? lastActivity < hibernatedCutoff
                : !attached && lastActivity < sixHoursAgo);
        if (!expired) continue;
        logger.info(session.automated ? "Removing idle automated session" : "Removing old session", { sessionId });
        module.exports.remove(sessionId);
        removed++;
    }
    if (removed > 0) logger.info(`Cleaned up ${removed} old sessions`);
};

setInterval(cleanupIdleSessions, 60 * 1000).unref?.();
module.exports.runCleanup = cleanupIdleSessions;
