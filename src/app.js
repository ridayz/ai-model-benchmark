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
  if (opts.body) opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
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
    $("endpoint").value = c.endpoint || "";
    $("detectedLabel").textContent = c.endpoint
      ? `Terdeteksi: ${c.provider || "Custom"} · ${authLabel(c.authMode)}`
      : "Provider dan mode auth terdeteksi otomatis dari host endpoint.";
    $("configStatus").textContent = c.endpoint
      ? c.hasKey
        ? "Siap"
        : "Endpoint tersimpan"
      : "Belum terhubung";
    $("endpointLabel").textContent = c.name || (c.endpoint ? "agen belum diberi nama" : "agen belum dipilih");
    $("apiKey").placeholder = c.hasKey
      ? "Kunci tersimpan · kosongkan untuk tetap memakainya"
      : "Copas API key di sini";
    $("btnClearKey").classList.toggle("d-none", !c.hasKey);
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
  if (!clearKey) payload.apiKey = $("apiKey").value.trim();
  if (!payload.endpoint) return showAlert("warning", "Endpoint belum diisi.");
  await api("/api/config", { method: "POST", body: JSON.stringify(payload) });
  $("apiKey").value = "";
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
            <div class="d-flex justify-content-between align-items-start mb-2">
              <span class="font-weight-bold text-gray-800">${esc(a.name || a.provider || "Custom")}</span>
              ${a.active ? '<span class="badge badge-primary">Aktif</span>' : ""}
            </div>
            <div class="small text-muted mb-3">
              ${a.hasKey ? "Kunci tersimpan" : "Tanpa kunci"} · ${esc(authLabel(a.authMode))}
              · model: ${a.cachedModels === null ? "belum dipindai" : fmt(a.cachedModels)}
            </div>
            <div class="d-flex gap-2">
              ${
                a.active
                  ? ""
                  : `<button class="btn btn-sm btn-primary btn-use" data-id="${esc(a.id)}"><i class="fas fa-check mr-1"></i>Pakai</button>`
              }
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

function capBadge(label, on, kind = "") {
  return `<span class="cap-badge ${on ? kind : "cap-off"}">${on ? "✓" : "–"} ${esc(label)}</span>`;
}

function modelCard(m, i) {
  const key = itemKey(m);
  const checked = state.selected.has(key);
  const agentBadge =
    m.agent?.name || m.agent?.provider || state.agent?.name || state.agent?.provider || "Agent";
  const freeBadge = m.free
    ? '<span class="badge badge-success">GRATIS</span>'
    : m.pricing.known
      ? '<span class="badge badge-secondary">BERBAYAR</span>'
      : '<span class="badge badge-warning">HARGA ?</span>';
  const modalities = (m.inputModalities || []).join(", ") || "teks";
  return `
  <div class="col-xl-4 col-lg-6 mb-4">
    <div class="card model-card shadow-sm ${checked ? "selected" : ""}" data-key="${esc(key)}">
      <div class="card-header py-2 d-flex justify-content-between align-items-center gap-2">
        <span class="text-xs font-weight-bold text-primary text-uppercase text-truncate" style="max-width:42%">${esc(m.provider)}</span>
        <span class="badge agent-badge text-truncate">${esc(agentBadge)}</span>
        ${freeBadge}
      </div>
      <div class="card-body p-3">
        <div class="form-check mb-1">
          <input class="form-check-input model-check" type="checkbox" id="chk-${i}" data-key="${esc(key)}" ${checked ? "checked" : ""}>
          <label class="form-check-label font-weight-bold text-gray-800" for="chk-${i}">${esc(m.name)}</label>
        </div>
        <div class="model-id text-muted text-truncate" title="${esc(m.id)}">${esc(m.id)}</div>
        <div class="mt-2">
          ${capBadge("Tool call", m.tools)}
          ${capBadge("Reasoning", m.reasoning)}
          ${capBadge("Vision", m.vision, "cap-vision")}
          ${capBadge("Audio", m.audio, "cap-audio")}
        </div>
        <div class="model-meta small mt-2">
          <span>Konteks <b>${fmt(m.context)}</b></span>
          <span>Output <b>${fmt(m.maxOutput)}</b></span>
          <span>Input <b>${esc(modalities)}</b></span>
        </div>
        <details class="mt-2">
          <summary>Detail kemampuan &amp; harga</summary>
          <div class="detail-list">
            <div><b>ID:</b> ${esc(m.id)}</div>
            <div><b>Agen:</b> ${esc(agentBadge)}</div>
            <div><b>Provider:</b> ${esc(m.provider)} · <b>Dibuat:</b> ${m.created ? esc(new Date(m.created * 1000).toLocaleDateString("id-ID")) : "—"}</div>
            <div><b>Harga prompt:</b> <span class="${m.free ? "price-free" : ""}">${esc(price(m.pricing?.prompt))}</span> · <b>output:</b> <span class="${m.free ? "price-free" : ""}">${esc(price(m.pricing?.completion))}</span> / 1M token</div>
            <div><b>Status:</b> ${esc(m.freeReason || "—")} · <b>Sumber:</b> ${esc(m.capabilitySource || "endpoint")}${m.enriched ? " · diperluas" : ""}</div>
            <div><b>Output:</b> ${esc((m.outputModalities || []).join(", ") || "teks")} · <b>Knowledge:</b> ${esc(m.knowledge || "—")}</div>
            <div><b>Parameter:</b> ${esc((m.parameters || []).join(", ") || "—")}</div>
            ${m.description ? `<div><b>Deskripsi:</b> ${esc(m.description)}</div>` : ""}
          </div>
        </details>
      </div>
    </div>
  </div>`;
}

