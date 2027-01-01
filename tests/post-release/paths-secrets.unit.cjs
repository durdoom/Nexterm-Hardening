// Unit tests: server/utils/secrets.js (D2) + paths.js (D1)
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
    if (cond) { pass++; console.log("PASS " + name); }
    else { fail++; console.log("FAIL " + name + " " + extra); }
};

// ---- secrets.js
const { loadSecrets } = require("/home/arch/prh-wt/server/utils/secrets.js");

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), "sec-test-"));

// 1. regular file
{
    const d = mk(); fs.writeFileSync(path.join(d, "my_secret"), "  abc123  \n");
    const env = {};
    loadSecrets(d, () => {});
    ok("S1 regular file loaded (trimmed, uppercased key)", process.env.MY_SECRET === "abc123");
    delete process.env.MY_SECRET; fs.rmSync(d, { recursive: true });
}
// 2. subdirectory skipped, sibling file still loaded
{
    const d = mk(); fs.mkdirSync(path.join(d, "subdir")); fs.writeFileSync(path.join(d, "good"), "v1");
    let errs = [];
    loadSecrets(d, (m) => errs.push(m));
    ok("S2 subdir skipped without error", process.env.GOOD === "v1" && errs.length === 0);
    delete process.env.GOOD; fs.rmSync(d, { recursive: true });
}
// 3. empty dir -> no-op
{
    const d = mk();
    loadSecrets(d, () => {});
    ok("S3 empty dir no-op", true);
    fs.rmSync(d, { recursive: true });
}
// 4. missing dir -> no-op (ENOENT normal)
{
    loadSecrets("/nonexistent-secrets-dir-xyz", () => {});
    ok("S4 missing dir no-op", true);
}
// 5. unreadable file -> throws (not silent)
{
    const d = mk(); const f = path.join(d, "locked");
    fs.writeFileSync(f, "x"); fs.chmodSync(f, 0o000);
    let threw = false;
    try { loadSecrets(d, () => {}); } catch (e) { threw = e.code === "EACCES"; }
    ok("S5 unreadable file throws", threw);
    // restore for cleanup (running as non-root)
    try { fs.chmodSync(f, 0o644); } catch {}
    fs.rmSync(d, { recursive: true, force: true });
}
// 6. env not overridden
{
    const d = mk(); process.env.PRESET = "keepme"; fs.writeFileSync(path.join(d, "preset"), "other");
    loadSecrets(d, () => {});
    ok("S6 env > secret (no override)", process.env.PRESET === "keepme");
    delete process.env.PRESET; fs.rmSync(d, { recursive: true });
}

// ---- paths.js
{
    const d = mk(); fs.mkdirSync(path.join(d, "logs"), { recursive: true });
    const dbp = path.join(d, "custom", "nexterm.db");
    fs.mkdirSync(path.join(d, "custom"), { recursive: true });
    // resolve from fresh module registry with env
    const { execFileSync } = require("child_process");
    const out = execFileSync("node", ["-e", `
        process.env.DB_STORAGE_PATH=${JSON.stringify(dbp)};
        process.env.DATA_DIR=${JSON.stringify(d)};
        process.env.LOG_DIR=${JSON.stringify(path.join(d, "logs"))};
        const p = require("/home/arch/prh-wt/server/utils/paths.js");
        console.log(JSON.stringify(p));
    `]).toString();
    const p = JSON.parse(out);
    ok("P1 DB_PATH honors DB_STORAGE_PATH", p.DB_PATH === dbp, p.DB_PATH);
    ok("P2 DATA_DIR honored", p.DATA_DIR === d, p.DATA_DIR);
    ok("P3 LOGS_DIR honors LOG_DIR", p.LOGS_DIR === path.join(d, "logs"));
    ok("P4 sub-paths derive from DATA_DIR", p.RECORDINGS_DIR === path.join(d, "recordings") && p.AVATARS_DIR === path.join(d, "avatars") && p.CERTS_DIR === path.join(d, "certs") && p.TEMP_DIR === path.join(d, ".backup-temp"));
    fs.rmSync(d, { recursive: true });
}
{
    const out = execSync(`node -e "console.log(JSON.stringify(require('/home/arch/prh-wt/server/utils/paths.js')))"`).toString();
    const p = JSON.parse(out);
    ok("P5 default = repo data/ (backward compatible)", p.DB_PATH === "/home/arch/prh-wt/data/nexterm.db" && p.DATA_DIR === "/home/arch/prh-wt/data", p.DB_PATH);
}

console.log("RESULT pass=" + pass + " fail=" + fail);
process.exit(fail ? 1 : 0);
