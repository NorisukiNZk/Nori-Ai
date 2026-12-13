import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { Readable } from 'node:stream';

const HF_REPO = 'mradermacher/DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic-GGUF';

export const CURATED_MODELS = [
  {
    id: 'ds-v4-pro-qwen35-4b-q4km',
    name: 'DeepSeek-V4-Pro Qwen3.5-4B Heretic (Q4_K_M)',
    filename: 'DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic.Q4_K_M.gguf',
    repo: HF_REPO,
    url: `https://huggingface.co/${HF_REPO}/resolve/main/DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic.Q4_K_M.gguf`,
    sizeGb: 2.59,
    kind: 'model',
    vramNote: 'Cocok penuh di GPU 4 GB VRAM (seimbang kualitas dan kecepatan)'
  },
  {
    id: 'ds-v4-pro-qwen35-4b-iq4xs',
    name: 'DeepSeek-V4-Pro Qwen3.5-4B Heretic (IQ4_XS)',
    filename: 'DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic.IQ4_XS.gguf',
    repo: HF_REPO,
    url: `https://huggingface.co/${HF_REPO}/resolve/main/DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic.IQ4_XS.gguf`,
    sizeGb: 2.42,
    kind: 'model',
    vramNote: 'Lebih hemat VRAM di GPU 4 GB, lega untuk konteks 16K'
  },
  {
    id: 'ds-v4-pro-qwen35-4b-q3km',
    name: 'DeepSeek-V4-Pro Qwen3.5-4B Heretic (Q3_K_M)',
    filename: 'DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic.Q3_K_M.gguf',
    repo: HF_REPO,
    url: `https://huggingface.co/${HF_REPO}/resolve/main/DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic.Q3_K_M.gguf`,
    sizeGb: 2.16,
    kind: 'model',
    vramNote: 'Paling ringan jika GPU berbagi VRAM dengan aplikasi lain'
  },
  {
    id: 'ds-v4-pro-qwen35-4b-mmproj',
    name: 'Vision Projector Qwen3.5-4B (mmproj-Q8_0)',
    filename: 'DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic.mmproj-Q8_0.gguf',
    repo: HF_REPO,
    url: `https://huggingface.co/${HF_REPO}/resolve/main/DeepSeek-V4-Pro-Qwen3.5-4B-UNCENSORED-heretic.mmproj-Q8_0.gguf`,
    sizeGb: 0.34,
    kind: 'mmproj',
    vramNote: 'Opsional untuk lampiran gambar; jalan di RAM 16 GB tanpa membebani VRAM'
  }
];

function execFileAsync(cmd, args, timeout = 3000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout, stderr });
    });
  });
}

function checkPortAvailable(host, port) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        reject(
          new Error(
            `Port ${port} di ${host} sudah dipakai proses lain (kemungkinan llama-server lama masih berjalan). Tutup proses tersebut atau ubah port di menu Runtime & GPU.`
          )
        );
      } else {
        resolve();
      }
    });
    probe.once('listening', () => {
      probe.close(() => resolve());
    });
    probe.listen({ port, host, exclusive: true });
  });
}

function terminateChildTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    return;
  }
  try {
    child.kill('SIGKILL');
  } catch {}
}

