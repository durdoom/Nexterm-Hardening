const { DataTypes } = require("sequelize");

// R1: managed roles - which permission groups are system ROLE groups, and
// append-only audit of role changes. isManagedRole groups are the only groups
// delegatable through the role-assignment API.
module.exports = {
    async up(queryInterface) {
        const tables = await queryInterface.showAllTables();
        if (!tables.includes("permission_groups")) throw new Error("permission_groups table missing");

        const columns = await queryInterface.describeTable("permission_groups");
        if (!columns.isManagedRole)
            await queryInterface.addColumn("permission_groups", "isManagedRole", {
                type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false,
            });
        if (!columns.roleSortOrder)
            await queryInterface.addColumn("permission_groups", "roleSortOrder", {
                type: DataTypes.INTEGER, allowNull: false, defaultValue: 0,
            });

        await queryInterface.createTable("role_audit_logs", {
            id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
            actorId: { type: DataTypes.INTEGER, allowNull: false },
            targetId: { type: DataTypes.INTEGER, allowNull: false },
            action: { type: DataTypes.STRING, allowNull: false },
            previousGroupIds: { type: DataTypes.JSON, allowNull: true },
            newGroupIds: { type: DataTypes.JSON, allowNull: true },
            ipAddress: { type: DataTypes.STRING, allowNull: true },
            userAgent: { type: DataTypes.STRING, allowNull: true },
            createdAt: { type: DataTypes.DATE, allowNull: false },
        });
        await queryInterface.addIndex("role_audit_logs", ["targetId", "createdAt"]);
    },

    async down(queryInterface) {
        const tables = await queryInterface.showAllTables();
        if (tables.includes("role_audit_logs")) await queryInterface.dropTable("role_audit_logs");
        const columns = await queryInterface.describeTable("permission_groups");
        if (columns.roleSortOrder) await queryInterface.removeColumn("permission_groups", "roleSortOrder");
        if (columns.isManagedRole) await queryInterface.removeColumn("permission_groups", "isManagedRole");
    },
};
