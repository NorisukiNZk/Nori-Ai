<div align="center">
  <img src="public/nori-avatar.png" width="92" height="92" alt="Nori AI" style="border-radius: 18px;" />
  <h1>Nori AI</h1>
  <p>
    <strong>Local Agentic Coding &amp; System Studio</strong><br />
    Workspace agent lokal berbasis <code>llama-server</code> (GGUF) dan API kompatibel OpenAI, berjalan 100% di mesin Anda dengan nol dependensi npm, kontrol Plan/Act, diff review, serta rollback persisten.
  </p>

  <p>
    <img src="https://img.shields.io/badge/Node.js-%3E%3D24.0-285948?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24.0" />
    <img src="https://img.shields.io/badge/Dependencies-Zero%20npm-1E2024?style=flat-square" alt="Zero npm dependencies" />
    <img src="https://img.shields.io/badge/Storage-SQLite%20WAL%20Built--in-1E2024?style=flat-square&logo=sqlite&logoColor=DFDFE3" alt="SQLite Built-in" />
    <img src="https://img.shields.io/badge/Runtime-llama.cpp%20GGUF%20%7C%20OpenAI%20API-285948?style=flat-square" alt="llama.cpp GGUF and OpenAI API" />
    <img src="https://img.shields.io/badge/Desktop-WPF%20WebView2%20.NET%209-1E2024?style=flat-square&logo=dotnet&logoColor=DFDFE3" alt="WPF WebView2 .NET 9" />
    <img src="https://img.shields.io/badge/Tests-21%20Passing-285948?style=flat-square" alt="21 Tests Passing" />
  </p>

  <p>
    <a href="#arsitektur">Arsitektur</a> ·
    <a href="#fitur-studio">Fitur Studio</a> ·
    <a href="#mode-kerja-agent">Mode Plan &amp; Act</a> ·
    <a href="#tool-agent--keamanan">Tool &amp; Keamanan</a> ·
    <a href="#mulai-cepat">Mulai Cepat</a> ·
    <a href="#aplikasi-desktop-windows">Desktop App</a> ·
    <a href="#pintasan-keyboard">Pintasan</a> ·
    <a href="#referensi-api">API</a>
  </p>
</div>

---

## Ringkasan

Nori AI adalah ruang kerja agent lokal untuk membaca repositori, menganalisis kondisi perangkat keras, menyusun rencana perubahan, mengedit kode secara parsial, menjalankan perintah terminal dengan persetujuan langsung, dan membatalkan perubahan kapan saja lewat riwayat SQLite lokal.

Seluruh backend dibangun menggunakan modul bawaan Node.js 24 (`node:http`, `node:sqlite`, `node:child_process`, `node:test`) tanpa satu pun paket npm eksternal, dipasangkan dengan antarmuka studio 3-panel berbasis HTML/CSS/ESM murni serta pembungkus desktop Windows WPF WebView2 opsional.

### Prinsip Desain Utama

| Pilar | Implementasi Nyata di Kode |
| :--- | :--- |
| **Privasi Lokal Penuh** | Riwayat sesi, memori persisten, pengaturan, dan snapshot rollback tersimpan lokal di `data/nori.db` (SQLite WAL). Tidak ada telemetri atau penyimpanan cloud. |
| **Nol Dependensi npm** | Backend dan pengujian berjalan langsung di Node.js >= 24.0 tanpa `node_modules` dan tanpa tahap build frontend. |
| **Ramah GPU 4 GB VRAM** | Konfigurasi bawaan `llama-server` mengaktifkan Flash Attention, KV cache terkuantisasi `q8_0`, dan menjaga `mmproj` vision di RAM sistem agar model 4B Q4_K_M muat penuh di VRAM 4 GB. |
| **Human-in-the-Loop Aman** | Setiap penulisan file menghasilkan diff per baris dengan tombol `Setujui`, `Tolak`, dan `Undo` persisten; penghapusan file dan eksekusi perintah terminal selalu meminta persetujuan eksplisit. |
| **Desain Terukur (WCAG AA)** | Tema default Matte Charcoal Dark (`#161719` / `#DFDFE3`) dan mode Warm Alabaster Light (`#F6F5F0` / `#181D1A`) diverifikasi kontrasnya dan didokumentasikan di [`DESIGN.md`](DESIGN.md). |

---

## Arsitektur

