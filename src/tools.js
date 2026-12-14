import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'bin',
  'obj',
  'dist',
  'build',
  'target',
  '.next',
  '__pycache__',
  '.venv',
  'venv'
]);

const BINARY_EXTS = new Set([
  '.exe', '.dll', '.so', '.dylib', '.bin', '.gguf', '.zip', '.7z', '.rar', '.tar', '.gz',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.bmp', '.pdf', '.mp4', '.mp3', '.wav',
  '.woff', '.woff2', '.ttf', '.otf', '.db', '.sqlite', '.sqlite3', '.pdb', '.lib', '.o'
]);

const MAX_READ_BYTES = 512 * 1024; // 512 KB cap per file read
const MAX_RETURN_CHARS = 24000;
const MAX_CMD_LENGTH = 500;
const MAX_CMD_OUTPUT_CHARS = 8000;
const DEFAULT_CMD_TIMEOUT_MS = 30000;
const MAX_CMD_TIMEOUT_MS = 60000;

export function stripProposalSecrets(proposal) {
  if (!proposal) return proposal;
  const { newContent, prevContent, fullPath, edit, ...safe } = proposal;
  return safe;
}

export function resolveSafePath(workspaceDir, relativePath = '.') {
  if (!workspaceDir || typeof workspaceDir !== 'string') {
    throw new Error('Folder kerja belum dipilih.');
  }
  const root = path.resolve(workspaceDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`Folder kerja tidak ditemukan: ${root}`);
  }
  const realRoot = fs.realpathSync(root);
  const cleaned = String(relativePath || '.').replace(/^[/\\]+/, '');
  const candidate = path.resolve(realRoot, cleaned || '.');

  const normRoot = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
  const normCand = process.platform === 'win32' ? candidate.toLowerCase() : candidate;
  const inside = normCand === normRoot || normCand.startsWith(normRoot + path.sep);
  if (!inside) {
    throw new Error(`Akses ditolak: path "${relativePath}" berada di luar folder kerja.`);
  }

  if (fs.existsSync(candidate)) {
    const realCand = fs.realpathSync(candidate);
    const normRealCand = process.platform === 'win32' ? realCand.toLowerCase() : realCand;
    const realInside = normRealCand === normRoot || normRealCand.startsWith(normRoot + path.sep);
    if (!realInside) {
      throw new Error(`Akses ditolak: symlink "${relativePath}" mengarah ke luar folder kerja.`);
    }
  }

  return {
    root: realRoot,
    fullPath: candidate,
    relPath: path.relative(realRoot, candidate).replace(/\\/g, '/') || '.'
  };
}

function isLikelyBinary(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (BINARY_EXTS.has(ext)) return true;
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(512);
    const bytes = fs.readSync(fd, buf, 0, 512, 0);
    fs.closeSync(fd);
    for (let i = 0; i < bytes; i++) {
      if (buf[i] === 0) return true;
    }
  } catch {
    return true;
  }
  return false;
}

export function listWorkspaceTree(workspaceDir, subdir = '.', maxEntries = 200) {
  const { root, fullPath } = resolveSafePath(workspaceDir, subdir);
  const items = [];
  let truncated = false;

  function walk(dir, depth) {
    if (items.length >= maxEntries) {
      truncated = true;
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const entry of entries) {
      if (items.length >= maxEntries) {
        truncated = true;
        return;
      }
      if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        items.push({ path: rel, name: entry.name, type: 'dir', depth });
        if (depth < 5) walk(abs, depth + 1);
      } else if (entry.isFile()) {
        let size = 0;
        try {
          size = fs.statSync(abs).size;
        } catch {}
        items.push({ path: rel, name: entry.name, type: 'file', size, depth });
      }
    }
  }

  walk(fullPath, 0);
  return { root, items, truncated };
}

export function searchWorkspaceFiles(workspaceDir, query, { filePattern = '', maxResults = 40 } = {}) {
  const needle = String(query || '').trim();
  if (!needle) throw new Error('Kata kunci pencarian tidak boleh kosong.');
  const { root } = resolveSafePath(workspaceDir, '.');
  const needleLower = needle.toLowerCase();
  const extFilter = filePattern ? filePattern.replace(/^\*/, '').toLowerCase() : '';

  const matches = [];
  const matchedFiles = new Set();
  let scannedFiles = 0;

  function walk(dir) {
    if (matches.length >= maxResults) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (matches.length >= maxResults) return;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        const abs = path.join(dir, entry.name);
        if (extFilter && !entry.name.toLowerCase().endsWith(extFilter)) continue;
        let stat;
        try {
          stat = fs.statSync(abs);
        } catch {
          continue;
        }
        if (stat.size > MAX_READ_BYTES || isLikelyBinary(abs)) continue;
        scannedFiles++;
        let text;
        try {
          text = fs.readFileSync(abs, 'utf8');
        } catch {
          continue;
        }
        const rel = path.relative(root, abs).replace(/\\/g, '/');
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(needleLower)) {
            matchedFiles.add(rel);
            matches.push({
              file: rel,
              line: i + 1,
              preview: lines[i].trim().slice(0, 180)
            });
            if (matches.length >= maxResults) break;
          }
        }
      }
    }
  }

  walk(root);
  return {
    query: needle,
    scannedFiles,
    matchedFileCount: matchedFiles.size,
    matches
  };
}

export function readWorkspaceFile(
  workspaceDir,
  relativePath,
  { startLine = 1, endLine = 0, maxChars = MAX_RETURN_CHARS, withLineNumbers = false } = {}
) {
  const { fullPath, relPath } = resolveSafePath(workspaceDir, relativePath);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw new Error(`File tidak ditemukan: ${relativePath}`);
  }
  const stat = fs.statSync(fullPath);
  if (stat.size > MAX_READ_BYTES) {
    throw new Error(`File terlalu besar untuk dibaca langsung (${Math.round(stat.size / 1024)} KB, batas 512 KB).`);
  }
  if (isLikelyBinary(fullPath)) {
    throw new Error(`File biner tidak dapat dibaca sebagai teks: ${relPath}`);
  }
  const raw = fs.readFileSync(fullPath, 'utf8');
  const allLines = raw.split(/\r?\n/);
  const s = Math.max(1, Number(startLine) || 1);
  const e = endLine && Number(endLine) >= s ? Math.min(allLines.length, Number(endLine)) : allLines.length;
  const selected = allLines.slice(s - 1, e);
  let slice = withLineNumbers
    ? selected.map((line, i) => `${s + i}: ${line}`).join('\n')
    : selected.join('\n');
  const charCap = Math.max(500, Number(maxChars) || MAX_RETURN_CHARS);
  let truncated = false;
  if (slice.length > charCap) {
    slice = slice.slice(0, charCap);
    truncated = true;
  }
  return {
    path: relPath,
    totalLines: allLines.length,
    startLine: s,
    endLine: e,
    charCount: raw.length,
    truncated,
    content: slice
  };
}

