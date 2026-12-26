const Sequelize = require("sequelize");
const db = require("../utils/database");

// E1 Entry Access Grants: explicit resource assignment to accounts and permission groups.
// Subject types: "account" | "group". A grant row makes the entry VISIBLE to that subject;
// connect rights stay governed by CONNECT_* permissions (no auto-grant).
// Entries without any explicit restriction keep the legacy scope-based visibility.
module.exports = db.define("entry_shares", {
    entryId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        primaryKey: true,
        references: { model: "entries", key: "id" },
        onDelete: "CASCADE",
    },
    subjectType: {
        type: Sequelize.ENUM("account", "group"),
        allowNull: false,
        primaryKey: true,
    },
    subjectId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        primaryKey: true,
    },
    createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.NOW },
    updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.NOW },
}, {
    freezeTableName: true,
    timestamps: true,
});
