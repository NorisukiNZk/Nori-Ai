# Changelog Nori AI

## v1.0.4

Rilis peningkatan stabilitas agent mode `Act`, kompatibilitas template Jinja ketat untuk model `Qwen3.5-9B`, penjaga anti-aksi-palsu, serta perombakan pencarian web multi-provider bebas blokir.

### Perbaikan & Peningkatan
- **Mesin Pencarian Web Multi-Provider (`src/tools.js`, `src/db.js`, `public/index.html`, `public/app.js`):** Mengganti pencarian web DuckDuckGo (yang sering timeout/diblokir di jaringan Indonesia) dengan mode default `auto` tanpa API key (Wikipedia EN/ID + Google News RSS) lengkap dengan pelonggaran kueri bertahap (`buildRelaxedQueries`) dan ringkasan intro Wikipedia 650 karakter, ditambah dukungan resmi untuk **Google Custom Search API (`google-cse`)**, **Serper.dev**, **Tavily AI**, **Brave API**, **SearXNG**, `google-news`, dan `wikipedia` dari menu **Pengaturan**.
- **Kompatibilitas Template Jinja Ketat Qwen3.5-9B / Llama-3 (`consolidateSystemMessages` di `src/agent.js`):** Menyatukan seluruh pesan `role: 'system'` (termasuk catatan pemangkasan konteks dan instruksi wrap-up ronde akhir) ke indeks `0`, serta memindahkan pesan pemulihan XML `<tool_call>` ke `role: 'user'` untuk mencegah HTTP 500 `Jinja Exception: System message must be at the beginning!`.
- **Smart Thinking & Eksekusi Senyap Mode `Act` (`src/agent.js`, `public/app.js`):** Di mode `Act`, `<think>` otomatis hanya berjalan pada Ronde 0 dan dinonaktifkan pada ronde tool lanjutan (`round > 0`), narasi pengantar yang hampir identik antar-ronde disaring oleh `isNearDuplicateNarrative()`, riwayat `tool_calls` mengirim `content: null` untuk memutus pola meniru diri sendiri, cache baca `seenReadCalls` di-invalidasi per file yang diubah saja, dan `consecutiveToolErrors >= 3` menghentikan putaran error berulang lebih awal.
- **Penjaga Anti-Aksi-Palsu (`detectPhantomActionClaim` + SSE `content_reset`):** Mencegat balasan teks yang mengklaim *"klik Setujui"* / *"cek tab Changes"* / *"sudah aku edit"* ketika `0` tool benar-benar dipanggil di mode `Act`, membersihkan teks palsu secara live via event `content_reset`, lalu mengarahkan model memanggil tool nyata.
- **Pengujian:** Menambahkan 3 tes regresi baru (total 28/28 tes lulus).

## v1.0.3

Rilis peningkatan besar untuk ketahanan inferensi anti-stop, Auto-Compact konteks otomatis, palet studio selaras maskot, animasi pembukaan 2-tahap, serta perombakan penuh panel Sesi Chat kiri dan Inspector kanan ke level Expressive Studio.

