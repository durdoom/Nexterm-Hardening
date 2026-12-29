const SessionManager = require("../lib/SessionManager");
const Account = require("../models/Account");
const Entry = require("../models/Entry");
const Organization = require("../models/Organization");
const stateBroadcaster = require("../lib/StateBroadcaster");
const { ACCOUNT_VIEW_ATTRIBUTES, toAccountView } = require("../utils/accountView");
const { createAuditLog, createMandatoryAuditLog, AUDIT_ACTIONS } = require("./audit");
const { Permission } = require("../permissions/registry");
const { hasOrganizationPermission } = require("../utils/permission");
const logger = require("../utils/logger");

// Admin Session Control (ASC): org-scoped visibility and forced disconnect of
// other members' live sessions. Design: ADMIN_SESSION_CONTROL_DESIGN.md F10-F19.
// - listing requires org.sessions.view, disconnect requires org.sessions.control
// - self-disconnect via this API is FORBIDDEN in v1 (owner decision): use the
//   regular user session close; keeps the audit trail unambiguous about who forced whom.
// - disconnect uses the dedicated SessionManager.adminDisconnect() lifecycle
//   (F13: single mutex, reservation-before-send, close-ack correlation) with the
//   F18 status contract: 503 ENGINE_UNREACHABLE / 200 confirmed / 202 unconfirmed,
//   and WebSocket close code 4008 (admin disconnect), not 4018.
// - F15/F16: two-phase audit. The "requested" event is written BEFORE the command
//   is sent; if that write fails, the command is NOT sent and the session stays
//   untouched. The "result" event is written after the operation; if THAT write
//   fails, the actual operation result is still returned with auditResultFailed.

const serializeAdminSession = (session, entry, owner, organization) => ({
    id: session.sessionId,
    entryId: session.entryId,
    entryName: entry?.name || null,
    organizationId: organization.id,
    organizationName: organization.name,
    type: session.configuration?.type || null,
    renderer: session.configuration?.renderer || entry?.renderer || null,
    protocol: entry?.type || null,
    icon: entry?.icon || null,
    startedAt: session.createdAt,
    automated: session.automated,
    origin: session.origin || null,
    hibernated: session.isHibernated,
    owner: toAccountView(owner),
    participants: SessionManager.getParticipants(session.sessionId),
});

const listAdminSessions = async (accountId, organizationId) => {
    const organization = await Organization.findByPk(organizationId);
    if (!organization) return { code: 404, message: "Organization not found" };
    if (!(await hasOrganizationPermission(accountId, organizationId, Permission.ORG_SESSIONS_VIEW)))
        return { code: 403, message: "You don't have access to the live sessions of this organization" };

    // F11: exclude the requesting admin's own sessions - self view is served by
    // the regular live-session page; this endpoint is for OTHER members only.
    const sessions = [];
    for (const session of SessionManager.getOrganizationSessions(organizationId, accountId)) {
        sessions.push(session);
    }
    if (!sessions.length) return { sessions: [] };

    const [entries, owners] = await Promise.all([
        Entry.findAll({
            where: { id: [...new Set(sessions.map(s => s.entryId).filter(Boolean))] },
            attributes: ["id", "name", "type", "icon", "renderer"],
        }),
        Account.findAll({
            where: { id: [...new Set(sessions.map(s => s.accountId))] },
            attributes: ACCOUNT_VIEW_ATTRIBUTES,
        }),
    ]);
    const entryMap = new Map(entries.map(e => [e.id, e]));
    const ownerMap = new Map(owners.map(o => [o.id, o]));
    return {
        sessions: sessions.map(s => serializeAdminSession(s, entryMap.get(s.entryId), ownerMap.get(s.accountId), organization)),
    };
};

