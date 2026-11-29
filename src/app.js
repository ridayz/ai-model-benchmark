// UI logic — tidak menyimpan API key di browser; semua lewat server lokal.
const $ = (id) => document.getElementById(id);

const DEFAULT_PROMPT = `Jawab ketiga bagian ini dengan singkat dan jelas:
1. Apa perbedaan utama TCP dan UDP? Sertakan kata kunci connectionless.
2. Tulis fungsi Python bernama fib(n) yang mengembalikan bilangan Fibonacci ke-n.
3. Sebutkan ibu kota Indonesia.`;
const DEFAULT_KEYWORDS = "TCP, UDP, connectionless, def fib, Jakarta";

const state = {
  config: null,
  agent: null,
  agentMode: "single",
  models: [],
  selected: new Set(),
  filter: "all",
  benchMode: "selected",
  query: "",
  sort: "name",
  results: null,
  apis: [],
  editingApiId: null,
  busy: false,
};

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ESCAPES[c]);
}
function fmt(n) {
  return n === null || n === undefined ? "—" : Number(n).toLocaleString("id-ID");
}
function pct(n) {
  return `${Math.round((Number(n) || 0) * 100)}%`;
}
function authLabel(mode) {
  return { bearer: "Bearer token", "x-api-key": "x-api-key", none: "Tanpa auth" }[mode] || mode || "—";
}
function agentHost(endpoint) {
  try {
    return new URL(endpoint).hostname.replace(/^api\./, "");
  } catch {
    return "";
  }
}
function itemKey(m) {
  const agentId = m?.agent?.id || state.apis.find((a) => a.active)?.id || "";
  return `${agentId}::${m.id}`;
}
function parseKey(key) {
  const at = String(key).indexOf("::");
  return { agentId: key.slice(0, at), model: key.slice(at + 2) };
}
function price(v) {
  if (v === null || v === undefined) return "harga ?";
  if (Number(v) === 0) return "0";
  return `$${v}`;
}

