// Klien upstream OpenAI-compatible + normalisasi katalog + skor benchmark heuristik.
// Tidak ada dependency. Dipakai oleh server lokal sehingga API key tidak pernah
// dikirim ke browser.

import {
  OPENCODE_ENDPOINT,
  OPENCODE_PROVIDER,
  isOpencodeEndpoint,
  listOpencodeModels,
  benchmarkViaOpencode,
} from "./opencode-bridge.mjs";

export const DEFAULT_PROMPT = `Jawab ketiga bagian ini dengan singkat dan jelas:
1. Apa perbedaan utama TCP dan UDP? Sertakan kata kunci connectionless.
2. Tulis fungsi Python bernama fib(n) yang mengembalikan bilangan Fibonacci ke-n.
3. Sebutkan ibu kota Indonesia.`;

export const DEFAULT_KEYWORDS = ["TCP", "UDP", "connectionless", "def fib", "Jakarta"];

const OPENROUTER_CATALOG = "https://openrouter.ai/api/v1/models";
const CATALOG_TTL = 30 * 60 * 1000;
const catalogCache = { at: 0, map: null };

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

export function normalizeBase(input) {
  let s = String(input ?? "").trim().replace(/\/+$/, "");
  if (isOpencodeEndpoint(s)) return OPENCODE_ENDPOINT;
  if (s.endsWith("/chat/completions")) s = s.slice(0, -"/chat/completions".length);
  if (s.endsWith("/models")) s = s.slice(0, -"/models".length);
  return s.replace(/\/+$/, "");
}

function authHeaders(config) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  const key = String(config?.apiKey ?? "").trim();
  const mode = config?.authMode ?? "bearer";
  if (key && mode === "x-api-key") headers["x-api-key"] = key;
  else if (key && mode !== "none") headers.Authorization = `Bearer ${key}`;
  return headers;
}

// Provider + mode auth ditebak dari host endpoint. Sufix dipakai agar subdomain
// seperti api., integrate., dan generativelanguage. ikut cocok.
const PROVIDER_HOSTS = [
  ["openrouter.ai", "OpenRouter", "bearer"],
  ["openai.com", "OpenAI", "bearer"],
  ["groq.com", "Groq", "bearer"],
  ["googleapis.com", "Google Gemini", "bearer"],
  ["cerebras.ai", "Cerebras", "bearer"],
  ["together.xyz", "Together AI", "bearer"],
  ["nvidia.com", "NVIDIA NIM", "bearer"],
  ["x.ai", "xAI", "bearer"],
  ["mistral.ai", "Mistral", "bearer"],
  ["deepseek.com", "DeepSeek", "bearer"],
  ["cohere.com", "Cohere", "bearer"],
  ["anthropic.com", "Anthropic", "x-api-key"],
];

export function detectEndpoint(endpoint) {
  if (!endpoint) return { provider: "", authMode: "none" };
  if (isOpencodeEndpoint(endpoint)) return { provider: OPENCODE_PROVIDER, authMode: "none" };
  let host;
  try {
    host = new URL(normalizeBase(endpoint)).hostname.toLowerCase();
  } catch {
    return { provider: "Custom", authMode: "bearer" };
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local")) {
    return { provider: "Lokal", authMode: "none" };
  }
  const hit = PROVIDER_HOSTS.find(([suffix]) => host === suffix || host.endsWith(`.${suffix}`));
  return hit
    ? { provider: hit[1], authMode: hit[2] }
    : { provider: "Custom", authMode: "bearer" };
}

export function guessAuthMode(endpoint) {
  return detectEndpoint(endpoint).authMode;
}

