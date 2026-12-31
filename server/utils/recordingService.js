const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { pipeline } = require("stream/promises");
const { Op } = require("sequelize");
const AuditLog = require("../models/AuditLog");
const Organization = require("../models/Organization");
const logger = require("./logger");

const RECORDINGS_DIR = path.join(__dirname, "../../data/recordings");
const DEFAULT_RETENTION_DAYS = 90;
const CONNECT_ACTIONS = ["entry.ssh_connect", "entry.rdp_connect", "entry.vnc_connect", "entry.rustdesk_connect", "entry.pve_connect"];

const ensureRecordingsDir = () => {
    if (!fs.existsSync(RECORDINGS_DIR)) {
        fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
        logger.system("Created recordings directory", { path: RECORDINGS_DIR });
    }
};

const PLAYABLE_TYPES = ["nxrec", "cast"];
const NXREC_MAGIC = "NXREC";

const getRecordingPath = (id, type, compressed = true) =>
    path.join(RECORDINGS_DIR, `${id}${compressed ? `.${type}.gz` : `.${type}`}`);

const listRecordingFiles = (id) => {
    if (!fs.existsSync(RECORDINGS_DIR)) return [];
    const prefix = `${id}.`;
    return fs.readdirSync(RECORDINGS_DIR).filter(file => file === String(id) || file.startsWith(prefix));
};

const compressRecording = async (src, dest) => {
    if (!fs.existsSync(src)) return false;
    try {
        await pipeline(fs.createReadStream(src), zlib.createGzip({ level: 6 }), fs.createWriteStream(dest));
        fs.unlinkSync(src);
        return true;
    } catch (e) {
        logger.error("Failed to compress recording", { src, dest, error: e.message });
        return false;
    }
};

const getRecordingInfo = (id) => {
    // R2 fix: integrity manifests (.sha256[.gz]) are NOT recordings and must never
    // be matched by the fallback discovery. Known types are checked first (gz),
    // then known types raw (uncompressed, before compressUnfinishedRecordings runs),
    // then the legacy pattern fallback - excluding manifest and temp files.
    for (const compressed of [true, false]) {
        for (const type of PLAYABLE_TYPES) {
            const p = getRecordingPath(id, type, compressed);
            if (fs.existsSync(p)) return { exists: true, type, path: p };
        }
    }
    const escapedId = String(id).replace(/[^0-9]/g, "");
    const pattern = new RegExp(`^${escapedId}\\.([a-z0-9]+)\\.gz$`);
    for (const file of listRecordingFiles(id)) {
        if (file.startsWith(`${id}.sha256`) || file.includes(".tmp-")) continue;
        const match = pattern.exec(file);
        if (match && PLAYABLE_TYPES.includes(match[1])) return { exists: true, type: match[1], path: path.join(RECORDINGS_DIR, file) };
    }
    return { exists: false, type: null, path: null };
};

const deleteRecording = (id) => {
    for (const file of listRecordingFiles(id)) {
        try { fs.unlinkSync(path.join(RECORDINGS_DIR, file)); } catch {}
    }
};

const getAuditSettings = async (orgId) => {
    if (!orgId) return null;
    try {
        const org = await Organization.findByPk(orgId, { attributes: ["auditSettings"] });
        return org?.auditSettings || null;
    } catch (e) { 
        logger.error("getAuditSettings error", { orgId, error: e.message });
        return null; 
    }
};

const getRetentionDays = async (orgId) => 
    (await getAuditSettings(orgId))?.recordingRetentionDays || DEFAULT_RETENTION_DAYS;

const isRecordingEnabled = async (orgId) => {
    if (!orgId) return false;
    const settings = await getAuditSettings(orgId);
    return settings?.enableSessionRecording === true;
};

