
const { DataTypes } = require("sequelize");

// Agent Telemetry & Health: persisted state-transition history.
// One row per computed state change (online/offline/degraded) + reason.
// No session content, no PII - operational telemetry only.
module.exports = {
    async up(queryInterface) {
        const tables = await queryInterface.showAllTables();
        if (!tables.includes("agent_state_history")) {
            await queryInterface.createTable("agent_state_history", {
                id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
                agentId: {
                    type: DataTypes.INTEGER, allowNull: false,
                    references: { model: "agents", key: "id" }, onDelete: "CASCADE",
                },
                organizationId: { type: DataTypes.INTEGER, allowNull: false },
                state: { type: DataTypes.STRING(16), allowNull: false }, // online | offline | degraded
                reason: { type: DataTypes.STRING(32), allowNull: true }, // heartbeat | stale | version_mismatch | agent_deleted
                agentVersion: { type: DataTypes.STRING(32), allowNull: true },
                createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
            }, { freezeTableName: true });
        }
        // Repair partially-created schema: each index independently.
        const indexes = await queryInterface.showIndex("agent_state_history");
        const names = new Set(indexes.map((i) => i.name));
        if (!names.has("agent_state_history_agent_idx"))
            await queryInterface.addIndex("agent_state_history", ["agentId", "createdAt"], { name: "agent_state_history_agent_idx" });
        if (!names.has("agent_state_history_org_idx"))
            await queryInterface.addIndex("agent_state_history", ["organizationId"], { name: "agent_state_history_org_idx" });
    },
    async down(queryInterface) {
        const tables = await queryInterface.showAllTables();
        if (tables.includes("agent_state_history")) await queryInterface.dropTable("agent_state_history");
    },
};
