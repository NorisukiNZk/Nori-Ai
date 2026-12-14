<div align="center">
  <img src="public/nori-avatar.png" width="96" height="96" alt="Nori AI" style="border-radius: 20px;" />
  <h1>Nori AI</h1>
  <p>
    <strong>Local Agentic Coding &amp; System Studio</strong><br />
    Ruang kerja agent lokal untuk membaca kode, menyusun rencana, mengedit file lewat diff review, menjalankan perintah terminal dengan persetujuan langsung, dan membatalkan perubahan kapan saja lewat riwayat SQLite.
  </p>

  <p>
    <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/Version-v1.0.4-7D3D41?style=flat-square" alt="Version v1.0.4" /></a>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D24.0-1B181A?style=flat-square&logo=node.js&logoColor=E6DFDD" alt="Node.js >= 24.0" />
    <img src="https://img.shields.io/badge/npm%20Dependencies-0-7D3D41?style=flat-square" alt="Zero npm dependencies" />
    <img src="https://img.shields.io/badge/Storage-SQLite%20WAL%20Built--in-1B181A?style=flat-square&logo=sqlite&logoColor=E6DFDD" alt="SQLite WAL Built-in" />
    <img src="https://img.shields.io/badge/Runtime-llama.cpp%20GGUF%20%7C%20OpenAI%20API-7D3D41?style=flat-square" alt="llama.cpp GGUF and OpenAI API" />
    <img src="https://img.shields.io/badge/Desktop-WPF%20WebView2%20.NET%209-1B181A?style=flat-square&logo=dotnet&logoColor=E6DFDD" alt="WPF WebView2 .NET 9" />
    <img src="https://img.shields.io/badge/Tests-28%2F28%20Passing-2D5A43?style=flat-square" alt="28 of 28 Tests Passing" />
  </p>

  <p>
    <a href="#mulai-dalam-60-detik">Mulai Cepat</a> ·
    <a href="#cara-kerja-dan-arsitektur">Arsitektur</a> ·
    <a href="#ruang-kerja-studio-3-panel">Studio 3-Panel</a> ·
    <a href="#ketahanan-inferensi-dan-pemulihan-otomatis">Anti-Stop &amp; Recovery</a> ·
    <a href="#mode-plan-act-dan-keamanan">Plan/Act &amp; Tool</a> ·
    <a href="#katalog-model-gpu-4-gb-vram">Model 4 GB VRAM</a> ·
    <a href="#aplikasi-desktop-windows">Desktop App</a> ·
    <a href="#referensi-api">API</a>
  </p>
</div>

---

## Mengapa Nori AI Dibuat

Sebagian besar alat agent coding memaksa kode proyek dikirim ke cloud atau membebani mesin dengan ratusan paket `node_modules`. Nori AI berjalan penuh di komputer Anda menggunakan modul bawaan **Node.js 24** (`node:http`, `node:sqlite`, `node:child_process`, `node:test`) tanpa satu pun dependensi npm eksternal.

Di sisi model, Nori AI mengendalikan binary lokal `llama-server.exe` (`llama.cpp` GGUF) dengan konfigurasi yang disesuaikan untuk **GPU 4 GB VRAM**, serta tetap mendukung endpoint eksternal kompatibel OpenAI seperti Ollama, LM Studio, atau vLLM. Seluruh riwayat chat, memori, pengaturan, dan snapshot diff untuk `Undo` tersimpan lokal di `data/nori.db`.

