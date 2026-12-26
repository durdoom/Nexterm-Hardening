const Sequelize = require("sequelize");
const db = require("../utils/database");

module.exports = db.define("permission_groups", {
    name: {
        type: Sequelize.STRING,
        allowNull: false,
    },
    color: {
        type: Sequelize.STRING,
        allowNull: false,
        defaultValue: "#314BD3",
    },
    isDefault: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
    },
    isAdmin: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
    },
    isManagedRole: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
    },
    roleCode: {
        type: Sequelize.STRING(50),
        allowNull: true,
        unique: true,
    },
    roleSortOrder: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
    },
    sortOrder: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
    },
}, { freezeTableName: true, createdAt: false, updatedAt: false });
