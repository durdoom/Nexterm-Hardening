const { loadSecrets } = require("./utils/secrets");
loadSecrets();

// P7 FIX: load .env BEFORE any module that reads env at require-time
// (database.js, logger.js, ControlPlaneServer constructor).
require("dotenv").config({ quiet: true });

const express = require("express");
const path = require("node:path");
const fs = require("node:fs");
const https = require("node:https");
const db = require("./utils/database");
const packageJson = require("../package.json");
const MigrationRunner = require("./utils/migrationRunner");
const expressWs = require("express-ws");
const { startStatusChecker, stopStatusChecker } = require("./utils/statusChecker");
const { ensureInternalProvider } = require("./controllers/oidc");
const monitoringService = require("./utils/monitoringService");
const pveMonitoringService = require("./utils/pveMonitoringService");
const integrationSyncService = require("./utils/integrationSyncService");
const recordingService = require("./utils/recordingService");
const { serveOpenAPISpec } = require("./openapi");
const logger = require("./utils/logger");
const { startSourceSyncService, stopSourceSyncService } = require("./utils/sourceSyncService");
const backupService = require("./utils/backupService");
const controlPlane = require("./lib/controlPlane/ControlPlaneServer");
const SessionManager = require("./lib/SessionManager");
const { handleUntrustedPeer } = require("./lib/ConnectionService");
const { ensureLocalEngine } = require("./controllers/engine");
const { ensureCPCerts } = require("./utils/controlPlaneCerts");
const { isDemoMode } = require("./utils/demoMode");
const { seedDemo } = require("./utils/demoSeeder");
const { startGuestCleanup, stopGuestCleanup, cleanupExpiredGuests } = require("./controllers/demo");
require("./utils/folder");

process.on("uncaughtException", (err) => require("./utils/errorHandling")(err));

const APP_PORT = process.env.SERVER_PORT || 6989;
const HTTPS_PORT = process.env.HTTPS_PORT || 5878;

const CERTS_DIR = path.join(__dirname, "../data/certs");
const CERT_PATH = path.join(CERTS_DIR, "cert.pem");
const KEY_PATH = path.join(CERTS_DIR, "key.pem");

const hasSSLCerts = () => fs.existsSync(CERT_PATH) && fs.existsSync(KEY_PATH);

const parseTrustProxy = value => {
    if (!value) return false;

    const trimmed = value.trim();
    if (trimmed === "false") return false;
    if (trimmed === "true") {
        logger.warn("TRUST_PROXY=true trusts X-Forwarded-For from any source. Prefer a hop count or address list.");
        return true;
    }
    if (/^\d+$/.test(trimmed)) return Number(trimmed);

    return trimmed;
};

// H1: hard cap on inbound WS frame size (ws default is 100 MiB)
const WS_MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const app = expressWs(express(), null, { wsOptions: { maxPayload: WS_MAX_MESSAGE_BYTES } }).app;

serveOpenAPISpec(app);

app.disable("x-powered-by");


app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY));
require("./routes")(app);

app.ws("/api/ws/term", require("./routes/term"));
app.ws("/api/ws/stream", require("./routes/stream"));
app.ws("/api/ws/sftp", require("./routes/sftpWS"));
app.ws("/api/ws/ai", require("./routes/aiWS"));
app.ws("/api/ws/tunnel", require("./routes/tunnel"));
app.ws("/api/ws/state", require("./routes/state"));

if (process.env.NODE_ENV === "production") {
    // P7 FIX: single frontend artifact contract. The client build MUST exist at
    // <repo>/dist (vite outDir ../dist). Fail loudly if missing.
    const CLIENT_DIST_DIR = path.resolve(__dirname, "../dist");
    if (!fs.existsSync(path.join(CLIENT_DIST_DIR, "index.html"))) {
        throw new Error(
            "[config] Frontend build not found: " + CLIENT_DIST_DIR + "/index.html. " +
            "Run: cd client && yarn install && yarn build (output goes to ../dist)."
        );
    }
    const client = require("./middlewares/staticFiles")(CLIENT_DIST_DIR);
    app.use(client);
    app.use(express.static(CLIENT_DIST_DIR, { index: false }));

    app.get("*name", client.index, (req, res) =>
        res.sendFile(path.join(CLIENT_DIST_DIR, "index.html"))
    );
} else {
    app.get("*name", (req, res) =>
        res.status(500).sendFile(path.join(__dirname, "templates", "env.html"))
    );
}

if (!process.env.ENCRYPTION_KEY) throw new Error("ENCRYPTION_KEY not found. Set it via Docker secret (/run/secrets/encryption_key) or environment variable.");

logger.system(`Starting Nexterm version ${packageJson.version} in ${process.env.NODE_ENV || 'development'} mode`);
logger.system(`Running on Node.js ${process.version}`);

const dbPathForDiagnostics = () => process.env.DB_STORAGE_PATH || path.resolve(__dirname, "../data/nexterm.db");

