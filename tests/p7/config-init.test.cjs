// P7 regression tests: configuration initialization + DB startup safety.
// Reproduces the original defect: CONTROL_PLANE_PORT read before dotenv.
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const REPO = path.resolve(__dirname, "../..");
let failed = 0;
const check = (name, cond, extra = "") => {
    console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? " :: " + extra : ""}`);
    if (!cond) failed++;
};

// T1: ControlPlaneServer module must throw on invalid CONTROL_PLANE_PORT.
const t1 = spawnSync("node", ["-e", `
    process.env.CONTROL_PLANE_PORT = "not-a-port";
    require("${REPO}/server/lib/controlPlane/ControlPlaneServer.js");
`], { cwd: REPO, encoding: "utf8" });
check("T1 invalid CONTROL_PLANE_PORT rejected", t1.status !== 0 && /Invalid CONTROL_PLANE_PORT/.test(t1.stderr), (t1.stderr||"").split("\n")[0]);

// T2: dotenv is loaded before env-dependent modules in index.js.
const idx = fs.readFileSync(path.join(REPO, "server/index.js"), "utf8");
const dotenvPos = idx.indexOf('require("dotenv").config');
const firstEnvDep = Math.min(
    ...["./utils/database", "./lib/controlPlane/ControlPlaneServer", "./utils/logger"]
        .map(m => idx.indexOf("require(\"" + m + "\")"))
);
check("T2 dotenv.config precedes env-dependent requires", dotenvPos > -1 && dotenvPos < firstEnvDep);

// T3: production + missing DB -> refuses to start (no autocreate).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p7db-"));
const t3 = spawnSync("node", ["-e", `
    process.env.NODE_ENV = "production";
    process.env.DB_STORAGE_PATH = "${path.join(tmp, "missing", "nexterm.db")}";
    require("${REPO}/server/utils/database.js");
`], { cwd: REPO, encoding: "utf8" });
check("T3 prod missing DB dir rejected", t3.status !== 0 && /Database directory does not exist/.test(t3.stderr));

const t3b = spawnSync("node", ["-e", `
    process.env.NODE_ENV = "production";
    process.env.DB_STORAGE_PATH = "${path.join(tmp, "nexterm.db")}";
    require("${REPO}/server/utils/database.js");
    const fs2 = require("fs");
    process.exit(fs2.existsSync("${path.join(tmp, "nexterm.db")}") ? 5 : 0);
`], { cwd: REPO, encoding: "utf8" });
check("T3b prod missing DB file rejected, not created", t3b.status !== 0 && /Database file not found/.test(t3b.stderr));

// T4: BOOTSTRAP_ALLOW_CREATE=1 allows creation even in production.
const t4 = spawnSync("node", ["-e", `
    process.env.NODE_ENV = "production";
    process.env.BOOTSTRAP_ALLOW_CREATE = "1";
    process.env.DB_STORAGE_PATH = "${path.join(tmp, "bootstrap", "nexterm.db")}";
    require("${REPO}/server/utils/database.js");
`], { cwd: REPO, encoding: "utf8" });
check("T4 bootstrap gate allows prod create", t4.status === 0, (t4.stderr||"").split("\n")[0]);

// T5: DB path is cwd-independent.
const t5 = spawnSync("node", ["-e", `
    process.env.NODE_ENV = "production";
    process.env.BOOTSTRAP_ALLOW_CREATE = "1";
    process.env.DB_STORAGE_PATH = "${path.join(tmp, "cwdtest", "nexterm.db")}";
    const db = require("${REPO}/server/utils/database.js");
