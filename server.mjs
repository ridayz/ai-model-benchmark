#!/usr/bin/env node
// Server lokal: static UI + penyimpanan banyak API + proxy aman ke endpoint AI.
// Kunci API hanya ada di data/apis.json pada mesin ini, tidak pernah dikirim ke browser.

import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, extname, normalize, sep, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { fetchModels, runBenchmark, normalizeBase, detectEndpoint } from "./scripts/lib/upstream.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const SRC = join(ROOT, "src");
const CONFIG_FILE = join(ROOT, "config.local.json");
const STORE_FILE = join(ROOT, "data", "apis.json");
const CACHE_MS = 5 * 60 * 1000;
const DEFAULT_PORT = 4781;

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

const fileConfig = readJson(CONFIG_FILE, {});
const PORT = Number(process.env.PORT || fileConfig.port || DEFAULT_PORT);
const HOST = "127.0.0.1";

function defaultName(endpoint, provider, apis = []) {
  let host = "";
  try {
    host = new URL(normalizeBase(endpoint)).hostname.replace(/^api\./, "");
  } catch {
    host = "";
  }
  const base = /^opencode:\/\//i.test(String(endpoint ?? "")) ? "OpenCode" : host || provider || "Agent";
  const used = new Set(apis.map((a) => a.name));
  let name = base;
  let n = 2;
  while (used.has(name)) name = `${base} ${n++}`;
  return name;
}

function makeEntry(endpoint, apiKey, name, apis = []) {
  const base = normalizeBase(endpoint);
  const detected = detectEndpoint(base);
  return {
    id: randomUUID(),
    endpoint: base,
    apiKey: String(apiKey ?? "").trim(),
    name: String(name || "").trim() || defaultName(base, detected.provider, apis),
    provider: detected.provider,
    authMode: detected.authMode,
    createdAt: new Date().toISOString(),
  };
}

function loadStore() {
  const saved = readJson(STORE_FILE, null);
  if (saved && Array.isArray(saved.apis)) return saved;
  // Migrasi dari konfigurasi lama (satu API di config.local.json).
  if (fileConfig.endpoint) {
    const entry = makeEntry(fileConfig.endpoint, fileConfig.apiKey);
    return { apis: [entry], activeId: entry.id };
  }
  return { apis: [], activeId: "" };
}

let store = loadStore();
// Rekonsiliasi: endpoint lama di config.local.json yang belum masuk daftar ikut disimpan,
// lalu config.local.json dinormalisasi hanya berisi port + id API aktif.
if (fileConfig.endpoint && !store.apis.some((a) => a.endpoint === normalizeBase(fileConfig.endpoint))) {
  const entry = makeEntry(fileConfig.endpoint, fileConfig.apiKey, "", store.apis);
  store.apis.push(entry);
  store.activeId = entry.id;
}
for (const a of store.apis) {
  if (a.name && !/^Custom \d+$/i.test(a.name) && a.name !== a.provider) continue;
  a.name = defaultName(
    a.endpoint,
    a.provider || "Agent",
    store.apis.filter((x) => x !== a),
  );
}
if (store.apis.length) saveStore();

const modelCaches = new Map();
const inflightByAgent = new Map();

function saveStore() {
  mkdirSync(dirname(STORE_FILE), { recursive: true });
  writeFileSync(STORE_FILE, JSON.stringify(store, null, 2) + "\n", "utf8");
  writeFileSync(
    CONFIG_FILE,
    JSON.stringify({ port: PORT, activeId: store.activeId }, null, 2) + "\n",
    "utf8",
  );
}

function activeApi() {
  return store.apis.find((a) => a.id === store.activeId) ?? null;
}

function publicApi(a) {
  return {
    id: a.id,
    endpoint: a.endpoint,
    name: a.name || defaultName(a.endpoint, a.provider || detectEndpoint(a.endpoint).provider, store.apis),
    provider: a.provider || detectEndpoint(a.endpoint).provider,
    authMode: a.authMode || detectEndpoint(a.endpoint).authMode,
    hasKey: Boolean(String(a.apiKey ?? "").trim()),
    createdAt: a.createdAt ?? null,
    active: a.id === store.activeId,
    cachedModels: modelCaches.get(a.id)?.data?.total ?? null,
  };
}

function publicActive() {
  const api = activeApi();
  return {
    ok: true,
    endpoint: api?.endpoint ?? "",
    name: api?.name ?? "",
    provider: api?.provider ?? "",
    authMode: api?.authMode ?? "none",
    hasKey: Boolean(api?.apiKey),
    activeId: store.activeId,
  };
}

