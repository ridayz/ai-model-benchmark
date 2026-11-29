// Bridge ke runtime OpenCode lokal.
//
// Model "free" milik provider opencode hanya bisa dipanggil lewat klien
// OpenCode (request langsung ke opencode.ai/inference dari luar kena 429
// FreeUsageLimitError). Jadi modul ini memakai CLI resmi:
//   opencode models --verbose opencode   -> katalog + metadata
//   opencode run --format json -m <m>    -> event JSON per langkah
//
// Catatan penting: benchmark lewat jalur ini mengukur runtime agent OpenCode
// (system prompt + tool), bukan request mentah ke model. Angka latency dihitung
// dari timestamp event, sehingga startup CLI tidak ikut terhitung.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export const OPENCODE_ENDPOINT = "opencode://local";
export const OPENCODE_PROVIDER = "OpenCode (lokal)";

export function isOpencodeEndpoint(endpoint) {
  return /^opencode:\/\//i.test(String(endpoint ?? "").trim());
}

let cachedBin = null;

export function resolveOpencodeBin() {
  if (cachedBin) return cachedBin;
  const candidates = [];
  if (process.env.OPENCODE_BIN) candidates.push(process.env.OPENCODE_BIN);
  const appData = process.env.APPDATA || "";
  if (appData) {
    candidates.push(
      path.join(appData, "npm", "node_modules", "opencode-ai", "bin", "opencode.exe"),
      path.join(appData, "npm", "node_modules", "opencode-ai", "bin", "opencode"),
    );
  }
  const home = process.env.USERPROFILE || process.env.HOME || "";
  if (home) {
    candidates.push(
      path.join(home, ".local", "bin", "opencode.exe"),
      path.join(home, ".local", "bin", "opencode"),
    );
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      cachedBin = candidate;
      return cachedBin;
    }
  }
  cachedBin = process.platform === "win32" ? "opencode.exe" : "opencode";
  return cachedBin;
}

function runCli(args, { timeoutMs = 120000 } = {}) {
  const bin = resolveOpencodeBin();
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, {
        windowsHide: true,
        env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
      });
    } catch (err) {
      resolve({ code: -1, stdout: "", stderr: String(err?.message ?? err), spawnError: true });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGKILL"); } catch {}
      resolve({ code: -2, stdout, stderr: `${stderr}\ntimeout ${timeoutMs}ms`, timedOut: true });
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr?.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(err?.message ?? err), spawnError: true });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function toNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// `opencode models --verbose` mencetak header "provider/model" lalu blok JSON.
// Header tidak berindentasi; isi JSON berindentasi — jadi kumpulkan per bagian
// lalu parse utuh (tidak boleh flush di tiap kurung tutup).
export function parseVerboseModels(output) {
  const lines = String(output ?? "").split(/\r?\n/);
  const sections = [];
  let current = null;
  for (const line of lines) {
    if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._:-]+\s*$/.test(line)) {
      current = { ref: line.trim(), lines: [] };
      sections.push(current);
      continue;
    }
    if (current) current.lines.push(line);
  }
  const models = [];
  for (const section of sections) {
    const raw = section.lines.join("\n").trim();
    if (!raw) continue;
    try {
      models.push({ ref: section.ref, meta: JSON.parse(raw) });
    } catch {
      /* blok tidak lengkap — abaikan */
    }
  }
  return models;
}

function pickCost(cost) {
  let base = null;
  if (Array.isArray(cost)) base = cost.find((c) => !c?.tier) ?? cost[0] ?? null;
  else if (cost && typeof cost === "object") base = cost;
  const input = toNumber(base?.input);
  const output = toNumber(base?.output);
  // CLI memakai USD per 1 juta token; app memakai USD per token.
  const perToken = (v) => (v === null ? null : v / 1_000_000);
  return { input: perToken(input), output: perToken(output), known: input !== null && output !== null };
}

function modelFromMeta(ref, meta) {
  const providerId = String(meta?.providerID ?? ref.split("/")[0] ?? "opencode");
  const id = String(meta?.id ?? ref.split("/").slice(1).join("/"));
  const caps = meta?.capabilities ?? {};
  const tools =
    typeof caps.tools === "boolean" ? caps.tools : Boolean(caps.tools?.supported ?? caps.toolcall);
  const reasoning =
    typeof caps.reasoning === "boolean"
      ? caps.reasoning
      : Boolean(caps.reasoning?.supported);
  const inputs = Array.isArray(caps.input)
    ? caps.input
    : Array.isArray(caps.input?.modalities)
      ? caps.input.modalities
      : [];
  const outputs = Array.isArray(caps.output)
    ? caps.output
    : Array.isArray(caps.output?.modalities)
      ? caps.output.modalities
      : [];
  const cost = pickCost(meta?.cost);
  const free = cost.known ? cost.input === 0 && cost.output === 0 : false;
  return {
    id: `${providerId}/${id}`,
    name: String(meta?.name ?? id),
    provider: OPENCODE_PROVIDER,
    context: toNumber(meta?.limit?.context),
    maxOutput: toNumber(meta?.limit?.output),
    inputModalities: inputs.map(String),
    outputModalities: outputs.map(String),
    parameters: [],
    tools,
    reasoning,
    vision: inputs.some((v) => /image|vision|video/i.test(String(v))),
    audio: inputs.some((v) => /audio/i.test(String(v))),
    capabilitySource: "opencode",
    knowledge: String(meta?.knowledge ?? "") || null,
    description: String(meta?.description ?? "").slice(0, 600) || null,
    created: toNumber(meta?.release_date ? Date.parse(meta.release_date) : null),
    pricing: { prompt: cost.input, completion: cost.output, known: cost.known },
    free,
    freeReason: free ? "harga prompt & output = 0 (OpenCode free tier)" : cost.known ? "harga tercantum" : "harga tidak tersedia",
    enriched: false,
    runtime: "opencode-cli",
  };
}

