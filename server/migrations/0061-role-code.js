const { DataTypes } = require("sequelize");

// R1-fix: immutable role code for managed roles. Policy checks key off roleCode,
// not the display name (renaming a group must not change policy outcomes).
const CODE_BY_NAME = {
    "ROLE-EMPLOYEE": "employee",
    "ROLE-TECH-SUPPORT": "tech-support",
    "ROLE-SYSADMIN": "sysadmin",
    "ROLE-RBAC-ADMIN": "rbac-admin",
};

module.exports = {
    async up(queryInterface) {
        const tables = await queryInterface.showAllTables();
        if (!tables.includes("permission_groups")) throw new Error("permission_groups table missing");
        const columns = await queryInterface.describeTable("permission_groups");
        if (!columns.roleCode) {
            await queryInterface.addColumn("permission_groups", "roleCode", {
                type: DataTypes.STRING(50), allowNull: true,
            });
            await queryInterface.addIndex("permission_groups", ["roleCode"], {
                unique: true, name: "permission_groups_role_code_unique",
            });
        }
        for (const [name, code] of Object.entries(CODE_BY_NAME)) {
            await queryInterface.sequelize.query(
                "UPDATE permission_groups SET roleCode = :code WHERE name = :name AND roleCode IS NULL",
                { replacements: { code, name } });
        }
    },
    async down(queryInterface) {
        const columns = await queryInterface.describeTable("permission_groups");
        if (columns.roleCode) await queryInterface.removeColumn("permission_groups", "roleCode");
    },
};