export function applyTextEdit(oldText, { target, replacement, replaceAll = false, fileLabel = 'file' }) {
  const rawTarget = String(target ?? '');
  if (!rawTarget) {
    throw new Error('Target teks yang ingin diganti tidak boleh kosong.');
  }
  const rawReplacement = String(replacement ?? '');

  // Normalize CRLF -> LF for matching so LLM LF output works cleanly on Windows files
  const eol = oldText.includes('\r\n') ? '\r\n' : '\n';
  const normOld = oldText.replace(/\r\n/g, '\n');
  const normTarget = rawTarget.replace(/\r\n/g, '\n');
  const normReplacement = rawReplacement.replace(/\r\n/g, '\n');

  if (normTarget === normReplacement) {
    throw new Error('Teks pengganti sama dengan teks target; tidak ada perubahan.');
  }

  const parts = normOld.split(normTarget);
  const count = parts.length - 1;
  if (count === 0) {
    throw new Error(
      `Teks target tidak ditemukan di ${fileLabel}. Baca ulang dengan read_file dan salin teks persis (termasuk spasi/indentasi).`
    );
  }
  if (count > 1 && !replaceAll) {
    throw new Error(
      `Teks target ditemukan ${count} kali di ${fileLabel}. Sertakan beberapa baris sekitar agar unik atau atur replace_all: true.`
    );
  }

  const normNew = replaceAll
    ? parts.join(normReplacement)
    : parts[0] + normReplacement + parts.slice(1).join(normTarget);

  const newText = eol === '\r\n' ? normNew.replace(/\n/g, '\r\n') : normNew;
  return { newText, replacements: replaceAll ? count : 1 };
}

// Lightweight line diff for human-in-the-loop approval cards (trims common prefix/suffix before LCS)
export function buildLineDiff(oldText, newText) {
  const oldLines = oldText === null ? [] : oldText.split(/\r?\n/);
  const newLines = newText.split(/\r?\n/);

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  const newMid = newLines.slice(prefix, newLines.length - suffix);

  if (oldMid.length === 0 && newMid.length === 0) {
    return { added: 0, removed: 0, lines: [] };
  }

  const headCtx = [];
  if (prefix > 2) headCtx.push({ type: 'gap', text: '...' });
  for (let k = Math.max(0, prefix - 2); k < prefix; k++) {
    headCtx.push({ type: 'ctx', text: oldLines[k] });
  }

  const tailCtx = [];
  const tailStart = oldLines.length - suffix;
  for (let k = tailStart; k < Math.min(oldLines.length, tailStart + 2); k++) {
    tailCtx.push({ type: 'ctx', text: oldLines[k] });
  }
  if (suffix > 2) tailCtx.push({ type: 'gap', text: '...' });

  if (oldMid.length * newMid.length > 250000) {
    // shortcut: fallback to summary diff only when the changed middle region itself exceeds ~500x500 lines
    const lines = [...headCtx];
    for (const l of oldMid.slice(0, 60)) lines.push({ type: 'del', text: l });
    for (const l of newMid.slice(0, 120)) lines.push({ type: 'add', text: l });
    lines.push(...tailCtx);
    return {
      added: newMid.length,
      removed: oldMid.length,
      lines: lines.slice(0, 200)
    };
  }

  const m = oldMid.length;
  const n = newMid.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = oldMid[i] === newMid[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < m && j < n) {
    if (oldMid[i] === newMid[j]) {
      ops.push({ type: 'ctx', text: oldMid[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: 'del', text: oldMid[i] });
      removed++;
      i++;
    } else {
      ops.push({ type: 'add', text: newMid[j] });
      added++;
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: 'del', text: oldMid[i++] });
    removed++;
  }
  while (j < n) {
    ops.push({ type: 'add', text: newMid[j++] });
    added++;
  }

  // Keep changed lines plus 2 lines of surrounding context inside the middle region
  const keep = new Uint8Array(ops.length);
  for (let idx = 0; idx < ops.length; idx++) {
    if (ops[idx].type !== 'ctx') {
      for (let k = Math.max(0, idx - 2); k <= Math.min(ops.length - 1, idx + 2); k++) {
        keep[k] = 1;
      }
    }
  }
  const compact = [...headCtx];
  let skipping = false;
  for (let idx = 0; idx < ops.length; idx++) {
    if (keep[idx]) {
      skipping = false;
      compact.push(ops[idx]);
    } else if (!skipping) {
      skipping = true;
      compact.push({ type: 'gap', text: '...' });
    }
  }
  compact.push(...tailCtx);

  return { added, removed, lines: compact.slice(0, 200) };
}

