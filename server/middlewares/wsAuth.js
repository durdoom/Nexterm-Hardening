const Session = require("../models/Session");
const { findActiveSession } = require("../utils/loginSession");
const Account = require("../models/Account");
const Entry = require("../models/Entry");
const Integration = require("../models/Integration");
const SessionManager = require("../lib/SessionManager");
const { validateEntryAccess } = require("../controllers/entry");
const { getOrganizationAuditSettingsInternal } = require("../controllers/audit");
const { resolveIdentity } = require("../utils/identityResolver");
const { applyEffectiveEntryConfig } = require("../utils/folderInheritance");
const { isGuestExpired } = require("../utils/demoMode");
const { redeemTicket, diagnoseTicket } = require("../utils/oneTimeTicket");
const remoteAssist = require("../lib/remoteAssist");

const SHARED_ENTRY_ATTRIBUTES = ["id", "type", "config", "folderId", "organizationId", "accountId", "integrationId"];

const authenticateToken = async (ws, sessionToken) => {
    if (!sessionToken) return ws.close(4001, "You need to provide the token in the 'sessionToken' parameter"), null;

    const session = await findActiveSession(sessionToken);
    if (!session) return ws.close(4003, "The token is not valid"), null;

    await Session.update({ lastActivity: new Date() }, { where: { id: session.id } });

    const user = await Account.findByPk(session.accountId);
    if (!user) return ws.close(4004, "The token is not valid"), null;
    if (isGuestExpired(user)) return ws.close(4003, "Your demo session has expired"), null;

    return { session, user };
};

const buildSharedContext = (query, serverSession, entry, overrides) => ({
    entry,
    integration: null,
    identity: null,
    user: null,
    session: null,
    serverSession,
    containerId: "0",
    connectionReason: null,
    ipAddress: query.ip || "unknown",
    userAgent: query.userAgent || "unknown",
    isShared: true,
    ...overrides,
});

const authenticateSharedSession = async (ws, query) => {
    const { shareId } = query;
    if (!shareId) return null;

    const session = SessionManager.getByShareId(shareId);
    if (!session) return ws.close(4013, "Invalid share link"), null;

    const entry = await Entry.findByPk(session.entryId, { attributes: SHARED_ENTRY_ATTRIBUTES });
    if (!entry) return ws.close(4005, "Entry not found"), null;
    await applyEffectiveEntryConfig(entry);

    return buildSharedContext(query, session, entry, { shareWritable: session.shareWritable });
};

const authenticateOrganizationJoin = async (ws, query) => {
    const { joinSessionId } = query;
    if (!joinSessionId) return null;

    const auth = await authenticateToken(ws, query.sessionToken);
    if (!auth) return null;

    const access = await require("../controllers/liveSession").resolveJoinAccess(auth.user.id, joinSessionId);
    if (access.code) return ws.close(access.code === 404 ? 4007 : 4003, access.message), null;

    const entry = await Entry.findByPk(access.session.entryId, { attributes: SHARED_ENTRY_ATTRIBUTES });
    if (!entry) return ws.close(4005, "Entry not found"), null;
    await applyEffectiveEntryConfig(entry);

    SessionManager.updateActivity(joinSessionId);

    return buildSharedContext(query, access.session, entry, {
        user: auth.user,
        session: auth.session,
        isOrgJoin: true,
        shareWritable: access.writable,
    });
};


const authenticateAssistJoin = async (ws, query) => {
    const { assistId } = query;
    if (!assistId || query.ticket) return null; // E2E fix: one-time assist ticket carries assistId in its signed claims;
    // let the ticket path authenticate (claims are re-checked against the ACTIVE assist there)
    // instead of falling through to sessionToken auth and closing with an opaque 4001.

    const auth = await authenticateToken(ws, query.sessionToken);
    if (!auth) return null;

    const assist = remoteAssist.checkAssistJoin(auth.user.id, assistId);
    if (!assist) return ws.close(4003, "Assist session is not active"), null;

    const targetSessionId = assist.targetSessionId;
    const serverSession = targetSessionId ? SessionManager.get(targetSessionId) : null;
    if (!serverSession) return ws.close(4007, "Assist target session not found"), null;

    const entry = await Entry.findByPk(serverSession.entryId, { attributes: SHARED_ENTRY_ATTRIBUTES });
    if (!entry) return ws.close(4005, "Entry not found"), null;
    await applyEffectiveEntryConfig(entry);

    SessionManager.updateActivity(targetSessionId);
    require("../controllers/audit").createAuditLog({
        accountId: auth.user.id, organizationId: entry.organizationId || null,
        action: "assist.join", resource: "entry", resourceId: entry.id,
        details: { assistId, targetSessionId },
        ipAddress: query.ip || "unknown", userAgent: query.userAgent || "unknown",
    }).catch(() => {});

    // D-3: track the live assist viewer so a later revoke/expire terminates it.
    if (!remoteAssist.registerAssistSocket(assistId, ws)) return null;
    ws.on("close", () => remoteAssist.unregisterAssistSocket(assistId, ws));
    ws.on("error", () => remoteAssist.unregisterAssistSocket(assistId, ws));

    return buildSharedContext(query, serverSession, entry, {
        user: auth.user,
        session: auth.session,
        isAssistJoin: true,
        shareWritable: false,
    });
};

