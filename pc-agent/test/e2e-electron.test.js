"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const electronBin = require("electron");
const appDir = path.join(__dirname, "..");
const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), "stormlink-e2e-"));

const child = spawn(electronBin, [".", "--qa-smoke", `--user-data-dir=${tmpUserData}`], {
    cwd: appDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ELECTRON_ENABLE_LOGGING: "1" }
});

let stdout = "";
let stderr = "";
child.stdout.on("data", (d) => {
    const text = d.toString("utf8");
    stdout += text;
    process.stdout.write(text);
});
child.stderr.on("data", (d) => {
    const text = d.toString("utf8");
    stderr += text;
    process.stderr.write(text);
});

const timeout = setTimeout(() => {
    console.error("[E2E FAIL] Timed out after 20s");
    try { child.kill("SIGKILL"); } catch { /* ignore */ }
    fs.rmSync(tmpUserData, { recursive: true, force: true });
    process.exit(1);
}, 20000);

child.on("close", (code) => {
    clearTimeout(timeout);
    fs.rmSync(tmpUserData, { recursive: true, force: true });
    if (code !== 0) {
        console.error(`[E2E FAIL] Electron exited with code ${code}`);
        if (stderr.includes("Unable to load preload script")) {
            console.error("[E2E FAIL] Preload script failed to load!");
        }
        process.exit(code || 1);
    }
    if (!stdout.includes("[E2E PASS] ALL")) {
        console.error("[E2E FAIL] Missing final [E2E PASS] ALL marker");
        process.exit(1);
    }
    process.exit(0);
});
