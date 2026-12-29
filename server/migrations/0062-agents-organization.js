const { DataTypes } = require("sequelize");

// AG-1: organization binding for Agent model.
// organizationId: FK -> organizations (CASCADE). createdByAccountId: nullable
// FK -> accounts (SET NULL). Columns are added NULLABLE: enforcing NOT NULL at
// the DB level is a separate owner decision (0063, staged outside the repo) -
// legacy/lab records must be resolved explicitly, never auto-assigned.
// AGENT_MIGRATION_QUARANTINE=1 runs the legacy-record quarantine explicitly on
// an isolated copy only; it is NEVER applied implicitly to a live database.
//
// Review fix (F7): each schema element (organizationId, createdByAccountId,
// agents_organization_id_idx) is checked and applied INDEPENDENTLY, so a
// partially applied up recovers cleanly. down() uses only the Sequelize
// QueryInterface (no dialect-specific sqlite_master lookups), drops the index
// before its columns, keeps the loud refusal when agent rows exist, and is a
// safe no-op when already rolled back. Works on SQLite and MySQL: every
// statement goes through queryInterface (describeTable / addColumn /
// removeColumn / addIndex / removeIndex) which abstracts dialect specifics.
const IDX = "agents_organization_id_idx";

module.exports = {
    async up(queryInterface, Sequelize) {
        const tables = await queryInterface.showAllTables();
        if (!tables.includes("agents")) return;

        // Independent idempotent checks: a partially applied up (e.g. one
        // column present, the other missing) is completed instead of being
        // skipped by a shared early return.
        const cols = await queryInterface.describeTable("agents");
        if (!cols.organizationId) {
            await queryInterface.addColumn("agents", "organizationId", {
                type: DataTypes.INTEGER,
                allowNull: true,
                references: { model: "organizations", key: "id" },
                onDelete: "CASCADE",
            });
        }
        if (!cols.createdByAccountId) {
            await queryInterface.addColumn("agents", "createdByAccountId", {
                type: DataTypes.INTEGER,
                allowNull: true,
                references: { model: "accounts", key: "id" },
                onDelete: "SET NULL",
            });
        }
        const indexes = await queryInterface.showIndex("agents");
        if (!indexes.some((i) => i.name === IDX)) {
            await queryInterface.addIndex("agents", ["organizationId"], { name: IDX });
        }

        // Optional explicit quarantine of pre-migration (orphaned) records:
        // only with AGENT_MIGRATION_QUARANTINE=1, on an isolated copy.
        if (process.env.AGENT_MIGRATION_QUARANTINE === "1") {
            const rows = await queryInterface.sequelize.query(
                "SELECT COUNT(*) AS count FROM agents WHERE organizationId IS NULL",
                { type: Sequelize.QueryTypes.SELECT }
            );
            const nullCount = parseInt(rows[0].count, 10);
            if (nullCount > 0) {
                await queryInterface.sequelize.query(
                    "UPDATE agents SET status = 'orphaned' WHERE organizationId IS NULL AND status = 'enrolled'"
                );
                console.log(`0062: quarantined ${nullCount} orphaned agent record(s) (explicit run)`);
            }
        }
    },

    async down(queryInterface, Sequelize) {
        const tables = await queryInterface.showAllTables();
        if (!tables.includes("agents")) return;
        const cols = await queryInterface.describeTable("agents");
        if (!cols.organizationId && !cols.createdByAccountId) return; // already rolled back: no-op

        // Review fix (F7, retained from FINDING-5): rollback with existing
        // rows would lose the org binding. Fail LOUDLY instead of silently
        // succeeding while leaving the schema unrestored.
        const [{ count }] = await queryInterface.sequelize.query(
            "SELECT COUNT(*) as count FROM agents", { type: Sequelize.QueryTypes.SELECT }
        );
        if (parseInt(count, 10) > 0) {
            throw new Error(
                `0062 down: refusing to drop organization binding columns - ` +
                `${count} agent row(s) exist. Resolve records (delete or re-bind) ` +
                `on an isolated copy first; rollback with data loss is not silent.`
            );
        }

        // Index first, then columns - via QueryInterface only (dialect-neutral).
        // Each removal is guarded so a partially applied down completes.
        const indexes = await queryInterface.showIndex("agents");
        if (indexes.some((i) => i.name === IDX)) {
            await queryInterface.removeIndex("agents", IDX);
        }
        if (cols.createdByAccountId) await queryInterface.removeColumn("agents", "createdByAccountId");
        if (cols.organizationId) await queryInterface.removeColumn("agents", "organizationId");
    },
};