async function api(path, options = {}) {
  const opts = { ...options };
  const timeoutMs = opts.timeoutMs ?? 30000;
  delete opts.timeoutMs;
  if (opts.body) opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  if (!opts.signal) opts.signal = AbortSignal.timeout(timeoutMs);
  const res = await fetch(path, opts);
  let data;
  try {
    data = await res.json();
  } catch {
    data = { ok: false, error: "Server mengembalikan respons bukan JSON." };
  }
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function showAlert(kind, message, ttl = 5500) {
  const stack = $("alertArea");
  while (stack.children.length >= 3) stack.firstElementChild.remove();
  const el = document.createElement("div");
  el.className = `alert alert-${kind} alert-dismissible py-2 px-3 small`;
  el.setAttribute("role", "status");
  el.innerHTML = `${esc(message)}<button type="button" class="close" aria-label="Tutup"><span>&times;</span></button>`;
  el.querySelector("button").addEventListener("click", () => el.remove());
  stack.appendChild(el);
  if (ttl) setTimeout(() => el.remove(), ttl);
}

function setBusy(btn, on, busyLabel) {
  if (on) {
    btn.dataset.label ||= btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<i class="fas fa-spinner spin mr-1"></i>${esc(busyLabel)}`;
  } else {
    btn.disabled = false;
    if (btn.dataset.label) btn.innerHTML = btn.dataset.label;
    delete btn.dataset.label;
  }
}

function setLoading(on) {
  setBusy($("btnReload"), on, "Memindai…");
  $("modelGrid").classList.toggle("model-grid-refreshing", on && state.models.length > 0);
  if (on && !state.models.length) {
    $("modelEmpty").classList.add("d-none");
    $("modelGrid").innerHTML = Array.from(
      { length: 6 },
      () => `<div class="col-xl-4 col-lg-6 mb-4"><div class="skeleton-card p-3">
        <div class="skeleton-line w45"></div><div class="skeleton-line w90"></div>
        <div class="skeleton-line w70"></div><div class="skeleton-line w45"></div>
      </div></div>`,
    ).join("");
  } else if (!state.models.length) {
    $("modelGrid").innerHTML = "";
    $("modelEmpty").classList.remove("d-none");
  }
}

/* ---------- Konfigurasi ---------- */

async function loadConfig({ autoLoad = true } = {}) {
  try {
    const c = await api("/api/config");
    state.config = c;
    state.agent = c.endpoint
      ? { name: c.name || c.provider || "Agent", provider: c.provider || "Custom", endpoint: c.endpoint }
      : null;
    const set = (id, fn) => { const el = $(id); if (el) fn(el); };
    set("endpoint", (el) => { el.value = c.endpoint || ""; });
    set("detectedLabel", (el) => { el.textContent = c.endpoint ? `Terdeteksi: ${c.provider || "Custom"} · ${authLabel(c.authMode)}` : "Provider dan mode auth terdeteksi otomatis dari host endpoint."; });
    set("configStatus", (el) => { el.textContent = c.endpoint ? (c.hasKey ? "Siap" : "Endpoint tersimpan") : "Belum terhubung"; });
    set("endpointLabel", (el) => { el.textContent = c.name || (c.endpoint ? "agen belum diberi nama" : "agen belum dipilih"); });
    set("apiKey", (el) => { el.placeholder = c.hasKey ? "Kunci tersimpan — kosongkan untuk tetap memakainya" : "Copas API key di sini"; });
    set("btnClearKey", (el) => { el.classList.toggle("d-none", !c.hasKey); });
    if (c.endpoint && autoLoad) await loadModels();
  } catch (err) {
    showAlert("danger", `Gagal memuat konfigurasi: ${err.message}`, 0);
  }
}

async function saveConfig({ clearKey = false } = {}) {
  const payload = {
    endpoint: $("endpoint").value.trim(),
    name: $("agentName").value.trim(),
    clearKey,
  };
  if (state.editingApiId) payload.id = state.editingApiId;
  if (!clearKey) payload.apiKey = $("apiKey").value.trim();
  if (!payload.endpoint) return showAlert("warning", "Endpoint belum diisi.");
  await api("/api/apis", { method: "POST", body: JSON.stringify(payload) });
  $("apiKey").value = "";
  state.editingApiId = null;
  const saveBtn = $("btnSave");
  if (saveBtn) saveBtn.innerHTML = '<i class="fas fa-save mr-1"></i>Simpan &amp; Cek Model';
  await loadConfig({ autoLoad: false });
}

/* ---------- API tersimpan ---------- */

async function loadApis() {
  try {
    const data = await api("/api/apis");
    state.apis = data.apis || [];
    renderApis();
    if (!$("agentName").dataset.touched) {
      const active = state.apis.find((a) => a.active);
      $("agentName").value = active?.name || "";
    }
    const sel = $("agentSelect");
    const allSelected = state.agentMode === "all" ? "selected" : "";
    const singleSelected = state.agentMode === "single" ? "selected" : "";
    sel.innerHTML =
      '<option value="" disabled>Pilih agent…</option>' +
      `<option value="__all" ${allSelected}>Gabungan semua agen</option>` +
      state.apis
        .map((a) => {
          const label = a.name || a.provider || "Custom";
          const host = agentHost(a.endpoint);
          const suffix = host && host !== label ? ` — ${esc(host)}` : "";
          return `<option value="${esc(a.id)}" ${singleSelected && a.active ? "selected" : ""}>${esc(label)}${suffix}</option>`;
        })
        .join("") +
      '<option value="__add">+ Tambah agent baru…</option>';
  } catch (err) {
    showAlert("danger", `Gagal memuat daftar API: ${err.message}`);
  }
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    showAlert("success", `${label} disalin.`, 2200);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
    showAlert("success", `${label} disalin.`, 2200);
  }
}

async function editApi(id) {
  try {
    const data = await api(`/api/apis/${encodeURIComponent(id)}`);
    const a = data.api;
    state.editingApiId = a.id;
    $("endpoint").value = a.endpoint || "";
    $("agentName").value = a.name || "";
    $("apiKey").value = a.apiKey || "";
    $("apiKey").type = "password";
    const btn = $("btnSave");
    if (btn) btn.innerHTML = '<i class="fas fa-save mr-1"></i>Simpan Perubahan';
    showPanel("koneksi");
    showAlert("info", `Mengedit API "${a.name || a.provider || "Custom"}". Ubah lalu simpan.`, 3500);
  } catch (err) {
    showAlert("danger", `Gagal memuat API: ${err.message}`);
  }
}

function renderApis() {
  const list = state.apis;
  $("apiCount").textContent = String(list.length);
  $("apiEmpty").classList.toggle("d-none", list.length > 0);
  $("apiList").innerHTML = list
    .map(
      (a) => `
      <div class="col-xl-4 col-lg-6 mb-4">
        <div class="card api-card shadow-sm ${a.active ? "active" : ""}">
          <div class="card-body p-3">
            <div class="d-flex justify-content-between align-items-start mb-2 gap-2">
              <div style="min-width:0">
                <div class="font-weight-bold text-gray-800 text-truncate" title="${esc(a.name || a.provider || "Custom")}">${esc(a.name || a.provider || "Custom")}</div>
                <div class="small text-muted text-truncate" title="${esc(a.endpoint)}">${esc(a.endpoint)}</div>
              </div>
              ${a.active ? '<span class="badge badge-primary">Aktif</span>' : ""}
            </div>
            <div class="small text-muted mb-3">
              ${a.hasKey ? "Kunci tersimpan" : "Tanpa kunci"} · ${esc(authLabel(a.authMode))}
              · model: ${a.cachedModels === null ? "belum dipindai" : fmt(a.cachedModels)}
            </div>
            <div class="d-flex flex-wrap gap-2">
              ${
                a.active
                  ? ""
                  : `<button class="btn btn-sm btn-primary btn-use" data-id="${esc(a.id)}"><i class="fas fa-check mr-1"></i>Pakai</button>`
              }
              <button class="btn btn-sm btn-outline-primary btn-edit" data-id="${esc(a.id)}"><i class="fas fa-pen mr-1"></i>Edit</button>
              <button class="btn btn-sm btn-outline-secondary btn-copy-endpoint" data-endpoint="${esc(a.endpoint)}"><i class="fas fa-copy mr-1"></i>Endpoint</button>
              <button class="btn btn-sm btn-outline-secondary btn-copy-key" data-id="${esc(a.id)}" ${a.hasKey ? "" : "disabled"}><i class="fas fa-key mr-1"></i>Key</button>
              <button class="btn btn-sm btn-outline-secondary btn-delete" data-id="${esc(a.id)}"><i class="fas fa-trash mr-1"></i>Hapus</button>
            </div>
          </div>
        </div>
      </div>`,
    )
    .join("");
  for (const btn of $("apiList").querySelectorAll(".btn-use")) {
    btn.addEventListener("click", () => activateApi(btn.dataset.id));
  }
  for (const btn of $("apiList").querySelectorAll(".btn-edit")) {
    btn.addEventListener("click", () => editApi(btn.dataset.id));
  }
  for (const btn of $("apiList").querySelectorAll(".btn-copy-endpoint")) {
    btn.addEventListener("click", () => copyText(btn.dataset.endpoint || "", "Endpoint"));
  }
  for (const btn of $("apiList").querySelectorAll(".btn-copy-key")) {
    btn.addEventListener("click", async () => {
      try {
        const data = await api(`/api/apis/${encodeURIComponent(btn.dataset.id)}`);
        const key = data.api?.apiKey || "";
        if (!key) return showAlert("warning", "API key tidak tersimpan.");
        await copyText(key, "API key");
      } catch (err) { showAlert("danger", `Gagal menyalin key: ${err.message}`); }
    });
  }
  for (const btn of $("apiList").querySelectorAll(".btn-delete")) {
    btn.addEventListener("click", () => deleteApi(btn.dataset.id));
  }
}

async function activateApi(id) {
  try {
    state.agentMode = "single";
    await api(`/api/apis/${encodeURIComponent(id)}/activate`, { method: "POST" });
    await loadConfig({ autoLoad: false });
    await loadApis();
    await loadModels(true, { all: false });
    showPanel("models");
    showAlert("success", "API diaktifkan dan katalog diperbarui.");
  } catch (err) {
    showAlert("danger", `Gagal mengaktifkan API: ${err.message}`);
  }
}

async function deleteApi(id) {
  const entry = state.apis.find((a) => a.id === id);
  if (!entry) return;
  const ok = confirm(
    `Hapus agen "${entry.name || entry.provider}"? Model yang tersimpan untuk agen ini juga ikut terhapus.`,
  );
  if (!ok) return;
  try {
    const data = await api(`/api/apis/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (entry.active) {
      state.models = [];
      state.selected.clear();
      state.results = null;
      $("modelGrid").innerHTML = "";
      $("modelEmpty").classList.remove("d-none");
      $("resultContent").classList.add("d-none");
      $("resultEmpty").classList.remove("d-none");
      $("modelStats").textContent = "Total 0 · gratis 0 · dipilih 0";
      updateStats();
      await loadConfig({ autoLoad: false });
      if (data.activeId) await loadModels(true);
    }
    await loadApis();
    if (state.agentMode === "all") await loadModels(true, { all: true });
    showAlert("success", "API dan model terkait dihapus.");
  } catch (err) {
    showAlert("danger", `Gagal menghapus API: ${err.message}`);
  }
}

/* ---------- Katalog model ---------- */

async function loadModels(force = false, { all = state.agentMode === "all" } = {}) {
  if (state.busy) return;
  state.busy = true;
  setLoading(true);
  try {
    const params = [];
    if (force) params.push("refresh=1");
    if (all) params.push("all=1");
    const data = await api(`/api/models${params.length ? `?${params.join("&")}` : ""}`);
    state.models = data.models || [];
    const ids = new Set(state.models.map((m) => m.id));
    for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);

    $("modelStats").textContent =
      `Total ${fmt(data.total ?? state.models.length)} · ` +
      `gratis ${fmt(data.freeCount ?? state.models.filter((m) => m.free).length)} · ` +
      `dipilih ${state.selected.size}`;
    const extra = data.enriched ? ` · ${data.enriched} diperluas dari katalog` : "";
    $("scanInfo").innerHTML =
      `<i class="fas fa-clock mr-1"></i>${data.fetchedAt ? esc(new Date(data.fetchedAt).toLocaleString("id-ID")) : "—"}` +
      `<br><span class="text-muted">cache ${data.cached ? "aktif" : "baru"}${esc(extra)}</span>`;
    if (data.stale) showAlert("warning", `Katalog lama dipakai: ${data.error}`, 8000);
    renderModels();
    updateStats();
    showAlert("success", `${state.models.length} model ditemukan · ${data.freeCount ?? 0} gratis.`);
  } catch (err) {
    showAlert("danger", `Gagal memindai katalog: ${err.message}`, 9000);
  } finally {
    state.busy = false;
    setLoading(false);
  }
}

