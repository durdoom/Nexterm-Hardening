const { DataTypes } = require("sequelize");

// Safe agent enrollment (lab MVP): token TTL, revocation status, asset binding.
module.exports = {
    async up(queryInterface) {
        const qi = queryInterface;
        const columns = await qi.describeTable("engines");
        if (!columns.tokenIssuedAt)
            await qi.addColumn("engines", "tokenIssuedAt", { type: DataTypes.DATE, allowNull: true });
        if (!columns.tokenExpiresAt)
            await qi.addColumn("engines", "tokenExpiresAt", { type: DataTypes.DATE, allowNull: true });
        if (!columns.status)
            await qi.addColumn("engines", "status", { type: DataTypes.STRING(16), allowNull: false, defaultValue: "active" });
        if (!columns.boundAsset)
            await qi.addColumn("engines", "boundAsset", { type: DataTypes.STRING(255), allowNull: true });
    },

    async down(queryInterface) {
        const qi = queryInterface;
        for (const col of ["tokenExpiresAt", "tokenIssuedAt", "status", "boundAsset"]) {
            try { await qi.removeColumn("engines", col); } catch (e) { /* already absent */ }
        }
    },
};