export function createProposalStore({ db = null } = {}) {
  const store = new Map();

  function persist(p) {
    store.set(p.id, p);
    if (db) db.saveProposal(p);
  }

  function load(id) {
    if (store.has(id)) return store.get(id);
    if (db) {
      const row = db.getProposal(id);
      if (row) {
        store.set(row.id, row);
        return row;
      }
    }
    return null;
  }

  function isWinCaseOnlyRename(fromFull, toFull) {
    return (
      process.platform === 'win32' &&
      fromFull.toLowerCase() === toFull.toLowerCase() &&
      fromFull !== toFull
    );
  }

  return {
    create({ chatId, workspaceDir, relativePath, newContent, summary = '' }) {
      const { fullPath, relPath } = resolveSafePath(workspaceDir, relativePath);
      const exists = fs.existsSync(fullPath) && fs.statSync(fullPath).isFile();
      const oldContent = exists ? fs.readFileSync(fullPath, 'utf8') : null;
      const diff = buildLineDiff(oldContent, String(newContent));
      const proposal = {
        id: crypto.randomUUID(),
        kind: 'write',
        chatId,
        workspaceDir,
        path: relPath,
        toPath: '',
        fullPath,
        isNewFile: !exists,
        summary: String(summary || (exists ? `Perbarui ${relPath}` : `Buat file baru ${relPath}`)),
        newContent: String(newContent),
        prevContent: null,
        prevExisted: false,
        canUndo: true,
        diff,
        status: 'pending',
        autoApplied: false,
        createdAt: Date.now(),
        resolvedAt: null,
        revertedAt: null
      };
      persist(proposal);
      return proposal;
    },

    createEdit({ chatId, workspaceDir, relativePath, target, replacement, replaceAll = false, summary = '' }) {
      const { fullPath, relPath } = resolveSafePath(workspaceDir, relativePath);
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        throw new Error(`File tidak ditemukan: ${relativePath}. Gunakan propose_write_file untuk membuat file baru.`);
      }
      const stat = fs.statSync(fullPath);
      if (stat.size > MAX_READ_BYTES) {
        throw new Error(`File terlalu besar untuk diedit langsung (${Math.round(stat.size / 1024)} KB, batas 512 KB).`);
      }
      if (isLikelyBinary(fullPath)) {
        throw new Error(`File biner tidak dapat diedit sebagai teks: ${relPath}`);
      }
      const oldContent = fs.readFileSync(fullPath, 'utf8');
      const { newText, replacements } = applyTextEdit(oldContent, {
        target,
        replacement,
        replaceAll: Boolean(replaceAll),
        fileLabel: relPath
      });
      const diff = buildLineDiff(oldContent, newText);
      const proposal = {
        id: crypto.randomUUID(),
        kind: 'edit',
        chatId,
        workspaceDir,
        path: relPath,
        toPath: '',
        fullPath,
        isNewFile: false,
        summary: String(summary || `Edit ${relPath} (${replacements} bagian)`),
        newContent: newText,
        prevContent: null,
        prevExisted: true,
        canUndo: true,
        edit: {
          target: String(target),
          replacement: String(replacement ?? ''),
          replaceAll: Boolean(replaceAll)
        },
        diff,
        status: 'pending',
        autoApplied: false,
        createdAt: Date.now(),
        resolvedAt: null,
        revertedAt: null
      };
      persist(proposal);
      return proposal;
    },

    createMove({ chatId, workspaceDir, fromPath, toPath, summary = '' }) {
      const src = resolveSafePath(workspaceDir, fromPath);
      const dst = resolveSafePath(workspaceDir, toPath);
      if (src.relPath === '.' || dst.relPath === '.') {
        throw new Error('Path asal dan tujuan harus berupa file di dalam folder kerja.');
      }
      if (src.relPath === dst.relPath) {
        throw new Error('Path asal dan tujuan sama; tidak ada perubahan.');
      }
      if (!fs.existsSync(src.fullPath) || !fs.statSync(src.fullPath).isFile()) {
        throw new Error(`File asal tidak ditemukan: ${fromPath}`);
      }
      if (fs.existsSync(dst.fullPath) && !isWinCaseOnlyRename(src.fullPath, dst.fullPath)) {
        throw new Error(`File tujuan sudah ada dan tidak akan ditimpa: ${dst.relPath}`);
      }
      const proposal = {
        id: crypto.randomUUID(),
        kind: 'move',
        chatId,
        workspaceDir,
        path: src.relPath,
        toPath: dst.relPath,
        fullPath: src.fullPath,
        isNewFile: false,
        summary: String(summary || `Pindahkan ${src.relPath} ke ${dst.relPath}`),
        newContent: null,
        prevContent: null,
        prevExisted: true,
        canUndo: true,
        diff: {
          added: 1,
          removed: 1,
          lines: [
            { type: 'del', text: src.relPath },
            { type: 'add', text: dst.relPath }
          ]
        },
        status: 'pending',
        autoApplied: false,
        createdAt: Date.now(),
        resolvedAt: null,
        revertedAt: null
      };
      persist(proposal);
      return proposal;
    },

    createDelete({ chatId, workspaceDir, relativePath, summary = '' }) {
      const { fullPath, relPath } = resolveSafePath(workspaceDir, relativePath);
      if (relPath === '.') {
        throw new Error('Tidak dapat menghapus folder kerja utama.');
      }
      if (!fs.existsSync(fullPath)) {
        throw new Error(`File tidak ditemukan: ${relativePath}`);
      }
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) {
        throw new Error(`Hanya file biasa yang dapat dihapus (bukan folder): ${relPath}`);
      }
      const canSnapshotText = stat.size <= MAX_READ_BYTES && !isLikelyBinary(fullPath);
      let diff;
      if (canSnapshotText) {
        const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/);
        diff = {
          added: 0,
          removed: lines.length,
          lines: lines.slice(0, 60).map((text) => ({ type: 'del', text }))
        };
      } else {
        diff = {
          added: 0,
          removed: 0,
          lines: [{ type: 'del', text: `(File ${Math.max(1, Math.round(stat.size / 1024))} KB akan dihapus)` }]
        };
      }
      const proposal = {
        id: crypto.randomUUID(),
        kind: 'delete',
        chatId,
        workspaceDir,
        path: relPath,
        toPath: '',
        fullPath,
        isNewFile: false,
        summary: String(summary || `Hapus file ${relPath}`),
        newContent: null,
        prevContent: null,
        prevExisted: true,
        canUndo: canSnapshotText,
        diff,
        status: 'pending',
        autoApplied: false,
        createdAt: Date.now(),
        resolvedAt: null,
        revertedAt: null
      };
      persist(proposal);
      return proposal;
    },

    list(chatId = '') {
      if (db) {
        const rows = db.listProposals(chatId);
        for (const r of rows) {
          if (!store.has(r.id)) store.set(r.id, r);
        }
        return rows.map(stripProposalSecrets);
      }
      const arr = [];
      for (const p of store.values()) {
        if (!chatId || p.chatId === chatId) {
          arr.push(stripProposalSecrets(p));
        }
      }
      return arr.sort((a, b) => b.createdAt - a.createdAt);
    },

    approve(id, { autoApplied = false } = {}) {
      const p = load(id);
      if (!p) throw new Error('Usulan perubahan tidak ditemukan.');
      if (p.status !== 'pending') return p;

      if (p.kind === 'delete') {
        const { fullPath, relPath } = resolveSafePath(p.workspaceDir, p.path);
        if (relPath === '.') {
          throw new Error('Tidak dapat menghapus folder kerja utama.');
        }
        if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          throw new Error(`File ${relPath} sudah tidak ada di disk.`);
        }
        const stat = fs.statSync(fullPath);
        p.prevExisted = true;
        if (stat.size <= MAX_READ_BYTES && !isLikelyBinary(fullPath)) {
          p.prevContent = fs.readFileSync(fullPath, 'utf8');
          p.canUndo = true;
        } else {
          p.prevContent = null;
          p.canUndo = false;
        }
        fs.unlinkSync(fullPath);
      } else if (p.kind === 'move') {
        const src = resolveSafePath(p.workspaceDir, p.path);
        const dst = resolveSafePath(p.workspaceDir, p.toPath);
        if (!fs.existsSync(src.fullPath) || !fs.statSync(src.fullPath).isFile()) {
          throw new Error(`File asal ${src.relPath} sudah tidak ada di disk.`);
        }
        if (fs.existsSync(dst.fullPath) && !isWinCaseOnlyRename(src.fullPath, dst.fullPath)) {
          throw new Error(`File tujuan sudah ada dan tidak akan ditimpa: ${dst.relPath}`);
        }
        p.prevExisted = true;
        p.prevContent = null;
        p.canUndo = true;
        fs.mkdirSync(path.dirname(dst.fullPath), { recursive: true });
        fs.renameSync(src.fullPath, dst.fullPath);
      } else {
        // Re-validate sandbox and snapshot pre-write contents for 1-click Undo
        const { fullPath, relPath } = resolveSafePath(p.workspaceDir, p.path);
        const existed = fs.existsSync(fullPath) && fs.statSync(fullPath).isFile();
        let contentToWrite = p.newContent;
        if (p.edit) {
          if (!existed) {
            throw new Error(`File ${relPath} sudah tidak ada di disk.`);
          }
          const currentContent = fs.readFileSync(fullPath, 'utf8');
          p.prevExisted = true;
          p.prevContent = currentContent;
          p.canUndo = true;
          contentToWrite = applyTextEdit(currentContent, {
            ...p.edit,
            fileLabel: relPath
          }).newText;
          p.newContent = contentToWrite;
        } else {
          p.prevExisted = existed;
          if (existed) {
            const stat = fs.statSync(fullPath);
            if (stat.size <= MAX_READ_BYTES && !isLikelyBinary(fullPath)) {
              p.prevContent = fs.readFileSync(fullPath, 'utf8');
              p.canUndo = true;
            } else {
              p.prevContent = null;
              p.canUndo = false;
            }
          } else {
            p.prevContent = null;
            p.canUndo = true;
          }
        }
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, contentToWrite, 'utf8');
      }

      p.status = 'approved';
      p.autoApplied = Boolean(autoApplied);
      p.resolvedAt = Date.now();
      persist(p);
      return p;
    },

    reject(id) {
      const p = load(id);
      if (!p) throw new Error('Usulan perubahan tidak ditemukan.');
      if (p.status !== 'pending') return p;
      p.status = 'rejected';
      p.resolvedAt = Date.now();
      persist(p);
      return p;
    },

    undo(id) {
      const p = load(id);
      if (!p) throw new Error('Usulan perubahan tidak ditemukan.');
      if (p.status === 'reverted') return p;
      if (p.status !== 'approved') {
        throw new Error('Hanya perubahan yang sudah diterapkan yang dapat dibatalkan.');
      }
      if (p.canUndo === false) {
        throw new Error('Perubahan ini tidak memiliki cadangan teks untuk dikembalikan.');
      }

      if (p.kind === 'move') {
        const src = resolveSafePath(p.workspaceDir, p.path);
        const dst = resolveSafePath(p.workspaceDir, p.toPath);
        if (!fs.existsSync(dst.fullPath) || !fs.statSync(dst.fullPath).isFile()) {
          throw new Error(`File ${dst.relPath} sudah tidak ada di disk; Undo dibatalkan.`);
        }
        if (fs.existsSync(src.fullPath) && !isWinCaseOnlyRename(dst.fullPath, src.fullPath)) {
          throw new Error(`Path asal ${src.relPath} sudah terisi file lain; Undo dibatalkan.`);
        }
        fs.mkdirSync(path.dirname(src.fullPath), { recursive: true });
        fs.renameSync(dst.fullPath, src.fullPath);
      } else if (p.kind === 'delete') {
        const { fullPath, relPath } = resolveSafePath(p.workspaceDir, p.path);
        if (fs.existsSync(fullPath)) {
          throw new Error(`File ${relPath} sudah ada kembali di disk; Undo dibatalkan agar tidak menimpa.`);
        }
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, p.prevContent ?? '', 'utf8');
      } else {
        const { fullPath, relPath } = resolveSafePath(p.workspaceDir, p.path);
        if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          throw new Error(`File ${relPath} sudah tidak ada di disk; Undo dibatalkan.`);
        }
        const current = fs.readFileSync(fullPath, 'utf8');
        if (p.newContent !== null && current !== p.newContent) {
          throw new Error(
            `File ${relPath} sudah berubah setelah diterapkan. Batalkan perubahan yang lebih baru terlebih dahulu.`
          );
        }
        if (!p.prevExisted) {
          fs.unlinkSync(fullPath);
        } else {
          fs.writeFileSync(fullPath, p.prevContent ?? '', 'utf8');
        }
      }

      p.status = 'reverted';
      p.revertedAt = Date.now();
      persist(p);
      return p;
    },

    resolveAll(chatId, action) {
      if (action !== 'approve' && action !== 'reject') {
        throw new Error('Aksi massal harus "approve" atau "reject".');
      }
      // Apply pending proposals chronologically so sequential edits to the same file compose in order
      const pending = this.list(chatId)
        .filter((p) => p.status === 'pending')
        .sort((a, b) => a.createdAt - b.createdAt);

      const succeeded = [];
      const failed = [];
      let skippedDeletes = 0;

      for (const item of pending) {
        if (action === 'approve' && item.kind === 'delete') {
          skippedDeletes++;
          continue;
        }
        try {
          const updated = action === 'approve' ? this.approve(item.id) : this.reject(item.id);
          succeeded.push(stripProposalSecrets(updated));
        } catch (err) {
          failed.push({ id: item.id, path: item.path, error: err.message });
        }
      }

      return {
        action,
        succeeded,
        failed,
        skippedDeletes,
        proposals: this.list(chatId)
      };
    }
  };
}

