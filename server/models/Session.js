const Sequelize = require("sequelize");
const db = require("../utils/database");
const crypto = require("crypto");

const hashSessionToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");

module.exports = db.define("sessions", {
    accountId: {
        type: Sequelize.INTEGER,
        allowNull: false,
    },
    token: {
        type: Sequelize.VIRTUAL,
    },
    tokenHash: {
        type: Sequelize.STRING(64),
        allowNull: false,
    },
    ip: {
        type: Sequelize.STRING,
        allowNull: false,
    },
    userAgent: {
        type: Sequelize.STRING,
        allowNull: false,
    },
    lastActivity: {
        type: Sequelize.DATE,
        defaultValue: Sequelize.NOW,
    },
    createdAt: {
        type: Sequelize.DATE,
        defaultValue: Sequelize.NOW,
    },
    expiresAt: {
        type: Sequelize.DATE,
        allowNull: true,
    },
    oidcProviderId: {
        type: Sequelize.INTEGER,
        allowNull: true,
    },
    oidcIdTokenEncrypted: {
        type: Sequelize.TEXT,
        allowNull: true,
    },
    oidcIdTokenIV: {
        type: Sequelize.STRING,
        allowNull: true,
    },
    oidcIdTokenAuthTag: {
        type: Sequelize.STRING,
        allowNull: true,
    },
}, {
    freezeTableName: true,
    createdAt: false,
    updatedAt: false,
    hooks: {
        beforeValidate: (session) => {
            if (session.tokenHash) return;
            const token = crypto.randomBytes(48).toString("hex");
            session.setDataValue("token", token);
            session.setDataValue("tokenHash", hashSessionToken(token));
        },
        afterCreate: async (session) => {
            // M9: per-user session cap — evict oldest sessions beyond MAX_SESSIONS_PER_USER.
            const cap = parseInt(process.env.MAX_SESSIONS_PER_USER || "10", 10);
            if (!Number.isFinite(cap) || cap <= 0) return;
            try {
                const active = await module.exports.findAll({
                    where: {
                        accountId: session.accountId,
                        [Sequelize.Op.or]: [
                            { expiresAt: null },
                            { expiresAt: { [Sequelize.Op.gt]: new Date() } },
                        ],
                    },
                    order: [["createdAt", "ASC"]],
                });
                if (active.length <= cap) return;
                const toEvict = active.slice(0, active.length - cap);
                await module.exports.destroy({ where: { id: toEvict.map(s => s.id) } });
            } catch (err) {
                // Не валим логин из-за ошибки капа.
                console.error("Session cap enforcement failed:", err.message);
            }
        },
    },
});

module.exports.hashSessionToken = hashSessionToken;