function visibleModels() {
  const q = state.query.toLowerCase();
  const list = state.models.filter((m) => {
    if (state.filter === "free" && !m.free) return false;
    if (state.filter === "paid" && m.free) return false;
    if (state.filter === "selected" && !state.selected.has(itemKey(m))) return false;
    if (q && !`${m.name} ${m.id} ${m.provider}`.toLowerCase().includes(q)) return false;
    return true;
  });
  if (state.sort === "context") list.sort((a, b) => (b.context || 0) - (a.context || 0));
  else if (state.sort === "free")
    list.sort((a, b) => Number(b.free) - Number(a.free) || a.name.localeCompare(b.name));
  else list.sort((a, b) => a.name.localeCompare(b.name));
  return list;
}

/* ── Kartu karakter ala MMORPG ─────────────────────────────── */
const CHAR_ROLES = [
  { key: "vision", label: "Oracle", icon: "fa-eye" },
  { key: "reasoning", label: "Sage", icon: "fa-brain" },
  { key: "tools", label: "Artificer", icon: "fa-screwdriver-wrench" },
  { key: "audio", label: "Bard", icon: "fa-headphones" },
];
const CHAR_SLOTS = [
  { key: "tools", label: "Tool", icon: "fa-screwdriver-wrench" },
  { key: "reasoning", label: "Reason", icon: "fa-brain" },
  { key: "vision", label: "Vision", icon: "fa-eye" },
  { key: "audio", label: "Audio", icon: "fa-headphones" },
];

function charRole(m) {
  const role = CHAR_ROLES.find((r) => m && m[r.key]);
  return role || { label: "Duelist", icon: "fa-khanda" };
}

function charHash(id) {
  const s = String(id || "");
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 360;
  return h;
}

const LOBE_ICON_BASE = "vendor/icons";