### Ketahanan Inferensi & Stabilitas Agent (Prioritas Kritis & Tinggi)
- **Pengamanan koneksi SSE (`src/server.js`):** Mengganti `req.on('close')` menjadi `res.on('close')`, menonaktifkan batas default 5 menit (`server.requestTimeout = 0` & `res.setTimeout(0)`), menambahkan heartbeat `: ping` tiap 15 detik, dan mengubah error pre-stream menjadi event `error` SSE.
- **Stall watchdog & retry transien (`src/agent.js`):** Mengganti `fetch` completion dengan `postCompletionStream` (`node:http`/`node:https`) berbatas prefill 10 menit, stall watchdog per-chunk 90 detik, serta 1x retry otomatis untuk HTTP `429/502/503/504` dan socket reset sebelum token pertama keluar.
- **Simpan progres parsial + tombol 1-klik `Lanjutkan`:** Ketika error atau tombol `Hentikan` terjadi di ronde tengah, teks, penalaran, dan `toolEvents` tetap disimpan ke SQLite (`metrics.interrupted = true`) dan ditampilkan dengan banner status serta tombol `Lanjutkan`.
- **Estimasi token skema tool & recovery HTTP 400 `n_ctx`:** Menambahkan `estimateToolsTokens()` untuk menghitung 10 definisi tool dengan divisor `3.0` karakter/token; jika tetap mentok HTTP 400 `context size`, agent memangkas konteks ke 60% budget dan mengulang 1x.
- **Auto-Compact otomatis (`>= 80%` CTX):** Meringkas percakapan lama secara otomatis sebelum konteks penuh (dengan timestamp kronologis di `src/db.js`) tanpa mengganggu riwayat `Undo`.
- **Auto-continue `finish_reason=length` & fallback XML `<tool_call>`:** Menyambung 1x otomatis saat jawaban normal terpotong batas output dan mem-parse `<tool_call>` XML mentah (format Qwen3 & JSON-in-XML) di ronde 0-22 agar tugas tidak berhenti di tengah jalan.
- **Pemulihan loop `<think>` & toleransi blok kode:** Mengulang 1x dengan `enableThinking: false` bila repetisi terjadi hanya di `<think>`, dan melonggarkan ambang deteksi loop di dalam blok kode ```` ``` ````.
- **Hardening `llama-server.exe` (`src/runtime.js`):** Mengunci `-np 1`, menambahkan cek port bentrok sebelum spawn, terminasi proses tree via `taskkill /T /F` di Windows, dan diagnostik crash VRAM/CUDA OOM langsung dari log.

### UI/UX Expressive Studio & Desktop Launcher
- **Palet selaras maskot (WCAG AA):** Memperbarui Dark Mode ke Warm Ash-Charcoal & Muted Rosewood (`#171516` / `#E6DFDD` / `#C98B88`) dan Light Mode ke Warm Porcelain (`#F7F4F2` / `#221B1C` / `#8A3F43`), seluruh kontras diverifikasi di `DESIGN.md`.
- **Perombakan Panel Kiri (Daftar Sesi Chat):** Memperbaiki ketidakcocokan class CSS, mengelompokkan sesi menurut waktu (`Hari Ini`, `Kemarin`, `7 Hari Terakhir`, `Lebih Lama`), menampilkan tag folder proyek & jumlah pesan, ubah judul inline, kotak pencarian studio, serta efek spotlight, ripple, stagger masuk, dan penanda aktif pegas.
- **Perombakan Panel Kanan (`Files` / `Changes` / `Terminal`):** Pohon folder lipat-buka, pencarian inline + hitungan cocok, badge `P`/`M`, tombol `@` cepat, `Fokus Editor`, footer breadcrumb + posisi kursor `Baris X, Kol Y`, ringkasan `+ / -` dengan kartu `<details>` & `Undo` inline di `Changes`, serta filter status di `Terminal`.
- **Animasi pembukaan 2-tahap:** Splash screen native WPF (`desktop/MainWindow.xaml*`) tersinkron dengan curtain web dan masuk bertahap 4 zona studio.
- **Pengujian:** Menambahkan 4 tes regresi baru (total 25/25 tes lulus).

## v1.0.2

Rilis peningkatan ketahanan anti-loop untuk model lokal 4B serta diff presisi untuk file berukuran besar.

### Perbaikan & Peningkatan
- **Sampling anti-pengulangan untuk `llama-server`:** Mengirim parameter aman untuk kode (`top_p: 0.92`, `min_p: 0.05`, `repeat_penalty: 1.08`, `repeat_last_n: 256`, `presence_penalty: 0.45`) guna mencegah loop pengulangan kalimat pada model lokal Qwen3/Qwen3.5-4B.
- **Pemutus loop real-time saat streaming (`detectRepetitionLoop`):** Otomatis memutus stream yang mengulang baris/blok identik 4 kali berturut-turut dan membersihkan ekor duplikat sebelum disimpan ke SQLite.
- **Pembersih riwayat & `Compact` (`collapseRepeatedText`):** Otomatis merampingkan pesan lama yang terlanjur penuh pengulangan sebelum dikirim ulang ke model maupun saat meringkas percakapan.
- **Loop breaker tool & anti-duplikat edit pending:** Memblokir pengulangan `read_file` identik tanpa perubahan file dan mencegah proposal `edit_file` ganda yang masih menunggu persetujuan, ditambah catatan `pendingProposalsNote` pada hasil `read_file`.
- **Diff presisi file besar (`buildLineDiff`):** Memangkas prefix & suffix yang identik sebelum LCS sehingga perubahan kecil pada file >500 baris tampil ringkas (mis. `+2 / -0`) alih-alih seluruh file.
- **Pemisah paragraf antar-ronde:** Menyisipkan jarak paragraf `\n\n` saat ronde agent baru mulai menulis teks agar kalimat tidak menempel.
- **Pengujian:** Menambahkan 2 tes regresi baru (total 21/21 tes lulus).

