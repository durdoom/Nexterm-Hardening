const { Router } = require("express");
const Joi = require("joi");
const { route } = require("../utils/route");
const { requireOrgPermission } = require("../middlewares/permission");
const { authenticate } = require("../middlewares/auth");
const { Permission } = require("../permissions/registry");
const { listAdminSessions, disconnectAdminSession } = require("../controllers/adminSession");
const logger = require("../utils/logger");

const app = Router();

// Admin Session Control (ASC), design F10-F19. Mounted at /api/admin/sessions.
const orgFromQuery = (req) => req.query.organizationId;

app.get("/", authenticate, requireOrgPermission(Permission.ORG_SESSIONS_VIEW, orgFromQuery), route({
    summary: "List organization live sessions",
    description: "Lists active live sessions of the organization owned by OTHER members (self sessions excluded). Requires org.sessions.view.",
    query: Joi.object({
        organizationId: Joi.number().integer().positive().required(),
    }),
}), async (req, res) => {
    try {
        const result = await listAdminSessions(req.user.id, parseInt(req.query.organizationId, 10));
        if (result.code) return res.status(result.code).json({ message: result.message, auditResultFailed: Boolean(result.auditResultFailed) });
        res.json(result);
    } catch (error) {
        logger.error("Admin session list failed", { error: error.message });
        res.status(500).json({ message: "Failed to list organization sessions" });
    }
});

app.post("/:id/disconnect", requireOrgPermission(Permission.ORG_SESSIONS_TERMINATE, orgFromQuery), route({
    summary: "Force-disconnect an organization session",
    description: "Forcefully terminates another member's live session of this organization. Requires org.sessions.terminate and a reason. Self-disconnect is rejected.",
    query: Joi.object({
        organizationId: Joi.number().integer().positive().required(),
    }),
    body: Joi.object({
        reason: Joi.string().min(3).max(500).required(),
    }),
}), async (req, res) => {
    try {
        const result = await disconnectAdminSession(req.user.id, parseInt(req.query.organizationId, 10), req.params.id, {
            reason: req.body.reason, ipAddress: req.ip, userAgent: req.get("user-agent"),
        });
        // Preserve the full result contract on non-200 responses too
        // (auditResultFailed travels with 202/409/503/etc., not only 200).
        if (result.code) {
            const body = { message: result.message };
            for (const k of ["auditResultFailed", "sent", "closed", "errorCode"]) {
                if (result[k] !== undefined) body[k] = result[k];
            }
            return res.status(result.code).json(body);
        }
        res.json(result);
    } catch (error) {
        logger.error("Admin session disconnect failed", { error: error.message });
        res.status(500).json({ message: "Failed to disconnect session" });
    }
});

module.exports = app;