// Logo brand AI dari LobeHub (self-hosted di vendor/icons) + warna brand.
const PUBLISHER_ICONS = [
  { test: /nvidia/i, lobe: "nvidia", label: "NVIDIA", color: "#76B900" },
  { test: /deepseek/i, lobe: "deepseek", label: "DeepSeek", color: "#4D6BFE" },
  { test: /anthropic|claude/i, lobe: "anthropic", label: "Anthropic", color: "#D4A574" },
  { test: /openai|chatgpt|(^|[\/\s-])gpt|davinci|(^|[\/\s-])o[134](-|$)/i, lobe: "openai", label: "OpenAI", color: "#FCFCFE" },
  { test: /meta|llama/i, lobe: "meta", label: "Meta", color: "#0866FF" },
  { test: /mistral/i, lobe: "mistral", label: "Mistral", color: "#FA520F" },
  { test: /qwen|alibaba|tongyi/i, lobe: "qwen", label: "Qwen", color: "#8B7BFF" },
  { test: /google|gemini|gemma|lyria|vertex/i, lobe: "gemini", label: "Gemini", color: "#A78BFA" },
  { test: /microsoft|phi-|azure/i, lobe: "microsoft", label: "Microsoft", color: "#00A4EF" },
  { test: /baidu|ernie/i, lobe: "baidu", label: "Baidu", color: "#4E6BFF" },
  { test: /cohere/i, lobe: "cohere", label: "Cohere", color: "#6EE7C7" },
  { test: /xai|x-ai|grok/i, lobe: "xai", label: "xAI", color: "#FCFCFE" },
  { test: /amazon|(^|[\/\s-])nova|bedrock/i, lobe: "aws", label: "Amazon", color: "#FF9900" },
  { test: /perplexity/i, lobe: "perplexity", label: "Perplexity", color: "#22B8CD" },
  { test: /hugging ?face/i, lobe: "huggingface", label: "Hugging Face", color: "#FFD21E" },
  { test: /bytedance|(^|[\/\s-])seed-|doubao/i, lobe: "bytedance", label: "ByteDance", color: "#5AA9FF" },
  { test: /tencent|hunyuan/i, lobe: "tencent", label: "Tencent", color: "#4DA6FF" },
  { test: /groq/i, lobe: "groq", label: "Groq", color: "#F55036" },
  { test: /github/i, lobe: "github", label: "GitHub", color: "#FCFCFE" },
  { test: /cloudflare/i, lobe: "cloudflare", label: "Cloudflare", color: "#F38020" },
  { test: /ollama/i, lobe: "ollama", label: "Ollama", color: "#FCFCFE" },
  { test: /elevenlabs/i, lobe: "elevenlabs", label: "ElevenLabs", color: "#FCFCFE" },
  { test: /moonshot|kimi/i, lobe: "moonshot", label: "Moonshot", color: "#FCFCFE" },
  { test: /zhipu|glm|chatglm/i, lobe: "zhipu", label: "Zhipu", color: "#3859FF" },
  { test: /minimax/i, lobe: "minimax", label: "MiniMax", color: "#E73562" },
  { test: /stepfun|step-?[0-9]/i, lobe: "stepfun", label: "StepFun", color: "#1E88E5" },
  { test: /internlm|shanghai ai/i, lobe: "internlm", label: "InternLM", color: "#1E88E5" },
  { test: /baichuan/i, lobe: "baichuan", label: "Baichuan", color: "#FF6A00" },
  { test: /01-ai|(^|[\/\s-])yi-|(^|[\/\s-])yi($|[\/\s.])/i, lobe: "yi", label: "01.AI", color: "#00C2FF" },
  { test: /liquid/i, lobe: "liquid", label: "Liquid AI", color: "#41D18F" },
  { test: /ai21/i, lobe: "ai21", label: "AI21", color: "#FF6B7B" },
  { test: /upstage/i, lobe: "upstage", label: "Upstage", color: "#A78BFA" },
  { test: /sambanova/i, lobe: "sambanova", label: "SambaNova", color: "#FF8A00" },
  { test: /cerebras/i, lobe: "cerebras", label: "Cerebras", color: "#F97316" },
  { test: /lm ?studio/i, lobe: "lmstudio", label: "LM Studio", color: "#7CC4FF" },
  { test: /stability|sdxl|stable-?diffusion/i, lobe: "stability", label: "Stability AI", color: "#A78BFA" },
  { test: /midjourney/i, lobe: "midjourney", label: "Midjourney", color: "#FCFCFE" },
  { test: /runway/i, lobe: "runway", label: "Runway", color: "#FCFCFE" },
  { test: /recraft/i, lobe: "recraft", label: "Recraft", color: "#FCFCFE" },
  { test: /assemblyai/i, lobe: "assemblyai", label: "AssemblyAI", color: "#7CC4FF" },
  { test: /together/i, lobe: "together", label: "Together AI", color: "#0F6FFF" },
  { test: /fireworks/i, lobe: "fireworks", label: "Fireworks", color: "#FF5A1F" },
  { test: /replicate/i, lobe: "replicate", label: "Replicate", color: "#FCFCFE" },
  { test: /anyscale/i, lobe: "anyscale", label: "Anyscale", color: "#7CC4FF" },
  { test: /inclusion|lingsante/i, label: "InclusionAI", initials: "IA", color: "#7CC4FF" },
  { test: /aion-?labs/i, label: "AionLabs", initials: "AI", color: "#C8FF00" },
  { test: /nous/i, label: "Nous Research", initials: "NR", color: "#7CC4FF" },
  { test: /deepgram/i, label: "Deepgram", initials: "DG", color: "#13EF93" },
  { test: /openrouter/i, lobe: "openrouter", label: "OpenRouter", color: "#FCFCFE" },
];

function publisherInfo(m) {
  const id = String(m?.id || "");
  const provider = String(m?.provider || "");
  const name = String(m?.name || "");
  const hay = `${id} ${provider} ${name}`;
  const hit = PUBLISHER_ICONS.find((p) => p.test.test(hay));
  const vendor = id.includes("/") ? id.split("/")[0] : provider || "model";
  if (hit) return { slug: hit.lobe || "", label: hit.label, initials: hit.initials || "", color: hit.color || "#9FA1A3", vendor };
  const nice = vendor.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return { slug: "", label: nice || provider || "Model", initials: "", color: "#9FA1A3", vendor };
}

function initialsFor(p) {
  if (p.initials) return p.initials;
  const parts = String(p.label || p.vendor || "AI").split(/[\s\-_.]+/).filter(Boolean);
  if (parts.length > 1) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0] || "AI").slice(0, 2).toUpperCase();
}

function publisherIconHTML(m) {
  const p = publisherInfo(m);
  const label = esc(p.label);
  const initials = esc(initialsFor(p));
  if (p.slug) {
    const src = `${LOBE_ICON_BASE}/${encodeURIComponent(p.slug)}.svg`;
    return `<span class="pub-tile" title="${label}" style="--brand:${p.color}"><span class="pub-mask" style="--icon:url('${src}')" aria-hidden="true"></span></span>`;
  }
  return `<span class="pub-tile" title="${label}" style="--brand:${p.color}"><span class="pub-fallback">${initials}</span></span>`;
}

function charInitials(id) {
  const slug = String(id || "?").split("/").pop().replace(/:.*$/, "");
  const parts = slug.split(/[-_.\s]+/).filter(Boolean);
  const raw = parts.length > 1 ? parts[0][0] + parts[1][0] : slug.slice(0, 2);
  return (raw || "AI").toUpperCase();
}

function charLevel(m) {
  const c = Number(m?.context) || 0;
  if (c >= 1000000) return 90;
  if (c >= 500000) return 80;
  if (c >= 200000) return 70;
  if (c >= 100000) return 60;
  if (c >= 32000) return 45;
  if (c >= 8000) return 30;
  return 20;
}

function charRarity(m) {
  if (m?.free) return { key: "free", label: "GRATIS" };
  if (m?.pricing?.known) return { key: "paid", label: "BERBAYAR" };
  return { key: "unknown", label: "HARGA ?" };
}

function barRow(label, percent, display, kind) {
  const p = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  return `<div class="bar bar-${kind}">
    <div class="bar-head"><span>${esc(label)}</span><b>${esc(display)}</b></div>
    <div class="bar-track"><i class="bar-fill" style="width:${p}%"></i></div>
  </div>`;
}

function charPortrait(modelOrId, icon) {
  const id = typeof modelOrId === "string" ? modelOrId : (modelOrId?.id || "");
  const info = typeof modelOrId === "object" ? publisherInfo(modelOrId) : publisherInfo({ id });
  const logo = info.slug
    ? `<span class="charcard-logo" style="--brand:${info.color};--icon:url('${LOBE_ICON_BASE}/${encodeURIComponent(info.slug)}.svg')"></span>`
    : `<span>${esc(info.initials || charInitials(id))}</span>`;
  return `<div class="charcard-portrait" aria-hidden="true">${logo}<i class="fas ${icon}"></i></div>`;
}

function charSlots(m) {
  return CHAR_SLOTS.map((s) => {
    const on = Boolean(m && m[s.key]);
    return `<span class="slot ${on ? "slot-on" : "slot-off"}" title="${esc(s.label)} ${on ? "aktif" : "tidak tersedia"}">
      <i class="fas ${s.icon}" aria-hidden="true"></i><span>${esc(s.label)}</span>
    </span>`;
  }).join("");
}

