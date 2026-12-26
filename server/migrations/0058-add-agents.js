const { DataTypes } = require("sequelize");

// Safe agent enrollment (lab MVP): enrollment codes, hashed agent tokens, asset binding, heartbeat.
module.exports = {
    async up(queryInterface) {
        const tables = await queryInterface.showAllTables();
        if (tables.includes("agents")) return;
        await queryInterface.createTable("agents", {
            id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
            name: { type: DataTypes.STRING, allowNull: false },
            enrollCodeHash: { type: DataTypes.STRING(64), allowNull: false, unique: true },
            tokenHash: { type: DataTypes.STRING(64), allowNull: true, unique: true },
            hostname: { type: DataTypes.STRING(255), allowNull: true },
            os: { type: DataTypes.STRING(64), allowNull: true },
            agentVersion: { type: DataTypes.STRING(32), allowNull: true },
            status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "pending" },
            boundEntryId: { type: DataTypes.INTEGER, allowNull: true },
            lastSeenAt: { type: DataTypes.DATE, allowNull: true },
            enrolledAt: { type: DataTypes.DATE, allowNull: true },
            codeExpiresAt: { type: DataTypes.DATE, allowNull: false },
            createdAt: { type: DataTypes.DATE, allowNull: false },
            updatedAt: { type: DataTypes.DATE, allowNull: false },
        });
        await queryInterface.addIndex("agents", ["enrollCodeHash"], { unique: true });
        await queryInterface.addIndex("agents", ["tokenHash"], { unique: true });
    },

    async down(queryInterface) {
        try { await queryInterface.dropTable("agents"); } catch (e) { /* absent */ }
    },
};