| Karakteristik | Fakta Implementasi |
| :--- | :--- |
| **Nol Dependensi npm** | Server, database SQLite WAL, dan 28 suite pengujian berjalan murni di Node.js >= 24.0 tanpa `node_modules` dan tanpa bundler frontend. |
| **Privasi Lokal Penuh** | Kode proyek, riwayat percakapan, dan snapshot rollback hanya tinggal di folder kerja serta `data/nori.db`. |
| **Dioptimalkan untuk VRAM 4 GB** | Flag default `llama-server` mengunci `-np 1`, Flash Attention (`-fa on`), KV cache `q8_0`, dan menyimpan `mmproj` vision di RAM sistem agar model 4B `Q4_K_M` berjalan lega di GPU 4 GB. |
| **Keamanan Human-in-the-Loop** | Semua penulisan file melewati sandbox `resolveSafePath()` dan menghasilkan diff per baris yang bisa di-`Undo` bahkan setelah restart. `delete_file` dan `run_command` selalu menunggu persetujuan eksplisit. |
| **Tahan Sesi Panjang (24 Ronde)** | Auto-Compact otomatis di `>= 80%` CTX, penghitungan token skema tool, pemulihan HTTP 400 `n_ctx`, stall watchdog 90 detik, penyimpanan progres parsial, dan tombol 1-klik `Lanjutkan`. |
| **Desain Terukur WCAG AA** | Palet default Warm Ash-Charcoal & Muted Rosewood (`#171516` / `#E6DFDD` / `#C98B88`) plus mode Warm Porcelain Light (`#F7F4F2` / `#221B1C` / `#8A3F43`), seluruh pasangan warna terverifikasi di [`DESIGN.md`](DESIGN.md). |

---

## Mulai dalam 60 Detik

### Prasyarat

