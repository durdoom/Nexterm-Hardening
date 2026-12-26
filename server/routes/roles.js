const { Router } = require("express");
const Joi = require("joi");
const { route } = require("../utils/route");
const { requirePermission } = require("../middlewares/permission");
const { Permission } = require("../permissions/registry");
const roleController = require("../controllers/role");

const app = Router();

app.get("/managed-roles", requirePermission(Permission.PERMISSIONS_MANAGE), route({
    summary: "List managed roles",
    description: "Lists permission groups flagged as managed system roles (R1).",
}), async (req, res) => {
    res.json(await roleController.listManagedRoles());
});

app.get("/managed-roles/:id/members", requirePermission(Permission.PERMISSIONS_MANAGE), route({
    summary: "List members of a managed role",
}), async (req, res) => {
    res.json(await roleController.listRoleMembers(req.params.id));
});

app.put("/users/:accountId/primary-role", requirePermission(Permission.PERMISSIONS_MANAGE), route({
    summary: "Assign the primary managed role of a user (R1)",
    description: "Atomically replaces the user's primary managed role. ACCESS-* and Level-2 memberships are preserved. Self-assignment and RBAC Administrator delegation rules enforced server-side.",
    body: Joi.object({ roleId: Joi.number().integer().required() }),
}), async (req, res) => {
    const result = await roleController.assignPrimaryRole({
        caller: { id: req.user.id, permissions: req.permissions?.permissions, isAdmin: req.permissions?.isAdmin },
        targetAccountId: req.params.accountId,
        roleId: req.body.roleId,
        ipAddress: req.ip, userAgent: req.headers["user-agent"],
    });
    if (result.code) return res.status(result.code).json({ message: result.message });
    res.json(result);
});

app.get("/role-audit", requirePermission(Permission.PERMISSIONS_MANAGE), route({
    summary: "Role assignment audit log (R1)",
    query: Joi.object({ accountId: Joi.number().integer() }),
}), async (req, res) => {
    res.json(await roleController.getRoleAuditLog(req.query.accountId));
});

module.exports = app;