function upsertApi(body) {
  const endpoint = String(body?.endpoint ?? "").trim();
  if (!endpoint) throw Object.assign(new Error("Endpoint belum diisi."), { status: 400 });
  const isOpencode = /^opencode:\/\//i.test(endpoint);
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw Object.assign(new Error("Endpoint bukan URL yang valid."), { status: 400 });
  }
  if (!isOpencode && !/^https?:$/.test(parsed.protocol)) {
    throw Object.assign(new Error("Endpoint harus http://, https://, atau opencode://local"), { status: 400 });
  }
  const base = normalizeBase(endpoint);
  const id = String(body?.id ?? "").trim();
  const byId = id ? store.apis.find((a) => a.id === id) : null;
  if (id && !byId) throw Object.assign(new Error("API tidak ditemukan."), { status: 404 });
  const byEndpoint = store.apis.find((a) => a.endpoint === base);
  if (byEndpoint && byId && byEndpoint.id !== byId.id) {
    throw Object.assign(new Error("Endpoint sudah dipakai oleh API lain."), { status: 400 });
  }
  const existing = byId || byEndpoint || null;
  const nextKey = body.clearKey === true
    ? ""
    : typeof body.apiKey === "string" && body.apiKey.trim()
      ? body.apiKey.trim()
      : (existing?.apiKey ?? "");
  const detected = detectEndpoint(base);
  const nextName = String(body.name || "").trim();
  if (existing) {
    existing.endpoint = base;
    existing.apiKey = nextKey;
    existing.provider = detected.provider;
    existing.authMode = detected.authMode;
    if (nextName) existing.name = nextName;
    else if (!existing.name) existing.name = defaultName(base, detected.provider, store.apis);
    store.activeId = existing.id;
  } else {
    const entry = makeEntry(base, nextKey, nextName, store.apis);
    store.apis.push(entry);
    store.activeId = entry.id;
  }
  saveStore();
  return activeApi();
}

async function modelsFor(api, force = false) {
  const key = `${api.endpoint}|${api.authMode}|${api.apiKey ? "k" : "-"}`;
  const cached = modelCaches.get(api.id);
  if (!force && cached && cached.key === key && Date.now() - cached.at < CACHE_MS) {
    return { ...cached.data, cached: true };
  }
  if (inflightByAgent.has(api.id)) return inflightByAgent.get(api.id);
  const task = (async () => {
    try {
      const data = await fetchModels(api);
      modelCaches.set(api.id, { key, at: Date.now(), data });
      return { ...data, cached: false };
    } catch (err) {
      if (cached && cached.key === key) {
        return { ...cached.data, stale: true, error: String(err?.message ?? err) };
      }
      throw err;
    } finally {
      inflightByAgent.delete(api.id);
    }
  })();
  inflightByAgent.set(api.id, task);
  return task;
}

function agentOf(api) {
  return {
    id: api.id,
    name: api.name || defaultName(api.endpoint, api.provider || detectEndpoint(api.endpoint).provider, store.apis),
    provider: api.provider || detectEndpoint(api.endpoint).provider,
    endpoint: api.endpoint,
  };
}

async function currentModels(force = false) {
  return modelsFor(activeApi(), force);
}

