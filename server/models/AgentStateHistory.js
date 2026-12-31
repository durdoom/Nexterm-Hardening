const Sequelize = require("sequelize");
const db = require("../utils/database");

module.exports = db.define("agent_state_history", {
    id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
    agentId: { type: Sequelize.INTEGER, allowNull: false },
    organizationId: { type: Sequelize.INTEGER, allowNull: false },
    state: { type: Sequelize.STRING(16), allowNull: false },
    reason: { type: Sequelize.STRING(32), allowNull: true },
    agentVersion: { type: Sequelize.STRING(32), allowNull: true },
    createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.NOW },
}, { freezeTableName: true, timestamps: false });
