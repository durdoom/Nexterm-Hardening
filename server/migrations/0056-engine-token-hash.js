const crypto = require("crypto");
const { DataTypes } = require("sequelize");

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

module.exports = {
    async up(queryInterface) {
        const qi = queryInterface;
        const select = (sql) => qi.sequelize.query(sql, { type: qi.sequelize.QueryTypes.SELECT });

        const columns = await qi.describeTable("engines");
        if (!columns.registrationTokenHash)
            await qi.addColumn("engines", "registrationTokenHash", { type: DataTypes.STRING(64), allowNull: true });

        for (const engine of await select("SELECT id, registrationToken FROM engines WHERE registrationToken IS NOT NULL")) {
            await qi.sequelize.query("UPDATE engines SET registrationTokenHash = :hash WHERE id = :id",
                { replacements: { hash: hashToken(engine.registrationToken), id: engine.id } });
        }

        // SQLite cannot drop the NOT NULL UNIQUE column directly: rebuild the table.
        // Existing column state (already added/hash-filled) is preserved across retries.
        const hasOldColumn = (await qi.describeTable("engines")).registrationToken !== undefined;
        if (hasOldColumn) {
            await qi.sequelize.query(`CREATE TABLE engines_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name VARCHAR(255) NOT NULL,
                registrationTokenHash VARCHAR(64),
                lastConnectedAt DATETIME,
                isLocal TINYINT(1) NOT NULL DEFAULT 0,
                createdAt DATETIME NOT NULL,
                updatedAt DATETIME NOT NULL
            )`);
            await qi.sequelize.query(`INSERT INTO engines_new (id, name, registrationTokenHash, lastConnectedAt, isLocal, createdAt, updatedAt)
                SELECT id, name, registrationTokenHash, lastConnectedAt, isLocal, createdAt, updatedAt FROM engines`);
            await qi.sequelize.query("DROP TABLE engines");
            await qi.sequelize.query("ALTER TABLE engines_new RENAME TO engines");
        }

        await qi.sequelize.query("CREATE UNIQUE INDEX IF NOT EXISTS engines_registration_token_hash ON engines (registrationTokenHash)");
    },
};