function capPill(on, label, icon) {
  return `<span class="cap ${on ? "on" : "off"}"><i class="fas ${icon}" aria-hidden="true"></i>${label}</span>`;
}

function modelCard(m, i) {
  const key = itemKey(m);
  const checked = state.selected.has(key);
  const agent = m.agent?.name || m.agent?.provider || state.agent?.name || state.agent?.provider || "Agent";
  const rarity = m.free ? {cls:"pill-free", label:"Free"} : m.pricing?.known ? {cls:"pill-paid", label:"Paid"} : {cls:"pill-unknown", label:"?"};
  return `<tr class="log-row ${checked ? "is-selected" : ""}" data-key="${esc(key)}">
    <td class="col-check"><input class="row-check model-check" type="checkbox" id="chk-${i}" data-key="${esc(key)}" ${checked ? "checked" : ""}></td>
    <td class="col-model">
      <div class="model-name-wrap">
        ${publisherIconHTML(m,20)}
        <div class="model-name-block">
          <div class="model-name" title="${esc(m.id)}">${esc(m.name || m.id)}</div>
          <span class="model-id-sub">${esc(m.id)}</span>
        </div>
      </div>
    </td>
    <td class="col-provider"><div class="provider-cell">${publisherIconHTML(m,20)}<div class="provider-meta"><span>${esc(publisherInfo(m).label || m.provider || "—")}</span><small>${esc(agent)}</small></div></div></td>
    <td><span class="pill ${rarity.cls}">${rarity.label}</span></td>
    <td class="col-num">${fmt(m.context)}</td>
    <td class="col-num">${fmt(m.maxOutput)}</td>
    <td class="col-caps"><div class="cap-group">
      ${capPill(m.tools, "Tool", "fa-screwdriver-wrench")}
      ${capPill(m.reasoning, "Reason", "fa-brain")}
      ${capPill(m.vision, "Vision", "fa-eye")}
      ${capPill(m.audio, "Audio", "fa-headphones")}
    </div></td>
  </tr>`;
}

function renderModels() {
  const list = visibleModels();
  $("modelCount").textContent = String(list.length);
  $("modelEmpty").classList.toggle("d-none", list.length > 0);
  $("modelGrid").innerHTML = list.map(modelCard).join("");
  for (const input of $("modelGrid").querySelectorAll(".model-check")) {
    input.addEventListener("change", () => toggleSelect(input.dataset.key));
  }
  for (const row of $("modelGrid").querySelectorAll(".log-row")) {
    row.addEventListener("click", (e) => {
      if (e.target.closest("input, a, button, label")) return;
      const key = row.dataset.key;
      const input = row.querySelector(".model-check");
      input.checked = !input.checked;
      toggleSelect(key);
    });
  }
}

function toggleSelect(key) {
  if (state.selected.has(key)) state.selected.delete(key);
  else state.selected.add(key);
  updateStats();
  if (state.filter === "selected") renderModels();
  else {
    const card = $("modelGrid").querySelector(`.model-card[data-key="${CSS.escape(key)}"]`);
    card?.classList.toggle("selected", state.selected.has(key));
  }
}

function filterLabel() {
  return { all: "Semua", free: "Gratis", paid: "Berbayar", selected: "Dipilih" }[state.filter] || "Semua";
}

// Filter menentukan himpunan model yang boleh di-benchmark,
// baik pada mode Dipilih maupun mode Semua. Pencarian tidak ikut membatasi.
function filteredModels() {
  if (state.filter === "free") return state.models.filter((m) => m.free);
  if (state.filter === "paid") return state.models.filter((m) => !m.free);
  if (state.filter === "selected") return state.models.filter((m) => state.selected.has(itemKey(m)));
  return state.models.slice();
}

function benchmarkIds() {
  const allowed = new Set(filteredModels().map(itemKey));
  if (state.benchMode === "all") return [...allowed];
  return [...state.selected].filter((id) => allowed.has(id));
}

function updateStats() {
  const total = state.models.length;
  const free = state.models.filter((m) => m.free).length;
  const currentKeys = new Set(state.models.map(itemKey));
  const selectedHere = [...state.selected].filter((k) => currentKeys.has(k)).length;
  $("modelStats").textContent =
    `Total ${fmt(total)} · gratis ${fmt(free)} · dipilih ${selectedHere}`;
  const ids = benchmarkIds();
  $("benchTarget").textContent = `${ids.length} model akan di-benchmark`;
  $("benchNote").textContent = state.benchMode === "all"
    ? `Mode Semua: seluruh model pada filter "${filterLabel()}".`
    : `Mode Dipilih: checkbox yang sesuai filter "${filterLabel()}".`;
}

/* ---------- Benchmark & hasil ---------- */

async function runBenchmark() {
  const ids = benchmarkIds();
  if (!ids.length) {
    return showAlert(
      "warning",
      state.benchMode === "all"
        ? `Tidak ada model pada filter "${filterLabel()}".`
        : `Tidak ada model yang dipilih pada filter "${filterLabel()}".`,
    );
  }
  if (ids.length > 200) {
    return showAlert("warning", "Maksimal 200 model per benchmark. Persempit filter dulu.");
  }
  if (ids.length > 20 && !confirm(`Bench ${ids.length} model? Ini memakai kuota endpoint Anda.`)) {
    return;
  }
  const prompt = $("benchPrompt").value.trim();
  if (!prompt) return showAlert("warning", "Prompt benchmark tidak boleh kosong.");
  const keywords = $("benchKeywords").value.split(",").map((s) => s.trim()).filter(Boolean);

  const btn = $("btnRun");
  const progress = $("benchProgress");
  setBusy(btn, true, "Mengetes…");
  progress.classList.remove("d-none");
  const bar = $("benchProgressBar");
  bar.style.transform = "scaleX(0)";
  let width = 0;
  const timer = setInterval(() => {
    width = Math.min(92, width + (width < 60 ? 3 : width < 80 ? 1 : 0.4));
    bar.style.transform = `scaleX(${width / 100})`;
    $("benchProgressText").textContent = `Menguji ${ids.length} model… masih berjalan`;
  }, 500);

  try {
    const data = await api("/api/benchmark", {
      method: "POST",
      timeoutMs: 300000,
      body: JSON.stringify({ items: ids.map(parseKey), prompt, keywords }),
    });
    state.results = data;
    renderResults();
    showAlert(
      "success",
      `Selesai: ${data.results.length} model · ${(data.durationMs / 1000).toFixed(1)} detik.`,
    );
    showPanel("hasil");
  } catch (err) {
    const msg = err?.name === "TimeoutError"
      ? "Benchmark timeout (terlalu lama). Coba kurangi jumlah model atau cek koneksi provider."
      : `Benchmark gagal: ${err.message}`;
    showAlert("danger", msg, 9000);
  } finally {
    clearInterval(timer);
    bar.style.transform = "scaleX(1)";
    setTimeout(() => {
      progress.classList.add("d-none");
      bar.style.transform = "scaleX(0)";
    }, 700);
    $("benchProgressText").textContent = "";
    setBusy(btn, false);
  }
}