function execFilePromise(cmd, args, timeout = 4000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout, stderr });
    });
  });
}

export async function getSystemInfo({ scope = 'summary', getGpuStats = null } = {}) {
  const validScopes = new Set(['summary', 'disks', 'processes', 'all']);
  const mode = validScopes.has(scope) ? scope : 'summary';

  const cpus = os.cpus() || [];
  const ramTotalMiB = Math.round(os.totalmem() / (1024 * 1024));
  const ramFreeMiB = Math.round(os.freemem() / (1024 * 1024));
  const ramUsedMiB = Math.max(0, ramTotalMiB - ramFreeMiB);

  const info = {
    scope: mode,
    os: {
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
      hostname: os.hostname(),
      uptimeMinutes: Math.round(os.uptime() / 60)
    },
    cpu: {
      model: cpus[0]?.model || 'unknown',
      logicalCores: cpus.length
    },
    memory: {
      ramUsedMiB,
      ramFreeMiB,
      ramTotalMiB
    }
  };

  if (typeof getGpuStats === 'function') {
    try {
      const gpu = await getGpuStats();
      info.gpu = {
        available: Boolean(gpu.gpuAvailable),
        name: gpu.gpuName || null,
        vramUsedMiB: gpu.vramUsedMiB || 0,
        vramFreeMiB: gpu.vramFreeMiB || 0,
        vramTotalMiB: gpu.vramTotalMiB || 0,
        utilPct: gpu.gpuUtilPct || 0,
        tempC: gpu.gpuTempC ?? null
      };
    } catch {
      info.gpu = { available: false };
    }
  }

  if (mode === 'summary' || mode === 'disks' || mode === 'all') {
    let disks = [];
    if (process.platform === 'win32') {
      try {
        const { stdout } = await execFilePromise('powershell.exe', [
          '-NoProfile',
          '-Command',
          "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,@{N='TotalGB';E={[math]::Round($_.Size/1GB,1)}},@{N='FreeGB';E={[math]::Round($_.FreeSpace/1GB,1)}} | ConvertTo-Json -Compress"
        ]);
        const raw = stdout.trim();
        if (raw) {
          const parsed = JSON.parse(raw);
          const list = Array.isArray(parsed) ? parsed : [parsed];
          disks = list.map((d) => ({
            drive: d.DeviceID,
            freeGb: Number(d.FreeGB) || 0,
            totalGb: Number(d.TotalGB) || 0
          }));
        }
      } catch {
        // Fallback to statfsSync on cwd drive
      }
    }
    if (disks.length === 0) {
      try {
        const root = process.platform === 'win32' ? path.parse(process.cwd()).root : '/';
        const st = fs.statfsSync(root);
        const totalGb = Number(((st.blocks * st.bsize) / 1024 ** 3).toFixed(1));
        const freeGb = Number(((st.bavail * st.bsize) / 1024 ** 3).toFixed(1));
        disks = [{ drive: root, freeGb, totalGb }];
      } catch {}
    }
    info.disks = disks;
  }

  if (mode === 'processes' || mode === 'all') {
    let topProcesses = [];
    if (process.platform === 'win32') {
      try {
        const { stdout } = await execFilePromise('powershell.exe', [
          '-NoProfile',
          '-Command',
          "Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Name,Id,@{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}},@{N='CpuSec';E={[math]::Round(($_.CPU -as [double]),1)}} | ConvertTo-Json -Compress"
        ]);
        const raw = stdout.trim();
        if (raw) {
          const parsed = JSON.parse(raw);
          const list = Array.isArray(parsed) ? parsed : [parsed];
          topProcesses = list.map((p) => ({
            name: p.Name,
            pid: p.Id,
            memMb: Number(p.MemMB) || 0,
            cpuSec: Number(p.CpuSec) || 0
          }));
        }
      } catch {}
    } else {
      try {
        const { stdout } = await execFilePromise('ps', ['-eo', 'pid,comm,rss', '--sort=-rss']);
        topProcesses = stdout
          .trim()
          .split(/\r?\n/)
          .slice(1, 11)
          .map((line) => {
            const parts = line.trim().split(/\s+/);
            return {
              pid: Number(parts[0]) || 0,
              name: parts[1] || '',
              memMb: Number(((Number(parts[2]) || 0) / 1024).toFixed(1))
            };
          });
      } catch {}
    }
    info.topProcesses = topProcesses;
  }

  return info;
}