```mermaid
flowchart LR
  subgraph Client["Antarmuka Studio"]
    Desktop["NoriAI.exe (WPF + WebView2 .NET 9)"]
    Browser["Browser Web (127.0.0.1:3456)"]
    UI["Studio IDE 3-Panel\n(public/index.html, app.js, styles.css)"]
    Desktop --> UI
    Browser --> UI
  end

  subgraph Server["Node.js 24 Local Server (Zero npm deps)"]
    HTTP["HTTP & SSE Router\n(src/server.js)"]
    Agent["Agent Loop 24 Ronde\nPlan / Act + Context Guard\n(src/agent.js)"]
    Tools["Sandboxed Workspace Tools\nDiff, Undo & Command Gate\n(src/tools.js)"]
    DB["SQLite WAL Store\nchats, messages, proposals, memories\n(src/db.js)"]
    Runtime["Runtime & Model Manager\nGPU nvidia-smi + HF Downloader\n(src/runtime.js)"]
  end

  subgraph Inference["Engine Inferensi"]
    Llama["llama-server.exe\n(Model GGUF Lokal + Vision mmproj)"]
    External["API Kompatibel OpenAI\n(Ollama, LM Studio, dll.)"]
  end

  UI <-->|"REST + Server-Sent Events"| HTTP
  HTTP --> Agent
  HTTP --> Tools
  HTTP --> Runtime
  HTTP --> DB
  Agent --> Tools
  Agent --> DB
  Agent --> Runtime
  Runtime <--> Llama
  Runtime <--> External
```

---

## Fitur Studio

### 1. Antarmuka Agentic Studio 3-Panel
- **Activity Rail (52px) & Sessions Drawer:** Navigasi vertikal untuk Workbench, Files, Changes, Terminal, Runtime & GPU, dan Pengaturan, lengkap dengan pencarian riwayat sesi dan drawer yang bisa diciutkan secara halus di desktop atau menjadi sheet geser di layar sempit.
- **Command Bar & Command Palette (`Ctrl+K`):** Pencarian aksi cepat untuk berpindah mode (`Plan`/`Act`), mengganti folder kerja, membuka tab Inspector, berpindah tema, atau melompat langsung ke file proyek.
- **2-Tier Composer:** Baris atas fokus pada konteks agent (`Plan | Act`, `Folder`, `@ File` picker, `Auto-tulis`), baris bawah menampung kontrol pendukung (`Lampiran` gambar/teks, `Web`, `Mikir`, `Ringkas`, `Jalankan`/`Hentikan`).
- **Resizable Right Inspector (`Files` / `Changes` / `Terminal`):**
  - **Files:** Pohon file workspace dengan filter cepat dan editor kode bernomor baris tersinkronisasi (`Ctrl+S` untuk simpan langsung).
  - **Changes:** Pusat tinjau seluruh diff perubahan dengan filter (`Semua`, `Menunggu`, `Diterapkan`), aksi massal (`Setujui Semua`, `Tolak Semua`), dan tombol `Undo` persisten lintas restart.
  - **Terminal:** Riwayat dan antrean persetujuan langsung untuk setiap perintah shell yang diajukan agent, beserta tombol `Salin Output`.
- **Studio Telemetry Status Bar (28px):** Memantau status engine, nama model aktif, mode kerja, penggunaan VRAM GPU (`nvidia-smi`), dan persentase konteks secara real-time.
- **Tema Matte Charcoal & Micro-Interactions:** Mode Gelap Matte Charcoal dan Mode Terang Warm Alabaster, dilengkapi pointer spotlight, sliding indicator pills, orbiting border beam saat streaming aktif, serta seluruh animasi dibungkus `@media (prefers-reduced-motion: no-preference)`.

### 2. Loop Agent Multi-Ronde & Penjaga Konteks
- Mendukung hingga **24 ronde pemanggilan tool berantai** dalam satu giliran percakapan (ronde terakhir menonaktifkan tool dengan instruksi rangkuman eksplisit dan pembersihan tag `<tool_call>` agar tidak bocor sebagai teks mentah).
- **Pemangkasan Konteks Otomatis (`trimApiMessagesForContext`):** Secara dinamis meringkas output tool lama dan batas karakter `read_file` sesuai `ctxSize` agar percakapan panjang tetap berjalan tanpa melampaui kapasitas konteks model lokal.
- **Parser `<think>` Streaming:** Memisahkan blok penalaran `<think>...</think>` maupun `reasoning_content` ke panel lipat terpisah tanpa terputus di batas chunk SSE.

### 3. Manajemen Runtime & Model Lokal
- Menjalankan dan menghentikan `bin/llama-server.exe` langsung dari UI lengkap dengan streaming log, deteksi GPU NVIDIA real-time, serta pengaturan `ctxSize`, `gpuLayers`, `flashAttn`, dan tipe KV cache (`q8_0`/`f16`).
- Pengunduh model GGUF bawaan dari Hugging Face dengan pelacakan progres, pembatalan unduhan, dan katalog kurasi yang diuji aman untuk GPU 4 GB VRAM:

