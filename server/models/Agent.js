const Sequelize = require("sequelize");
const db = require("../utils/database");
const crypto = require("crypto");

const CODE_CHARSET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const generateEnrollCode = () => {
    let code = "";
    for (let i = 0; i < 8; i++) {
        if (i === 4) code += "-";
        code += CODE_CHARSET[crypto.randomInt(CODE_CHARSET.length)];
    }
    return code;
};

module.exports = db.define("agents", {
    name: {
        type: Sequelize.STRING,
        allowNull: false,
    },
    organizationId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: "organizations", key: "id" },
        onDelete: "CASCADE",
    },
    createdByAccountId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: "accounts", key: "id" },
        onDelete: "SET NULL",
    },
    enrollCodeHash: {
        type: Sequelize.STRING(64),
        allowNull: false,
        unique: true,
    },
    tokenHash: {
        type: Sequelize.STRING(64),
        allowNull: true,
        unique: true,
    },
    hostname: {
        type: Sequelize.STRING(255),
        allowNull: true,
    },
    os: {
        type: Sequelize.STRING(64),
        allowNull: true,
    },
    agentVersion: {
        type: Sequelize.STRING(32),
        allowNull: true,
    },
    status: {
        type: Sequelize.STRING(16),
        allowNull: false,
        defaultValue: "pending",
    },
    boundEntryId: {
        type: Sequelize.INTEGER,
        allowNull: true,
    },
    lastSeenAt: {
        type: Sequelize.DATE,
        allowNull: true,
    },
    enrolledAt: {
        type: Sequelize.DATE,
        allowNull: true,
    },
    codeExpiresAt: {
        type: Sequelize.DATE,
        allowNull: false,
    },
}, { freezeTableName: true, timestamps: true });

module.exports.generateEnrollCode = generateEnrollCode;
