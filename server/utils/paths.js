const fs = require("fs");
const path = require("path");

// Single source of truth for data locations (post-release hardening D1).
// All data paths honor DB_STORAGE_PATH / DATA_DIR environment overrides and are
// resolved relative to the repo root (server/..), independent of process cwd.
// Consumers MUST import from here instead of re-deriving paths.
const DATA_DIR = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.resolve(__dirname, "../../data");

const DB_PATH = process.env.DB_STORAGE_PATH
    ? path.resolve(process.env.DB_STORAGE_PATH)
    : path.join(DATA_DIR, "nexterm.db");

const RECORDINGS_DIR = path.join(DATA_DIR, "recordings");
const LOGS_DIR = process.env.LOG_DIR ? path.resolve(process.env.LOG_DIR) : path.join(DATA_DIR, "logs");
const AVATARS_DIR = path.join(DATA_DIR, "avatars");
const CERTS_DIR = path.join(DATA_DIR, "certs");
const TEMP_DIR = path.join(DATA_DIR, ".backup-temp");

module.exports = { DATA_DIR, DB_PATH, RECORDINGS_DIR, LOGS_DIR, AVATARS_DIR, CERTS_DIR, TEMP_DIR };