| Model Kurasi | Kuantisasi | Ukuran | Kegunaan |
| :--- | :--- | :--- | :--- |
| DeepSeek-V4-Pro Qwen3.5-4B Heretic | `Q4_K_M` | 2.59 GB | Seimbang kualitas dan kecepatan di GPU 4 GB VRAM |
| DeepSeek-V4-Pro Qwen3.5-4B Heretic | `IQ4_XS` | 2.42 GB | Lebih hemat VRAM untuk ruang konteks lebih lega |
| DeepSeek-V4-Pro Qwen3.5-4B Heretic | `Q3_K_M` | 2.16 GB | Paling ringan saat VRAM berbagi dengan aplikasi lain |
| Vision Projector Qwen3.5-4B (`mmproj`) | `Q8_0` | 0.34 GB | Opsional untuk lampiran gambar (berjalan di RAM sistem) |

- Mendukung koneksi ke **API eksternal kompatibel OpenAI** (Ollama, LM Studio, vLLM, atau endpoint lokal/remote lainnya) jika Anda tidak ingin menjalankan `llama-server` internal.

---

## Mode Kerja Agent

| Mode | Baca File & Sistem | Edit / Tulis / Pindah File | Hapus File (`delete_file`) | Perintah Terminal (`run_command`) |
| :--- | :--- | :--- | :--- | :--- |
| **Plan** | Diizinkan | Diblokir (skema tool dicabut + guard server) | Diblokir | Diblokir |
| **Act** (Default) | Diizinkan | Membuat proposal diff (menunggu `Setujui`) | Proposal manual (menunggu `Setujui`) | Menunggu klik `Jalankan` di kartu perintah |
| **Act + Auto-tulis** | Diizinkan | Langsung ditulis ke disk & tetap bisa di-`Undo` | Tetap wajib persetujuan manual satu per satu | Tetap wajib persetujuan manual |

Pada jawaban mode **Plan**, Nori AI menyediakan tombol cepat **Jalankan Rencana (Act)** untuk langsung beralih ke mode Act dan mengeksekusi rencana yang baru disetujui.

---

## Tool Agent & Keamanan

Semua operasi file melewati `resolveSafePath()` untuk mencegah path traversal keluar dari folder kerja aktif (termasuk resolusi symlink dan proteksi file sistem sensitif).

| Tool | Sifat | Fungsi & Pengaman |
| :--- | :--- | :--- |
| `get_system_info` | Read-only | Mengambil ringkasan OS, CPU, RAM, GPU/VRAM, kapasitas disk, dan 10 proses RAM terbesar. |
| `list_files` | Read-only | Menampilkan pohon folder kerja dengan pengecualian direktori berat (`node_modules`, `.git`, `bin`, `models`). |
| `search_files` | Read-only | Pencarian teks cepat lintas file di dalam folder kerja. |
| `read_file` | Read-only | Membaca file penuh atau rentang baris (`start_line`/`end_line`) dengan nomor baris dan batas karakter dinamis. |
| `edit_file` | Mutasi | Pengeditan parsial target-pengganti presisi, mempertahankan line ending CRLF/LF, dan menolak target ambigu. |
| `propose_write_file` | Mutasi | Membuat file baru atau menulis ulang isi file melalui sistem proposal diff. |
| `move_file` | Mutasi | Memindahkan atau mengganti nama file dalam sandbox dengan perlindungan anti-timpa (`no-overwrite`). |
| `delete_file` | Mutasi | Menghapus satu file target (bukan direktori); selalu dikecualikan dari `Auto-tulis` dan `Setujui Semua`. |
| `run_command` | Mutasi | Menjalankan perintah shell di dalam folder kerja setelah disetujui langsung di UI, dengan batas timeout dan terminasi pohon proses (`taskkill /T /F`). |
| `web_search` | Read-only | Pencarian web opsional melalui DuckDuckGo ketika toggle `Web` diaktifkan. |

### Alur Diff, Aksi Massal & Rollback Persisten