/* ── Hasil uji: papan petarung ala MMORPG ──────────────────── */
function arenaRank(score, ok) {
  if (!ok) return { key: "ko", label: "KO" };
  const s = Number(score) || 0;
  if (s >= 93) return { key: "s", label: "S" };
  if (s >= 85) return { key: "a", label: "A" };
  if (s >= 70) return { key: "b", label: "B" };
  if (s >= 50) return { key: "c", label: "C" };
  return { key: "d", label: "D" };
}

function resultMeta(r) {
  return state.models.find((m) => m.id === r.id) || {};
}

function charSheet(r, index, { leader = false } = {}) {
  const meta = resultMeta(r);
  const rank = arenaRank(r.score, r.ok);
  const role = charRole(meta);
  const agent = r.agent?.name || r.agent?.provider || "Agent";
  const rarity = meta.free ? "free" : meta.pricing?.known ? "paid" : "unknown";
  const hits = r.hits || [];
  const missing = r.missing || [];
  const skills = r.ok
    ? [
        ...hits.map((k) => `<span class="skill"><i class="fas fa-check" aria-hidden="true"></i>${esc(k)}</span>`),
        ...missing.map(
          (k) => `<span class="skill skill-locked"><i class="fas fa-lock" aria-hidden="true"></i>${esc(k)}</span>`,
        ),
      ].join("")
    : `<span class="skill skill-locked"><i class="fas fa-skull" aria-hidden="true"></i>${esc(r.error || "tidak ada jawaban")}</span>`;

  const bars = r.ok
    ? [
        barRow("HP Kualitas", (r.quality || 0) * 100, pct(r.quality), "hp"),
        barRow("MP Efisiensi", (r.efficiency || 0) * 100, pct(r.efficiency), "mp"),
        barRow("AGI Kecepatan", (r.speed || 0) * 100, pct(r.speed), "sp"),
      ].join("")
    : [
        barRow("HP Kualitas", 0, "0%", "hp"),
        barRow("MP Efisiensi", 0, "0%", "mp"),
        barRow("AGI Kecepatan", 0, "0%", "sp"),
      ].join("");

  return `
  <article class="model-card charcard charsheet tier-${rank.key} rarity-${rarity} ${leader ? "is-leader" : ""} ${r.ok ? "" : "is-ko"}"
           style="--hue:${charHash(r.id)};--i:${index}">
    <div class="charcard-frame">
      <span class="charcard-corner tl" aria-hidden="true"></span>
      <span class="charcard-corner tr" aria-hidden="true"></span>
      <span class="charcard-corner bl" aria-hidden="true"></span>
      <span class="charcard-corner br" aria-hidden="true"></span>
      ${leader ? '<span class="charcard-ribbon"><i class="fas fa-crown" aria-hidden="true"></i>Party Leader</span>' : ""}
      <header class="charcard-head">
        ${charPortrait({id:r.id, provider:(meta.provider||r.agent?.provider||''), name:(meta.name||r.id)}, role.icon)}
        <div class="charcard-ident">
          <span class="charcard-provider">${esc(agent)}${meta.free ? " · GRATIS" : ""}</span>
          <h3 class="charcard-name" title="${esc(r.id)}">${esc(r.id.split("/").pop())}</h3>
          <span class="charcard-role"><i class="fas ${role.icon}" aria-hidden="true"></i>${esc(role.label)} · ${esc(r.grade || "—")}</span>
        </div>
        <div class="charcard-level">
          <span>${leader ? "MVP" : "SKOR"}</span>
          <b>${r.ok ? r.score : "—"}</b>
        </div>
      </header>
      <div class="charcard-rank rank-${rank.key}"><b>${rank.label}</b></div>
      <div class="charcard-bars">${bars}</div>
      <div class="charcard-attrs">
        <div><span>ATK</span><b>${fmt(r.tokensPerSec)}</b><small>tok/dtk</small></div>
        <div><span>DEF</span><b>${r.ok ? fmt(r.totalTokens) : "—"}</b><small>token</small></div>
        <div><span>TIME</span><b>${fmt((Number(r.latencyMs) || 0) / 1000, 2)}</b><small>detik</small></div>
      </div>
      <div class="charcard-skills">
        <span class="charcard-skills-label">Skill</span>
        ${skills}
      </div>
      ${
        leader
          ? `<div class="charcard-reasons">
               <div class="reason-item"><i class="fas fa-check" aria-hidden="true"></i><span>Kata kunci <b>${hits.length}/${(hits.length + missing.length) || hits.length}</b></span></div>
               <div class="reason-item"><i class="fas fa-bolt" aria-hidden="true"></i><span><b>${fmt(r.latencyMs)} ms</b> · ${esc(r.tokenLabel || "—")}</span></div>
               <div class="reason-item"><i class="fas fa-list-check" aria-hidden="true"></i><span>Kualitas ${pct(r.quality)}</span></div>
             </div>`
          : ""
      }
    </div>
  </article>`;
}

