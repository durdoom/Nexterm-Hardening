const { Op } = require("sequelize");
const PermissionGroup = require("../models/PermissionGroup");
const GroupMember = require("../models/GroupMember");
const GroupPermission = require("../models/GroupPermission");
const RoleAuditLog = require("../models/RoleAuditLog");
const Account = require("../models/Account");
const sequelize = require("../utils/database");
const logger = require("../utils/logger");

// R1 (fix): managed-role assignment with the approved narrow exception.
// Policy is keyed off permission_groups.roleCode (immutable system code), never
// the display name. Assignment rules:
//  - caller must be isAdmin OR hold the RBAC Administrator role (roleCode rbac-admin);
//    permissions.manage alone is NOT sufficient;
//  - self-assignment of any role is forbidden;
//  - ROLE-RBAC-ADMIN is assignable by isAdmin only;
//  - narrow R1 exception: the RBAC Administrator may assign employee,
//    tech-support, sysadmin to a THIRD PARTY even when the role\'s allow-set
//    exceeds the caller\'s own permissions (approved v1.5 delegation);
//  - beyond-caller ceiling stays in force everywhere else;
//  - audit row is written INSIDE the role-change transaction; audit failure
//    rolls the membership change back.

const ROLE_CODES = Object.freeze({
    EMPLOYEE: "employee",
    TECH_SUPPORT: "tech-support",
    SYSADMIN: "sysadmin",
    RBAC_ADMIN: "rbac-admin",
});

// v1.5 R1 exception scope: roles RBAC Administrator may assign to third parties
const RBAC_DELEGATABLE_CODES = new Set([ROLE_CODES.EMPLOYEE, ROLE_CODES.TECH_SUPPORT, ROLE_CODES.SYSADMIN]);

const SELF_ASSIGN_FORBIDDEN = { code: 403, message: "Self-assignment of roles is not allowed" };
const RBAC_ROLE_FORBIDDEN = { code: 403, message: "Only administrators can assign the RBAC Administrator role" };
const NOT_ROLE_MANAGER = { code: 403, message: "Only the RBAC Administrator or an administrator can assign roles" };

const roleAllowsBeyondCaller = (isAdmin, role) =>
    !isAdmin && !RBAC_DELEGATABLE_CODES.has(role.roleCode);