1. **Node.js >= 24.0.0** (diperlukan untuk modul bawaan `node:sqlite`).
2. **Backend inferensi (pilih salah satu):**
   - **Lokal GGUF:** Salin `llama-server.exe` beserta file `.dll` dari [rilis resmi llama.cpp](https://github.com/ggml-org/llama.cpp/releases) (CUDA, Vulkan, atau CPU) ke folder `bin/`.
   - **API Eksternal:** Server kompatibel OpenAI yang sudah aktif (misalnya Ollama di `http://127.0.0.1:11434/v1` atau LM Studio).
3. **Opsional (Desktop Windows):** [.NET 9 SDK](https://dotnet.microsoft.com/download/dotnet/9.0) dan Microsoft Edge WebView2 Runtime untuk membangun `NoriAI.exe`.

### Menjalankan Web Studio

```bash
git clone https://github.com/NorisukiNZk/Nori-Ai.git
cd Nori-Ai
npm start
```

Buka `http://127.0.0.1:3456` di browser.

```bash
# Mode pengembangan (auto-reload saat file src/ berubah)
npm run dev

# Port kustom di PowerShell
$env:PORT = 4000; npm start

# Jalankan seluruh 28 tes otomatis
npm test
```

### Langkah Pertama Setelah Terbuka

1. Klik ikon **Runtime & GPU** di rail kiri, lalu unduh model GGUF dari katalog kurasi (atau pilih API Eksternal) dan klik **Nyalakan llama-server**.
2. Kembali ke **Workbench**, klik tombol **Folder** di topbar atau composer untuk mengaitkan folder kerja proyek Anda.
3. Mulai di mode **Plan** untuk membaca kode dan menyusun langkah tanpa mengubah disk, lalu klik **Setujui & Lanjut (Act)** saat siap mengeksekusi.

---

## Cara Kerja dan Arsitektur

```mermaid
flowchart LR
  subgraph Client["Antarmuka Studio (HTML/CSS/ESM Murni)"]
    Desktop["NoriAI.exe\nWPF + WebView2 (.NET 9)\n2-Stage Splash + Job Object"]
    Browser["Web Browser\n127.0.0.1:3456"]
    UI["Studio 3-Panel\nLeft Sessions · Chat · Right Inspector\n(public/index.html, app.js, styles.css)"]
    Desktop --> UI
    Browser --> UI
  end

  subgraph Core["Backend Node.js 24 (0 Dependensi npm)"]
    Server["HTTP & SSE Router\nrequestTimeout=0 + Ping 15s\n(src/server.js)"]
    Agent["Agent Engine 24 Ronde\nAuto-Compact · Stall Watchdog · XML Fallback\n(src/agent.js)"]
    Tools["10 Tool Sandboxed\nDiff Engine · Persistent Undo · Command Gate\n(src/tools.js)"]
    DB["SQLite WAL Store\nchats · messages · proposals · memories\n(src/db.js)"]
    Runtime["Runtime & GPU Manager\n-np 1 · Port Guard · nvidia-smi · HF DL\n(src/runtime.js)"]
  end

  subgraph Engine["Backend Inferensi"]
    Llama["bin/llama-server.exe\nGGUF Lokal + Vision mmproj"]
    External["OpenAI-Compatible API\nOllama · LM Studio · vLLM"]
  end

  UI <-->|"REST + SSE Stream"| Server
  Server --> Agent
  Server --> Tools
  Server --> Runtime
  Server --> DB
  Agent --> Tools
  Agent --> DB
  Agent --> Runtime
  Runtime <--> Llama
  Runtime <--> External
```

### Siklus Satu Giliran Agent

```mermaid
flowchart TD
  A["Prompt Pengguna + Lampiran / @ File"] --> B{"Konteks >= 80% CTX?"}
  B -- Ya --> C["Auto-Compact Otomatis\nRingkas giliran lama (Undo tetap aman)"]
  B -- Tidak --> D["Susun Prompt + Skema Tool\nTrim budget termasuk overhead 10 tool"]
  C --> D
  D --> E["Stream Inferensi (Ronde 1..24)\nStall Watchdog 90s + Retry Transien"]
  E --> F{"Hasil Ronde?"}
  F -- "HTTP 400 n_ctx" --> G["Pangkas 60% & Retry 1x"] --> E
  F -- "Loop di <think>" --> H["Retry 1x Non-Thinking"] --> E
  F -- "XML <tool_call> mentah" --> I["Fallback Parser XML -> Eksekusi Tool"] --> J["Kembali ke Ronde Berikutnya"] --> D
  F -- "Tool Calls Valid" --> K["Eksekusi Sandboxed\nDiff Proposal / Command Approval"] --> J
  F -- "finish_reason = length" --> L["Auto-Continue 1x\natau tampilkan tombol Lanjutkan"]
  F -- "Error / Dihentikan" --> M["Simpan Progres Parsial ke SQLite\nBanner Status + Tombol Lanjutkan"]
  F -- "Selesai (stop)" --> N["Simpan Pesan + Perbarui CTX & Telemetry"]
```

---

## Ruang Kerja Studio 3-Panel

Antarmuka Nori AI disusun dalam tiga zona fungsional yang dapat diciutkan secara mulus di desktop dan berubah menjadi drawer geser pada layar tablet serta seluler (`ENERGY 2 / RHYTHM 2 / MOTION 3` di [`DESIGN.md`](DESIGN.md)).

### Panel Kiri: Activity Rail & Daftar Sesi Chat
- **Activity Rail (52px):** Akses satu klik ke Workbench, Daftar Sesi, Files, Changes (dengan badge antrean pending), Terminal, Command Palette (`Ctrl+K`), Runtime & GPU (dengan indikator status engine live), Pengaturan, dan pengalih tema.
- **Daftar Sesi Chat:** Mengelompokkan percakapan secara otomatis ke **Hari Ini**, **Kemarin**, **7 Hari Terakhir**, dan **Lebih Lama**. Setiap baris menampilkan judul, chip folder kerja aktif, waktu relatif, jumlah pesan dari SQLite, dan equalizer live 3-bar ketika sesi sedang berjalan.
- **Kontrol Cepat Sesi:** Pencarian sesi bergaya studio lengkap dengan hitungan hasil dan tombol reset, ubah judul langsung secara inline (`Enter` simpan, `Esc` batal), hapus sesi dengan transisi halus, akses **Memori Persisten**, dan tombol pengalih tema Gelap/Terang.

### Kanvas Tengah: Workbench, Timeline Tool & Composer 2-Tingkat
- **Top Command Bar:** Menampilkan judul sesi aktif, pemilih folder proyek, pemicu Command Palette (`Ctrl+K`), tombol **Compact** manual, ekspor percakapan ke Markdown, dan tombol buka/tutup Inspector.
- **Timeline Eksekusi & Pemulihan:** Menampilkan setiap langkah tool, kartu diff inline, kartu izin perintah terminal, panel lipat proses berpikir (`<think>`), serta banner status dengan tombol 1-klik **Lanjutkan** bila respons terpotong atau dihentikan di tengah jalan.
- **Composer 2-Tingkat:** Baris atas memisahkan kontrol berdampak tinggi (`Plan | Act`, `Folder`, `@ File` autocomplete, `Auto-tulis`); baris bawah memuat kontrol sekunder (`Lampiran` gambar/file teks, `Web`, `Mikir`, `Ringkas`, `Jalankan`/`Hentikan`) dengan border beam yang aktif hanya saat streaming.

### Panel Kanan: Resizable Studio Inspector (`Files` / `Changes` / `Terminal`)
- **Files:** Pohon folder lipat-buka dengan pencarian inline, hitungan hasil cocok, tag ekstensi file, indikator modifikasi (`P` pending / `M` applied), tombol `@` hover untuk menyisipkan rujukan file ke prompt, mode **Fokus Editor**, serta editor kode bernomor baris tersinkronisasi (`Ctrl+S` simpan, breadcrumb jalur file, label bahasa, dan posisi `Baris X, Kol Y`).
- **Changes:** Ringkasan total `+baris / -baris`, filter status (`Semua`, `Menunggu`, `Diterapkan`), aksi massal (`Setujui Semua`, `Tolak Semua`), kartu lipat `<details>` untuk riwayat perubahan yang sudah selesai, kontrol **Buka/Ciutkan Semua**, serta tombol **Undo** persisten lintas restart.
- **Terminal:** Antrean perintah shell dengan filter status (`Semua`, `Menunggu`, `Selesai`, `Gagal`), ringkasan jumlah perintah, persetujuan langsung (`Jalankan` / `Tolak`), dan tombol **Salin Output**.

### Studio Status Bar (28px)
Menampilkan status engine, model aktif, mode kerja (`PLAN`/`ACT` + `AUTO-TULIS`), pemakaian VRAM GPU (`nvidia-smi`), dan indikator pemakaian konteks (`CTX %`) secara real-time di bagian bawah jendela.

---

## Ketahanan Inferensi dan Pemulihan Otomatis

Model lokal berukuran 4B pada GPU 4 GB rentan terhenti karena batas konteks, JSON tool terpotong, loop repetisi, atau timeout koneksi. Nori AI memasang pengamanan berlapis di seluruh jalur streaming:

| Sumber Gangguan | Mekanisme Perlindungan di Kode | Lokasi |
| :--- | :--- | :--- |
| **SSE putus di menit ke-5 / abort dini** | Menggunakan `res.on('close')`, menonaktifkan `server.requestTimeout = 0`, mengirim SSE heartbeat `: ping` tiap 15 detik, dan mengubah error pre-stream menjadi event `error`. | [`src/server.js`](src/server.js) |
| **Prefill lama atau stream macet sunyi** | `postCompletionStream` berbasis `node:http`/`node:https` memberi batas prefill 10 menit, stall watchdog per-chunk 90 detik, serta 1x retry otomatis untuk HTTP `429/502/503/504` dan socket reset sebelum token pertama keluar. | [`src/agent.js`](src/agent.js) |
| **Progres hilang saat error atau klik Hentikan** | Seluruh konten, penalaran, dan `toolEvents` yang sudah terkumpul tetap disimpan ke SQLite (`metrics.interrupted = true`) dan ditampilkan kembali di UI beserta tombol **Lanjutkan**. | [`src/agent.js`](src/agent.js), [`public/app.js`](public/app.js) |
| **HTTP 400 `n_ctx exceeded`** | `estimateToolsTokens()` menghitung overhead skema JSON 10 tool (~1.500-2.000 token) dengan rasio konservatif `3.0` karakter/token; jika tetap mentok HTTP 400, agent memangkas budget ke 60% dan mengulang 1x otomatis. | [`src/agent.js`](src/agent.js) |
| **Konteks mendekati 100% di sesi panjang** | **Auto-Compact** berjalan otomatis ketika konteks mencapai `>= 80%` sebelum giliran baru dimulai, meringkas pesan lama secara kronologis tanpa mengganggu tabel proposal `Undo`. | [`src/agent.js`](src/agent.js), [`src/db.js`](src/db.js) |
| **HTTP 500 JSON tool terpotong** | `sanitizeToolCallArgs()` mensterilkan argumen terpotong menjadi JSON valid sebelum dikirim ulang ke parser `--jinja` ketat milik `llama-server` sambil meminta model memecah edit ke `edit_file` kecil. | [`src/agent.js`](src/agent.js) |
| **Jawaban terpotong batas output (`length`)** | Auto-continue 1x tanpa memutus kalimat di tengah; jika masih mentok batas panjang, menandai `truncatedByLength: true` dan memunculkan tombol **Lanjutkan**. | [`src/agent.js`](src/agent.js), [`public/app.js`](public/app.js) |
| **Tag XML `<tool_call>` bocor di ronde normal** | `extractFallbackXmlToolCalls()` membaca format Qwen3 `<function=...>` maupun JSON-in-XML saat `--jinja` meleset, mengeksekusi tool terkait, dan membersihkan tag mentah dari riwayat. | [`src/agent.js`](src/agent.js) |
| **Loop repetisi model 4B & obrolan pra-tool berulang** | Sampling anti-pengulangan (`repeat_penalty: 1.08`, `presence_penalty: 0.45`, `min_p: 0.05`), `detectRepetitionLoop()` (dengan toleransi blok kode ```` ``` ````), retry 1x non-thinking bila loop terjadi di `<think>`, Smart Thinking mode `Act` (nonaktif di ronde `> 0`), `isNearDuplicateNarrative()`, dan `collapseRepeatedText()`. | [`src/agent.js`](src/agent.js) |
| **HTTP 500 Jinja ketat (`Qwen3.5-9B` / `Llama-3`)** | `consolidateSystemMessages()` menyatukan seluruh pesan `role: 'system'` ke indeks `0` sehingga template Jinja ketat tidak menolak pesan sistem di tengah/akhir percakapan. | [`src/agent.js`](src/agent.js) |
| **Aksi palsu tanpa memanggil tool** | `detectPhantomActionClaim()` mencegat klaim *"klik Setujui"* / *"sudah aku edit"* saat `0` tool terpanggil di mode `Act`, membersihkan teks via SSE `content_reset`, lalu mengarahkan model memanggil tool nyata. | [`src/agent.js`](src/agent.js), [`public/app.js`](public/app.js) |
| **Crash VRAM / port bentrok `llama-server`** | Mengunci `-np 1` agar KV cache tidak terbagi, mengecek port bentrok sebelum spawn, mematikan tree proses via `taskkill /T /F` di Windows, dan menerjemahkan log CUDA/VRAM OOM menjadi panduan pemulihan yang jelas. | [`src/runtime.js`](src/runtime.js), [`src/agent.js`](src/agent.js) |

---

## Mode Plan, Act, dan Keamanan

| Mode | Baca File & Sistem | Edit / Tulis / Pindah File | Hapus File (`delete_file`) | Perintah Terminal (`run_command`) |
| :--- | :--- | :--- | :--- | :--- |
| **Plan** | Diizinkan | Diblokir (skema tool dicabut + guard server) | Diblokir | Diblokir |
| **Act** (Default) | Diizinkan | Membuat proposal diff (menunggu `Setujui`) | Proposal manual (menunggu `Setujui`) | Menunggu klik `Jalankan` di kartu perintah |
| **Act + Auto-tulis** | Diizinkan | Langsung ditulis ke disk & tetap bisa di-`Undo` | Wajib persetujuan manual satu per satu | Wajib persetujuan manual |

### 10 Tool Agent Sandboxed

Seluruh operasi file melewati `resolveSafePath()` untuk mencegah path traversal keluar dari folder kerja (termasuk pengecekan symlink dan blokir file sistem sensitif).

| Tool | Sifat | Fungsi & Pengaman |
| :--- | :--- | :--- |
| `get_system_info` | Read-only | Mengambil ringkasan OS, CPU, RAM, GPU/VRAM, ruang disk, dan 10 proses RAM terbesar. |
| `list_files` | Read-only | Membaca pohon folder kerja sambil melewati direktori berat (`node_modules`, `.git`, `bin`, `models`). |
| `search_files` | Read-only | Mencari pola teks lintas file di dalam folder kerja aktif. |
| `read_file` | Read-only | Membaca file penuh atau rentang baris (`start_line`/`end_line`) dengan nomor baris dan batas karakter dinamis. |
| `edit_file` | Mutasi | Pengeditan parsial presisi, mempertahankan line ending CRLF/LF, menolak target ambigu, dan menyusun diff ringkas untuk file besar. |
| `propose_write_file` | Mutasi | Membuat file baru atau mengganti isi file lewat proposal diff dengan snapshot rollback. |
| `move_file` | Mutasi | Memindahkan atau mengganti nama file dalam sandbox dengan perlindungan anti-timpa (`no-overwrite`). |
| `delete_file` | Mutasi | Menghapus satu file target (bukan folder); selalu dikecualikan dari `Auto-tulis` dan `Setujui Semua`. |
| `run_command` | Mutasi | Menjalankan perintah shell satu baris di dalam folder kerja setelah disetujui langsung di UI, dengan batas timeout dan `taskkill /T /F`. |
| `web_search` | Read-only | Pencarian web multi-provider saat toggle `Web` aktif: mode `auto` tanpa API key (Wikipedia EN/ID + Google News RSS dengan pelonggaran kueri otomatis), atau Google Custom Search API, Serper.dev, Tavily, Brave API, dan SearXNG via **Pengaturan**. |

### Alur Diff & Rollback Persisten

1. Setiap `edit_file`, `propose_write_file`, `move_file`, dan `delete_file` menyimpan snapshot isi sebelum dan sesudah perubahan di tabel SQLite `proposals`.
2. Beberapa `edit_file` pada file yang sama dalam satu giliran dikomposisikan berurutan tanpa saling menimpa, disertai pemeriksaan konflik bila file berubah di luar Nori AI.
3. Saat terdapat 2 atau lebih proposal menunggu, bar aksi massal memungkinkan **Setujui Semua** (diterapkan kronologis, melewati `delete_file`) atau **Tolak Semua**.
4. Setiap perubahan yang sudah diterapkan dapat dikembalikan kapan saja lewat tombol **Undo** di tab `Changes`, termasuk setelah aplikasi ditutup dan dibuka ulang.

---

## Katalog Model GPU 4 GB VRAM

Pengunduh bawaan di panel **Runtime & GPU** mendukung unduhan langsung file `.gguf` dari Hugging Face dengan pelacakan progres, pembatalan, dan katalog kurasi berikut:

| Model Kurasi | Kuantisasi | Ukuran | Catatan VRAM |
| :--- | :--- | :--- | :--- |
| DeepSeek-V4-Pro Qwen3.5-4B Heretic | `Q4_K_M` | 2.59 GB | Seimbang kualitas dan kecepatan penuh di GPU 4 GB VRAM |
| DeepSeek-V4-Pro Qwen3.5-4B Heretic | `IQ4_XS` | 2.42 GB | Lebih hemat VRAM untuk ruang konteks 16K yang lebih lega |
| DeepSeek-V4-Pro Qwen3.5-4B Heretic | `Q3_K_M` | 2.16 GB | Paling ringan saat VRAM berbagi dengan aplikasi lain |
| Vision Projector Qwen3.5-4B (`mmproj`) | `Q8_0` | 0.34 GB | Opsional untuk lampiran gambar; berjalan di RAM sistem |

---

## Aplikasi Desktop Windows

Direktori `desktop/` menyediakan pembungkus desktop Windows native berbasis **WPF + WebView2 (.NET 9)** dengan tiga fitur utama:

- **Peluncuran 2-Tahap Tersinkron:** Splash screen native WPF (bertema maskot Warm Ash-Charcoal) menyalakan backend `node src/server.js` pada port lokal acak (`PORT=0`) tanpa jendela terminal, lalu melebur ke animasi masuk 4 zona studio.
- **Pembersihan Proses Bersih:** Mengikat proses Node.js beserta `llama-server.exe` ke **Windows Job Object** (`desktop/ChildProcessJob.cs`) sehingga menutup jendela aplikasi langsung menghentikan seluruh proses anak tanpa meninggalkan proses yatim atau VRAM terkunci.
- **Sinkronisasi Tema DWM:** Warna bilah judul Windows (dark/light title bar) ikut berubah mengikuti tema Nori AI.

Untuk membangun single-file `NoriAI.exe` di root proyek:

```bash
npm run build:exe
```

---

## Pintasan Keyboard

| Pintasan | Aksi |
| :--- | :--- |
| `Ctrl + K` | Membuka atau menutup Command Palette (cari aksi cepat, sesi, dan file proyek) |
| `Enter` | Mengirim prompt di composer (atau menyimpan judul sesi saat rename inline) |
| `Shift + Enter` | Menyisipkan baris baru di composer |
| `Ctrl + S` | Menyimpan file aktif di Code Editor panel kanan |
| `Escape` | Menutup Command Palette, modal, popover `@ File`, drawer overlay, atau membatalkan rename sesi |
| `ArrowLeft` / `ArrowRight` | Mengubah lebar panel Inspector saat fokus berada pada garis pemisah |

---

## Struktur Proyek & Pengujian

```text
Nori-Ai/
├── src/
│   ├── server.js          # HTTP/SSE router, static server, heartbeat 15s, requestTimeout=0
│   ├── agent.js           # Loop 24 ronde, stall watchdog, Auto-Compact, XML fallback, anti-loop
│   ├── tools.js           # 10 tool sandboxed, LCS diff engine, proposal Undo store, command gate
│   ├── db.js              # Skema & CRUD SQLite WAL (chats, messages, proposals, memories, settings)
│   └── runtime.js         # Manajemen llama-server (-np 1, port guard, taskkill), nvidia-smi, HF downloader
├── public/
│   ├── index.html         # Markup 3-panel Studio IDE, boot splash, dan modal
│   ├── styles.css         # Token Warm Ash-Charcoal & Warm Porcelain, layout responsif, Expressive Studio motion
│   ├── app.js             # State frontend, SSE parser, panel sesi/inspector, editor, Command Palette
│   └── nori-avatar.png    # Aset maskot Nori AI
├── desktop/
│   ├── NoriAI.csproj      # Proyek WPF WebView2 (.NET 9)
│   ├── MainWindow.xaml*   # Native splash, DWM dark/light title bar, peluncur backend Node.js
│   ├── ChildProcessJob.cs # Terminasi otomatis proses anak via Windows Job Object
│   └── App.xaml*          # Entrypoint aplikasi WPF
├── test/
│   └── core.test.js       # 28 pengujian unit & integrasi HTTP E2E (node:test)
├── DESIGN.md              # Sistem desain, rasio kontras WCAG AA, dan dial gerak
├── CHANGELOG.md           # Catatan perubahan tiap rilis
└── package.json           # Skrip start, dev, test, build:exe (0 dependensi npm)
```

Suite pengujian di [`test/core.test.js`](test/core.test.js) mencakup **28 tes otomatis** yang dijalankan dengan `npm test`: proteksi path traversal, pencarian & pembacaan file bernomor baris, edit parsial CRLF, komposisi proposal, `Auto-tulis`, `Undo` persisten lintas restart, `get_system_info`, pemangkasan konteks + overhead token skema tool + aturan Jinja `system` indeks 0, approval `run_command`, isolasi mode `Plan`, aksi massal proposal, sanitasi JSON terpotong, wrap-up ronde terakhir, diff file besar, pemutus loop streaming, Auto-Compact `>= 80%`, retry HTTP 503, stall watchdog, penyimpanan progres parsial, diagnostik VRAM OOM, recovery HTTP 400 `n_ctx`, auto-continue `finish_reason=length`, fallback XML `<tool_call>`, retry loop `<think>`, deteksi port bentrok `llama-server`, pencarian web multi-provider (`auto`/Google CSE/Serper/Tavily/Brave/SearXNG + pelonggaran kueri), Smart Thinking + deduplikasi pengantar mode `Act`, dan pencegahan klaim aksi palsu.

---

## Referensi API

<details>
<summary>Lihat seluruh endpoint REST &amp; SSE lokal (<code>/api/*</code>)</summary>

| Kategori | Method &amp; Path | Deskripsi |
| :--- | :--- | :--- |
| **Sistem &amp; Pengaturan** | `GET /api/health` | Status runtime, telemetri GPU, dan pengaturan aktif |
| | `GET /api/gpu` | Statistik VRAM dan penggunaan GPU NVIDIA (`nvidia-smi`) |
| | `GET` / `PUT /api/settings` | Membaca atau menyimpan konfigurasi runtime, model, dan tema |
| **Runtime &amp; Model** | `GET /api/runtime/status` | Status `llama-server` lokal dan 80 baris log terakhir |
| | `POST /api/runtime/start` | Memeriksa ketersediaan port dan menyalakan `llama-server.exe` |
| | `POST /api/runtime/stop` | Menghentikan `llama-server.exe` dan seluruh proses turunannya |
| | `POST /api/runtime/test-external` | Menguji konektivitas endpoint API kompatibel OpenAI |
| | `GET /api/models` | Daftar file GGUF lokal, katalog kurasi, dan unduhan aktif |
| | `POST /api/models/download` | Memulai unduhan file `.gguf` dari URL Hugging Face |
| | `POST /api/models/download/cancel` | Membatalkan unduhan model yang sedang berjalan |
| | `DELETE /api/models/:filename` | Menghapus file model lokal yang tidak sedang aktif |
| **Sesi &amp; Streaming** | `GET` / `POST /api/chats` | Daftar sesi chat (mendukung `?q=` dan `messageCount`) atau buat sesi baru |
| | `GET` / `PATCH` / `DELETE /api/chats/:id` | Detail chat + pesan + proposal, ubah judul/workspace, atau hapus |
| | `POST /api/chats/:id/message` | Mengirim prompt dan menerima aliran SSE (`compacting`, `chat_compacted`, `thinking`, `content`, `tool_start`, `tool_done`, `proposal`, `command_request`, `done`, `aborted`, `error`) |
| | `POST /api/chats/:id/stop` | Menghentikan generasi aktif (menyimpan progres parsial) dan membatalkan perintah pending |
| | `POST /api/chats/:id/compact` | Meringkas riwayat percakapan lama secara manual |
| **Workspace &amp; Memori** | `POST /api/workspace/pick` | Membuka dialog pemilih folder native Windows |
| | `GET /api/workspace/tree` | Membaca pohon file folder kerja (`?dir=`) |
| | `GET` / `PUT /api/workspace/file` | Membaca atau menyimpan isi file workspace dari Code Editor |
| | `GET` / `POST` / `DELETE /api/memories` | Mengelola catatan memori persisten lintas percakapan |
| **Proposal &amp; Perintah** | `POST /api/proposals/:id/approve` | Menyetujui dan menerapkan satu usulan perubahan file |
| | `POST /api/proposals/:id/reject` | Menolak satu usulan perubahan file |
| | `POST /api/proposals/:id/undo` | Mengembalikan file ke snapshot sebelum proposal diterapkan |
| | `POST /api/chats/:id/proposals/resolve-all` | Menyetujui (kecuali `delete_file`) atau menolak semua proposal menunggu |
| | `POST /api/commands/:id/approve` | Menyetujui dan mengeksekusi perintah shell yang sedang menunggu |
| | `POST /api/commands/:id/reject` | Menolak eksekusi perintah shell |

</details>