function renderResults() {
  const data = state.results;
  if (!data) return;
  const results = data.results || [];
  const okCount = results.filter((r) => r.ok).length;
  const best = results.find((r) => r.ok && r.score > 0) || results[0];
  $("resultEmpty").classList.add("d-none");
  $("resultContent").classList.remove("d-none");

  const agentLabel = data.agent?.name || data.agent?.provider || (data.agents > 1 ? `${data.agents} agen` : "Agent");
  $("arenaSummary").innerHTML = `${results.length} model · <b>${okCount}</b> sukses${
    results.length - okCount ? ` · <b class="ko">${results.length - okCount}</b> KO` : ""
  } · ${(Number(data.durationMs || 0) / 1000).toFixed(1)} detik · ${esc(agentLabel)}`;

  $("arenaLeader").innerHTML = best ? charSheet(best, 0, { leader: true }) : "";

  const roster = results.filter((r) => r !== best);
  $("arenaRoster").innerHTML = roster.length
    ? `<div class="arena-roster-head"><span>Peringkat</span><b>${roster.length} model</b></div>` +
      roster.map((r, i) => charSheet(r, i + 1)).join("")
    : "";

  $("scoreNote").textContent =
    "Rank S ≥ 93 · A ≥ 85 · B ≥ 70 · C ≥ 50 · D < 50 · KO = gagal. Skor = 70% kualitas + 15% kecepatan + 15% efisiensi token, semua model memakai prompt dan kata kunci yang sama.";

  $("resultTableBody").innerHTML = results
    .map((r, i) => {
      const rank = arenaRank(r.score, r.ok);
      return `
      <tr>
        <td><strong>${i + 1}</strong></td>
        <td class="text-truncate" style="max-width:260px" title="${esc(r.id)}"><span style="display:inline-flex;align-items:center;gap:8px;min-width:0">${publisherIconHTML(r,16)}<span style="overflow:hidden;text-overflow:ellipsis">${esc(r.id)}</span></span></td>
        <td class="small">${esc(r.agent?.name || r.agent?.provider || (data.agents === 1 ? data.agent?.name : "—") || "—")}</td>
        <td class="font-weight-bold text-primary">${r.ok ? r.score : "—"}</td>
        <td>${r.ok ? pct(r.quality) : "—"}</td>
        <td>${r.ok ? pct(r.speed) : "—"}</td>
        <td>${r.ok ? pct(r.efficiency) : "—"}</td>
        <td>${r.ok ? fmt(r.totalTokens) : "—"}</td>
        <td>${fmt(r.latencyMs)} ms</td>
        <td><span class="rank-chip rank-${rank.key}">${rank.label}</span></td>
      </tr>`;
    })
    .join("");

  $("resultDetails").innerHTML = results
    .map((r, i) => {
      const tokenClass =
        r.tokenLabel === "Hemat" ? "good" : r.tokenLabel === "Sedang" ? "mid" : r.tokenLabel === "Boros" ? "bad" : "";
      const rank = arenaRank(r.score, r.ok);
      return `
      <div class="card mb-3 shadow-sm">
        <div class="card-header py-2 d-flex justify-content-between align-items-center">
          <div>
            <span class="font-weight-bold text-primary">#${i + 1} · ${esc(r.id)}</span>
            <div class="small text-muted">${esc(r.agent?.name || r.agent?.provider || data.agent?.name || "—")}</div>
          </div>
          <span class="rank-chip rank-${rank.key}">${rank.label}</span>
        </div>
        <div class="card-body p-3">
          ${
            r.ok
              ? `<div class="metric-row mb-2">
                   <span class="metric-pill">Skor ${r.score}</span>
                   <span class="metric-pill">${fmt(r.latencyMs)} ms</span>
                   <span class="metric-pill ${tokenClass}">${fmt(r.totalTokens)} token · ${esc(r.tokenLabel)}</span>
                   <span class="metric-pill">${fmt(r.tokensPerSec)} tok/s</span>
                   <span class="metric-pill">${esc(r.finishReason || "finish -")}</span>
                 </div>
                 <div class="breakdown mb-3">
                   <div class="breakdown-item"><div class="breakdown-head"><span>Kualitas</span><b>${pct(r.quality)}</b></div><small>${(r.hits || []).length} kata kunci terpenuhi</small></div>
                   <div class="breakdown-item"><div class="breakdown-head"><span>Kecepatan</span><b>${pct(r.speed)}</b></div><small>patokan penuh &lt; 60 detik</small></div>
                   <div class="breakdown-item"><div class="breakdown-head"><span>Efisiensi</span><b>${pct(r.efficiency)}</b></div><small>patokan penuh &lt; 4000 token</small></div>
                 </div>
                 ${(r.missing || []).length ? `<div class="small text-muted mb-2">Kata kunci terlewat: ${esc(r.missing.join(", "))}</div>` : ""}
                 <div class="answer-box">${esc(r.text)}</div>`
              : `<div class="alert alert-danger mb-0 small">${esc(r.error)}</div>`
          }
        </div>
      </div>`;
    })
    .join("");
}

