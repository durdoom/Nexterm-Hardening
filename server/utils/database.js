const {Sequelize} = require('sequelize');
const logger = require('./logger');

// P7 FIX: DB path is resolved relative to the repo root (server/..), not the
// process cwd, so the server starts from any working directory.
// Override: DB_STORAGE_PATH. Defaults documented in docs/CONFIG.md.
const path = require("node:path");
const fs = require("node:fs");
const STORAGE_PATH = process.env.DB_STORAGE_PATH
    ? path.resolve(process.env.DB_STORAGE_PATH)
    : path.resolve(__dirname, "../../data/nexterm.db");

// P7 FIX: production startup safety. In production a missing DB file must NOT
// be silently autocreated; a wrong path must fail loudly. Dev/test keep the
// convenient autocreate.
const isProduction = (process.env.NODE_ENV || "").toLowerCase() === "production";
// Explicit operator escape hatch for first-time production install.
const bootstrapAllowed = process.env.BOOTSTRAP_ALLOW_CREATE === "1";
if (isProduction && !bootstrapAllowed && (!process.env.DB_TYPE || process.env.DB_TYPE === "sqlite")) {
    const dir = path.dirname(STORAGE_PATH);
    if (!fs.existsSync(dir)) {
        throw new Error(
            "[config] Database directory does not exist: " + dir + ". " +
            "Refusing to start in production. Set DB_STORAGE_PATH or create the directory."
        );
    }
    if (!fs.existsSync(STORAGE_PATH)) {
        throw new Error(
            "[config] Database file not found: " + STORAGE_PATH + ". " +
            "In production mode Nexterm never creates a new database automatically. " +
            "Run a fresh install in development mode or set BOOTSTRAP_ALLOW_CREATE=1 explicitly."
        );
    }
}

Sequelize.DATE.prototype._stringify = function(date) {
    return (date instanceof Date ? date : new Date(date)).toISOString();
};

const getCallerFromStack = () => {
    const originalPrepare = Error.prepareStackTrace;
    Error.prepareStackTrace = (_, stack) => stack;
    const stack = new Error().stack;
    Error.prepareStackTrace = originalPrepare;

    for (const frame of stack) {
        const fileName = frame.getFileName();
        if (!fileName || fileName.includes('node_modules') || fileName.includes('database.js') || fileName.includes('internal/')) continue;
        const file = fileName.split('/').slice(-2).join('/');
        const func = frame.getFunctionName();
        return func ? `${file}:${frame.getLineNumber()} ${func}()` : `${file}:${frame.getLineNumber()}`;
    }
    return 'sequelize';
};

if (process.env.DB_TYPE === "mysql") {
    if (!process.env.DB_NAME || !process.env.DB_PASS || !process.env.DB_USER)
        throw new Error("Missing database environment variables");

    module.exports = new Sequelize(process.env.DB_NAME, process.env.DB_USER, process.env.DB_PASS, {
        host: process.env.DB_HOST || "localhost",
        port: process.env.DB_PORT || 3306,
        dialect: 'mysql',
        logging: (msg) => logger.baseLogger.debug(msg, { caller: getCallerFromStack() }),
        query: {raw: true}
    });
} else if (!process.env.DB_TYPE || process.env.DB_TYPE === "sqlite") {
    module.exports = new Sequelize({
        dialect: 'sqlite',
        storage: STORAGE_PATH,
        logging: (msg) => logger.baseLogger.debug(msg, { caller: getCallerFromStack() }),
        query: {raw: true}
    });
} else {
    throw new Error("Invalid database type");
}