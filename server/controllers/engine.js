const crypto = require("crypto");
const Engine = require("../models/Engine");

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

const generateToken = () => {
    const token = crypto.randomBytes(32).toString("hex");
    return { token, tokenHash: hashToken(token) };
};

const ENROLLMENT_TOKEN_TTL_MS = parseInt(process.env.ENROLLMENT_TOKEN_TTL_H || '24', 10) * 3600 * 1000;

module.exports.createEngine = async (name) => {
    const { token, tokenHash } = generateToken();
    const now = new Date();
    const engine = await Engine.create({
        name,
        registrationTokenHash: tokenHash,
        tokenIssuedAt: now,
        tokenExpiresAt: new Date(now.getTime() + ENROLLMENT_TOKEN_TTL_MS),
        status: 'active',
    });
    return { engine, token };
};

module.exports.listEngines = async () => {
    return Engine.findAll({ order: [["createdAt", "ASC"]] });
};

module.exports.getEngine = async (id) => {
    return Engine.findByPk(id);
};

module.exports.deleteEngine = async (id) => {
    const engine = await Engine.findByPk(id);
    if (!engine) return null;
    if (engine.isLocal) return { error: "local" };
    await Engine.destroy({ where: { id } });
    return engine;
};

module.exports.regenerateToken = async (id) => {
    const engine = await Engine.findByPk(id);
    if (!engine) return null;
    if (engine.isLocal) return { error: "local" };
    const { token, tokenHash } = generateToken();
    const now = new Date();
    await Engine.update({
        registrationTokenHash: tokenHash,
        tokenIssuedAt: now,
        tokenExpiresAt: new Date(now.getTime() + ENROLLMENT_TOKEN_TTL_MS),
        status: 'active',
    }, { where: { id } });
    return { engine: { ...(engine.dataValues || engine), name: engine.name }, token };
};

module.exports.findByToken = async (token) => {
    const engine = await Engine.findOne({ where: { registrationTokenHash: hashToken(token) } });
    if (!engine) return null;
    if (engine.status === 'revoked') return null;
    if (engine.tokenExpiresAt && new Date(engine.tokenExpiresAt) < new Date()) return null;
    return engine;
};

module.exports.revokeToken = async (id) => {
    const engine = await Engine.findByPk(id);
    if (!engine) return null;
    if (engine.isLocal) return { error: 'local' };
    await Engine.update({ status: 'revoked' }, { where: { id } });
    return { ...(engine.dataValues || engine), status: 'revoked' };
};

module.exports.updateLastConnected = async (id) => {
    await Engine.update({ lastConnectedAt: new Date() }, { where: { id } });
};

module.exports.ensureLocalEngine = async (token) => {
    const tokenHash = hashToken(token);
    const [engine, created] = await Engine.findOrCreate({
        where: { isLocal: true },
        defaults: { name: "Local Engine", registrationTokenHash: tokenHash, isLocal: true },
    });

    if (!created && engine.registrationTokenHash !== tokenHash) {
        await Engine.update({ registrationTokenHash: tokenHash }, { where: { id: engine.id } });
    }

    return engine;
};