const listManagedRoles = async () => {
    const roles = await PermissionGroup.findAll({
        where: { isManagedRole: true },
        order: [["roleSortOrder", "ASC"], ["id", "ASC"]],
    });
    return roles.map((g) => ({
        id: g.id, name: g.name, roleCode: g.roleCode || null, color: g.color,
        roleSortOrder: g.roleSortOrder,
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

const getRoleCodes = async (accountId) => {
    const memberships = await GroupMember.findAll({ where: { accountId } });
    if (!memberships.length) return [];
    const roles = await PermissionGroup.findAll({
        where: { id: { [Op.in]: memberships.map((m) => m.groupId) }, isManagedRole: true },
    });
    return roles.map((r) => r.roleCode).filter(Boolean);
};

// mirror of the beyond-caller ceiling for the non-exception path
const groupGrantsBeyondCaller = async (isAdmin, caller, groupId) => {
    if (isAdmin) return false;
    const rows = await GroupPermission.findAll({ where: { groupId, value: "allow" } });
    return rows.some((row) => !caller?.permissions?.includes(row.permission));
};

const primaryRoleOf = async (accountId) => {
    const memberships = await GroupMember.findAll({ where: { accountId } });
    if (!memberships.length) return null;
    const roles = await PermissionGroup.findAll({ where: { id: { [Op.in]: memberships.map((m) => m.groupId) }, isManagedRole: true } });
    if (!roles.length) return null;
    roles.sort((a, b) => (a.roleSortOrder - b.roleSortOrder) || (a.id - b.id));
    return roles[0];
};

const assignPrimaryRole = async ({ caller, targetAccountId, roleId, ipAddress, userAgent }) => {
    // never trust a request-supplied flag: resolve isAdmin from group membership
    const adminGroupIds = (await PermissionGroup.findAll({ where: { isAdmin: true }, attributes: ["id"] })).map((g) => g.id);
    const isAdmin = adminGroupIds.length > 0 &&
        (await GroupMember.count({ where: { accountId: caller.id, groupId: { [Op.in]: adminGroupIds } } })) > 0;

    if (!isAdmin && !caller?.permissions?.includes("permissions.manage")) return { code: 403, message: "Forbidden" };

    const account = await Account.findByPk(targetAccountId);
    if (!account) return { code: 404, message: "Account not found" };

    const role = await PermissionGroup.findOne({ where: { id: roleId, isManagedRole: true } });
    if (!role) return { code: 404, message: "Managed role not found" };

    // (3) identity of the caller by role membership, not permissions alone:
    // permissions.manage holders without the RBAC Administrator role cannot assign.
    // isAdmin was already resolved structurally above (group membership), never
    // from a request-supplied flag.
    const callerRoleCodes = isAdmin ? [] : await getRoleCodes(caller.id);
    const callerIsRbacAdmin = isAdmin || callerRoleCodes.includes(ROLE_CODES.RBAC_ADMIN);
    if (!callerIsRbacAdmin) return NOT_ROLE_MANAGER;

    if (Number(targetAccountId) === Number(caller.id)) return SELF_ASSIGN_FORBIDDEN;

    const roleCode = role.roleCode || null;
    if (role.isAdmin || roleCode === ROLE_CODES.RBAC_ADMIN) {
        if (!isAdmin) return RBAC_ROLE_FORBIDDEN;
    }

    const memberships = await GroupMember.findAll({ where: { accountId: targetAccountId } });
    const roleIds = (await PermissionGroup.findAll({ where: { isManagedRole: true }, attributes: ["id"] })).map((g) => g.id);
    const previousGroupIds = memberships.map((m) => m.groupId);
    const currentPrimary = await primaryRoleOf(targetAccountId);
    const others = previousGroupIds.filter((id) => !roleIds.includes(id)); // ACCESS-* and Level-2 stay untouched

    // narrow v1.5 exception: RBAC admin -> third party, delegatable codes only;
    // otherwise the beyond-caller ceiling applies unchanged (isAdmin exempt,
    // resolved structurally above rather than from the request flag)
    // R1-fix3: only the structurally resolved isAdmin governs the ceiling;
    // a request-supplied isAdmin flag never exempts the caller
    if (roleAllowsBeyondCaller(isAdmin, role) && (await groupGrantsBeyondCaller(isAdmin, caller, roleId)))
        return { code: 403, message: "You can only grant permissions that you hold yourself" };

    const auditRows = [];
    await sequelize.transaction(async (transaction) => {
        await GroupMember.destroy({
            where: { accountId: targetAccountId, groupId: { [Op.in]: roleIds } },
            transaction,
        });
        // ACCESS-* and Level-2 memberships were never deleted; only the primary role is swapped
        await GroupMember.create({ groupId: roleId, accountId: targetAccountId }, { transaction });

        // (4) audit inside the transaction: audit failure rolls the change back
        await RoleAuditLog.create({
            actorId: caller.id, targetId: Number(targetAccountId),
            action: currentPrimary && currentPrimary.id !== roleId ? "role.changed" : "role.assigned",
            previousGroupIds, newGroupIds: [...others, roleId],
            ipAddress: ipAddress || null, userAgent: userAgent || null,
            createdAt: new Date(),
        }, { transaction });
    });

    logger.system("Managed role assignment", { actorId: caller.id, targetId: Number(targetAccountId), roleCode, roleId });

    return {
        accountId: Number(targetAccountId),
        previousPrimaryRole: currentPrimary ? currentPrimary.id : null,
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
    listManagedRoles, listRoleMembers, assignPrimaryRole, getRoleAuditLog, getRoleCodes,
    ROLE_CODES, RBAC_DELEGATABLE_CODES,
    SELF_ASSIGN_FORBIDDEN, RBAC_ROLE_FORBIDDEN, NOT_ROLE_MANAGER,
};
