const crypto = require("crypto");
const Engine = require("../models/Engine");

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

const generateToken = () => {
    const token = crypto.randomBytes(32).toString("hex");
    return { token, tokenHash: hashToken(token) };
};

module.exports.createEngine = async (name) => {
    const { token, tokenHash } = generateToken();
    const engine = await Engine.create({ name, registrationTokenHash: tokenHash });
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
    await Engine.update({ registrationTokenHash: tokenHash }, { where: { id } });
    return { engine: { ...engine.toJSON(), name: engine.name }, token };
};

module.exports.findByToken = async (token) => {
    return Engine.findOne({ where: { registrationTokenHash: hashToken(token) } });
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