## v1.0.1

Rilis perbaikan stabilitas agent lokal untuk pengeditan file besar dan sesi multi-langkah.

### Perbaikan & Peningkatan
- **Fix HTTP 500 `Failed to parse tool call arguments as JSON`:** Menambahkan `sanitizeToolCallArgs()` di `src/agent.js` agar argumen tool yang terpotong batas token atau tidak valid selalu disterilkan menjadi JSON valid sebelum dikirim ke `llama-server` pada ronde berikutnya, disertai instruksi pemulihan otomatis agar model memecah edit ke beberapa `edit_file` kecil.
- **Kompresi argumen tool lama di konteks:** Penulisan file besar pada ronde sebelumnya kini diringkas otomatis menjadi JSON valid ringkas saat konteks menipis sehingga multi-edit file panjang tetap lega.
- **Batas `max_tokens` adaptif + default `4096`:** Menaikkan default `maxTokens` dari `2048` ke `4096` (nol tambahan VRAM) dan membatasinya secara dinamis mengikuti sisa kapasitas `ctxSize`.
- **Kuota ronde agent naik `12 -> 24` + efisiensi `read_file`:** Memperluas batas ronde agent menjadi 24 ronde dan mengarahkan `read_file` membaca blok 200-300 baris per panggilan agar file panjang tidak menghabiskan kuota ronde sebelum sempat mengedit.
- **Penutupan ronde terakhir bersih:** Menambahkan instruksi wrap-up eksplisit di ronde terakhir dan menyaring tag `<tool_call>` mentah bila model tetap mencoba memanggil tool saat kuota habis.
- **Pengujian:** Menambahkan 2 tes regresi (total 19/19 tes lulus).

## v1.0.0

Rilis perdana **Nori AI**, ruang kerja agent coding dan analisis sistem lokal berbasis `llama-server` (GGUF) serta API kompatibel OpenAI, berjalan di Node.js >= 24 tanpa dependensi npm eksternal.

### Sorotan Rilis
- **Agentic Studio IDE 3-Panel:** Activity Rail 52px, Sessions Drawer, Command Bar + Command Palette (`Ctrl+K`), Composer 2-tingkat (`@ File`), Resizable Right Inspector (`Files` dengan editor bernomor baris `Ctrl+S`, `Changes` dengan aksi massal & `Undo` persisten, `Terminal` dengan persetujuan langsung), serta Studio Status Bar 28px.
- **Mode Plan, Act, dan Auto-tulis:** Mode `Plan` memblokir seluruh mutasi di sisi skema dan server; mode `Act` menjaga keamanan lewat diff per baris dan persetujuan perintah; `Auto-tulis` menyimpan edit langsung sambil tetap melindungi `delete_file` dan `run_command` dengan konfirmasi manual.
- **10 Tool Sandboxed + Rollback Persisten:** `get_system_info`, `list_files`, `search_files`, `read_file`, `edit_file`, `propose_write_file`, `move_file`, `delete_file`, `run_command`, dan `web_search`, lengkap dengan tabel SQLite `proposals` untuk 1-klik `Undo` lintas restart.
- **Manajemen Runtime & GPU 4 GB VRAM:** Peluncur `llama-server.exe` lokal dengan Flash Attention, KV cache `q8_0`, pemantau VRAM `nvidia-smi`, pengunduh model GGUF Hugging Face bawaan, plus dukungan endpoint eksternal kompatibel OpenAI.
- **Matte Charcoal Dark + Warm Alabaster Light:** Kontras terverifikasi WCAG AA (`DESIGN.md`) dengan efek studio responsif yang menghormati `prefers-reduced-motion`.
- **Desktop Launcher Windows (`NoriAI.exe`):** Pembungkus WPF + WebView2 (.NET 9) dengan Windows Job Object agar proses anak berhenti bersih saat jendela ditutup.
