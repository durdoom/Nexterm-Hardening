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

fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
