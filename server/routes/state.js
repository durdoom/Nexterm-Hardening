const Session = require("../models/Session");
const { findActiveSession } = require("../utils/loginSession");
const Account = require("../models/Account");
const stateBroadcaster = require("../lib/StateBroadcaster");
const { isGuestExpired } = require("../utils/demoMode");

const wsAuth = require("../middlewares/wsAuth");

module.exports = async (ws, req) => {
    const { sessionToken, ticket, tabId, browserId } = req.query;

    // Ticket-first (client no longer sends sessionToken in the query string);
    // fall back to raw sessionToken for legacy clients.
    let auth = null;
    if (ticket) {
        auth = await wsAuth.authenticateTicket(ws, req.query, req.path, { allowNoEntry: true });
    } else if (sessionToken) {
        auth = await wsAuth.authenticateToken(ws, sessionToken);
    } else {
        return ws.close(4001, "Missing ticket or sessionToken");
    }
    if (!auth) return;

    const { session, user } = auth;

    const conn = { ws, tabId: tabId || null, browserId: browserId || null, sessionId: session.id };
    stateBroadcaster.register(user.id, session.id, ws, tabId || null, browserId || null);
    stateBroadcaster.sendAllStateToConnection(user.id, conn).catch(() => {});

    ws.on("message", async (msg) => {
        try {
            const { action, type } = JSON.parse(msg);
            if (action === "refresh") {
                type ? stateBroadcaster.sendStateToConnection(user.id, conn, type) : stateBroadcaster.sendAllStateToConnection(user.id, conn);
            }
        } catch {}
    });

    ws.on("close", () => stateBroadcaster.unregister(user.id, ws));
    ws.on("error", () => stateBroadcaster.unregister(user.id, ws));
};
