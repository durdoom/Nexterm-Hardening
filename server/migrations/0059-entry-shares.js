const { DataTypes } = require("sequelize");

// E1: explicit entry access grants for accounts and permission groups.
module.exports = {
    async up(queryInterface) {
        const tables = await queryInterface.showAllTables();
        if (tables.includes("entry_shares")) return;
        await queryInterface.createTable("entry_shares", {
            entryId: {
                type: DataTypes.INTEGER, allowNull: false, primaryKey: true,
                references: { model: "entries", key: "id" }, onDelete: "CASCADE",
            },
            subjectType: { type: DataTypes.ENUM("account", "group"), allowNull: false, primaryKey: true },
            subjectId: { type: DataTypes.INTEGER, allowNull: false, primaryKey: true },
            createdAt: { type: DataTypes.DATE, allowNull: false },
            updatedAt: { type: DataTypes.DATE, allowNull: false },
        });
        await queryInterface.addIndex("entry_shares", ["subjectType", "subjectId"]);
    },

    async down(queryInterface) {
        try { await queryInterface.dropTable("entry_shares"); } catch (e) { /* absent */ }
    },
};