const authenticateWebSocket = async (ws, query) => {
    const { entryId, sessionId } = query;

    const auth = await authenticateToken(ws, query.sessionToken);
    if (!auth) return null;

    const { session, user } = auth;

    let targetEntryId = entryId;
    let serverSession = null;

    if (sessionId) {
        serverSession = SessionManager.get(sessionId);
        if (!serverSession) {
            const failedReason = SessionManager.getFailedReason(sessionId);
            if (failedReason) ws.close(4017, failedReason);
            else ws.close(4007, "Invalid session ID");
            return null;
        }
        if (serverSession.accountId !== user.id) {
            ws.close(4003, "Unauthorized session access");
            return null;
        }
        targetEntryId = serverSession.entryId;
        SessionManager.updateActivity(sessionId);
    }

    if (!targetEntryId) {
        ws.close(4002, "You need to provide the entryId or sessionId");
        return null;
    }

    const entry = await Entry.findByPk(targetEntryId);
    if (!entry) {
        ws.close(4005, "Entry not found");
        return null;
    }

    const accessResult = await validateEntryAccess(user.id, entry);
    if (!accessResult.valid) {
        ws.close(4005, "You don't have access to this entry");
        return null;
    }

    return { user, entry, session, serverSession };
}


const authenticateTicket = async (ws, query, reqPath, opts = {}) => {
    const { ticket } = query;
    if (!ticket) return null;

    const normalized = reqPath.endsWith("/.websocket") ? reqPath.slice(0, -"/.websocket".length) : reqPath;
        const claims = redeemTicket(ticket, { path: normalized });
    if (!claims) {
        const d = diagnoseTicket(ticket, { path: normalized });
        if (d.reason === "invalid" || d.reason === "path") ws.close(4004, "Invalid or expired ticket");
        else ws.close(4003, "Ticket already used or expired");
        return null;
    }

    const session = await Session.findByPk(claims.sessionDbId);
    if (!session) return ws.close(4003, "The token is not valid"), null;

    const user = await Account.findByPk(session.accountId);
    if (!user) return ws.close(4004, "The token is not valid"), null;
    if (isGuestExpired(user)) return ws.close(4003, "Your demo session has expired"), null;

    await Session.update({ lastActivity: new Date() }, { where: { id: session.id } });

    // E3: assist-scoped ticket — requester must still hold an ACTIVE assist bound to this entry.
    const assist = claims.data?.assistId ? remoteAssist.checkAssistJoin(user.id, claims.data.assistId) : null;
    if (claims.data?.assistId) {
        if (!assist || claims.data.role !== "assist-viewer") return ws.close(4003, "Assist session is not active"), null;
        if (assist.entryId !== claims.entryId) return ws.close(4003, "Ticket does not match the assisted entry"), null;
        const requestedSessionId = query.sessionId;
        if (assist.targetSessionId && requestedSessionId && assist.targetSessionId !== requestedSessionId)
            return ws.close(4003, "Ticket does not match the target session"), null;
    }

    let serverSession = null;
    let entryIdToCheck = claims.entryId;
    if (claims.sessionId) {
        serverSession = SessionManager.get(claims.sessionId);
        if (claims.data?.assistId) {
            // E3: assisted session belongs to the consent owner and to the assisted entry.
            if (!serverSession || serverSession.accountId !== assist.ownerId || serverSession.entryId !== assist.entryId) {
                ws.close(4003, "Unauthorized session access");
                return null;
            }
        } else if (!serverSession || serverSession.accountId !== user.id) {
            ws.close(4003, "Unauthorized session access");
            return null;
        }
        entryIdToCheck = serverSession.entryId;
        SessionManager.updateActivity(claims.sessionId);
    }

    let entry = null;
    if (!entryIdToCheck) {
        if (opts.allowNoEntry) return { session, user, entry: null, serverSession: null, assistScope: null };
        return ws.close(4002, "You need to provide the entryId or sessionId"), null;
    }
    if (entryIdToCheck) {
        entry = await Entry.findByPk(entryIdToCheck, { attributes: SHARED_ENTRY_ATTRIBUTES });
        if (!entry) return ws.close(4005, "Entry not found"), null;
        const accessResult = await validateEntryAccess(user.id, entry);
        if (!accessResult.valid) return ws.close(4005, "You don't have access to this entry"), null;
    }

    if (assist) {
        // D-3: ticket path — track this assist viewer as well (race-safe: registerAssistSocket
        // re-checks the assist state and closes the socket if it was revoked meanwhile).
        if (!remoteAssist.registerAssistSocket(assist.assistId, ws)) return null;
        ws.on("close", () => remoteAssist.unregisterAssistSocket(assist.assistId, ws));
        ws.on("error", () => remoteAssist.unregisterAssistSocket(assist.assistId, ws));
    }
    return { session, user, entry, serverSession, assistScope: assist || null };
};

