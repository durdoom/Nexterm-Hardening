const PermissionGroup = require("../models/PermissionGroup");
const GroupMember = require("../models/GroupMember");
const RoleAuditLog = require("../models/RoleAuditLog");
const Account = require("../models/Account");
const sequelize = require("../utils/database");
const { Op } = require("sequelize");
const GroupPermission = require("../models/GroupPermission");
// mirror of permission.js ceiling: joining a group grants its permissions,
// so assignment is held to the same beyond-caller limit as a direct grant
const groupsGrantBeyondCaller = async (caller, groupIds) => {
    if (caller?.isAdmin || !groupIds.length) return false;
    const rows = await GroupPermission.findAll({ where: { groupId: { [Op.in]: groupIds }, value: "allow" } });
    return rows.some((row) => row.value === "allow" && !caller?.permissions?.includes(row.permission));
};

// R1: managed-role assignment. Roles are permission groups flagged isManagedRole
// (composition changes only via isAdmin on /permissions API). Assignment rules:
//  - caller needs permissions.manage;
//  - self-assignment of any role is forbidden;
//  - RBAC Administrator (ROLE-RBAC-ADMIN) may only be assigned by isAdmin;
//  - assignment of roles whose allow-set exceeds the caller's own permissions
//    is rejected by the existing beyond-caller ceiling;
//  - every change is written to role_audit_logs (append-only).

const ROLE_ASSIGN_FORBIDDEN = { code: 403, message: "You cannot manage this role" };
const SELF_ASSIGN_FORBIDDEN = { code: 403, message: "Self-assignment of roles is not allowed" };
const RBAC_ROLE_FORBIDDEN = { code: 403, message: "Only administrators can assign the RBAC Administrator role" };

const listManagedRoles = async () => {
    const roles = await PermissionGroup.findAll({
        where: { isManagedRole: true },
        order: [["roleSortOrder", "ASC"], ["id", "ASC"]],
    });
    return roles.map((g) => ({
        id: g.id, name: g.name, color: g.color, roleSortOrder: g.roleSortOrder, memberCount: null,
    }));
};

const listRoleMembers = async (roleId) => {
    const group = await PermissionGroup.findOne({ where: { id: roleId, isManagedRole: true } });
    if (!group) return { code: 404, message: "Managed role not found" };

    const members = await GroupMember.findAll({ where: { groupId: roleId } });
    const accounts = await Account.findAll({
        where: { id: { [Op.in]: members.map((m) => m.accountId) } },
        attributes: ["id", "username", "firstName", "lastName"],
    });
    return accounts.map((a) => ({ accountId: a.id, username: a.username, firstName: a.firstName, lastName: a.lastName }));
};

const auditRoleChange = async ({ actorId, targetId, action, previousGroupIds, newGroupIds, ipAddress, userAgent }) => {
    try {
        await RoleAuditLog.create({
            actorId, targetId, action,
            previousGroupIds: previousGroupIds || null,
            newGroupIds: newGroupIds || null,
            ipAddress: ipAddress || null, userAgent: userAgent || null,
            createdAt: new Date(),
        });
    } catch (error) {
        // audit failure must never silently pass unnoticed
        console.error("role audit write failed:", error.message);
        throw error;
    }
};

const primaryRoleOf = async (accountId) => {
    const memberships = await GroupMember.findAll({ where: { accountId } });
    if (!memberships.length) return null;
    const roles = await PermissionGroup.findAll({ where: { id: { [Op.in]: memberships.map((m) => m.groupId) }, isManagedRole: true } });
    if (!roles.length) return null;
    roles.sort((a, b) => (a.roleSortOrder - b.roleSortOrder) || (a.id - b.id));
    return roles[0].id;
};

// Atomic primary-role change: keeps all non-role memberships intact, removes
// exactly the current primary role and adds the new one, in one transaction.
const assignPrimaryRole = async ({ caller, targetAccountId, roleId, ipAddress, userAgent }) => {
    if (!caller || !caller.permissions?.includes("permissions.manage")) return { code: 403, message: "Forbidden" };

    const account = await Account.findByPk(targetAccountId);
    if (!account) return { code: 404, message: "Account not found" };

    const role = await PermissionGroup.findOne({ where: { id: roleId, isManagedRole: true } });
    if (!role) return { code: 404, message: "Managed role not found" };

    if (Number(targetAccountId) === Number(caller.id)) return SELF_ASSIGN_FORBIDDEN;
    if (role.isAdmin) return ROLE_ASSIGN_FORBIDDEN;

    // RBAC Administrator role: isAdmin-only assignment (admin group membership checked structurally)
    const adminGroupIds = (await PermissionGroup.findAll({ where: { isAdmin: true } })).map((g) => g.id);
    const callerIsAdmin = caller.isAdmin || (await GroupMember.count({ where: { accountId: caller.id, groupId: { [Op.in]: adminGroupIds } } })) > 0;
    if (!callerIsAdmin && /RBAC-ADMIN/i.test(role.name)) return RBAC_ROLE_FORBIDDEN;

    const memberships = await GroupMember.findAll({ where: { accountId: targetAccountId } });
    const roleIds = (await PermissionGroup.findAll({ where: { isManagedRole: true }, attributes: ["id"] })).map((g) => g.id);
    const previousGroupIds = memberships.map((m) => m.groupId);

    const currentPrimary = await primaryRoleOf(targetAccountId);
    const others = previousGroupIds.filter((id) => !roleIds.includes(id)); // ACCESS-группы и Level-2 остаются нетронутыми

    const addedIds = [roleId].filter((id) => !previousGroupIds.includes(id));
    if (await groupsGrantBeyondCaller(caller, addedIds)) return { code: 403, message: "You can only grant permissions that you hold yourself" };

    await sequelize.transaction(async (transaction) => {
        await GroupMember.destroy({
            where: { accountId: targetAccountId, groupId: { [Op.in]: roleIds } },
            transaction,
        });
        // ACCESS-* and Level-2 memberships were never deleted, so nothing to re-create
        await GroupMember.create({ groupId: roleId, accountId: targetAccountId }, { transaction });
    });

    await auditRoleChange({
        actorId: caller.id, targetId: targetAccountId,
        action: currentPrimary && currentPrimary !== roleId ? "role.changed" : "role.assigned",
        previousGroupIds, newGroupIds: [...others, roleId],
        ipAddress, userAgent,
    });

    return {
        accountId: Number(targetAccountId),
        previousPrimaryRole: currentPrimary,
        primaryRole: roleId,
        untouchedGroupIds: others,
        success: true,
    };
};

const getRoleAuditLog = async (accountId) => {
    const rows = await RoleAuditLog.findAll({
        where: accountId ? { targetId: accountId } : {},
        order: [["id", "DESC"]],
        limit: 200,
    });
    return rows.map((r) => ({
        id: r.id, actorId: r.actorId, targetId: r.targetId, action: r.action,
        previousGroupIds: r.previousGroupIds, newGroupIds: r.newGroupIds,
        ipAddress: r.ipAddress, createdAt: r.createdAt,
    }));
};

module.exports = {
    listManagedRoles, listRoleMembers, assignPrimaryRole, getRoleAuditLog, auditRoleChange,
    SELF_ASSIGN_FORBIDDEN, RBAC_ROLE_FORBIDDEN,
};