db.authenticate()
    .catch(async (err) => {
        logger.error("Could not connect to database", { error: err.message });
        // P7 FIX: diagnose a corrupted SQLite database instead of a bare failure.
        // Uses the bundled SQLite driver (sequelize) - no external sqlite3 CLI dependency.
        if ((!process.env.DB_TYPE || process.env.DB_TYPE === "sqlite") && fs.existsSync(dbPathForDiagnostics())) {
            try {
                const [rows] = await db.query("PRAGMA integrity_check");
                const out = Array.isArray(rows) ? (rows[0] && (rows[0].integrity_check || rows[0][Object.keys(rows[0])[0]])) : rows;
                logger.error("SQLite integrity_check result", { result: String(out) });
                if (String(out) !== "ok") {
                    logger.error("Database appears CORRUPT (" + out + "). Restore from backup; see Backup & Restore Guide.");
                }
            } catch (e) {
                logger.error("integrity_check failed", { error: e.message });
            }
        }
        process.exit(111);
    })
    .then(async () => {
        logger.system(`Successfully connected to database ${process.env.DB_TYPE === "mysql" ? "server" : "file"}`);

        const migrationRunner = new MigrationRunner();
    require("./utils/agentTelemetry").start(parseInt(process.env.AGENT_TELEMETRY_SWEEP_MS || "60000", 10));
        await migrationRunner.runMigrations();

        await ensureInternalProvider();

        if (isDemoMode()) {
            try {
                await seedDemo();
            } catch (err) {
                logger.error("Could not prepare demo mode", { error: err.message });
                process.exit(1);
            }
            startGuestCleanup();
        } else {
            await cleanupExpiredGuests();
        }

        startStatusChecker();

        monitoringService.start();

        pveMonitoringService.start();

        integrationSyncService.start();

        recordingService.start();

        startSourceSyncService();

        backupService.start();

        if (process.env.LOCAL_ENGINE_TOKEN) {
            await ensureLocalEngine(process.env.LOCAL_ENGINE_TOKEN);
            logger.system("Local engine configured");
        }

        controlPlane.on("sessionClosed", ({ sessionId, reason }) => {
            logger.info(`Engine session closed: ${sessionId} (reason: ${reason})`);
            if (controlPlane.isTrustFailure(sessionId)) return;
            // F13/F16: an admin disconnect (or any explicit teardown) that reserved the
            // session owns the termination; do not race it with a plain remove().
            const ascSession = SessionManager.get(sessionId);
            if (ascSession?._adminReserved || (ascSession?._removing && SessionManager.getTermination?.(sessionId))) return;
            if (reason === "connection lost") {
                SessionManager.remove(sessionId, { code: 4017, reason: "Connection lost", outcome: "ENGINE_CLOSED" });
            } else {
                SessionManager.remove(sessionId, { reason: "Session ended", outcome: "ENGINE_CLOSED" });
            }
        });

        controlPlane.on("connectionError", ({ sessionId, untrustedPeer }) => {
            if (!untrustedPeer) return;
            handleUntrustedPeer(sessionId, untrustedPeer)
                .catch((error) => logger.error("Failed to handle untrusted peer", { sessionId, error: error.message }));
        });

        controlPlane.on("engineDisconnected", ({ engineId, sessionIds }) => {
            logger.warn(`Engine ${engineId} disconnected, cleaning up ${sessionIds.length} sessions`);
            for (const sessionId of sessionIds) {
                SessionManager.markFailed(sessionId, "Connection lost");
                SessionManager.remove(sessionId, { code: 4017, reason: "Connection lost" });
            }
        });

        try {
            controlPlane.setTlsContext(await ensureCPCerts());
        } catch (err) {
            logger.warn("Could not set up control plane TLS certificates, engines will connect unencrypted", { error: err.message });
        }

        await controlPlane.start();

        app.listen(APP_PORT, () =>
            logger.system(`Server listening on port ${APP_PORT}`)
        );

        if (hasSSLCerts()) {
            try {
                const sslOptions = {
                    cert: fs.readFileSync(CERT_PATH),
                    key: fs.readFileSync(KEY_PATH)
                };

                const httpsServer = https.createServer(sslOptions, app);
                expressWs(app, httpsServer, { wsOptions: { maxPayload: WS_MAX_MESSAGE_BYTES } });

                httpsServer.listen(HTTPS_PORT, () =>
                    logger.system(`HTTPS server listening on port ${HTTPS_PORT}`)
                );
            } catch (err) {
                logger.error("Failed to start HTTPS server", { error: err.message });
            }
        }
    });

const shutdown = async () => {
    logger.system("Shutting down server");

    monitoringService.stop();
    pveMonitoringService.stop();
    integrationSyncService.stop();
    recordingService.stop();
    stopStatusChecker();
    stopSourceSyncService();
    backupService.stop();
    stopGuestCleanup();

    controlPlane.stop();

    await db.close();

    process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