export function createCommandGate() {
  const store = new Map();
  const pendingDecisions = new Map();
  const activeChildren = new Map();

  function toSafeCommand(rec) {
    if (!rec) return null;
    const { cwd, ...safe } = rec;
    return safe;
  }

  function killProcessTree(child) {
    if (!child || !child.pid) return;
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    } else {
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
      }, 1500);
    }
  }

  return {
    request({ chatId, workspaceDir, subdir = '.', command, reason = '', timeoutSec = 30 }) {
      const cleaned = String(command ?? '').trim();
      if (!cleaned) {
        throw new Error('Perintah shell tidak boleh kosong.');
      }
      if (cleaned.length > MAX_CMD_LENGTH) {
        throw new Error(`Perintah terlalu panjang (maks ${MAX_CMD_LENGTH} karakter).`);
      }
      if (/[\0\r\n]/.test(cleaned)) {
        throw new Error('Perintah harus berupa satu baris tanpa karakter newline atau null byte.');
      }
      const { fullPath, relPath } = resolveSafePath(workspaceDir, subdir || '.');
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isDirectory()) {
        throw new Error(`Folder kerja perintah tidak ditemukan: ${subdir || '.'}`);
      }
      const timeoutMs = Math.min(
        MAX_CMD_TIMEOUT_MS,
        Math.max(3000, (Number(timeoutSec) || DEFAULT_CMD_TIMEOUT_MS / 1000) * 1000)
      );

      const rec = {
        id: crypto.randomUUID(),
        chatId,
        command: cleaned,
        cwd: fullPath,
        relCwd: relPath,
        reason: String(reason || '').trim().slice(0, 200),
        timeoutMs,
        status: 'pending',
        exitCode: null,
        timedOut: false,
        truncated: false,
        output: '',
        createdAt: Date.now(),
        resolvedAt: null,
        finishedAt: null
      };
      store.set(rec.id, rec);

      let resolveDecision;
      const decisionPromise = new Promise((resolve) => {
        resolveDecision = resolve;
      });
      pendingDecisions.set(rec.id, resolveDecision);

      function waitForDecision(signal) {
        if (!signal) return decisionPromise;
        if (signal.aborted) {
          if (rec.status === 'pending') {
            rec.status = 'cancelled';
            rec.resolvedAt = Date.now();
            pendingDecisions.delete(rec.id);
          }
          return Promise.resolve({ approved: false, cancelled: true });
        }
        return new Promise((resolve) => {
          const onAbort = () => {
            if (rec.status === 'pending') {
              rec.status = 'cancelled';
              rec.resolvedAt = Date.now();
              pendingDecisions.delete(rec.id);
              resolve({ approved: false, cancelled: true });
            }
          };
          signal.addEventListener('abort', onAbort, { once: true });
          decisionPromise.then((res) => {
            signal.removeEventListener('abort', onAbort);
            resolve(res);
          });
        });
      }

      return { record: toSafeCommand(rec), waitForDecision };
    },

    approve(id) {
      const rec = store.get(id);
      if (!rec) throw new Error('Permintaan perintah tidak ditemukan.');
      if (rec.status !== 'pending') return toSafeCommand(rec);
      rec.status = 'running';
      rec.resolvedAt = Date.now();
      const resolve = pendingDecisions.get(id);
      pendingDecisions.delete(id);
      if (resolve) resolve({ approved: true, cancelled: false });
      return toSafeCommand(rec);
    },

    reject(id) {
      const rec = store.get(id);
      if (!rec) throw new Error('Permintaan perintah tidak ditemukan.');
      if (rec.status !== 'pending') return toSafeCommand(rec);
      rec.status = 'rejected';
      rec.resolvedAt = Date.now();
      const resolve = pendingDecisions.get(id);
      pendingDecisions.delete(id);
      if (resolve) resolve({ approved: false, cancelled: false });
      return toSafeCommand(rec);
    },

    executeApproved(id, { signal } = {}) {
      const rec = store.get(id);
      if (!rec) throw new Error('Permintaan perintah tidak ditemukan.');
      if (rec.status !== 'running') {
        throw new Error('Perintah belum disetujui atau sudah selesai dijalankan.');
      }
      if (!fs.existsSync(rec.cwd) || !fs.statSync(rec.cwd).isDirectory()) {
        rec.status = 'error';
        rec.output = 'Folder kerja perintah tidak lagi tersedia.';
        rec.finishedAt = Date.now();
        return Promise.resolve(toSafeCommand(rec));
      }

      return new Promise((resolve) => {
        // Use shell: true so Node applies verbatim cmd.exe quoting on Windows without mangling inner quotes
        const child = spawn(rec.command, {
          cwd: rec.cwd,
          shell: true,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        });
        activeChildren.set(rec.id, child);

        let output = '';
        let truncated = false;
        let timedOut = false;
        let settled = false;

        const appendOutput = (chunk) => {
          if (truncated) return;
          const str = chunk.toString('utf8');
          if (output.length + str.length > MAX_CMD_OUTPUT_CHARS) {
            output += str.slice(0, MAX_CMD_OUTPUT_CHARS - output.length);
            truncated = true;
          } else {
            output += str;
          }
        };

        child.stdout.on('data', appendOutput);
        child.stderr.on('data', appendOutput);

        const finish = (exitCode, errMsg = '') => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (signal) signal.removeEventListener('abort', onAbort);
          activeChildren.delete(rec.id);
          if (errMsg) appendOutput(`\n${errMsg}`);
          rec.exitCode = exitCode;
          rec.timedOut = timedOut;
          rec.truncated = truncated;
          rec.output = output.trimEnd();
          rec.status = signal?.aborted ? 'cancelled' : timedOut || exitCode !== 0 ? 'error' : 'done';
          rec.finishedAt = Date.now();
          resolve(toSafeCommand(rec));
        };

        const timer = setTimeout(() => {
          timedOut = true;
          killProcessTree(child);
        }, rec.timeoutMs);

        const onAbort = () => {
          killProcessTree(child);
        };
        if (signal) {
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }

        child.on('error', (err) => finish(-1, err.message));
        child.on('close', (code) => finish(code ?? -1));
      });
    },

    cancelForChat(chatId) {
      for (const rec of store.values()) {
        if (rec.chatId !== chatId) continue;
        if (rec.status === 'pending') {
          rec.status = 'cancelled';
          rec.resolvedAt = Date.now();
          const resolve = pendingDecisions.get(rec.id);
          pendingDecisions.delete(rec.id);
          if (resolve) resolve({ approved: false, cancelled: true });
        }
        const child = activeChildren.get(rec.id);
        if (child) {
          killProcessTree(child);
          activeChildren.delete(rec.id);
        }
      }
    },

    list(chatId = '') {
      const arr = [];
      for (const rec of store.values()) {
        if (!chatId || rec.chatId === chatId) arr.push(toSafeCommand(rec));
      }
      return arr.sort((a, b) => b.createdAt - a.createdAt);
    }
  };
}

const WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) NoriAI/1.0';
const WIKI_STOP_WORDS = new Set([
  'wiki',
  'fandom',
  'reddit',
  'forum',
  'site',
  'overview',
  'summary',
  'all',
  'games',
  'game',
  'guide',
  'explained',
  'history',
  'timeline',
  'settings',
  'setting',
  'lore',
  'details',
  'info',
  'information',
  'what',
  'is',
  'are',
  'how',
  'to',
  'the',
  'of',
  'in',
  'for',
  'and',
  'latest',
  'news',
  'today',
  'apa',
  'itu',
  'cara',
  'lengkap',
  'ringkasan',
  'sejarah',
  'cerita',
  'terbaru',
  'hari',
  'ini',
  'dan',
  'di',
  'yang',
  'untuk'
]);

function decodeHtmlAndXml(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function looksIndonesianQuery(query) {
  return /\b(apa|bagaimana|berapa|kapan|siapa|mengapa|cara|terbaru|hari ini|harga|cuaca|adalah|dengan|untuk|dari|yang|di|ke|indonesia)\b/i.test(
    query
  );
}

function buildRelaxedQueries(query) {
  const clean = String(query || '').trim();
  const tokens = clean
    .replace(/[^\p{L}\p{N}\s.-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1);
  const filtered = tokens.filter((w) => !WIKI_STOP_WORDS.has(w.toLowerCase()));
  const raw = [
    filtered.slice(0, 4).join(' '),
    filtered.slice(0, 3).join(' '),
    filtered.slice(0, 2).join(' '),
    tokens.slice(0, 2).join(' ')
  ];
  const unique = [];
  for (const cand of raw) {
    const trimmed = cand.trim();
    if (trimmed && !unique.includes(trimmed)) unique.push(trimmed);
  }
  return unique.length > 0 ? unique : [clean];
}

function buildWikipediaCoreQuery(query) {
  return buildRelaxedQueries(query)[0];
}

function buildSearchSignal(parentSignal, timeoutMs = 10000) {
  const timer = AbortSignal.timeout(timeoutMs);
  return parentSignal ? AbortSignal.any([parentSignal, timer]) : timer;
}

async function fetchGoogleNewsRssOnce(query, maxResults, { fetchImpl = fetch, signal, isId } = {}) {
  const locale = isId ? 'hl=id&gl=ID&ceid=ID:id' : 'hl=en-US&gl=US&ceid=US:en';
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&${locale}`;
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': WEB_UA, Accept: 'application/rss+xml, application/xml, text/xml' },
    signal: buildSearchSignal(signal, 9000)
  });
  if (!res.ok) throw new Error(`Google News RSS HTTP ${res.status}`);
  const xml = await res.text();
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRe.exec(xml)) !== null && items.length < maxResults) {
    const block = match[1];
    const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '';
    const rawLink = block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '';
    const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || '';
    const rawDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '';
    const rawDesc = block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || '';

    const title = decodeHtmlAndXml(rawTitle);
    const link = decodeHtmlAndXml(rawLink);
    const source = decodeHtmlAndXml(rawSource);
    const pubDate = decodeHtmlAndXml(rawDate).replace(/\s+\+\d{4}$|\s+GMT$/i, '');
    const desc = decodeHtmlAndXml(rawDesc);
    const snippetParts = [desc && desc !== title ? desc : '', source ? `Sumber: ${source}` : '', pubDate].filter(Boolean);
    if (title) {
      items.push({
        title,
        url: link,
        snippet: snippetParts.join(' | ').slice(0, 320),
        source: 'Google News'
      });
    }
  }
  return items;
}

async function searchGoogleNewsRss(query, maxResults, opts = {}) {
  const isId = looksIndonesianQuery(query);
  const attempts = [query, ...buildRelaxedQueries(query)].filter((v, i, a) => v && a.indexOf(v) === i).slice(0, 3);
  for (const cand of attempts) {
    const items = await fetchGoogleNewsRssOnce(cand, maxResults, { ...opts, isId });
    if (items.length > 0) return items;
  }
  return [];
}

async function queryWikipediaHost(host, coreQuery, maxResults, { fetchImpl = fetch, signal } = {}) {
  const searchUrl = `https://${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(coreQuery)}&srlimit=${maxResults}&format=json`;
  const res = await fetchImpl(searchUrl, {
    headers: { 'User-Agent': 'NoriAI/1.0 (local desktop assistant)' },
    signal: buildSearchSignal(signal, 8000)
  });
  if (!res.ok) throw new Error(`Wikipedia API HTTP ${res.status}`);
  const data = await res.json();
  const hits = Array.isArray(data?.query?.search) ? data.query.search : [];
  if (hits.length === 0) return [];

  // Enrich top 3 Wikipedia hits with full intro summaries for richer factual answers
  const topIds = hits.slice(0, 3).map((h) => h.pageid).filter(Boolean);
  const extractsById = new Map();
  if (topIds.length > 0) {
    try {
      const extUrl = `https://${host}/w/api.php?action=query&pageids=${topIds.join('|')}&prop=extracts|info&exintro=1&explaintext=1&exchars=650&inprop=url&format=json`;
      const extRes = await fetchImpl(extUrl, {
        headers: { 'User-Agent': 'NoriAI/1.0 (local desktop assistant)' },
        signal: buildSearchSignal(signal, 6000)
      });
      if (extRes.ok) {
        const extData = await extRes.json();
        for (const p of Object.values(extData?.query?.pages || {})) {
          extractsById.set(p.pageid, {
            extract: String(p.extract || '').replace(/\s+/g, ' ').trim(),
            url: p.fullurl || ''
          });
        }
      }
    } catch {}
  }

  return hits.slice(0, maxResults).map((h) => {
    const rich = extractsById.get(h.pageid);
    const fallbackUrl = `https://${host}/wiki/${encodeURIComponent(String(h.title || '').replace(/\s+/g, '_'))}`;
    return {
      title: String(h.title || '').trim(),
      url: rich?.url || fallbackUrl,
      snippet: (rich?.extract || decodeHtmlAndXml(h.snippet)).slice(0, 650),
      source: host.startsWith('id.') ? 'Wikipedia ID' : 'Wikipedia'
    };
  });
}

async function searchWikipedia(query, maxResults, opts = {}) {
  const candidates = buildRelaxedQueries(query).slice(0, 3);
  const preferId = looksIndonesianQuery(query);
  const hosts = preferId ? ['id.wikipedia.org', 'en.wikipedia.org'] : ['en.wikipedia.org'];
  for (const host of hosts) {
    for (const cand of candidates) {
      const results = await queryWikipediaHost(host, cand, maxResults, opts);
      if (results.length > 0) return results;
    }
  }
  return [];
}

async function searchGoogleCse(query, maxResults, { apiKey, cx, fetchImpl = fetch, signal } = {}) {
  const key = String(apiKey || '').trim();
  const engineId = String(cx || '').trim();
  if (!key || !engineId) {
    throw new Error('Google Custom Search membutuhkan API Key dan Search Engine ID (CX) di menu Pengaturan.');
  }
  const num = Math.max(1, Math.min(10, Number(maxResults) || 5));
  const url = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(key)}&cx=${encodeURIComponent(engineId)}&num=${num}&q=${encodeURIComponent(query)}`;
  const res = await fetchImpl(url, { signal: buildSearchSignal(signal, 10000) });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Google Custom Search gagal (HTTP ${res.status}): ${txt.slice(0, 180)}`);
  }
  const data = await res.json();
  return (data.items || []).slice(0, maxResults).map((item) => ({
    title: String(item.title || '').trim(),
    url: String(item.link || '').trim(),
    snippet: String(item.snippet || '').replace(/\s+/g, ' ').trim(),
    source: 'Google'
  }));
}

