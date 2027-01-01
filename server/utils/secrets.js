const fs = require("fs");
const path = require("path");

// Loads Docker-secret style files from dir (default /run/secrets).
// - Directories are skipped, never loaded as secrets.
// - Missing directory is a normal no-op.
// - Real read failures on secret files are NOT swallowed: logged and rethrown.
const loadSecrets = (dir = process.env.SECRETS_DIR || "/run/secrets", log = console.error) => {
    let entries;
    try {
        entries = fs.readdirSync(dir);
    } catch (e) {
        if (e.code === "ENOENT") return;
        throw e;
    }
    for (const file of entries) {
        const full = path.join(dir, file);
        const key = file.toUpperCase();
        let stat;
        try {
            stat = fs.statSync(full);
        } catch (e) {
            if (e.code === "ENOENT") continue;
            log("[secrets] cannot stat " + full + ": " + e.message);
            continue;
        }
        if (!stat.isFile()) continue;
        try {
            if (!process.env[key]) {
                process.env[key] = fs.readFileSync(full, "utf8").trim();
            }
        } catch (e) {
            log("[secrets] failed to read secret file " + full + ": " + e.message);
            throw e;
        }
    }
};

module.exports = { loadSecrets };