export function createRuntimeManager({ rootDir, db }) {
  const binPath = path.join(rootDir, 'bin', 'llama-server.exe');
  const modelsDir = path.join(rootDir, 'models');
  fs.mkdirSync(modelsDir, { recursive: true });

  let proc = null;
  let state = 'stopped'; // 'stopped' | 'starting' | 'running' | 'error'
  let lastError = '';
  let startedAt = null;
  let activeConfig = null;
  const logs = [];
  const downloads = new Map();

  let gpuCache = { ts: 0, data: null };

  function pushLog(line) {
    const clean = String(line || '').trimEnd();
    if (!clean) return;
    logs.push(`[${new Date().toLocaleTimeString('id-ID', { hour12: false })}] ${clean}`);
    if (logs.length > 250) logs.splice(0, logs.length - 250);
  }

  async function getGpuStats() {
    const now = Date.now();
    if (gpuCache.data && now - gpuCache.ts < 2000) {
      return gpuCache.data;
    }
    const ramTotalMiB = Math.round(os.totalmem() / (1024 * 1024));
    const ramFreeMiB = Math.round(os.freemem() / (1024 * 1024));
    const ramUsedMiB = Math.max(0, ramTotalMiB - ramFreeMiB);
    const base = {
      gpuAvailable: false,
      gpuName: null,
      vramUsedMiB: 0,
      vramTotalMiB: 0,
      vramFreeMiB: 0,
      gpuUtilPct: 0,
      gpuTempC: null,
      ramUsedMiB,
      ramTotalMiB
    };
    try {
      const { stdout } = await execFileAsync('nvidia-smi', [
        '--query-gpu=name,memory.used,memory.total,memory.free,utilization.gpu,temperature.gpu',
        '--format=csv,noheader,nounits'
      ]);
      const firstLine = stdout.trim().split(/\r?\n/)[0];
      if (firstLine) {
        const parts = firstLine.split(',').map((s) => s.trim());
        base.gpuAvailable = true;
        base.gpuName = parts[0] || 'NVIDIA GPU';
        base.vramUsedMiB = Number(parts[1]) || 0;
        base.vramTotalMiB = Number(parts[2]) || 0;
        base.vramFreeMiB = Number(parts[3]) || 0;
        base.gpuUtilPct = Number(parts[4]) || 0;
        base.gpuTempC = Number.isFinite(Number(parts[5])) ? Number(parts[5]) : null;
      }
    } catch {
      // No NVIDIA GPU or nvidia-smi unavailable
    }
    gpuCache = { ts: now, data: base };
    return base;
  }

  function classifyForVram(sizeBytes, vramTotalMiB) {
    const sizeMiB = sizeBytes / (1024 * 1024);
    if (!vramTotalMiB) return 'CPU / RAM';
    if (sizeMiB <= vramTotalMiB * 0.72) return 'Muat penuh di GPU';
    if (sizeMiB <= vramTotalMiB * 0.85) return 'Mepet (kurangi konteks jika perlu)';
    return 'Perlu offload sebagian ke RAM';
  }

  async function listLocalModels() {
    const stats = await getGpuStats();
    let entries = [];
    try {
      entries = fs.readdirSync(modelsDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    const items = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.gguf')) continue;
      const fullPath = path.join(modelsDir, entry.name);
      let stat;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      const isMmproj = /mmproj/i.test(entry.name);
      items.push({
        name: entry.name,
        path: fullPath,
        sizeBytes: stat.size,
        sizeGb: Number((stat.size / (1024 ** 3)).toFixed(2)),
        kind: isMmproj ? 'mmproj' : 'model',
        fitLabel: isMmproj ? 'Proyektor gambar' : classifyForVram(stat.size, stats.vramTotalMiB),
        modifiedAt: stat.mtimeMs
      });
    }
    items.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'model' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return {
      modelsDir,
      local: items,
      catalog: CURATED_MODELS.map((m) => ({
        ...m,
        installed: items.some((l) => l.name.toLowerCase() === m.filename.toLowerCase())
      })),
      downloads: listDownloads()
    };
  }

  function listDownloads() {
    return Array.from(downloads.values()).map(({ controller, ...safe }) => safe);
  }

  function startDownload({ url, filename }) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'huggingface.co') {
      throw new Error('Unduhan hanya diizinkan dari https://huggingface.co untuk keamanan.');
    }
    const baseName = path.basename(filename || parsed.pathname);
    if (!baseName || !baseName.toLowerCase().endsWith('.gguf') || baseName.includes('..')) {
      throw new Error('Nama file harus berakhiran .gguf yang valid.');
    }
    const existing = downloads.get(baseName);
    if (existing && existing.status === 'downloading') {
      return existing;
    }

    const controller = new AbortController();
    const record = {
      filename: baseName,
      url: parsed.toString(),
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      speedBps: 0,
      error: '',
      startedAt: Date.now(),
      controller
    };
    downloads.set(baseName, record);

    const partPath = path.join(modelsDir, `${baseName}.part`);
    const finalPath = path.join(modelsDir, baseName);

    (async () => {
      let writer = null;
      try {
        const res = await fetch(record.url, {
          headers: { 'User-Agent': 'NoriAI/1.0' },
          signal: controller.signal,
          redirect: 'follow'
        });
        if (!res.ok || !res.body) {
          throw new Error(`Server mengembalikan HTTP ${res.status}`);
        }
        record.totalBytes = Number(res.headers.get('content-length')) || 0;
        writer = fs.createWriteStream(partPath);
        const nodeStream = Readable.fromWeb(res.body);

        let lastTick = Date.now();
        let bytesSinceTick = 0;

        for await (const chunk of nodeStream) {
          if (!writer.write(chunk)) {
            await new Promise((r) => writer.once('drain', r));
          }
          record.downloadedBytes += chunk.length;
          bytesSinceTick += chunk.length;
          const now = Date.now();
          const dt = (now - lastTick) / 1000;
          if (dt >= 0.4) {
            record.speedBps = Math.round(bytesSinceTick / dt);
            lastTick = now;
            bytesSinceTick = 0;
          }
          if (record.totalBytes > 0) {
            record.percent = Math.min(100, Math.round((record.downloadedBytes / record.totalBytes) * 1000) / 10);
          }
        }

        await new Promise((resolve, reject) => {
          writer.on('finish', resolve);
          writer.on('error', reject);
          writer.end();
        });
        writer = null;
        fs.renameSync(partPath, finalPath);
        record.status = 'done';
        record.percent = 100;
        record.speedBps = 0;

        // Auto-select first downloaded model if none is selected yet
        const currentSettings = db.getSettings();
        if (!/mmproj/i.test(baseName) && !currentSettings.modelPath) {
          db.saveSettings({ modelPath: finalPath });
        } else if (/mmproj/i.test(baseName) && !currentSettings.mmprojPath) {
          db.saveSettings({ mmprojPath: finalPath });
        }
      } catch (err) {
        if (writer) {
          try { writer.destroy(); } catch {}
        }
        try {
          if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
        } catch {}
        record.status = err.name === 'AbortError' ? 'cancelled' : 'error';
        record.error = err.name === 'AbortError' ? 'Unduhan dibatalkan.' : err.message;
        record.speedBps = 0;
      }
    })();

    const { controller: _c, ...safe } = record;
    return safe;
  }

  function cancelDownload(filename) {
    const rec = downloads.get(filename);
    if (!rec) return false;
    rec.controller.abort();
    return true;
  }

  function deleteLocalModel(filename) {
    const baseName = path.basename(String(filename || ''));
    if (!baseName.toLowerCase().endsWith('.gguf')) {
      throw new Error('Hanya file .gguf yang dapat dihapus.');
    }
    const target = path.join(modelsDir, baseName);
    if (!fs.existsSync(target)) throw new Error('File model tidak ditemukan.');
    if (proc && activeConfig && (activeConfig.modelPath === target || activeConfig.mmprojPath === target)) {
      throw new Error('Hentikan llama-server terlebih dahulu sebelum menghapus model yang sedang aktif.');
    }
    fs.unlinkSync(target);
    const s = db.getSettings();
    const patch = {};
    if (s.modelPath === target) patch.modelPath = '';
    if (s.mmprojPath === target) patch.mmprojPath = '';
    if (Object.keys(patch).length) db.saveSettings(patch);
    return true;
  }

  async function stop() {
    if (!proc) {
      state = 'stopped';
      activeConfig = null;
      startedAt = null;
      return getStatus();
    }
    const child = proc;
    proc = null;
    state = 'stopped';
    activeConfig = null;
    startedAt = null;
    pushLog('Menghentikan llama-server...');
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      child.once('exit', done);
      try {
        child.kill('SIGTERM');
      } catch {
        done();
      }
      setTimeout(() => {
        if (!settled) terminateChildTree(child);
      }, 1200).unref?.();
      setTimeout(() => {
        if (!settled) terminateChildTree(child);
        done();
      }, 3000).unref?.();
    });
    return getStatus();
  }

  async function start(overridePatch = null) {
    const settings = overridePatch ? db.saveSettings(overridePatch) : db.getSettings();
    if (settings.provider !== 'llama-server') {
      throw new Error('Mode runtime sedang diatur ke API Eksternal. Ubah ke llama-server terlebih dahulu.');
    }
    if (!fs.existsSync(binPath)) {
      throw new Error(`Binary llama-server tidak ditemukan di ${binPath}.`);
    }
    if (!settings.modelPath || !fs.existsSync(settings.modelPath)) {
      throw new Error('File model .gguf belum dipilih atau tidak ditemukan. Unduh atau pilih model di menu Runtime & GPU.');
    }
    if (!settings.modelPath.toLowerCase().endsWith('.gguf')) {
      throw new Error('Model harus berupa file berformat .gguf.');
    }

    await stop();
    const host = settings.llamaHost || '127.0.0.1';
    const port = Number(settings.llamaPort) || 11435;
    await checkPortAvailable(host, port);

    lastError = '';
    state = 'starting';
    activeConfig = { ...settings };

    const args = [
      '--host', host,
      '--port', String(port),
      '-m', settings.modelPath,
      '-c', String(Number(settings.ctxSize) || 8192),
      '-np', '1',
      '-ngl', String(settings.gpuLayers ?? 99),
      '-fa', settings.flashAttn || 'on',
      '-ctk', settings.cacheTypeK || 'q8_0',
      '-ctv', settings.cacheTypeV || 'q8_0',
      '--jinja',
      '--reasoning', 'auto',
      '--no-warmup'
    ];

    if (settings.mmprojPath && fs.existsSync(settings.mmprojPath)) {
      args.push('-mm', settings.mmprojPath);
      if (!settings.mmprojOffload) {
        args.push('--no-mmproj-offload');
      }
    }

    pushLog(`Menjalankan: llama-server.exe ${args.join(' ')}`);

    const child = spawn(binPath, args, {
      cwd: path.dirname(binPath),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    proc = child;

    let earlyExitError = '';
    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) pushLog(line);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    child.on('error', (err) => {
      earlyExitError = err.message;
      lastError = err.message;
      state = 'error';
      if (proc === child) proc = null;
      pushLog(`Process error: ${err.message}`);
    });

    child.on('exit', (code, signal) => {
      if (proc === child) {
        proc = null;
        if (state === 'starting' || (code !== 0 && code !== null)) {
          const recentLogs = logs.slice(-20).join('\n');
          const looksOom = /out of memory|cudamalloc|failed to allocate|alloc_tensor|vram|ggml_assert/i.test(recentLogs);
          earlyExitError = looksOom
            ? `llama-server berhenti (kode ${code ?? signal}) karena VRAM/memori GPU tidak cukup. Turunkan Context Size (misal 8192) atau kurangi GPU Layers.`
            : `llama-server berhenti (kode ${code ?? signal}). Cek log untuk detail VRAM atau flag.`;
          lastError = earlyExitError;
          state = 'error';
        } else {
          state = 'stopped';
        }
        startedAt = null;
      }
      pushLog(`llama-server keluar (code=${code}, signal=${signal}).`);
    });

    // Wait until /health returns ok
    const healthUrl = `http://${host}:${port}/health`;
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
      if (earlyExitError || proc !== child) {
        throw new Error(earlyExitError || 'llama-server gagal dijalankan.');
      }
      try {
        const res = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (data.status === 'ok' || res.status === 200) {
            state = 'running';
            startedAt = Date.now();
            pushLog(`llama-server siap melayani di http://${host}:${port}`);
            return getStatus();
          }
        }
      } catch {
        // Still booting
      }
      await new Promise((r) => setTimeout(r, 500));
    }

    await stop();
    lastError = 'Waktu tunggu habis (90 detik) saat memuat model. Coba turunkan ukuran konteks atau pilih quant lebih kecil.';
    state = 'error';
    throw new Error(lastError);
  }

  function getActiveInferenceTarget() {
    const settings = db.getSettings();
    if (settings.provider === 'external') {
      const base = String(settings.externalBaseUrl || '').replace(/\/+$/, '');
      if (!base) throw new Error('URL API Eksternal belum diisi di menu Runtime & GPU.');
      return {
        provider: 'external',
        baseUrl: base,
        apiKey: settings.externalApiKey || '',
        model: settings.externalModel || 'default',
        ctxSize: Number(settings.ctxSize) || 8192,
        hasVision: true,
        settings
      };
    }
    if (state !== 'running' || !proc) {
      throw new Error('llama-server belum berjalan. Nyalakan model di panel Runtime & GPU terlebih dahulu.');
    }
    const host = activeConfig?.llamaHost || settings.llamaHost || '127.0.0.1';
    const port = Number(activeConfig?.llamaPort || settings.llamaPort) || 11435;
    return {
      provider: 'llama-server',
      baseUrl: `http://${host}:${port}/v1`,
      apiKey: '',
      model: path.basename(activeConfig?.modelPath || settings.modelPath || 'local-model'),
      ctxSize: Number(activeConfig?.ctxSize || settings.ctxSize) || 8192,
      hasVision: Boolean(activeConfig?.mmprojPath && fs.existsSync(activeConfig.mmprojPath)),
      settings
    };
  }

  function getStatus() {
    const settings = db.getSettings();
    const host = activeConfig?.llamaHost || settings.llamaHost || '127.0.0.1';
    const port = Number(activeConfig?.llamaPort || settings.llamaPort) || 11435;
    const modelPath = activeConfig?.modelPath || settings.modelPath || '';
    const mmprojPath = activeConfig?.mmprojPath || settings.mmprojPath || '';
    return {
      provider: settings.provider,
      state: settings.provider === 'external' ? 'external' : state,
      pid: proc?.pid || null,
      endpoint: settings.provider === 'external' ? settings.externalBaseUrl : `http://${host}:${port}`,
      modelPath,
      modelName:
        settings.provider === 'external'
          ? settings.externalModel || 'Model eksternal'
          : modelPath
            ? path.basename(modelPath)
            : '',
      mmprojPath,
      hasVision: settings.provider === 'external' ? true : Boolean(mmprojPath && fs.existsSync(mmprojPath)),
      ctxSize: Number(activeConfig?.ctxSize || settings.ctxSize) || 8192,
      startedAt,
      lastError,
      binExists: fs.existsSync(binPath),
      binPath,
      logs: logs.slice(-80)
    };
  }

  async function testExternalEndpoint(baseUrl, apiKey) {
    const clean = String(baseUrl || '').replace(/\/+$/, '');
    if (!clean) throw new Error('URL API belum diisi.');
    const headers = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(`${clean}/models`, { headers, signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`Endpoint mengembalikan HTTP ${res.status}.`);
    const data = await res.json().catch(() => ({}));
    const models = Array.isArray(data.data) ? data.data.map((m) => m.id) : [];
    return { ok: true, models };
  }

  return {
    binPath,
    modelsDir,
    start,
    stop,
    getStatus,
    getGpuStats,
    listLocalModels,
    startDownload,
    cancelDownload,
    deleteLocalModel,
    listDownloads,
    getActiveInferenceTarget,
    testExternalEndpoint
  };
}