function renderModels() {
  const list = visibleModels();
  $("modelCount").textContent = String(list.length);
  $("modelEmpty").classList.toggle("d-none", list.length > 0);
  $("modelGrid").innerHTML = list.map(modelCard).join("");
  for (const input of $("modelGrid").querySelectorAll(".model-check")) {
    input.addEventListener("change", () => toggleSelect(input.dataset.key));
  }
  for (const card of $("modelGrid").querySelectorAll(".model-card")) {
    card.addEventListener("click", (e) => {
      if (e.target.closest("details, a, input, label")) return;
      const key = card.dataset.key;
      const input = card.querySelector(".model-check");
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
  setBusy(btn, true, "Berjalan…");
  progress.classList.remove("d-none");
  const bar = $("benchProgressBar");
  bar.style.transform = "scaleX(0)";
  let width = 0;
  const timer = setInterval(() => {
    width = Math.min(88, width + 3);
    bar.style.transform = `scaleX(${width / 100})`;
    $("benchProgressText").textContent = `Menguji ${ids.length} model…`;
  }, 350);

  try {
    const data = await api("/api/benchmark", {
      method: "POST",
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
    showAlert("danger", `Benchmark gagal: ${err.message}`, 9000);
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

function scoreRow(label, value, extraClass = "") {
  return `
    <div class="score-bar-row">
      <div class="score-bar-head"><span>${esc(label)}</span><b>${pct(value)}</b></div>
      <div class="score-bar-track"><div class="score-bar-fill ${extraClass}" style="width:${Math.max(0, Math.min(100, value * 100))}%"></div></div>
    </div>`;
}

function renderResults() {
  const data = state.results;
  if (!data) return;
  const results = data.results || [];
  const best = results.find((r) => r.ok && r.score > 0) || results[0];
  $("resultEmpty").classList.add("d-none");
  $("resultContent").classList.remove("d-none");

  $("winnerName").textContent = best ? best.id : "—";
  $("winnerScore").textContent = best ? String(best.score ?? 0) : "0";
  $("winnerGrade").textContent = best ? best.grade || "—" : "—";
  const sourceAgent = best?.agent || data.agent;
  const agentText = sourceAgent
    ? `${sourceAgent.name || sourceAgent.provider || "Agent"} · `
    : "";
  $("winnerMeta").textContent = best?.ok
    ? `${agentText}Kualitas ${pct(best.quality)} · kecepatan ${pct(best.speed)} · efisiensi ${pct(best.efficiency)} · ${fmt(best.totalTokens)} token`
    : best?.error || "—";

  const hits = best?.hits?.length ?? 0;
  const totalKw = (data.keywords || []).length || hits;
  $("winnerReasons").innerHTML = best?.ok
    ? `<div class="small font-weight-bold text-gray-700 mb-2">Kenapa model ini pintar dan cepat</div>
       <div class="d-flex flex-wrap">
         <span class="reason-item"><i class="fas fa-check"></i><span>Kata kunci terpenuhi <b>${hits}/${totalKw}</b></span></span>
         <span class="reason-item"><i class="fas fa-bolt"></i><span>Latensi <b>${fmt(best.latencyMs)} ms</b> · kecepatan ${pct(best.speed)}</span></span>
         <span class="reason-item"><i class="fas fa-coins"></i><span><b>${fmt(best.totalTokens)} token</b> · ${esc(best.tokenLabel)} · efisiensi ${pct(best.efficiency)}</span></span>
         <span class="reason-item"><i class="fas fa-list-check"></i><span>Kualitas jawaban ${pct(best.quality)} (struktur + panjang + kata kunci)</span></span>
       </div>`
    : `<div class="small text-muted">${esc(best?.error || "Tidak ada hasil yang berhasil.")}</div>`;

  $("scoreNote").textContent =
    "Skor 0–100 = 70% kualitas jawaban + 15% kecepatan (patokan penuh di bawah 60 detik) + 15% efisiensi token (patokan penuh di bawah 4000 token). Semua model mendapat prompt dan kata kunci yang sama.";

  $("scoreChart").innerHTML = results
    .map((r) => scoreRow(`${esc(r.id)}`, (r.score || 0) / 100))
    .join("") || '<div class="text-muted small">Tidak ada hasil.</div>';

  const maxTokens = Math.max(1, ...results.map((r) => r.totalTokens || 0));
  $("tokenChart").innerHTML =
    results
      .map(
        (r) =>
          `<div class="score-bar-row">
             <div class="score-bar-head">
               <span>${esc(r.id)}</span>
               <b>${fmt(r.totalTokens)} token · ${esc(r.tokenLabel || "—")}</b>
             </div>
             <div class="score-bar-track"><div class="score-bar-fill token" style="width:${Math.round(
               ((r.totalTokens || 0) / maxTokens) * 100,
             )}%"></div></div>
             <div class="small text-muted mt-1">prompt ${fmt(r.promptTokens)} · output ${fmt(r.completionTokens)} · ${fmt(r.tokensPerSec)} token/detik</div>
           </div>`,
      )
      .join("") || '<div class="text-muted small">Tidak ada hasil.</div>';

  $("resultTableBody").innerHTML = results
    .map(
      (r, i) => `
      <tr>
        <td><strong>${i + 1}</strong></td>
        <td class="text-truncate" style="max-width:230px" title="${esc(r.id)}">${esc(r.id)}</td>
        <td class="small">${esc(r.agent?.name || r.agent?.provider || (data.agents === 1 ? data.agent?.name : "—") || "—")}</td>
        <td class="font-weight-bold text-primary">${r.ok ? r.score : "—"}</td>
        <td>${r.ok ? pct(r.quality) : "—"}</td>
        <td>${r.ok ? pct(r.speed) : "—"}</td>
        <td>${r.ok ? pct(r.efficiency) : "—"}</td>
        <td>${r.ok ? fmt(r.totalTokens) : "—"}</td>
        <td>${fmt(r.latencyMs)} ms</td>
        <td><span class="badge ${r.ok && r.score >= 70 ? "badge-success" : r.ok ? "badge-warning" : "badge-danger"}">${esc(r.grade)}</span></td>
      </tr>`,
    )
    .join("");

  $("resultDetails").innerHTML = results
    .map((r, i) => {
      const tokenClass =
        r.tokenLabel === "Hemat" ? "good" : r.tokenLabel === "Sedang" ? "mid" : r.tokenLabel === "Boros" ? "bad" : "";
      return `
      <div class="card mb-3 shadow-sm">
        <div class="card-header py-2 d-flex justify-content-between align-items-center">
          <div>
            <span class="font-weight-bold text-primary">#${i + 1} · ${esc(r.id)}</span>
            <div class="small text-muted">${esc(r.agent?.name || r.agent?.provider || data.agent?.name || "—")}</div>
          </div>
          <span class="badge ${r.ok && r.score >= 70 ? "badge-success" : r.ok ? "badge-warning" : "badge-danger"}">${esc(r.grade)}</span>
        </div>
        <div class="card-body p-3">
          ${
            r.ok
              ? `<div class="mb-2">
                   <span class="metric-pill">Skor ${r.score}</span>
                   <span class="metric-pill">${fmt(r.latencyMs)} ms</span>
                   <span class="metric-pill ${tokenClass}">${fmt(r.totalTokens)} token · ${esc(r.tokenLabel)}</span>
                   <span class="metric-pill">${fmt(r.tokensPerSec)} tok/s</span>
                   <span class="metric-pill">${esc(r.finishReason || "finish ?")}</span>
                 </div>
                 <div class="breakdown mb-3">
                   <div>Kualitas <b>${pct(r.quality)}</b><small>${(r.hits || []).length} kata kunci terpenuhi</small></div>
                   <div>Kecepatan <b>${pct(r.speed)}</b><small>patokan penuh &lt; 60 detik</small></div>
                   <div>Efisiensi <b>${pct(r.efficiency)}</b><small>patokan penuh &lt; 4000 token</small></div>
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
  for (const link of document.querySelectorAll("#accordionSidebar a.nav-link[data-panel]")) {
    const active = link.dataset.panel === id;
    link.parentElement.classList.toggle("active", active);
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
  $("btnRefreshApis").addEventListener("click", loadApis);
  $("agentSelect").addEventListener("change", async (e) => {
    const value = e.target.value;
    if (value === "__all") {
      state.agentMode = "all";
      state.agent = { name: "Gabungan semua agen", provider: "Gabungan semua agen", endpoint: "" };
      $("endpointLabel").textContent = "gabungan semua agen";
      await loadModels(true, { all: true });
      showPanel("models");
      return;
    }
    if (value === "__add") {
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
  for (const link of document.querySelectorAll("#accordionSidebar a.nav-link[data-panel]")) {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      showPanel(link.dataset.panel);
    });
  }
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
  await loadConfig();
  await loadApis();
}

init();
