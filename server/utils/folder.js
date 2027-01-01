const fs = require('fs');
const path = require('path');
const logger = require('./logger');

// P7 FIX: data dirs are repo-root relative (not cwd-dependent); override: DATA_DIR.
const DATA_DIR = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.resolve(__dirname, '../../data');

const neededFolder = ["", "logs", "sources", "certs"];

neededFolder.forEach(folder => {
    const dir = path.join(DATA_DIR, folder);
    if (!fs.existsSync(dir)) {
        try {
            fs.mkdirSync(dir, {recursive: true});
        } catch (e) {
            logger.error(`Could not create data folder`, { folder: dir, error: e.message });
            process.exit(0);
        }
    }
});