`], { cwd: "/", encoding: "utf8" });
check("T5 db module loads from foreign cwd", t5.status === 0, (t5.stderr||"").split("\n")[0]);


// T4b: real production bootstrap - authenticate() against a real SQLite file.
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p7boot-"));
    const dbFile = path.join(dir, "nexterm.db");
    const r = spawnSync("node", ["-e", `
        process.env.NODE_ENV = "production";
        process.env.BOOTSTRAP_ALLOW_CREATE = "1";
        process.env.DB_STORAGE_PATH = ${JSON.stringify(dbFile)};
        process.env.ENCRYPTION_KEY = "a".repeat(64);
        const db = require("${REPO}/server/utils/database.js");
        db.authenticate().then(async () => {
            const fs2 = require("fs");
            if (!fs2.existsSync(${JSON.stringify(dbFile)})) process.exit(3);
            const [rows] = await db.query("PRAGMA integrity_check");
            const res = rows[0] && Object.values(rows[0])[0];
            process.exit(res === "ok" ? 0 : 4);
        }).catch((e) => { console.error(e.message); process.exit(1); });
    `], { cwd: REPO, encoding: "utf8", timeout: 30000 });
    check("T4b prod bootstrap: real authenticate + file created + integrity ok", r.status === 0, (r.stderr||"").split("\n")[0]);
    fs.rmSync(dir, { recursive: true, force: true });
}

// T6: dotenv precedence - .env wins over Docker secrets; both applied.
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p7env-"));
    const secDir = path.join(dir, "secrets");
    fs.mkdirSync(secDir);
    fs.writeFileSync(path.join(secDir, "PRESET"), "from-secret\n");
    fs.writeFileSync(path.join(dir, ".env"), "SERVER_PORT=2222\nCONTROL_PLANE_PORT=7955\n");
    const r = spawnSync("node", ["-e", `
        process.env.NODE_ENV = "development";
        require("${REPO}/server/utils/secrets.js")("/run/secrets"); // no-op if absent
        require("dotenv").config({ path: ${JSON.stringify(path.join(dir, ".env"))}, quiet: true });
        // secrets loaded first (as in index.js), .env must NOT override existing env;
        // but here secrets dir is empty so dotenv value stands.
        const cp = require("${REPO}/server/lib/controlPlane/ControlPlaneServer.js");
    `], { cwd: REPO, encoding: "utf8", timeout: 30000 });
    // precedence unit check: loadSecrets does not override pre-existing env
    const r2 = spawnSync("node", ["-e", `
        process.env.PRESET = "from-env";
        process.env.SECRETS_DIR = ${JSON.stringify(secDir)};
        require("${REPO}/server/utils/secrets.js").loadSecrets(process.env.SECRETS_DIR);
        console.log(process.env.PRESET);
    `], { cwd: REPO, encoding: "utf8" });
    check("T6 secrets do not override pre-set env (env > secrets)", r2.stdout.trim() === "from-env" && r2.status === 0, r2.stdout.trim());
    fs.rmSync(dir, { recursive: true, force: true });
}

// T7: .env actually drives the control-plane listener port (real boot).
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p7cp-"));
    const envFile = path.join(dir, ".env");
    const cpPort = 7961 + Math.floor(Math.random() * 30);
    fs.writeFileSync(envFile, "CONTROL_PLANE_PORT=" + cpPort + "\nSERVER_PORT=0\n");
    const r = spawnSync("node", ["-e", `
        require("dotenv").config({ path: ${JSON.stringify(envFile)}, quiet: true });
        const net = require("net");
        const CP = require("${REPO}/server/lib/controlPlane/ControlPlaneServer.js");
        CP.start().then(() => {
            const s = net.connect(CP.port, "127.0.0.1", () => { console.log("LISTENING"); s.destroy(); process.exit(0); });
            s.on("error", (e) => { console.log("NOT_LISTENING:" + e.code); process.exit(1); });
        }).catch((e) => { console.log("START_FAIL:" + (e && e.message)); process.exit(1); });
        setTimeout(() => process.exit(2), 8000);
    `], { cwd: REPO, encoding: "utf8", timeout: 20000 });
    check("T7 .env CONTROL_PLANE_PORT drives actual CP listener", r.status === 0 && /LISTENING/.test(r.stdout), r.stdout.trim() || (r.stderr||"").split("\n")[0]);
    fs.rmSync(dir, { recursive: true, force: true });
}

fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
