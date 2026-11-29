# ai-model-benchmark

| | |
| --- | --- |
| **Status** | `review` |
| **Created** | 2026-11-28 |
| **Last touched** | 2026-11-29 |

## Purpose

Dashboard desktop lokal (tema biru Field Ops, memakai SB Admin 2) untuk:

1. **Copas endpoint + API key** apa pun yang kompatibel dengan OpenAI (`/models` dan `/chat/completions`).
2. **Memindai katalog** endpoint itu: model apa saja yang tersedia, mana yang **gratis**, dan detail kemampuan tiap model (konteks, output maksimum, vision, audio, tool calling, reasoning, modalitas, harga).
3. **Memilih model** lewat checkbox pada kartu-kartu model.
4. **Benchmark** model terpilih dengan prompt yang sama (suhu 0, `max_tokens` 2048) lalu menampilkan:
   - Skor "paling pintar" 0–100 (70% kualitas jawaban, 15% kecepatan, 15% efisiensi token).
   - Ranking + grade (Sangat pintar / Pintar / Cukup / Biasa / Lemah).
   - Jumlah token prompt + output, kecepatan token/detik, dan label Hemat / Sedang / Boros.
   - Jawaban mentah tiap model dan kata kunci yang terpenuhi/terlewat.

Skor adalah **heuristik transparan**, bukan ground truth: kualitas diukur dari kata kunci yang diharapkan, struktur jawaban, dan panjang jawaban. User bisa mengubah prompt dan kata kunci sendiri di UI.

## Arah Desain

- **Product**: alat ukur internal untuk memindai dan membandingkan model AI dari endpoint mana pun.
- **Character**: tenang, presisi, seperti instrumen lapangan.
- **World**: ruang operasi Field Ops — biru IVL, angka, label harga, status koneksi.
- **Moments**: kartu model saat pemindaian dan panel peringkat saat benchmark selesai.
- **Signature**: badge status GRATIS + angka token monospaced rata di satu kolom.

Satu easing untuk seluruh UI, tanpa hover `scale`, tanpa glow, tanpa denyut. Notifikasi muncul sebagai toast di pojok kanan bawah supaya tidak menggeser konten.

## How to Run

Butuh Node.js 20+ (tanpa dependency, tanpa build step).

**Paling gampang: klik dua kali `Buka Dashboard.cmd`.** Server jalan di latar dan browser dibuka otomatis ke `http://127.0.0.1:4781`.

Dari terminal:

```bash
cd projects/ai-model-benchmark
npm start          # buka http://127.0.0.1:4781
npm test           # tes logika normalisasi & scoring
```

Kalau PowerShell menolak `npm.ps1` karena execution policy, pakai `npm.cmd start` / `npm.cmd test` (atau langsung `node server.mjs` dan `node --test tests/*.test.mjs`). Tidak perlu `-ExecutionPolicy Bypass`.

