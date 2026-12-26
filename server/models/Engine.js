const Sequelize = require("sequelize");
const db = require("../utils/database");

module.exports = db.define("engines", {
        name: {
            type: Sequelize.STRING,
            allowNull: false,
        },
        registrationTokenHash: {
            type: Sequelize.STRING(64),
            allowNull: true,
            unique: true,
        },
        lastConnectedAt: {
            type: Sequelize.DATE,
            allowNull: true,
        },
        isLocal: {
            type: Sequelize.BOOLEAN,
            allowNull: false,
            defaultValue: false,
        },
        tokenIssuedAt: {
            type: Sequelize.DATE,
            allowNull: true,
        },
        tokenExpiresAt: {
            type: Sequelize.DATE,
            allowNull: true,
        },
        status: {
            type: Sequelize.STRING(16),
            allowNull: false,
            defaultValue: 'active',
        },
        boundAsset: {
            type: Sequelize.STRING(255),
            allowNull: true,
        },
    },
    { freezeTableName: true, timestamps: true },
);
