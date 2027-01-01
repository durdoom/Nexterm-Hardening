const { Router } = require("express");
const Joi = require("joi");
const { route } = require("../utils/route");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { authenticateDownload } = require("../middlewares/auth");

const { DATA_DIR, DB_PATH } = require("../utils/paths");

const app = Router();

const streamFile = (res, filePath, filename) => {
    const stat = fs.statSync(filePath);
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", stat.size);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    fs.createReadStream(filePath).pipe(res);
};

app.get("/database", authenticateDownload, route({
    summary: "Export the database file",
    query: Joi.object({
        token: Joi.string().description("Authentication token (legacy)"),
        ticket: Joi.string().description("One-time ticket"),
    }),
}), (req, res) => {
    const dbPath = DB_PATH;
    if (!fs.existsSync(dbPath)) return res.status(404).json({ message: "Database not found" });
    // Consistent snapshot: read a sqlite .backup of the live DB into a buffer
    // instead of streaming the raw file, so WAL content is included, a torn
    // copy is impossible, and the snapshot is byte-stable for SHA-256 checks.
    const tmpSnapshot = path.join(os.tmpdir(), `nexterm-export-${process.pid}-${Date.now()}.db`);
    let buffer;
    try {
        execFileSync("sqlite3", [dbPath, `.backup '${tmpSnapshot}'`], { stdio: "ignore" });
        buffer = fs.readFileSync(tmpSnapshot);
    } finally {
        try { fs.unlinkSync(tmpSnapshot); } catch {}
    }
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", buffer.length);
    res.setHeader("Content-Disposition", `attachment; filename="nexterm-${Date.now()}.db"`);
    res.end(buffer);
});

app.get("/:type/:filename", authenticateDownload, route({
    summary: "Download a specific file from recordings or logs",
    query: Joi.object({
        token: Joi.string().description("Authentication token (legacy)"),
        ticket: Joi.string().description("One-time ticket"),
    }),
}), (req, res) => {
    const { type, filename } = req.params;
    if (type !== "recordings" && type !== "logs") return res.status(400).json({ message: "Invalid type" });
    
    const safeName = path.basename(filename);
    if (safeName === "." || safeName === "..") return res.status(400).json({ message: "Invalid filename" });
    const root = path.resolve(DATA_DIR, type);
    const filePath = path.resolve(root, safeName);
    if (!filePath.startsWith(root + path.sep) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile())
        return res.status(404).json({ message: "File not found" });
    
    streamFile(res, filePath, safeName);
});

module.exports = app;