Semua file ada di `H:\Dev.Team\projects\ai-model-benchmark` (repo: https://github.com/ridayz/ai-model-benchmark). Tidak ada yang ditulis ke folder `C:`.

## Cara pakai

1. Buka kartu **Koneksi API** dan tempel endpoint base URL, misalnya:
   - OpenRouter: `https://openrouter.ai/api/v1`
   - OpenAI: `https://api.openai.com/v1`
   - Groq: `https://api.groq.com/openai/v1`
   - Gemini: `https://generativelanguage.googleapis.com/v1beta/openai`
   - Cerebras: `https://api.cerebras.ai/v1`
   - Together: `https://api.together.xyz/v1`
   - NVIDIA NIM: `https://integrate.api.nvidia.com/v1`
- Ollama lokal: `http://127.0.0.1:11434/v1`
- **OpenCode (gratis)**: `opencode://local` — tombol preset **OpenCode — gratis** di panel Koneksi. Tidak perlu API key; memakai CLI `opencode` yang terpasang di mesin ini. Butuh `opencode auth login` (sesi gratis/free tier), dan kuota gratis harian OpenCode tidak boleh habis. Set `OPENCODE_BIN` kalau CLI tidak ketemu otomatis.

### Catatan mode `opencode://local`

Model free milik provider `opencode` **tidak bisa dipanggil langsung** dari luar klien OpenCode (request ke `opencode.ai/inference/...` kena `429 FreeUsageLimitError`). Jadi jalur ini memakai CLI resmi:

```text
opencode models --verbose opencode   -> katalog + metadata
opencode run --format json -m <m>    -> event JSON per langkah
```

Konsekuensi yang perlu diketahui sebelum membandingkan hasil:

- **Yang diukur adalah runtime agent OpenCode**, bukan request mentah ke model: system prompt + tool milik OpenCode ikut (percobaan terukur ~13.8k token input untuk prompt pendek). Skor/latency jadi tidak apple-to-apple dengan agen API biasa; perbandingan antar-model **dalam agen yang sama** tetap adil.
- **Latency dihitung dari timestamp event**, sehingga startup CLI (~1-3 s) tidak ikut terhitung. TTFT (`ttftMs`) tersedia di hasil tapi tidak ditampilkan di tabel.
- **Kuota gratis harian** OpenCode dipakai dua kali per model (generate + pembuatan judul sesi oleh OpenCode sendiri). Kalau kuota habis, model `opencode/*` gagal dengan pesan `Free usage limit reached`.
- Model free OpenCode ditandai **harga 0** dan filter **Gratis**; daftarnya ikut berubah mengikuti `opencode models opencode`.
- **OpenCode Zen** (endpoint `https://opencode.ai/inference/v1` + API key Console) adalah jalur **berbayar** (pay-as-you-go/Go). Berbeda dengan preset `opencode://local` yang gratis.
2. Isi API key (opsional untuk endpoint lokal), klik **Simpan & Cek Model**. **Provider dan mode auth terdeteksi otomatis dari host endpoint** — tidak perlu memilih preset atau bearer/x-api-key. Host yang belum dikenal memakai Bearer; endpoint `localhost`/`127.0.0.1` memakai tanpa auth. Label hasil deteksi muncul di bawah kolom endpoint.
3. Di **Daftar Model** (menu paling atas), pakai filter **Semua / Gratis / Berbayar / Dipilih**, cari nama, lalu centang model. Tombol **Pilih semua gratis** tersedia.
4. Masih di panel **Daftar Model**, bar benchmark ada di **paling atas** dan bersifat **sticky** (tetap terlihat saat menggulir daftar model): pilih mode **Dipilih** atau **Semua sesuai filter**, lalu klik **Jalankan Benchmark**. Prompt dan kata kunci disembunyikan di `<details>` opsional — memakai nilai bawaan juga cukup, buka saja kalau mau diubah. Label "N model akan di-benchmark" dihitung otomatis dari mode + filter (pencarian tidak membatasi).
5. Lihat **Hasil Uji**: model terbaik + alasan kenapa pintar dan cepat, grafik skor kepintaran, grafik efisiensi token, tabel peringkat, jawaban tiap model, dan unduh CSV.

Aturan mode benchmark:

| Mode | Filter Semua | Filter Gratis | Filter Berbayar | Filter Dipilih |
| --- | --- | --- | --- | --- |
| **Dipilih** | checkbox yang dicentang | checkbox yang dicentang & gratis | checkbox yang dicentang & berbayar | checkbox yang dicentang |
| **Semua sesuai filter** | semua model | semua model gratis | semua model berbayar |model yang dicentang |

Menu di sidebar bersifat **panel**: klik satu menu maka hanya panel itu yang tampil (panel lain disembunyikan), judul di topbar ikut berubah, dan URL memakai hash `#models`, `#apis`, `#koneksi`, `#hasil`. **Ringkasan** dan **Benchmark** bukan menu lagi — kontrol benchmark ada di dalam Daftar Model. Setelah benchmark selesai, aplikasi otomatis membuka panel **Hasil Uji**.

Panel **API Tersimpan** berisi semua endpoint yang pernah disimpan. Klik **Pakai** untuk menjadikan salah satu aktif — katalog modelnya dimuat ulang. Klik **Hapus** untuk menghapus API; cache model API itu ikut terbuang, dan bila API yang aktif dihapus, daftar model serta hasil benchmark ikut dikosongkan sebelum API aktif berikutnya dimuat.

Dropdown **Agent** di topbar memilih agen aktif, termasuk opsi **Gabungan semua agen**. Nama agent bisa diisi di kolom **Nama agent** saat menyimpan; bila kosong, nama dibuat otomatis (`Custom 1`, `Custom 2`, dll). **URL endpoint tidak ditampilkan di UI** — tersimpan di backend dan hanya muncul di kolom input saat Anda ingin menggantinya.

Pada mode gabungan, semua model dari semua agen tampil dalam satu daftar; tiap kartu memakai badge nama agen, jadi model dari agen pertama dan kedua mudah dibedakan. Filter **Gratis** pada mode gabungan menampilkan semua model `:free` dari semua agen, dan semuanya siap dicentang untuk di-benchmark.

Benchmark lintas agen mengirim pasangan `{agentId, model}` ke server; server menjalankan tiap agen dengan endpoint dan kuncinya masing-masing, lalu menggabungkan hasil dalam satu peringkat. Kolom **Agent** di tabel hasil, kartu detail, dan CSV menunjukkan nama agen asal model.

## Keamanan & data

- Semua API tersimpan di `data/apis.json` (masuk `.gitignore`), **hanya di server lokal**, tidak pernah dikirim ke browser dan tidak muncul di UI setelah disimpan. `config.local.json` hanya menyimpan port + API aktif.
- Browser hanya berbicara ke `127.0.0.1`; server yang memanggil endpoint AI. Ini menghindari masalah CORS saat file dibuka dari desktop.
- Katalog di-cache 5 menit. Tombol **Cek ulang** memaksa pemindaian baru (tidak menghabiskan kuota inference).
- Metadata yang tipis (endpoint selain OpenRouter) diperkaya best-effort dari katalog publik OpenRouter; baris yang terpengaruh ditandai "diperluas". Jika gagal, aplikasi tetap memakai metadata endpoint saja.
- Endpoint arbitrary bersifat user-driven: hanya mesin sendiri yang bisa mengakses server (`127.0.0.1`).

## Struktur

```
server.mjs                 static + multi-API: /api/apis, /api/models, /api/benchmark
launcher.mjs               pastikan server hidup lalu buka browser
Buka Dashboard.cmd         shortcut klik-dua-kali
src/
  index.html               layout SB Admin 2
  styles.css               tema biru #003070 + override SB Admin 2
  app.js                   logika UI, filter, checkbox, render hasil
  vendor/                  SB Admin 2 CSS + Font Awesome (lokal, tanpa CDN)
scripts/lib/upstream.mjs   klien OpenAI-compatible, normalisasi, scoring
scripts/lib/opencode-bridge.mjs  bridge gratis ke CLI OpenCode lokal (opencode://local)
tests/*.test.mjs           tes murni (node --test tests/*.test.mjs)
config.example.json        contoh konfigurasi
config.local.json          port + id API aktif (gitignored)
data/apis.json             daftar API + kunci + cache model (gitignored)
```

## Endpoint lokal

| Route | Fungsi |
| --- | --- |
| `GET /api/health` | status server + API aktif (tanpa key) |
| `GET /api/apis` | daftar API tersimpan (tanpa key) + jumlah model cache |
| `POST /api/apis` | tambah/perbarui API dari endpoint + key, lalu jadikan aktif |
| `POST /api/apis/:id/activate` | ganti API aktif |
| `DELETE /api/apis/:id` | hapus API beserta cache modelnya |
| `GET /api/config` | baca API aktif (kompatibel dengan UI lama) |
| `POST /api/config` | simpan/perbarui API aktif |
| `GET /api/models?refresh=1` | katalog model API aktif (cache 5 menit per API) |
| `POST /api/benchmark` | jalankan benchmark pada API aktif |

## Catatan

- Model dianggap gratis bila `pricing.prompt` dan `pricing.completion` keduanya 0, atau id/nama mengandung `:free`. Untuk endpoint tanpa informasi harga, status ditandai "harga ?".
- Benchmark memakai satu prompt yang sama untuk semua model agar adil. `max_tokens` 2048 memberi ruang bagi model reasoning; bila tetap terpotong, `finish_reason` dan skor kualitas menunjukkan hal itu.
- Konkurensi benchmark dibatasi 3 agar tidak langsung kena rate limit.
- File hasil tidak disimpan otomatis; tombol **Unduh CSV** di panel hasil yang menyimpan ke komputer user.

## Not Done

- [ ] Multi-prompt benchmark (knowledge / coding / reasoning terpisah)
- [ ] Riwayat hasil lintas sesi
- [ ] LLM-as-judge untuk menilai kualitas jawaban
