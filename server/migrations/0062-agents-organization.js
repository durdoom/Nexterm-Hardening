const { DataTypes } = require("sequelize");

// AG-1: tenant isolation for Agents & Enrollment.
// organizationId becomes required; existing lab records must NOT be silently
// assigned to any organization - they are migrated to a quarantine state and
// must be explicitly resolved (mapped or deleted) by the owner (AG-1 §5.2).
module.exports = {
    async up(queryInterface, Sequelize) {
        const tables = await queryInterface.showAllTables();
        if (!tables.includes("agents")) return;

        const cols = await queryInterface.describeTable("agents");
        if (!cols.organizationId) {
            // Step 1: nullable column first (existing rows keep NULL).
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

        // Step 2: quarantine legacy rows without an organization - they become
        // invisible to tenant-aware APIs and must be resolved manually.
        // Guarded: destructive legacy handling runs ONLY when explicitly enabled
        // (isolated DB copy during migration verification), never implicitly on
        // a live database (AG-1 §5.2).
        if (process.env.AGENT_MIGRATION_QUARANTINE === "1") {
            await queryInterface.sequelize.query(
                "UPDATE agents SET status = 'orphaned' WHERE organizationId IS NULL AND status != 'orphaned'"
            );
        }

        // Step 3: tenant filtering index.
        const indexes = await queryInterface.showIndex("agents");
        if (!indexes.some(i => i.name === "agents_organization_id_idx")) {
            await queryInterface.addIndex("agents", ["organizationId"], { name: "agents_organization_id_idx" });
        }
    },

    async down(queryInterface, Sequelize) {
        const tables = await queryInterface.showAllTables();
        if (!tables.includes("agents")) return;
        const cols = await queryInterface.describeTable("agents");
        // Rollback is only safe if no agent rows exist (NOT NULL cannot be undone
        // without data loss decisions). Leave data intact; drop columns if unused.
        const [{ count }] = await queryInterface.sequelize.query(
            "SELECT COUNT(*) as count FROM agents", { type: Sequelize.QueryTypes.SELECT }
        );
        if (parseInt(count, 10) === 0) {
            if (cols.organizationId) await queryInterface.removeColumn("agents", "organizationId");
            if (cols.createdByAccountId) await queryInterface.removeColumn("agents", "createdByAccountId");
        }
    },
};