async function requestJson(url, { method = "GET", headers = {}, body, timeoutMs = 20000 } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const detail = err?.cause?.code || err?.cause?.message || err?.message || err;
    throw new Error(`fetch failed: ${detail}`);
  }
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 600) };
  }
  if (!res.ok) {
    const detail =
      data?.error?.message ?? data?.error ?? data?.message ?? data?.raw ?? res.statusText;
    const err = new Error(`HTTP ${res.status}: ${detail}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function toNumber(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toText(v) {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return null;
}

const PROVIDER_HINTS = [
  ["openrouter", "OpenRouter"],
  ["openai", "OpenAI"],
  ["anthropic", "Anthropic"],
  ["gemini", "Google"],
  ["google", "Google"],
  ["groq", "Groq"],
  ["cerebras", "Cerebras"],
  ["mistral", "Mistral"],
  ["meta-llama", "Meta"],
  ["llama", "Meta"],
  ["deepseek", "DeepSeek"],
  ["qwen", "Alibaba"],
  ["nvidia", "NVIDIA"],
  ["cohere", "Cohere"],
  ["x-ai", "xAI"],
  ["grok", "xAI"],
  ["microsoft", "Microsoft"],
];

function guessProvider(id) {
  const s = String(id).toLowerCase();
  if (s.includes("/")) {
    const head = s.split("/")[0];
    const hint = PROVIDER_HINTS.find(([key]) => head.includes(key));
    return hint ? hint[1] : head;
  }
  const hint = PROVIDER_HINTS.find(([key]) => s.startsWith(key));
  return hint ? hint[1] : "Provider lokal";
}

const RE_TOOLS = /tool|function|agent|gpt-4|gpt-3\.5|claude|gemini|llama-3\.[13]|mistral|qwen|deepseek|command-r|nova|phi-4|gemma-3/;
const RE_REASON = /reason|think|reasoner|o1|o3|\br1\b|qwq|hunyuan-t1/;
const RE_VISION = /vision|vl\b|visual|image|pixtral|llava|moondream|gpt-4o|claude|gemini|gemma-3|qwen-vl/;

function detectFree(raw, id) {
  const pricing = raw?.pricing ?? {};
  const prompt = toNumber(pricing.prompt);
  const completion = toNumber(pricing.completion);
  const known = prompt !== null && completion !== null;
  if (known) {
    const free = prompt === 0 && completion === 0;
    return {
      free,
      known,
      prompt,
      completion,
      reason: free ? "harga prompt & output = 0" : "harga tercantum",
    };
  }
  const name = String(raw?.name ?? "");
  if (/:free$/i.test(id) || /\bfree\b/i.test(name)) {
    return { free: true, known, prompt, completion, reason: "model free (id/nama)" };
  }
  return { free: false, known, prompt, completion, reason: "harga tidak tersedia" };
}

export function normalizeModel(raw) {
  const id = String(raw?.id ?? raw?.name ?? "").trim();
  const params = asArray(raw?.supported_parameters).map((p) => String(p).toLowerCase());
  const inputModalities = asArray(raw?.architecture?.input_modalities ?? raw?.input_modalities).map(
    (v) => String(v),
  );
  const outputModalities = asArray(
    raw?.architecture?.output_modalities ?? raw?.output_modalities,
  ).map((v) => String(v));
  const lowerId = id.toLowerCase();
  let source = "endpoint";

  let tools = params.some((p) =>
    ["tools", "tool_choice", "function_call", "parallel_tool_calls", "tool-call"].includes(p),
  );
  let reasoning = params.some((p) => p.includes("reason") || p.includes("thinking"));
  let vision = inputModalities.some((v) => /image|video|vision/i.test(v));
  let audio =
    inputModalities.some((v) => /audio/i.test(v)) || outputModalities.some((v) => /audio/i.test(v));

  if (!tools && RE_TOOLS.test(lowerId)) {
    tools = true;
    source = "sebagian estimasi";
  }
  if (!reasoning && RE_REASON.test(lowerId)) {
    reasoning = true;
    source = "sebagian estimasi";
  }
  if (!vision && RE_VISION.test(lowerId)) {
    vision = true;
    source = "sebagian estimasi";
  }
  if (!audio && /audio|tts|whisper|speech|transcribe/i.test(lowerId)) {
    audio = true;
    source = "sebagian estimasi";
  }

  const free = detectFree(raw, id);
  return {
    id,
    name: toText(raw?.name) ?? id,
    provider: guessProvider(id),
    context: toNumber(
      raw?.context_length ?? raw?.context_window ?? raw?.max_context_tokens ?? raw?.top_provider?.context_length,
    ),
    maxOutput: toNumber(
      raw?.max_completion_tokens ?? raw?.max_output_tokens ?? raw?.top_provider?.max_completion_tokens,
    ),
    inputModalities,
    outputModalities,
    parameters: asArray(raw?.supported_parameters).map(String),
    tools,
    reasoning,
    vision,
    audio,
    capabilitySource: source,
    knowledge: toText(raw?.knowledge_cutoff ?? raw?.knowledge ?? raw?.training_cutoff),
    description: toText(raw?.description)?.slice(0, 600) ?? null,
    created: toNumber(raw?.created),
    pricing: { prompt: free.prompt, completion: free.completion, known: free.known },
    free: free.free,
    freeReason: free.reason,
    enriched: false,
  };
}

async function catalogMap() {
  if (catalogCache.map && Date.now() - catalogCache.at < CATALOG_TTL) return catalogCache.map;
  try {
    const data = await requestJson(OPENROUTER_CATALOG, { timeoutMs: 8000 });
    const rows = asArray(data?.data);
    const map = new Map();
    for (const row of rows) {
      if (!row?.id) continue;
      const full = String(row.id).toLowerCase();
      map.set(full, row);
      const short = full.split("/").pop();
      if (short && !map.has(short)) map.set(short, row);
    }
    catalogCache.map = map;
    catalogCache.at = Date.now();
    return map;
  } catch {
    return catalogCache.map ?? new Map();
  }
}

async function enrichModels(models, endpoint) {
  if (/openrouter\.ai/i.test(endpoint)) return 0;
  const missing = models.filter(
    (m) => !m.context || !m.inputModalities.length || !m.pricing.known,
  );
  if (!missing.length) return 0;
  const map = await catalogMap();
  if (!map.size) return 0;

  let changed = 0;
  for (const model of missing) {
    const key = model.id.toLowerCase();
    const ref = map.get(key) ?? map.get(key.split("/").pop());
    if (!ref) continue;
    const other = normalizeModel(ref);
    if (!model.context && other.context) model.context = other.context;
    if (!model.maxOutput && other.maxOutput) model.maxOutput = other.maxOutput;
    if (!model.inputModalities.length && other.inputModalities.length)
      model.inputModalities = other.inputModalities;
    if (!model.outputModalities.length && other.outputModalities.length)
      model.outputModalities = other.outputModalities;
    if (!model.pricing.known && other.pricing.known) model.pricing = other.pricing;
    if (!model.description && other.description) model.description = other.description;
    if (!model.knowledge && other.knowledge) model.knowledge = other.knowledge;
    if (!model.free && other.free) {
      model.free = true;
      model.freeReason = `katalog: ${other.freeReason}`;
    }
    if ((!model.tools && other.tools) || (!model.reasoning && other.reasoning)) {
      model.tools = model.tools || other.tools;
      model.reasoning = model.reasoning || other.reasoning;
      model.capabilitySource = "katalog OpenRouter";
    }
    model.enriched = true;
    changed += 1;
  }
  return changed;
}

export async function fetchModels(config) {
  const endpoint = normalizeBase(config?.endpoint);
  if (isOpencodeEndpoint(endpoint)) return listOpencodeModels();
  if (!/^https?:\/\//i.test(endpoint)) {
    throw new Error("Endpoint belum valid. Isi dengan URL seperti https://openrouter.ai/api/v1");
  }
  // Katalog besar bisa lebih dari 20 detik (mis. OrcaRouter), jadi beri ruang.
  const data = await requestJson(`${endpoint}/models`, {
    headers: authHeaders(config),
    timeoutMs: 60000,
  });
  const rows = Array.isArray(data) ? data : asArray(data?.data);
  const models = rows
    .filter((row) => row && (row.id || row.name))
    .map(normalizeModel)
    .filter((m) => m.id);
  const enriched = await enrichModels(models, endpoint);
  return {
    ok: true,
    endpoint,
    fetchedAt: new Date().toISOString(),
    total: models.length,
    freeCount: models.filter((m) => m.free).length,
    enriched,
    models,
  };
}

export async function chatCompletion(
  config,
  { model, prompt, maxTokens = 2048, temperature = 0, timeoutMs = 120000 } = {},
) {
  const endpoint = normalizeBase(config?.endpoint);
  if (isOpencodeEndpoint(endpoint)) {
    return benchmarkViaOpencode({ model, prompt, timeoutMs });
  }
  const started = performance.now();
  try {
    const data = await requestJson(`${endpoint}/chat/completions`, {
      method: "POST",
      headers: authHeaders(config),
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        max_tokens: maxTokens,
        temperature,
      }),
      timeoutMs,
    });
    const choice = asArray(data?.choices)[0] ?? {};
    const content = choice?.message?.content ?? choice?.text ?? data?.response ?? "";
    const usage = data?.usage ?? {};
    const completionTokens =
      toNumber(usage.completion_tokens) ?? toNumber(usage.output_tokens) ?? 0;
    const promptTokens = toNumber(usage.prompt_tokens) ?? 0;
    return {
      ok: true,
      model,
      modelReturned: toText(data?.model) ?? model,
      text: typeof content === "string" ? content : JSON.stringify(content),
      finishReason: toText(choice?.finish_reason),
      latencyMs: Math.round(performance.now() - started),
      promptTokens,
      completionTokens,
      totalTokens: toNumber(usage.total_tokens) ?? promptTokens + completionTokens,
    };
  } catch (err) {
    return {
      ok: false,
      model,
      error: String(err?.message ?? err),
      latencyMs: Math.round(performance.now() - started),
    };
  }
}

export function gradeFor(score) {
  if (score >= 85) return "Sangat pintar";
  if (score >= 70) return "Pintar";
  if (score >= 55) return "Cukup";
  if (score >= 40) return "Biasa";
  return "Lemah";
}

export function tokenLabel(totalTokens) {
  if (totalTokens < 500) return "Hemat";
  if (totalTokens < 1500) return "Sedang";
  return "Boros";
}

const KEYWORD_ALIASES = {
  tcp: ["tcp", "transmission control"],
  udp: ["udp", "user datagram"],
  connectionless: ["connectionless", "tanpa koneksi", "connection-oriented"],
  "def fib": ["def fib", "fib(", "fibonacci", "fib(n"],
  jakarta: ["jakarta", "nusantara"],
};

function keywordHit(keyword, lower) {
  const aliases = KEYWORD_ALIASES[String(keyword).toLowerCase()] || [keyword];
  return aliases.some((a) => lower.includes(String(a).toLowerCase()));
}

export function scoreAnswer({ text = "", keywords = [], latencyMs = 0, totalTokens = 0 }) {
  const answer = String(text ?? "");
  const lower = answer.toLowerCase();
  const keys = (keywords.length ? keywords : DEFAULT_KEYWORDS)
    .map((k) => String(k).trim())
    .filter(Boolean);
  const hits = keys.filter((k) => keywordHit(k, lower));
  const missing = keys.filter((k) => !hits.includes(k));
  const keywordScore = keys.length ? hits.length / keys.length : 0.6;
  const lengthScore = clamp(1 - Math.abs(answer.length - 900) / 1800, 0, 1);
  const structureScore = /(^|\n)\s*(\d[.)]|[-*])\s|```/.test(answer) ? 1 : 0.45;
  const quality = clamp(0.7 * keywordScore + 0.15 * lengthScore + 0.15 * structureScore, 0, 1);
  const speed = clamp(1 - Number(latencyMs || 0) / 60000, 0, 1);
  const efficiency = clamp(1 - Number(totalTokens || 0) / 4000, 0.25, 1);
  const score = Math.round(100 * (0.7 * quality + 0.15 * speed + 0.15 * efficiency));
  return {
    score,
    grade: gradeFor(score),
    quality,
    speed,
    efficiency,
    hits,
    missing,
    tokenLabel: tokenLabel(totalTokens),
  };
}

export async function runBenchmark(
  config,
  { models = [], prompt = DEFAULT_PROMPT, keywords = [], concurrency = 3, onProgress } = {},
) {
  const queue = [...new Set(models.map(String))].slice(0, 200);
  const results = [];
  let done = 0;

  async function worker() {
    while (queue.length) {
      const id = queue.shift();
      const call = await chatCompletion(config, {
        model: id,
        prompt,
        maxTokens: 2048,
        temperature: 0,
      });
      if (!call.ok) {
        results.push({
          id,
          ok: false,
          error: call.error,
          latencyMs: call.latencyMs,
          score: 0,
          grade: "Gagal",
          quality: 0,
          speed: 0,
          efficiency: 0,
          hits: [],
          missing: keywords,
          tokenLabel: "—",
        });
      } else {
        const scored = scoreAnswer({
          text: call.text,
          keywords,
          latencyMs: call.latencyMs,
          totalTokens: call.totalTokens,
        });
        results.push({
          ...call,
          id,
          ...scored,
          tokensPerSec:
            call.latencyMs > 0
              ? Math.round((call.completionTokens / (call.latencyMs / 1000)) * 10) / 10
              : 0,
        });
      }
      done += 1;
      onProgress?.(done, queue.length + done, id);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(1, queue.length)) }, worker),
  );
  results.sort((a, b) => Number(b.ok ? b.score : -1) - Number(a.ok ? a.score : -1));
  return results;
}