const disconnectAdminSession = async (accountId, organizationId, sessionId, { reason = null, ipAddress = null, userAgent = null, auditTimeoutMs = 5000 } = {}) => {
    const organization = await Organization.findByPk(organizationId);
    if (!organization) return { code: 404, message: "Organization not found" };
    if (!(await hasOrganizationPermission(accountId, organizationId, Permission.ORG_SESSIONS_TERMINATE)))
        return { code: 403, message: "You don't have permission to control live sessions of this organization" };

    const session = SessionManager.get(sessionId);
    if (!session) { return { code: 404, message: "Session not found", errorCode: "SESSION_NOT_FOUND" }; }
    if (session.organizationId !== organizationId) {
        // F10: a foreign session is indistinguishable from a missing one -
        // same 404 contract, no information leak about other organizations.
        return { code: 404, message: "Session not found", errorCode: "SESSION_NOT_FOUND" };
    }

    // F14 (owner decision): forcing your OWN session through this endpoint is forbidden.
    if (session.accountId === accountId)
        return { code: 400, message: "Use the regular session close to disconnect your own session", errorCode: "SELF_DISCONNECT_FORBIDDEN" };

    const owner = await Account.findByPk(session.accountId, { attributes: ACCOUNT_VIEW_ATTRIBUTES });
    const baseDetails = {
        sessionId, targetAccountId: session.accountId,
        targetUsername: owner ? toAccountView(owner).username : null,
        entryId: session.entryId, type: session.configuration?.type || null,
        reason: reason || null,
    };

    // F13/F15/F16: the lifecycle reservation is taken INSIDE
    // SessionManager.adminDisconnect; the mandatory "requested" audit record is
    // written via the beforeSend callback while the reservation is already held.
    // - remove-first: adminDisconnect returns 409 BEFORE beforeSend runs -> no
    //   spurious audit record about an admin request that never happened.
    // - admin-first: a concurrent remove() joins the running teardown.
    // - audit failure: reservation released, no command sent, session untouched.
    const outcome = await SessionManager.adminDisconnect(sessionId, {
        reason, adminAccountId: accountId, timeoutMs: auditTimeoutMs,
        beforeSend: async ({ sessionId: sid, reservationKind }) => {
            try {
                const owner2 = await Account.findByPk(session.accountId, { attributes: ACCOUNT_VIEW_ATTRIBUTES });
                const requestAuditId = await createMandatoryAuditLog({
                    accountId, organizationId, action: AUDIT_ACTIONS.ORG_SESSION_ADMIN_DISCONNECT_REQUESTED,
                    resource: "session", resourceId: null,
                    details: { sessionId: sid, reservationKind, targetAccountId: session.accountId,
                        targetUsername: owner2 ? toAccountView(owner2).username : null,
                        entryId: session.entryId, type: session.configuration?.type || null,
                        reason: reason || null },
                    ipAddress, userAgent, reason,
                });
                return { ok: Boolean(requestAuditId) };
            } catch (error) {
                logger.error("Admin disconnect: mandatory request audit failed, aborting", { sessionId: sid, error: error.message });
                return { ok: false };
            }
        },
    });


    // F16 phase 2: mandatory "result" audit record AFTER the operation.
    let auditResultFailed = false;
    try {
        const resultAuditId = await createAuditLog({
            accountId, organizationId, action: AUDIT_ACTIONS.ORG_SESSION_ADMIN_DISCONNECT_RESULT,
            resource: "session", resourceId: null,
            details: { ...baseDetails, result: outcome.code, sent: Boolean(outcome.sent), closed: Boolean(outcome.closed) },
            ipAddress, userAgent, reason,
        });
        if (!resultAuditId) throw new Error("audit write skipped or failed");
    } catch (error) {
        // Operation already happened; return the actual result and flag the audit failure.
        auditResultFailed = true;
        logger.error("Admin disconnect: result audit failed", { sessionId, error: error.message });
    }

    if (outcome.auditFailed) {
        return { code: 500, message: "Failed to record audit for disconnect; session left untouched" };
    }
    // Uniform HTTP contract: every non-200 outcome carries its errorCode plus the
    // send/close facts, so clients can branch without parsing messages.
    if (!outcome.code || outcome.code === 404) {
        // Covers "gone between controller check and SessionManager call" too.
        return { code: 404, message: "Session not found", errorCode: "SESSION_NOT_FOUND", sent: false, closed: false, auditResultFailed };
    }
    if (outcome.code === 503) {
        // F18: command never sent; do not claim the session was removed.
        return { code: 503, message: "Engine unreachable; session was not disconnected", errorCode: "ENGINE_UNREACHABLE", sent: false, closed: false, auditResultFailed };
    }
    if (outcome.code === 409) {
        return { code: 409, message: "Session is already terminating", errorCode: "SESSION_TERMINATING", sent: false, closed: false, auditResultFailed };
    }
    if (outcome.code === 202) {
        logger.warn("Admin disconnect unconfirmed within timeout", { sessionId, organizationId });
        return { code: 202, message: "Disconnect command sent; close confirmation not received within timeout", sent: true, closed: false, auditResultFailed };
    }

    logger.info("Admin forced session disconnect", { organizationId, accountId, sessionId, target: session.accountId, status: outcome.code });
    if (outcome.code !== 202) stateBroadcaster.broadcast("LIVE_SESSIONS", { organizationId });
    return outcome.code === 200
        ? { success: true, sent: true, closed: true, auditResultFailed }
        : { code: outcome.code, message: "Unexpected disconnect outcome", auditResultFailed };
};

module.exports = { listAdminSessions, disconnectAdminSession };