async function searchSerper(query, maxResults, { apiKey, fetchImpl = fetch, signal } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('Serper.dev membutuhkan API Key di menu Pengaturan.');
  }
  const res = await fetchImpl('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': key },
    body: JSON.stringify({ q: query, num: Math.max(1, Math.min(10, Number(maxResults) || 5)) }),
    signal: buildSearchSignal(signal, 10000)
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Serper Google API gagal (HTTP ${res.status}): ${txt.slice(0, 180)}`);
  }
  const data = await res.json();
  const out = [];
  if (data.answerBox?.snippet || data.answerBox?.answer) {
    out.push({
      title: data.answerBox.title || query,
      url: data.answerBox.link || '',
      snippet: String(data.answerBox.answer || data.answerBox.snippet || '').trim(),
      source: 'Google Answer'
    });
  } else if (data.knowledgeGraph?.description) {
    out.push({
      title: data.knowledgeGraph.title || query,
      url: data.knowledgeGraph.descriptionLink || '',
      snippet: String(data.knowledgeGraph.description || '').trim(),
      source: 'Google Knowledge'
    });
  }
  for (const item of data.organic || []) {
    if (out.length >= maxResults) break;
    out.push({
      title: String(item.title || '').trim(),
      url: String(item.link || '').trim(),
      snippet: String(item.snippet || '').replace(/\s+/g, ' ').trim(),
      source: 'Google (Serper)'
    });
  }
  return out;
}

async function searchTavily(query, maxResults, { apiKey, fetchImpl = fetch, signal } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('Tavily Search membutuhkan API Key di menu Pengaturan.');
  }
  const res = await fetchImpl('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: key,
      query,
      max_results: Math.max(1, Math.min(10, Number(maxResults) || 5)),
      search_depth: 'basic'
    }),
    signal: buildSearchSignal(signal, 12000)
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Tavily Search gagal (HTTP ${res.status}): ${txt.slice(0, 180)}`);
  }
  const data = await res.json();
  return (data.results || []).slice(0, maxResults).map((r) => ({
    title: String(r.title || '').trim(),
    url: String(r.url || '').trim(),
    snippet: String(r.content || '').replace(/\s+/g, ' ').trim().slice(0, 420),
    source: 'Tavily'
  }));
}