const cleanupOldRecordings = async () => {
    try {
        const logs = await AuditLog.findAll({
            where: { action: { [Op.in]: CONNECT_ACTIONS } },
            attributes: ["id", "organizationId", "timestamp", "details"]
        });
        
        const now = Date.now();
        const orgIds = [...new Set(logs.map(l => l.organizationId).filter(Boolean))];
        const retention = new Map([[null, DEFAULT_RETENTION_DAYS]]);
        await Promise.all(orgIds.map(async id => retention.set(id, await getRetentionDays(id))));
        
        let count = 0;
        for (const log of logs) {
            const details = log.details || {};
            if (!details.hasRecording) continue;
            
            if (now - new Date(log.timestamp).getTime() > retention.get(log.organizationId) * 86400000) {
                if (getRecordingInfo(log.id).exists) {
                    deleteRecording(log.id);
                    count++;
                    await AuditLog.update({ details: { ...details, hasRecording: false, recordingDeletedAt: new Date().toISOString() } }, { where: { id: log.id } });
                }
            }
        }
        if (count) logger.info(`Cleaned up ${count} old recordings`);
    } catch (e) {
        logger.error("Failed to cleanup old recordings", { error: e.message });
    }
};

const cleanupOrphanedRecordings = async () => {
    if (!fs.existsSync(RECORDINGS_DIR)) return;
    let count = 0;
    for (const file of fs.readdirSync(RECORDINGS_DIR)) {
        const match = file.match(/^(\d+)/);
        if (match && !(await AuditLog.findByPk(parseInt(match[1], 10)))) {
            try { fs.unlinkSync(path.join(RECORDINGS_DIR, file)); count++; } catch {}
        }
    }
    if (count) logger.info(`Cleaned up ${count} orphaned recording files`);
};

const compressUnfinishedRecordings = async () => {
    if (!fs.existsSync(RECORDINGS_DIR)) return;
    for (const file of fs.readdirSync(RECORDINGS_DIR)) {
        // Raw recordings are written as "<auditLogId>.<type>" (e.g. 2843.cast);
        // legacy crash leftovers may lack the extension ("2843"). The previous
        // /^\d+$/ filter matched neither, making this recovery path dead code.
        const m = file.match(/^(\d+)(?:\.(cast|nxrec))?$/);
        if (!m) continue;
        const rawPath = path.join(RECORDINGS_DIR, file);
        try {
            const buf = Buffer.alloc(NXREC_MAGIC.length);
            const fd = fs.openSync(rawPath, 'r');
            fs.readSync(fd, buf, 0, buf.length, 0);
            fs.closeSync(fd);
            const head = buf.toString("latin1");
            const type = head.startsWith("{") ? "cast" : head === NXREC_MAGIC ? "nxrec" : null;
            if (!type) continue;
            const auditLogId = parseInt(file, 10);
            const dest = getRecordingPath(auditLogId, type, true);
            const compressed = await compressRecording(rawPath, dest);
            if (!compressed) {
                logger.warn("Failed to compress unfinished recording, will retry on next startup", { auditLogId, type });
                continue;
            }
            // ORR-3: an interrupted recording (server crash before teardown) must be
            // visible in playback but flagged as untrusted: mark hasRecording so
            // retention applies, integrityFailed so playback reports verified:null.
            const log = await AuditLog.findByPk(auditLogId);
            if (log) {
                const details = log.details || {};
                await AuditLog.update({ details: { ...details, hasRecording: true, recordingType: type, integrityFailed: true, recoveredAt: new Date().toISOString() } }, { where: { id: auditLogId } });
            }
            logger.info(`Recovered unfinished recording`, { auditLogId, type, marked: Boolean(log) });
        } catch {}
    }
};

let cleanupInterval = null;

const start = () => {
    ensureRecordingsDir();
    setTimeout(async () => {
        await compressUnfinishedRecordings();
        await cleanupOrphanedRecordings();
        await cleanupOldRecordings();
    }, 10000);
    cleanupInterval = setInterval(cleanupOldRecordings, 3600000);
    logger.system("Recording service started");
};

