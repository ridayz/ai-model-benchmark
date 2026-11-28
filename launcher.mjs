// Klik-dua-kali helper: pastikan server jalan lalu buka browser.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4781);
const URL = `http://127.0.0.1:${PORT}/`;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function alive() {
  try {
    const res = await fetch("http://127.0.0.1:" + PORT + "/api/health", {
      signal: AbortSignal.timeout(1000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function openBrowser() {
  spawn("cmd", ["/c", "start", "", URL], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

if (!(await alive())) {
  spawn(process.execPath, [join(ROOT, "server.mjs")], {
    cwd: ROOT,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  }).unref();
  for (let i = 0; i < 40; i += 1) {
    if (await alive()) break;
    await delay(250);
  }
}
openBrowser();