export async function listOpencodeModels() {
  const res = await runCli(["models", "--verbose", "opencode"], { timeoutMs: 60000 });
  if (res.spawnError) {
    throw new Error(
      `CLI opencode tidak ditemukan (${res.stderr.slice(0, 120)}). Set OPENCODE_BIN ke path opencode.exe.`,
    );
  }
  const parsed = parseVerboseModels(res.stdout);
  const models = parsed
    .map(({ ref, meta }) => modelFromMeta(ref, meta))
    .filter((m) => m.id);
  if (!models.length) {
    const detail = (res.stderr || res.stdout).trim().slice(0, 200);
    throw new Error(`Katalog opencode kosong. ${detail || "Coba jalankan: opencode models opencode"}`);
  }
  return {
    ok: true,
    endpoint: OPENCODE_ENDPOINT,
    fetchedAt: new Date().toISOString(),
    total: models.length,
    freeCount: models.filter((m) => m.free).length,
    enriched: 0,
    models,
    runtime: "opencode-cli",
  };
}

export function parseRunEvents(stdout) {
  const events = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      /* baris log non-JSON — abaikan */
    }
  }
  return events;
}

export function summarizeRunEvents(events) {
  const list = Array.isArray(events) ? events : [];
  const steps = list.filter((e) => e?.type === "step_start");
  const texts = list.filter((e) => e?.type === "text" && typeof e?.part?.text === "string");
  const finishes = list.filter((e) => e?.type === "step_finish");
  const errors = list.filter((e) => e?.type === "error");
  const text = texts.map((e) => e.part.text).join("").trim();
  const start = toNumber(steps[0]?.timestamp) ?? toNumber(list[0]?.timestamp);
  const end = toNumber(list[list.length - 1]?.timestamp);
  const firstTextStart = texts
    .map((e) => toNumber(e?.part?.time?.start))
    .filter((n) => n !== null)
    .sort((a, b) => a - b)[0];
  const lastFinish = finishes[finishes.length - 1];
  const tokens = lastFinish?.part?.tokens ?? {};
  const promptTokens = toNumber(tokens.input) ?? 0;
  const completionTokens = toNumber(tokens.output) ?? 0;
  return {
    text,
    latencyMs: start !== null && end !== null && end >= start ? Math.round(end - start) : 0,
    ttftMs:
      start !== null && firstTextStart !== undefined && firstTextStart >= start
        ? Math.round(firstTextStart - start)
        : null,
    promptTokens,
    completionTokens,
    totalTokens: toNumber(tokens.total) ?? promptTokens + completionTokens,
    finishReason: lastFinish?.part?.reason ?? null,
    cost: toNumber(lastFinish?.part?.cost),
    error: errors.length ? String(errors[0]?.error?.data?.message ?? errors[0]?.error?.message ?? "error") : null,
  };
}

export async function benchmarkViaOpencode({ model, prompt, timeoutMs = 300000 } = {}) {
  const started = Date.now();
  const res = await runCli(["run", "--format", "json", "-m", String(model), String(prompt ?? "")], {
    timeoutMs,
  });
  if (res.spawnError) {
    return {
      ok: false,
      model,
      error: `CLI opencode tidak ditemukan. Set OPENCODE_BIN ke path opencode.exe.`,
      latencyMs: Date.now() - started,
    };
  }
  const summary = summarizeRunEvents(parseRunEvents(res.stdout));
  if (!summary.text) {
    const detail =
      summary.error ||
      (res.timedOut ? `timeout ${Math.round(timeoutMs / 1000)}s` : "") ||
      res.stderr.trim().slice(0, 300) ||
      `opencode keluar dengan kode ${res.code}`;
    return {
      ok: false,
      model,
      error: detail,
      latencyMs: summary.latencyMs || Date.now() - started,
    };
  }
  return {
    ok: true,
    model,
    modelReturned: model,
    text: summary.text,
    finishReason: summary.finishReason,
    latencyMs: summary.latencyMs || Date.now() - started,
    ttftMs: summary.ttftMs,
    promptTokens: summary.promptTokens,
    completionTokens: summary.completionTokens,
    totalTokens: summary.totalTokens,
    runtime: "opencode-cli",
  };
}