const stop = () => {
    if (cleanupInterval) { clearInterval(cleanupInterval); cleanupInterval = null; }
    logger.system("Recording service stopped");
};

// RE-1 G2/R2: streaming sha256 of a RAW recording file (constant memory, no full readFileSync).
const hashRawRecording = async (rawPath) => {
    const hash = require("crypto").createHash("sha256");
    await pipeline(fs.createReadStream(rawPath), hash);
    return hash.digest("hex");
};

// RE-1 G2/R2: atomic manifest write - digest first (streamed), then temp file + rename,
// so a crash can never leave a partial manifest. Throws on failure: callers must
// treat a failed manifest as a failed finalization (integrity control must not silently weaken).
const writeManifestAtomic = async (auditLogId, type, rawPath) => {
    const digest = await hashRawRecording(rawPath);
    const { size } = fs.statSync(rawPath);
    const manifest = JSON.stringify({
        algorithm: "sha256", digest, size, type,
        finalizedAt: new Date().toISOString(),
    }) + "\n";
    const finalPath = getRecordingPath(auditLogId, "sha256", true);
    const tmpPath = `${finalPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, manifest);
    fs.renameSync(tmpPath, finalPath);
    return digest;
};

// RE-1 G2: verify the stored recording against its sha256 manifest (if present).
// Semantics (both cast and nxrec):
//   null  - no recording, or legacy recording without a manifest
//   false - manifest exists but unreadable/corrupt, malformed, or digest mismatch
//   true  - streamed digest matches the manifest
const verifyRecordingIntegrity = async (id) => {
    const info = getRecordingInfo(id);
    if (!info.exists) return { verified: null };
    const manifestPath = getRecordingPath(id, "sha256", true);
    if (!fs.existsSync(manifestPath)) return { verified: null };
    let manifest;
    try {
        const manifestBuf = fs.readFileSync(manifestPath);
        manifest = manifestBuf[0] === 0x7b
            ? JSON.parse(manifestBuf.toString("utf8"))
            : JSON.parse(zlib.gunzipSync(manifestBuf).toString("utf8"));
    } catch (e) {
        logger.error("Recording integrity manifest unreadable", { id, error: e.message });
        return { verified: false, error: "manifest_unreadable" };
    }
    if (manifest?.algorithm !== "sha256" || typeof manifest.digest !== "string" || !/^[0-9a-f]{64}$/i.test(manifest.digest))
        return { verified: false, error: "manifest_malformed" };
    try {
        const hash = require("crypto").createHash("sha256");
        let size = 0;
        // Raw (not yet compressed) recordings are hashed as-is; gz ones are decompressed first.
        const first = Buffer.alloc(2);
        const fd = fs.openSync(info.path, "r");
        fs.readSync(fd, first, 0, 2, 0);
        fs.closeSync(fd);
        const isGzip = first[0] === 0x1f && first[1] === 0x8b;
        const streams = [fs.createReadStream(info.path), ...(isGzip ? [zlib.createGunzip()] : [])];
        await pipeline(...streams, async function* (src) {
            for await (const chunk of src) { size += chunk.length; yield chunk; }
        }, hash);
        const actual = hash.digest("hex");
        const expected = manifest.digest.toLowerCase();
        const match = actual === expected;
        return {
            verified: match,
            expected, actual, size,
            ...(match ? {} : { error: "digest_mismatch" }),
        };
    } catch (e) {
        logger.error("Recording integrity verification failed", { id, error: e.message });
        return { verified: false, error: e.message };
    }
};

module.exports = {
    RECORDINGS_DIR, ensureRecordingsDir, getRecordingPath,
    compressRecording, getRecordingInfo, deleteRecording,
    getRetentionDays, isRecordingEnabled, cleanupOldRecordings, compressUnfinishedRecordings, start, stop,
    verifyRecordingIntegrity, writeManifestAtomic,
};