async function searchBraveApi(query, maxResults, { apiKey, fetchImpl = fetch, signal } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('Brave Search API membutuhkan API Key di menu Pengaturan.');
  }
  const count = Math.max(1, Math.min(10, Number(maxResults) || 5));
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
  const res = await fetchImpl(url, {
    headers: { Accept: 'application/json', 'X-Subscription-Token': key },
    signal: buildSearchSignal(signal, 10000)
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Brave Search API gagal (HTTP ${res.status}): ${txt.slice(0, 180)}`);
  }
  const data = await res.json();
  return (data.web?.results || []).slice(0, maxResults).map((r) => ({
    title: String(r.title || '').trim(),
    url: String(r.url || '').trim(),
    snippet: decodeHtmlAndXml(r.description || '').slice(0, 380),
    source: 'Brave'
  }));
}

async function searchSearxng(query, maxResults, { baseUrl, fetchImpl = fetch, signal } = {}) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(cleanBase)) {
    throw new Error('SearXNG membutuhkan Base URL http:// atau https:// yang valid di menu Pengaturan.');
  }
  const url = `${cleanBase}/search?q=${encodeURIComponent(query)}&format=json`;
  const res = await fetchImpl(url, {
    headers: { Accept: 'application/json', 'User-Agent': WEB_UA },
    signal: buildSearchSignal(signal, 10000)
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`SearXNG gagal (HTTP ${res.status}): ${txt.slice(0, 180)}`);
  }
  const data = await res.json();
  return (data.results || []).slice(0, maxResults).map((r) => ({
    title: String(r.title || '').trim(),
    url: String(r.url || '').trim(),
    snippet: decodeHtmlAndXml(r.content || '').slice(0, 380),
    source: 'SearXNG'
  }));
}

export async function runWebSearch(query, maxResults = 5, config = {}) {
  const q = String(query || '').trim();
  if (!q) throw new Error('Kata kunci pencarian web kosong.');
  const limit = Math.max(1, Math.min(10, Number(maxResults) || 5));
  const provider = String(config.provider || 'auto').trim().toLowerCase();
  const opts = {
    apiKey: config.apiKey || '',
    cx: config.cx || '',
    baseUrl: config.baseUrl || '',
    fetchImpl: config.fetchImpl || fetch,
    signal: config.signal
  };

  if (provider === 'google-cse') {
    return { query: q, provider: 'Google CSE', results: await searchGoogleCse(q, limit, opts) };
  }
  if (provider === 'serper') {
    return { query: q, provider: 'Google (Serper)', results: await searchSerper(q, limit, opts) };
  }
  if (provider === 'tavily') {
    return { query: q, provider: 'Tavily', results: await searchTavily(q, limit, opts) };
  }
  if (provider === 'brave') {
    return { query: q, provider: 'Brave API', results: await searchBraveApi(q, limit, opts) };
  }
  if (provider === 'searxng') {
    return { query: q, provider: 'SearXNG', results: await searchSearxng(q, limit, opts) };
  }
  if (provider === 'google-news') {
    return { query: q, provider: 'Google News', results: await searchGoogleNewsRss(q, limit, opts) };
  }
  if (provider === 'wikipedia') {
    return { query: q, provider: 'Wikipedia', results: await searchWikipedia(q, limit, opts) };
  }

  // Default 'auto': parallel Wikipedia + Google News RSS (zero API key, zero CAPTCHA, unblocked in Indonesia)
  const [wikiSettled, newsSettled] = await Promise.allSettled([
    searchWikipedia(q, Math.min(3, limit), opts),
    searchGoogleNewsRss(q, limit, opts)
  ]);

  const wikiItems = wikiSettled.status === 'fulfilled' ? wikiSettled.value : [];
  const newsItems = newsSettled.status === 'fulfilled' ? newsSettled.value : [];

  if (wikiSettled.status === 'rejected' && newsSettled.status === 'rejected') {
    const reasons = [wikiSettled.reason?.message, newsSettled.reason?.message].filter(Boolean).join('; ');
    throw new Error(
      `Pencarian web gagal (${reasons || 'gangguan jaringan'}). Periksa koneksi internet atau pilih provider Google/Serper/Tavily di menu Pengaturan.`
    );
  }

  if (wikiItems.length === 0 && newsItems.length === 0) {
    return {
      query: q,
      provider: 'Auto Web',
      results: [],
      notice: 'Tidak ditemukan hasil untuk kueri tersebut. Coba panggil web_search lagi dengan 2-4 kata kunci yang lebih singkat dan umum.'
    };
  }

  // Prioritize Wikipedia top hits whose title matches at least one core keyword, then fill with Google News
  const coreTerms = buildWikipediaCoreQuery(q)
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  const strongWiki = wikiItems.filter((item) => {
    const low = item.title.toLowerCase();
    return coreTerms.some((t) => low.includes(t));
  });
  const merged = [];
  const seenUrls = new Set();
  const pushUnique = (arr, cap = limit) => {
    let added = 0;
    for (const item of arr) {
      if (merged.length >= limit || added >= cap) break;
      const key = item.url || item.title;
      if (seenUrls.has(key)) continue;
      seenUrls.add(key);
      merged.push(item);
      added++;
    }
  };

  pushUnique(strongWiki, 2);
  pushUnique(newsItems, limit);
  pushUnique(wikiItems, limit);

  const usedSources = [];
  if (merged.some((m) => String(m.source || '').startsWith('Wikipedia'))) usedSources.push('Wikipedia');
  if (merged.some((m) => m.source === 'Google News')) usedSources.push('Google News');

  return {
    query: q,
    provider: usedSources.join(' + ') || 'Auto Web',
    results: merged
  };
}

export function getOpenAiToolDefinitions({ hasWorkspace, enableWeb, agentMode = 'act' }) {
  const isPlan = agentMode === 'plan';
  const tools = [
    {
      type: 'function',
      function: {
        name: 'get_system_info',
        description: 'Membaca informasi sistem lokal (OS, CPU, RAM, GPU/VRAM, ruang disk, dan opsional daftar 10 proses RAM terbesar). Read-only.',
        parameters: {
          type: 'object',
          properties: {
            scope: {
              type: 'string',
              enum: ['summary', 'disks', 'processes', 'all'],
              description: 'Cakupan info: summary (default), disks, processes, atau all.'
            }
          }
        }
      }
    }
  ];
  if (hasWorkspace) {
    tools.push(
      {
        type: 'function',
        function: {
          name: 'list_files',
          description: 'Melihat daftar file dan folder di dalam folder kerja proyek saat ini.',
          parameters: {
            type: 'object',
            properties: {
              subdir: { type: 'string', description: 'Subfolder relatif (opsional, default ".").' }
            }
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'search_files',
          description: 'Mencari teks, nama fungsi, atau simbol di seluruh file kode di folder kerja.',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: 'Teks atau nama fungsi yang dicari.' },
              file_pattern: { type: 'string', description: 'Filter ekstensi opsional, misalnya ".js" atau ".rs".' }
            },
            required: ['query']
          }
        }
      },
      {
        type: 'function',
        function: {
          name: 'read_file',
          description: 'Membaca isi file teks di dalam folder kerja proyek. Untuk file panjang, baca dalam blok besar 200-300 baris per panggilan (atau cari baris target dengan search_files dulu), hindari potongan kecil 50 baris.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Path file relatif terhadap folder kerja.' },
              start_line: { type: 'integer', description: 'Baris awal (mulai dari 1, opsional).' },
              end_line: { type: 'integer', description: 'Baris akhir (opsional).' }
            },
            required: ['path']
          }
        }
      }
    );
    if (!isPlan) {
      tools.push(
        {
          type: 'function',
          function: {
            name: 'edit_file',
            description: 'Mengusulkan edit sebagian pada file yang sudah ada dengan mengganti blok teks target persis (lebih cepat dan aman daripada menulis ulang seluruh file). Perubahan ditampilkan sebagai diff untuk disetujui pengguna.',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'Path file relatif terhadap folder kerja.' },
                target: { type: 'string', description: 'Teks lama yang persis ada di file (sertakan 1-2 baris sekitar agar unik, tanpa awalan nomor baris).' },
                replacement: { type: 'string', description: 'Teks baru pengganti target (kosongkan string untuk menghapus target).' },
                replace_all: { type: 'boolean', description: 'Set true untuk mengganti semua kemunculan target (default false).' },
                summary: { type: 'string', description: 'Ringkasan singkat perubahan.' }
              },
              required: ['path', 'target', 'replacement']
            }
          }
        },
        {
          type: 'function',
          function: {
            name: 'propose_write_file',
            description: 'Mengusulkan pembuatan file baru pendek atau penulisan ulang file singkat. Untuk mengubah file yang sudah ada atau menulis file >80 baris, WAJIB pecah menjadi beberapa edit_file kecil agar argumen JSON tidak terpotong batas token.',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'Path file relatif terhadap folder kerja.' },
                content: { type: 'string', description: 'Isi lengkap file yang diusulkan.' },
                summary: { type: 'string', description: 'Ringkasan singkat perubahan.' }
              },
              required: ['path', 'content']
            }
          }
        },
        {
          type: 'function',
          function: {
            name: 'move_file',
            description: 'Memindahkan atau mengganti nama satu file di dalam folder kerja (tidak menimpa file tujuan yang sudah ada).',
            parameters: {
              type: 'object',
              properties: {
                from: { type: 'string', description: 'Path file asal relatif terhadap folder kerja.' },
                to: { type: 'string', description: 'Path file tujuan relatif terhadap folder kerja.' },
                summary: { type: 'string', description: 'Ringkasan singkat pemindahan.' }
              },
              required: ['from', 'to']
            }
          }
        },
        {
          type: 'function',
          function: {
            name: 'delete_file',
            description: 'Mengusulkan penghapusan satu file biasa di dalam folder kerja. Selalu memerlukan persetujuan manual pengguna sebelum dihapus.',
            parameters: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'Path file relatif terhadap folder kerja.' },
                summary: { type: 'string', description: 'Alasan singkat penghapusan.' }
              },
              required: ['path']
            }
          }
        },
        {
          type: 'function',
          function: {
            name: 'run_command',
            description: 'Meminta izin pengguna untuk menjalankan satu perintah shell di folder kerja (mis. npm test, node --check, git status). Selalu menunggu persetujuan manual pengguna sebelum dijalankan.',
            parameters: {
              type: 'object',
              properties: {
                command: { type: 'string', description: 'Satu baris perintah shell yang akan dijalankan.' },
                subdir: { type: 'string', description: 'Subfolder kerja relatif (opsional, default ".").' },
                reason: { type: 'string', description: 'Alasan singkat mengapa perintah perlu dijalankan.' },
                timeout_sec: { type: 'integer', description: 'Batas waktu eksekusi dalam detik (default 30, maks 60).' }
              },
              required: ['command']
            }
          }
        }
      );
    }
  }
  if (enableWeb) {
    tools.push({
      type: 'function',
      function: {
        name: 'web_search',
        description: 'Mencari informasi terbaru atau referensi faktual di web (Google News + Wikipedia otomatis, atau Google/Serper/Tavily/Brave/SearXNG sesuai Pengaturan).',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Kata kunci pencarian singkat dan padat (2-5 kata inti, hindari menumpuk terlalu banyak kata).'
            }
          },
          required: ['query']
        }
      }
    });
  }
  return tools;
}