1. Setiap `edit_file`, `propose_write_file`, `move_file`, dan `delete_file` disimpan ke tabel SQLite `proposals` lengkap dengan snapshot isi sebelum dan sesudah perubahan.
2. Beberapa `edit_file` pada file yang sama dalam satu giliran dikomposisikan secara berurutan tanpa saling menimpa, disertai deteksi konflik jika file berubah di luar Nori AI sebelum disetujui.
3. Ketika ada 2 atau lebih proposal menunggu, bar aksi massal muncul di atas composer dan di tab `Changes` untuk **Setujui Semua** (diterapkan kronologis, melewati `delete_file`) atau **Tolak Semua**.
4. Setiap proposal yang sudah diterapkan (`Disetujui` atau `Auto-diterapkan`) dapat dibatalkan kapan saja, bahkan setelah aplikasi ditutup dan dibuka ulang, lewat tombol **Undo** di tab `Changes` (dilengkapi pelindung konflik jika file telah diedit lagi secara manual).

---

## Mulai Cepat

### Prasyarat
- **Node.js >= 24.0.0** (diperlukan untuk modul bawaan `node:sqlite`).
- **Salah satu backend inferensi:**
  - Binary `llama-server.exe` dari [rilis resmi llama.cpp](https://github.com/ggml-org/llama.cpp/releases) diletakkan di folder `bin/` (untuk inferensi GGUF lokal), **atau**
  - Server API kompatibel OpenAI yang sudah berjalan (misalnya Ollama di `http://127.0.0.1:11434/v1` atau LM Studio).
- **Opsional (Desktop Windows):** [.NET 9 SDK](https://dotnet.microsoft.com/download/dotnet/9.0) dan Microsoft Edge WebView2 Runtime untuk mem-build `NoriAI.exe`.

### 1. Clone dan Jalankan Web Studio

```bash
git clone https://github.com/NorisukiNZk/Nori-Ai.git
cd Nori-Ai
npm start
```

Buka browser di `http://127.0.0.1:3456`.

Untuk mode pengembangan dengan auto-reload saat mengubah file server:

```bash
npm run dev
```

Untuk menentukan port kustom:

```powershell
$env:PORT = 4000
npm start
```

### 2. Menyiapkan Model Lokal (llama-server)

1. Unduh paket rilis Windows `llama.cpp` (CUDA atau Vulkan/CPU) dan salin `llama-server.exe` beserta file `.dll` pendukungnya ke folder `bin/`.
2. Buka Nori AI, klik ikon **Runtime & GPU** di Activity Rail kiri.
3. Unduh salah satu model GGUF dari katalog kurasi (atau masukkan URL Hugging Face `.gguf` kustom), lalu klik **Nyalakan llama-server**.
4. Kembali ke **Workbench**, pilih folder kerja proyek Anda, dan mulai gunakan mode `Plan` atau `Act`.

---

## Aplikasi Desktop Windows

Nori AI menyertakan pembungkus desktop Windows native berbasis **WPF + WebView2 (.NET 9)** di direktori `desktop/`.

Fitur utama launcher desktop:
- Menjalankan backend `node src/server.js` secara otomatis dengan port acak (`PORT=0`) tanpa jendela terminal tambahan.
- Mengikat proses anak Node.js dan `llama-server.exe` ke **Windows Job Object** (`desktop/ChildProcessJob.cs`) sehingga menutup jendela aplikasi langsung mematikan seluruh proses turunan secara bersih tanpa proses yatim.
- Menyinkronkan tema bilah judul Windows (DWM dark/light title bar) dan warna splash screen dengan pilihan tema Nori AI.

Untuk membangun single-file executable `NoriAI.exe` di root proyek:

```bash
npm run build:exe
```

---

## Pintasan Keyboard

| Pintasan | Aksi |
| :--- | :--- |
| `Ctrl + K` | Membuka atau menutup Command Palette (cari aksi cepat & file workspace) |
| `Enter` | Mengirim prompt di composer |
| `Shift + Enter` | Membuat baris baru di composer |
| `Ctrl + S` | Menyimpan perubahan file aktif di Code Editor Inspector |
| `Escape` | Menutup Command Palette, modal, popover `@ File`, atau drawer overlay |
| `ArrowLeft` / `ArrowRight` | Mengubah lebar panel Inspector saat fokus berada di divider pemisah |

---

## Struktur Proyek & Pengujian

```text
Nori-Ai/
├── src/
│   ├── server.js          # Server HTTP lokal, static file server, REST & SSE router
│   ├── agent.js           # Loop agent 24 ronde, think-tag parser, context guard, compact chat
│   ├── tools.js           # 10 tool agent sandboxed, diff engine, proposal store, command gate
│   ├── db.js              # Skema & CRUD SQLite WAL (chats, messages, proposals, memories, settings)
│   └── runtime.js         # Manajemen llama-server, deteksi GPU nvidia-smi, pengunduh GGUF HF
├── public/
│   ├── index.html         # Markup Agentic Studio 3-panel & modal
│   ├── styles.css         # Token Matte Charcoal & Alabaster Light, layout responsif, motion layer
│   ├── app.js             # State frontend, streaming SSE, editor bernomor baris, Command Palette
│   └── nori-avatar.png    # Aset avatar Nori AI
├── desktop/
│   ├── NoriAI.csproj      # Proyek WPF WebView2 (.NET 9)
│   ├── MainWindow.xaml*   # Jendela native, sinkronisasi tema DWM, peluncur server
│   ├── ChildProcessJob.cs # Pembersihan otomatis proses anak via Windows Job Object
│   └── App.xaml*          # Entrypoint aplikasi WPF
├── test/
│   └── core.test.js       # 21 pengujian unit & integrasi HTTP E2E (node:test)
├── DESIGN.md              # Dokumentasi sistem desain, rasio kontras WCAG AA, dan dial gerak
└── package.json           # Skrip start, dev, test, build:exe (nol dependensi npm)
```

Jalankan seluruh rangkaian pengujian otomatis (sandbox path traversal, parser `<think>`, SQLite CRUD, edit parsial CRLF, komposisi proposal, `Auto-tulis`, rollback persisten dengan proteksi konflik, `get_system_info`, context trimming, approval `run_command`, isolasi mode `Plan`, aksi massal, dan rute HTTP E2E):

```bash
npm test
```

---

## Referensi API

<details>
<summary>Lihat seluruh endpoint REST &amp; SSE lokal (<code>/api/*</code>)</summary>

| Kategori | Method &amp; Path | Deskripsi |
| :--- | :--- | :--- |
| **Sistem &amp; Pengaturan** | `GET /api/health` | Status runtime, telemetri GPU, dan pengaturan aktif |
| | `GET /api/gpu` | Statistik VRAM dan penggunaan GPU NVIDIA (`nvidia-smi`) |
| | `GET` / `PUT /api/settings` | Membaca atau menyimpan konfigurasi runtime, model, dan tema |
| **Runtime &amp; Model** | `GET /api/runtime/status` | Status `llama-server` lokal dan log terbaru |
| | `POST /api/runtime/start` | Menyalakan `llama-server.exe` dengan konfigurasi aktif |
| | `POST /api/runtime/stop` | Menghentikan proses `llama-server.exe` |
| | `POST /api/runtime/test-external` | Menguji konektivitas endpoint API kompatibel OpenAI |
| | `GET /api/models` | Daftar file GGUF lokal, katalog kurasi, dan unduhan aktif |
| | `POST /api/models/download` | Memulai unduhan file `.gguf` dari URL Hugging Face |
| | `POST /api/models/download/cancel` | Membatalkan unduhan model yang sedang berjalan |
| | `DELETE /api/models/:filename` | Menghapus file model lokal yang tidak sedang dipakai |
| **Sesi &amp; Streaming** | `GET` / `POST /api/chats` | Daftar sesi chat (mendukung pencarian `?q=`) atau buat sesi baru |
| | `GET` / `PATCH` / `DELETE /api/chats/:id` | Detail chat + pesan + proposal, ubah judul/workspace, atau hapus |
| | `POST /api/chats/:id/message` | Mengirim prompt dan menerima aliran SSE (`thinking`, `content`, `tool_start`, `tool_done`, `proposal`, `command_request`, `done`) |
| | `POST /api/chats/:id/stop` | Menghentikan generasi aktif dan membatalkan antrean perintah |
| | `POST /api/chats/:id/compact` | Meringkas riwayat percakapan lama untuk menghemat konteks |
| **Workspace &amp; Memori** | `POST /api/workspace/pick` | Membuka dialog pemilih folder native Windows |
| | `GET /api/workspace/tree` | Membaca pohon file folder kerja (`?dir=`) |
| | `GET` / `PUT /api/workspace/file` | Membaca atau menyimpan isi file workspace dari Code Editor |
| | `GET` / `POST` / `DELETE /api/memories` | Mengelola catatan memori persisten lintas percakapan |
| **Proposal &amp; Perintah** | `POST /api/proposals/:id/approve` | Menyetujui dan menerapkan satu usulan perubahan file |
| | `POST /api/proposals/:id/reject` | Menolak satu usulan perubahan file |
| | `POST /api/proposals/:id/undo` | Mengembalikan file ke kondisi sebelum proposal diterapkan |
| | `POST /api/chats/:id/proposals/resolve-all` | Menyetujui (kecuali `delete_file`) atau menolak semua proposal menunggu |
| | `POST /api/commands/:id/approve` | Menyetujui dan mengeksekusi perintah shell yang sedang menunggu |
| | `POST /api/commands/:id/reject` | Menolak eksekusi perintah shell |

</details>