async function allAgentModels(force = false) {
  const groups = await Promise.all(
    store.apis.map(async (api) => {
      try {
        const data = await modelsFor(api, force);
        return data.models.map((m) => ({ ...m, agent: agentOf(api) }));
      } catch (err) {
        return [
          {
            id: `__error__:${api.id}`,
            name: `Gagal memuat agen ${api.provider || api.endpoint}`,
            error: String(err?.message ?? err),
            free: false,
            pricing: { known: false },
            agent: agentOf(api),
          },
        ];
      }
    }),
  );
  const models = groups.flat();
  return {
    ok: true,
    endpoint: "(gabungan semua agen)",
    fetchedAt: new Date().toISOString(),
    total: models.length,
    freeCount: models.filter((m) => m.free).length,
    models,
    agents: store.apis.map(publicApi),
  };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256 * 1024) throw new Error("body terlalu besar");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function requireApi(res) {
  if (!activeApi()) {
    send(res, 400, {
      ok: false,
      error: "Belum ada API tersimpan. Isi endpoint + API key di panel Koneksi API.",
    });
    return null;
  }
  return activeApi();
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || HOST}`);
  const pathname = decodeURIComponent(url.pathname);

  try {
    if (pathname === "/api/health" && req.method === "GET") {
      return send(res, 200, { ok: true, port: PORT, ...publicActive() });
    }

    if (pathname === "/api/apis" && req.method === "GET") {
      return send(res, 200, { ok: true, apis: store.apis.map(publicApi), activeId: store.activeId });
    }

    if (pathname === "/api/apis" && req.method === "POST") {
      const api = upsertApi(await readBody(req));
      modelCaches.delete(api.id);
      return send(res, 200, { ok: true, api: publicApi(api), apis: store.apis.map(publicApi) });
    }

    const activate = pathname.match(/^\/api\/apis\/([^/]+)\/activate$/);
    if (activate && req.method === "POST") {
      const id = decodeURIComponent(activate[1]);
      if (!store.apis.some((a) => a.id === id)) {
        return send(res, 404, { ok: false, error: "API tidak ditemukan." });
      }
      store.activeId = id;
      saveStore();
      return send(res, 200, { ok: true, apis: store.apis.map(publicApi), activeId: id });
    }

    const single = pathname.match(/^\/api\/apis\/([^/]+)$/);
    if (single && req.method === "GET") {
      const id = decodeURIComponent(single[1]);
      const api = store.apis.find((a) => a.id === id);
      if (!api) return send(res, 404, { ok: false, error: "API tidak ditemukan." });
      return send(res, 200, { ok: true, api: { ...publicApi(api), apiKey: api.apiKey || "" } });
    }

    const remove = pathname.match(/^\/api\/apis\/([^/]+)$/);
    if (remove && req.method === "DELETE") {
      const id = decodeURIComponent(remove[1]);
      const index = store.apis.findIndex((a) => a.id === id);
      if (index === -1) return send(res, 404, { ok: false, error: "API tidak ditemukan." });
      store.apis.splice(index, 1);
      modelCaches.delete(id); // model ikut terhapus bersama API-nya
      if (store.activeId === id) store.activeId = store.apis[0]?.id ?? "";
      saveStore();
      return send(res, 200, { ok: true, apis: store.apis.map(publicApi), activeId: store.activeId });
    }

    if (pathname === "/api/config" && req.method === "GET") {
      return send(res, 200, publicActive());
    }

    if (pathname === "/api/config" && req.method === "POST") {
      const api = upsertApi(await readBody(req));
      modelCaches.delete(api.id);
      return send(res, 200, publicActive());
    }

    if (pathname === "/api/models" && req.method === "GET") {
      const all = url.searchParams.has("all");
      if (!all && !requireApi(res)) return;
      const force = url.searchParams.has("refresh");
      const data = all ? await allAgentModels(force) : await currentModels(force);
      return send(res, 200, { ok: true, ...data });
    }

    if (pathname === "/api/benchmark" && req.method === "POST") {
      const body = await readBody(req);
      const prompt = String(body.prompt ?? "").slice(0, 4000);
      if (!prompt.trim()) {
        return send(res, 400, { ok: false, error: "Prompt benchmark tidak boleh kosong." });
      }
      const keywords = Array.isArray(body.keywords)
        ? body.keywords.map((k) => String(k).trim().slice(0, 60)).filter(Boolean).slice(0, 12)
        : [];

      // Format baru: items = [{ agentId, model }], bisa lintas agen.
      // Format lama: models = ["id"] → memakai agen aktif.
      let jobs;
      if (Array.isArray(body.items)) {
        jobs = body.items
          .map((x) => ({
            agentId: String(x?.agentId ?? ""),
            model: String(x?.model ?? ""),
          }))
          .filter((x) => x.agentId && x.model);
      } else {
        const api = requireApi(res);
        if (!api) return;
        jobs = (Array.isArray(body.models) ? body.models.map(String) : [])
          .filter(Boolean)
          .map((model) => ({ agentId: api.id, model }));
      }
      if (!jobs.length || jobs.length > 200) {
        return send(res, 400, { ok: false, error: "Pilih 1 sampai 200 model untuk di-benchmark." });
      }

      const started = Date.now();
      const agentIds = [...new Set(jobs.map((j) => j.agentId))];
      const groups = await Promise.all(
        agentIds.map(async (agentId) => {
          const api = store.apis.find((a) => a.id === agentId);
          if (!api) {
            return [
              {
                ok: false,
                id: "—",
                error: "Agen tidak ditemukan.",
                grade: "Gagal",
                score: 0,
                agent: { id: agentId, provider: "—", endpoint: "—" },
              },
            ];
          }
          const models = jobs.filter((j) => j.agentId === agentId).map((j) => j.model);
          const rows = await runBenchmark(api, { models, prompt, keywords });
          return rows.map((r) => ({ ...r, agent: agentOf(api) }));
        }),
      );
      const results = groups
        .flat()
        .sort((a, b) => Number(b.ok ? b.score : -1) - Number(a.ok ? a.score : -1));
      const singleAgent = agentIds.length === 1 ? store.apis.find((a) => a.id === agentIds[0]) : null;
      return send(res, 200, {
        ok: true,
        at: new Date().toISOString(),
        durationMs: Date.now() - started,
        agent: singleAgent ? agentOf(singleAgent) : null,
        agents: agentIds.length,
        prompt,
        keywords,
        results,
      });
    }

    // Static files dari src/ saja.
    const rel = normalize(pathname).replace(/^([/\\])+/, "") || "index.html";
    const filePath = join(SRC, rel);
    if (filePath !== SRC && !filePath.startsWith(SRC + sep)) {
      return send(res, 403, { error: "forbidden" });
    }
    let content;
    try {
      content = readFileSync(filePath);
    } catch {
      return send(res, 404, { error: "not found" });
    }
    return send(res, 200, content, MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream");
  } catch (err) {
    return send(res, err.status || 500, { ok: false, error: String(err?.message ?? err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`AI Model Benchmark → http://${HOST}:${PORT}`);
});