function exportCsv() {
  const results = state.results?.results || [];
  const head = [
    "Peringkat", "Model", "Agent", "Skor", "Grade", "Kualitas", "Kecepatan", "Efisiensi",
    "TokenPrompt", "TokenOutput", "TokenTotal", "TokenPerDetik", "LatensiMs",
    "KataKunciTerpenuhi", "KataKunciTerlewat", "Berhasil", "Jawaban",
  ];
  const rows = results.map((r, i) => [
    i + 1, r.id, r.agent?.name || r.agent?.provider || state.results?.agent?.name || "",
    r.ok ? r.score : 0, r.grade, pct(r.quality), pct(r.speed), pct(r.efficiency),
    r.promptTokens || 0, r.completionTokens || 0, r.totalTokens || 0, r.tokensPerSec || 0,
    r.latencyMs || 0, (r.hits || []).join("|"), (r.missing || []).join("|"), r.ok ? "ya" : "tidak",
    r.ok ? r.text : r.error,
  ]);
  const quote = (v) => `"${String(v ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ")}"`;
  const csv = "\uFEFF" + [head, ...rows].map((row) => row.map(quote).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `ai-benchmark-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- Navigasi per panel ---------- */

const PANEL_TITLES = {
  models: "Daftar Model",
  apis: "API Tersimpan",
  koneksi: "Koneksi API",
  hasil: "Hasil Uji",
};

function showPanel(id) {
  if (!PANEL_TITLES[id]) return;
  for (const panel of document.querySelectorAll(".page-panel")) {
    const show = panel.id === id;
    panel.classList.toggle("d-none", !show);
    panel.classList.remove("is-active");
    if (show) {
      void panel.offsetWidth;
      panel.classList.add("is-active");
    }
  }
  for (const link of document.querySelectorAll("#accordionSidebar a.nav-link[data-panel], #accordionSidebar [data-panel].nav-link")) {
    const active = link.dataset.panel === id;
    link.classList.toggle("active", active);
    const li = link.closest(".nav-item, li");
    if (li) li.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  $("pageTitle").textContent = PANEL_TITLES[id];
  history.replaceState(null, "", `#${id}`);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

/* ---------- Events ---------- */

function bindEvents() {
  $("benchPrompt").value = DEFAULT_PROMPT;
  $("benchKeywords").value = DEFAULT_KEYWORDS;

  $("agentName").addEventListener("input", (e) => {
    e.target.dataset.touched = "1";
  });
  $("toggleKey").addEventListener("click", () => {
    const input = $("apiKey");
    input.type = input.type === "password" ? "text" : "password";
    $("toggleKey").innerHTML = `<i class="fas fa-${input.type === "password" ? "eye" : "eye-slash"}"></i>`;
  });
  $("btnSave").addEventListener("click", async () => {
    const btn = $("btnSave");
    setBusy(btn, true, "Menyimpan…");
    try {
      await saveConfig();
      state.agentMode = "single";
      await loadApis();
      await loadModels(true, { all: false });
      showPanel("models");
    } catch (err) {
      showAlert("danger", `Gagal menyimpan: ${err.message}`, 8000);
    } finally {
      setBusy(btn, false);
    }
  });
  $("btnReload").addEventListener("click", () => loadModels(true));
  const presets = $("endpointPresets");
  if (presets) {
    presets.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-endpoint]");
      if (!chip) return;
      const isOpencode = /^opencode:\/\//i.test(chip.dataset.endpoint);
      $("endpoint").value = chip.dataset.endpoint;
      if (chip.dataset.name) $("agentName").value = chip.dataset.name;
      $("agentName").dataset.touched = "1";
      $("apiKey").value = "";
      $("apiKey").disabled = isOpencode;
      $("apiKey").placeholder = isOpencode
        ? "Tidak perlu API key — pakai sesi OpenCode di mesin ini"
        : "Copas API key di sini";
      const label = $("detectedLabel");
      if (label) {
        label.textContent = isOpencode
          ? "Terdeteksi: OpenCode (lokal) · tanpa API key · model free via runtime OpenCode"
          : "Provider dan mode auth terdeteksi otomatis dari host endpoint.";
      }
      showAlert(
        "info",
        isOpencode
          ? "OpenCode lokal: model free dijalankan lewat CLI OpenCode, jadi latency mengukur runtime agent OpenCode (bukan request mentah)."
          : "Isi API key lalu simpan.",
        7000,
      );
    });
  }
  $("endpoint").addEventListener("input", (e) => {
    const isOpencode = /^opencode:\/\//i.test(e.target.value.trim());
    $("apiKey").disabled = isOpencode;
    if (isOpencode) {
      $("apiKey").value = "";
      $("apiKey").placeholder = "Tidak perlu API key — pakai sesi OpenCode di mesin ini";
    } else if (!$("apiKey").value) {
      $("apiKey").placeholder = "Copas API key di sini";
    }
  });
  $("btnRefreshApis").addEventListener("click", loadApis);
  $("agentSelect").addEventListener("change", async (e) => {
    const value = e.target.value;
    if (value === "__all") {
      state.agentMode = "all";
      state.agent = { name: "Gabungan semua agen", provider: "Gabungan semua agen", endpoint: "" };
      { const el=$("endpointLabel"); if(el) el.textContent="gabungan semua agen"; }
      await loadModels(true, { all: true });
      showPanel("models");
      return;
    }
    if (value === "__add") {
      state.editingApiId = null;
      $("endpoint").value = "";
      $("agentName").value = "";
      $("apiKey").value = "";
      const saveBtn = $("btnSave"); if (saveBtn) saveBtn.innerHTML = '<i class="fas fa-save mr-1"></i>Simpan &amp; Cek Model';
      showPanel("koneksi");
      const active = state.apis.find((a) => a.active);
      e.target.value = state.agentMode === "all" ? "__all" : (active?.id || "");
      $("endpoint").focus();
      return;
    }
    if (value) {
      state.agentMode = "single";
      await activateApi(value);
    }
  });
  $("btnClearKey").addEventListener("click", async () => {
    const btn = $("btnClearKey");
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner spin"></i>';
    try {
      await saveConfig({ clearKey: true });
      showAlert("info", "Kunci API dihapus dari config.local.json.");
    } catch (err) {
      showAlert("danger", `Gagal menghapus kunci: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.innerHTML = '<i class="fas fa-trash"></i>';
    }
  });

  for (const chip of $("filterChips").querySelectorAll("button")) {
    chip.addEventListener("click", () => {
      state.filter = chip.dataset.filter;
      for (const b of $("filterChips").querySelectorAll("button")) b.classList.toggle("active", b === chip);
      renderModels();
      updateStats();
    });
  }
  $("modelSearch").addEventListener("input", (e) => {
    state.query = e.target.value;
    renderModels();
  });
  $("sortModel").addEventListener("change", (e) => {
    state.sort = e.target.value;
    renderModels();
  });
  $("btnSelectFree").addEventListener("click", () => {
    for (const m of state.models) if (m.free) state.selected.add(itemKey(m));
    updateStats();
    renderModels();
  });
  $("btnClearSelection").addEventListener("click", () => {
    state.selected.clear();
    updateStats();
    renderModels();
  });

  for (const btn of $("benchMode").querySelectorAll("button")) {
    btn.addEventListener("click", () => {
      state.benchMode = btn.dataset.mode;
      for (const b of $("benchMode").querySelectorAll("button")) b.classList.toggle("active", b === btn);
      updateStats();
    });
  }
  $("btnRun").addEventListener("click", runBenchmark);
  $("btnCsv").addEventListener("click", exportCsv);

  for (const btn of [$("sidebarToggle"), $("sidebarToggleTop")]) {
    btn?.addEventListener("click", () => document.body.classList.toggle("sidebar-toggled"));
  }
  for (const link of document.querySelectorAll("[data-panel]")) {
    link.addEventListener("click", (e) => {
      const panel = link.dataset.panel;
      if (!PANEL_TITLES[panel]) return;
      e.preventDefault();
      showPanel(panel);
    });
  }
  window.addEventListener("hashchange", () => {
    const h = location.hash.replace("#", "");
    if (PANEL_TITLES[h]) showPanel(h);
  });
}

async function init() {
  bindEvents();
  const initial = location.hash.replace("#", "");
  if (PANEL_TITLES[initial]) showPanel(initial);
  try {
    await api("/api/health");
    $("sideStatus").innerHTML = '<i class="fas fa-circle mr-2 text-success"></i>Server aktif';
  } catch (err) {
    $("sideStatus").innerHTML = '<i class="fas fa-circle mr-2 text-danger"></i>Server bermasalah';
    showAlert("danger", `Server lokal tidak merespons: ${err.message}`, 0);
  }
  try { await loadConfig(); } catch {}
  try { await loadApis(); } catch {}
  if (state.endpoint && !state.models.length) await loadModels(false, { all: false }).catch(() => {});
  if (!state.models.length && state.endpoint) { try { await loadModels(true); } catch {} }
}

init();