module.exports = async (ws, req) => {
    const sharedAuth = await authenticateSharedSession(ws, req.query);
    if (sharedAuth) return sharedAuth;

    const assistAuth = await authenticateAssistJoin(ws, req.query);
    if (assistAuth) return assistAuth;

    const orgJoinAuth = await authenticateOrganizationJoin(ws, req.query);
    if (orgJoinAuth) return orgJoinAuth;

    let ticketAuth = null;
    if (req.query.ticket) {
        ticketAuth = await authenticateTicket(ws, req.query, req.url ? req.url.split("?")[0] : "");
        if (!ticketAuth) return null;
    }

    const baseAuth = ticketAuth || await authenticateWebSocket(ws, req.query);
    if (!baseAuth) return null;

    const { user, entry, session, serverSession } = baseAuth;
    let { identityId, connectionReason, containerId } = req.query;
    let directIdentity = null;

    if (serverSession) {
        if (serverSession.configuration?.identityId) identityId = serverSession.configuration.identityId;
        if (serverSession.configuration?.directIdentity) directIdentity = serverSession.configuration.directIdentity;
        if (serverSession.connectionReason) connectionReason = serverSession.connectionReason;
    }

    const integration = entry.integrationId ? await Integration.findByPk(entry.integrationId) : null;

    if (entry.organizationId) {
        const auditSettings = await getOrganizationAuditSettingsInternal(entry.organizationId);
        if (auditSettings?.requireConnectionReason && !connectionReason) {
            ws.close(4008, "Connection reason required");
            return null;
        }
    }

    // E3: assist viewer joins the consent owner's session — identity scope follows the assist owner.
    const identityScopeUserId = baseAuth.assistScope ? baseAuth.assistScope.ownerId : user.id;
    const result = await resolveIdentity(entry, identityId, directIdentity, identityScopeUserId);
    const identity = result?.identity !== undefined ? result.identity : result;

    if (result.accessDenied) {
        ws.close(4006, "You don't have access to this identity");
        return null;
    }

    if (result.requiresIdentity && !identity) {
        ws.close(4006, "Identity not found");
        return null;
    }

    await applyEffectiveEntryConfig(entry);

    // RA-hardening W-1: assist ticket joins must carry the shared-session flags, otherwise
    // term.js treats the viewer as a first-class owner (createWriteGuard -> () => true,
    // addWebSocket kind "owner") and the read-only guarantee is bypassed.
    if (baseAuth.assistScope) {
        return {
            entry,
            integration,
            identity,
            user,
            session,
            serverSession,
            isShared: true,
            isAssistJoin: true,
            shareWritable: false,
            assistScope: baseAuth.assistScope,
            containerId: containerId || "0",
            connectionReason: connectionReason || null,
            ipAddress: req.ip || req.socket?.remoteAddress || 'unknown',
            userAgent: req.headers['user-agent'] || 'unknown',
        };
    }

    return {
        entry,
        integration,
        identity,
        user,
        session,
        serverSession,
        containerId: containerId || "0",
        connectionReason: connectionReason || null,
        ipAddress: req.ip || req.socket?.remoteAddress || 'unknown',
        userAgent: req.headers['user-agent'] || 'unknown',
    };
};

module.exports.authenticateWebSocket = authenticateWebSocket;
module.exports.authenticateTicket = authenticateTicket;
module.exports.authenticateToken = authenticateToken;
