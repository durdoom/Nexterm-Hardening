const Sequelize = require("sequelize");
const db = require("../utils/database");

// R1: append-only audit of role assignments and primary-role changes.
module.exports = db.define("role_audit_logs", {
    actorId: { type: Sequelize.INTEGER, allowNull: false },
    targetId: { type: Sequelize.INTEGER, allowNull: false },
    action: { type: Sequelize.STRING, allowNull: false },
    previousGroupIds: { type: Sequelize.JSON, allowNull: true },
    newGroupIds: { type: Sequelize.JSON, allowNull: true },
    ipAddress: { type: Sequelize.STRING, allowNull: true },
    userAgent: { type: Sequelize.STRING, allowNull: true },
}, { freezeTableName: true, updatedAt: false });
