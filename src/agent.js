import http from 'node:http';
import https from 'node:https';
import {
  getOpenAiToolDefinitions,
  listWorkspaceTree,
  searchWorkspaceFiles,
  readWorkspaceFile,
  runWebSearch,
  getSystemInfo,
  createCommandGate,
  stripProposalSecrets
} from './tools.js';

/**
 * Stateful streaming parser that splits inline <think>...</think> tags
 * cleanly even when tags arrive split across chunk boundaries.
 */
export function createThinkTagParser() {
  const OPEN = '<think>';
  const CLOSE = '</think>';
  let inThink = false;
  let buffer = '';

  function suffixMatchLen(text, tag) {
    const maxLen = Math.min(text.length, tag.length - 1);
    for (let len = maxLen; len > 0; len--) {
      if (text.endsWith(tag.slice(0, len))) return len;
    }
    return 0;
  }

  function push(chunk) {
    if (!chunk) return { thinking: '', content: '' };
    buffer += chunk;
    let thinking = '';
    let content = '';

    while (buffer.length > 0) {
      if (!inThink) {
        const idx = buffer.indexOf(OPEN);
        if (idx !== -1) {
          content += buffer.slice(0, idx);
          buffer = buffer.slice(idx + OPEN.length);
          inThink = true;
          continue;
        }
        const hold = suffixMatchLen(buffer, OPEN);
        content += buffer.slice(0, buffer.length - hold);
        buffer = buffer.slice(buffer.length - hold);
        break;
      } else {
        const idx = buffer.indexOf(CLOSE);
        if (idx !== -1) {
          thinking += buffer.slice(0, idx);
          buffer = buffer.slice(idx + CLOSE.length);
          inThink = false;
          continue;
        }
        const hold = suffixMatchLen(buffer, CLOSE);
        thinking += buffer.slice(0, buffer.length - hold);
        buffer = buffer.slice(buffer.length - hold);
        break;
      }
    }

    return { thinking, content };
  }

  function flush() {
    const out = inThink ? { thinking: buffer, content: '' } : { thinking: '', content: buffer };
    buffer = '';
    return out;
  }

  return { push, flush };
}

export function estimateContextUsage(messages, ctxSize = 8192) {
  let chars = 0;
  for (const m of messages) {
    chars += (m.content || '').length + (m.thinking || '').length * 0.25 + 40;
  }
  const estimatedTokens = Math.ceil(chars / 3.2);
  const pct = ctxSize > 0 ? Math.min(100, Math.round((estimatedTokens / ctxSize) * 1000) / 10) : 0;
  return { estimatedTokens, ctxSize, percent: pct };
}

export function deriveChatTitle(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'Chat baru';
  return clean.length > 52 ? `${clean.slice(0, 49)}...` : clean;
}

export function estimateToolsTokens(tools = []) {
  if (!Array.isArray(tools) || tools.length === 0) return 0;
  // Tool JSON schemas + Jinja prompt framing tokenize densely (~2.8 chars/token)
  return Math.ceil(JSON.stringify(tools).length / 2.8) + 96;
}

export function estimateApiMessagesTokens(apiMessages, tools = []) {
  let chars = 0;
  for (const m of apiMessages) {
    if (typeof m.content === 'string') {
      chars += m.content.length;
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part.type === 'text') chars += (part.text || '').length;
        else if (part.type === 'image_url') chars += 1200;
      }
    }
    if (Array.isArray(m.tool_calls)) {
      chars += JSON.stringify(m.tool_calls).length;
    }
    chars += 48;
  }
  // Use conservative 3.0 chars/token for code, JSON diffs, and Indonesian prompts
  return Math.ceil(chars / 3.0) + estimateToolsTokens(tools);
}

export function detectRepetitionLoop(text) {
  const raw = String(text || '');
  if (raw.length < 140) return false;
  const tail = raw.slice(-2000);
  // Tolerate legitimate repetitive lines inside fenced code blocks (e.g. XAML, switch cases, fixtures)
  const inCodeFence = ((raw.match(/^```/gm) || []).length % 2) === 1;
  const blockRepeatLimit = inCodeFence ? 6 : 4;
  const consecLineLimit = inCodeFence ? 7 : 4;
  const freqLineLimit = inCodeFence ? 8 : 5;

  // 1. Fast O(1) contiguous repeating block detector (28..420 chars repeated back-to-back)
  const anchor = tail.slice(-28);
  if (anchor.trim().length >= 20) {
    const prev = tail.lastIndexOf(anchor, tail.length - 29);
    if (prev !== -1) {
      const period = tail.length - 28 - prev;
      if (period >= 28 && period <= 420 && tail.length >= period * blockRepeatLimit) {
        const unit = tail.slice(-period);
        if (tail.endsWith(unit.repeat(blockRepeatLimit))) return true;
      }
    }
  }

  // 2. Repeated identical long lines (catches line-by-line or alternating 2-line loops)
  const nonEmpty = tail
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 24);
  if (nonEmpty.length >= consecLineLimit) {
    const last = nonEmpty[nonEmpty.length - 1];
    let run = 1;
    for (let i = nonEmpty.length - 2; i >= 0 && nonEmpty[i] === last; i--) {
      run++;
      if (run >= consecLineLimit) return true;
    }
    const recent = nonEmpty.slice(-12);
    const freq = new Map();
    for (const line of recent) {
      if (line.length < 28) continue;
      const count = (freq.get(line) || 0) + 1;
      if (count >= freqLineLimit) return true;
      freq.set(line, count);
    }
  }

  return false;
}

export function collapseRepeatedText(text) {
  const raw = String(text || '');
  if (raw.length < 120) return raw;

  const lines = raw.split(/\r?\n/);
  const out = [];
  const blockMatches = (startA, startB, len) => {
    for (let j = 0; j < len; j++) {
      if (lines[startA + j].trim() !== lines[startB + j].trim()) return false;
    }
    return true;
  };
  const blockContentLen = (start, len) => {
    let total = 0;
    for (let j = 0; j < len; j++) total += lines[start + j].trim().length;
    return total;
  };

  let i = 0;
  while (i < lines.length) {
    let collapsed = false;
    const maxBlock = Math.min(6, Math.floor((lines.length - i) / 3));
    for (let k = 1; k <= maxBlock; k++) {
      if (blockContentLen(i, k) < 24) continue;
      if (blockMatches(i, i + k, k) && blockMatches(i, i + 2 * k, k)) {
        for (let j = 0; j < k; j++) out.push(lines[i + j]);
        let next = i + k;
        while (next + k <= lines.length && blockMatches(i, next, k)) {
          next += k;
        }
        // Also drop a final truncated prefix of the same repeated block if present at EOF
        if (next < lines.length && lines[i].trim().length >= 24) {
          const rem = lines[next].trim();
          if (rem.length >= 12 && lines[i].trim().startsWith(rem)) {
            next++;
          }
        }
        i = next;
        collapsed = true;
        break;
      }
    }
    if (!collapsed) {
      let line = lines[i];
      // Collapse inline repetition inside a single oversized line without newlines
      if (line.length > 360) {
        const anchor = line.slice(-28);
        if (anchor.trim().length >= 20) {
          const prev = line.lastIndexOf(anchor, line.length - 29);
          const period = prev !== -1 ? line.length - 28 - prev : 0;
          if (period >= 28 && period <= 360) {
            const unit = line.slice(-period);
            const firstIdx = line.indexOf(unit);
            if (firstIdx !== -1 && line.indexOf(unit.repeat(3), firstIdx) !== -1) {
              line = line.slice(0, firstIdx + period);
            }
          }
        }
      }
      out.push(line);
      i++;
    }
  }

  return out.join('\n').trim();
}

export function sanitizeToolCallArgs(rawArgs) {
  const text = typeof rawArgs === 'string' ? rawArgs.trim() : '';
  if (!text) return { valid: true, args: {}, safeJson: '{}', hintPath: '' };
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        valid: true,
        args: parsed,
        safeJson: text,
        hintPath: String(parsed.path || parsed.from || '')
      };
    }
  } catch {}
  const pathMatch = text.match(/"(?:path|from)"\s*:\s*"([^"\\\r\n]+)"/);
  const hintPath = pathMatch ? pathMatch[1] : '';
  const safePayload = { _invalid_json: true, truncatedChars: text.length };
  if (hintPath) safePayload.path = hintPath;
  return { valid: false, args: null, safeJson: JSON.stringify(safePayload), hintPath };
}

const NUMERIC_TOOL_PARAMS = new Set(['start_line', 'end_line', 'timeout_sec']);
const BOOLEAN_TOOL_PARAMS = new Set(['replace_all']);

export function extractFallbackXmlToolCalls(text, allowedNames = null) {
  const raw = String(text || '');
  if (!/<tool_call>/i.test(raw)) {
    return { toolCalls: [], cleanedContent: raw, hasMalformedTag: false };
  }
  const allowSet = allowedNames ? new Set(allowedNames) : null;
  const toolCalls = [];
  let idx = 0;

  const cleaned = raw.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi, (fullMatch, inner) => {
    const body = String(inner || '').trim();
    let fnName = '';
    let argsObj = null;

    // Qwen3 XML syntax: <function=read_file><parameter=path>...</parameter></function>
    const fnMatch = body.match(/<function=([a-zA-Z0-9_.-]+)>([\s\S]*?)<\/function>/i);
    if (fnMatch) {
      fnName = fnMatch[1].trim();
      argsObj = {};
      const paramRe = /<parameter=([a-zA-Z0-9_.-]+)>([\s\S]*?)<\/parameter>/gi;
      let pm;
      while ((pm = paramRe.exec(fnMatch[2])) !== null) {
        const key = pm[1].trim();
        let val = pm[2].replace(/^\r?\n/, '').replace(/\r?\n$/, '');
        const trimmed = val.trim();
        if (NUMERIC_TOOL_PARAMS.has(key) && /^-?\d+$/.test(trimmed)) {
          val = Number(trimmed);
        } else if (BOOLEAN_TOOL_PARAMS.has(key) && /^(true|false)$/i.test(trimmed)) {
          val = trimmed.toLowerCase() === 'true';
        } else if (key !== 'content' && key !== 'target' && key !== 'replacement') {
          val = trimmed;
        }
        argsObj[key] = val;
      }
    } else if (body.startsWith('{')) {
      // JSON-in-XML syntax: {"name": "...", "arguments": {...}}
      try {
        const parsed = JSON.parse(body);
        if (parsed && typeof parsed.name === 'string' && parsed.arguments && typeof parsed.arguments === 'object') {
          fnName = parsed.name.trim();
          argsObj = parsed.arguments;
        }
      } catch {}
    }

    if (!fnName || !argsObj || (allowSet && !allowSet.has(fnName))) {
      return fullMatch;
    }

    toolCalls.push({
      id: `xml_call_${idx++}_${Date.now()}`,
      type: 'function',
      function: {
        name: fnName,
        arguments: JSON.stringify(argsObj)
      }
    });
    return '';
  });

  const hasMalformedTag = toolCalls.length === 0 && /<tool_call>/i.test(cleaned);
  return {
    toolCalls,
    cleanedContent: cleaned.replace(/\n{3,}/g, '\n\n').trim(),
    hasMalformedTag
  };
}

function consolidateSystemMessages(msgs) {
  const sysParts = [];
  const rest = [];
  for (const m of msgs) {
    if (m.role === 'system') {
      const txt = typeof m.content === 'string' ? m.content.trim() : '';
      if (txt) sysParts.push(txt);
    } else {
      rest.push(m);
    }
  }
  if (sysParts.length === 0) return rest;
  return [{ role: 'system', content: sysParts.join('\n\n') }, ...rest];
}

export function trimApiMessagesForContext(
  apiMessages,
  { ctxSize = 8192, maxTokens = 4096, tools = [], safetyFactor = 1 } = {}
) {
  const safeCtx = Math.max(2048, Number(ctxSize) || 8192);
  const toolsOverhead = estimateToolsTokens(tools);
  const reserve = Math.min(Number(maxTokens) || 4096, Math.floor(safeCtx * 0.45));
  const baseBudget = Math.max(800, safeCtx - reserve - toolsOverhead - 256);
  const factor = Math.max(0.4, Math.min(1, Number(safetyFactor) || 1));
  const budget = Math.max(350, Math.floor(baseBudget * factor));

  // Clone messages, fold any extra system messages into index 0 (required by strict Qwen3.5/Llama3 Jinja templates),
  // and guarantee every assistant tool_call carries valid JSON for llama-server --jinja
  let sanitizedAny = false;
  const cloned = apiMessages.map((m) => {
    if (!Array.isArray(m.tool_calls)) return { ...m };
    const cleanCalls = m.tool_calls.map((tc) => {
      const check = sanitizeToolCallArgs(tc?.function?.arguments);
      if (!check.valid) sanitizedAny = true;
      return {
        ...tc,
        function: { ...(tc?.function || {}), arguments: check.safeJson }
      };
    });
    return { ...m, tool_calls: cleanCalls };
  });
  const msgs = consolidateSystemMessages(cloned);

  if (estimateApiMessagesTokens(msgs) <= budget) {
    return { messages: msgs, trimmed: sanitizedAny };
  }

  // Compact older oversized assistant tool_call payloads (e.g. previous large file writes) as valid JSON
  const assistantToolIndices = [];
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i].role === 'assistant' && Array.isArray(msgs[i].tool_calls) && msgs[i].tool_calls.length > 0) {
      assistantToolIndices.push(i);
    }
  }
  const olderAssistantToolIndices = assistantToolIndices.slice(0, Math.max(0, assistantToolIndices.length - 1));
  for (const idx of olderAssistantToolIndices) {
    if (estimateApiMessagesTokens(msgs) <= budget) break;
    msgs[idx].tool_calls = msgs[idx].tool_calls.map((tc) => {
      const raw = String(tc.function?.arguments || '');
      if (raw.length <= 900) return tc;
      const check = sanitizeToolCallArgs(raw);
      const compact = { _compacted: true, originalChars: raw.length };
      if (check.hintPath) compact.path = check.hintPath;
      return {
        ...tc,
        function: { ...tc.function, arguments: JSON.stringify(compact) }
      };
    });
  }

  // Compact older tool outputs first while keeping the latest 2 tool messages intact
  const toolIndices = [];
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i].role === 'tool') toolIndices.push(i);
  }
  const olderToolIndices = toolIndices.slice(0, Math.max(0, toolIndices.length - 2));
  for (const idx of olderToolIndices) {
    if (estimateApiMessagesTokens(msgs) <= budget) break;
    const raw = String(msgs[idx].content || '');
    if (raw.length > 420) {
      msgs[idx].content = `${raw.slice(0, 320)}\n...[Output tool lama dipangkas untuk menjaga batas konteks; panggil ulang tool jika perlu]...`;
    }
  }

  // Drop oldest prior chat turns between system prompt and current user turn if still over budget
  if (estimateApiMessagesTokens(msgs) > budget && msgs.length > 3) {
    let lastUserIdx = -1;
    for (let i = msgs.length - 1; i >= 1; i--) {
      if (msgs[i].role === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx > 1) {
      const head = [msgs[0]];
      const oldHistory = msgs.slice(1, lastUserIdx);
      const tail = msgs.slice(lastUserIdx);
      while (oldHistory.length > 0 && estimateApiMessagesTokens([...head, ...oldHistory, ...tail]) > budget) {
        oldHistory.shift();
      }
      msgs.length = 0;
      if (oldHistory.length < lastUserIdx - 1) {
        const trimNote = '[Sebagian riwayat percakapan lama dipangkas otomatis agar muat di batas konteks model.]';
        if (head[0]?.role === 'system') {
          head[0] = { ...head[0], content: `${head[0].content}\n\n${trimNote}` };
        } else {
          head.unshift({ role: 'system', content: trimNote });
        }
      }
      msgs.push(...head, ...oldHistory, ...tail);
    }
  }

  // Final cap on any remaining oversized tool result (tighter when recovering from context overflow)
  const finalToolCap = factor < 0.85 ? 520 : 1200;
  for (let i = 0; i < msgs.length; i++) {
    if (estimateApiMessagesTokens(msgs) <= budget) break;
    if (msgs[i].role === 'tool') {
      const raw = String(msgs[i].content || '');
      if (raw.length > finalToolCap + 200) {
        msgs[i].content = `${raw.slice(0, finalToolCap)}\n...[Output dipotong otomatis agar muat di batas konteks]...`;
      }
    }
  }

  return { messages: msgs, trimmed: true };
}

function isNearDuplicateNarrative(text, priorList) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (clean.length < 45 || !Array.isArray(priorList) || priorList.length === 0) return false;
  const toWordSet = (s) =>
    new Set(
      s
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3)
    );
  const wordsA = toWordSet(clean);
  if (wordsA.size < 5) return false;

  for (const prevRaw of priorList) {
    const prev = String(prevRaw || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (prev.length < 45) continue;
    if (clean.slice(0, 38) === prev.slice(0, 38)) return true;
    const wordsB = toWordSet(prev);
    let inter = 0;
    for (const w of wordsA) {
      if (wordsB.has(w)) inter++;
    }
    const union = wordsA.size + wordsB.size - inter;
    if (union > 0 && inter / union >= 0.55) return true;
  }
  return false;
}

export function detectPhantomActionClaim(text) {
  const raw = String(text || '');
  if (!raw.trim()) return false;
  return /\b(?:klik|tekan|pencet)\s+[*`"]*(?:setujui|jalankan|approve|undo)[*`"]*|\b(?:cek|lihat|buka)\s+(?:tab\s+)?[*`"]*(?:changes|terminal|diff)[*`"]*|\b(?:sudah\s+(?:aku|saya)\s+(?:edit|ubah|perbaiki|bereskan|tulis|buatkan|ajukan|siapkan\s+(?:diff|usulan|perintah))|usulan\s+(?:edit|perubahan)\s+sudah\s+(?:muncul|ditampilkan|siap))\b/i.test(
    raw
  );
}

const MUTATING_TOOLS = new Set(['edit_file', 'propose_write_file', 'move_file', 'delete_file', 'run_command']);

function buildSystemPrompt({ settings, workspacePath, memories, conciseMode, enableWeb, autoApply, agentMode = 'act' }) {
  const isPlan = agentMode === 'plan';
  const lines = [
    'Kamu adalah Nori AI, asisten lokal yang akurat, jujur, dan ringkas.',
    'Jawab dalam bahasa yang sama dengan pengguna (default Bahasa Indonesia yang natural).',
    'Tool get_system_info tersedia untuk memeriksa OS, CPU, RAM, GPU/VRAM, ruang disk, dan proses sistem secara read-only.'
  ];
  if (settings.systemPrompt && settings.systemPrompt.trim()) {
    lines.push(settings.systemPrompt.trim());
  }
  if (conciseMode) {
    lines.push('Mode Ringkas aktif: jawab langsung ke inti, hemat kata, tanpa basa-basi.');
  }
  if (isPlan) {
    lines.push(
      'Mode Plan (read-only) aktif: baca dan analisis folder atau sistem terlebih dahulu, lalu susun rencana kerja bertahap (file yang disentuh, langkah konkret, dan risiko). JANGAN mengubah file atau menjalankan perintah sebelum pengguna beralih ke mode Act.'
    );
    if (workspacePath) {
      lines.push(
        `Folder kerja aktif: ${workspacePath}. Gunakan list_files, search_files, dan read_file untuk menyusun rencana berbasis kode nyata. Saat memakai read_file pada file panjang, baca dalam blok besar 200-300 baris sekaligus (atau cari lokasi target dengan search_files dulu), hindari membaca sedikit demi sedikit 50 baris.`
      );
    }
  } else if (workspacePath) {
    lines.push(
      `Folder kerja aktif: ${workspacePath}. Mode Act aktif: langsung eksekusi tugas atau rencana yang sudah disepakati dengan memanggil tool tanpa menulis ulang daftar rencana atau pengantar berulang ("Baik, sekarang mari kita...") di setiap langkah. DILARANG mengatakan "klik Setujui", "klik Jalankan", "cek tab Changes", atau "sudah aku edit/perbaiki" jika kamu BELUM benar-benar memanggil tool (edit_file, propose_write_file, atau run_command) di giliran ini karena kartu/pop-up di panel kanan hanya muncul saat tool dipanggil nyata. Tulis ringkasan hasil SEKALI SAJA di akhir setelah semua perubahan selesai, dan JANGAN menyuruh pengguna mengetik "lanjutkan" selama masih ada langkah yang bisa kamu kerjakan sendiri sekarang. Gunakan list_files, search_files, dan read_file sebelum mengubah kode (baca 200-300 baris sekaligus pada file panjang, bukan 50 baris per panggilan). Untuk file yang sudah ada (>80 baris), UTAMAKAN edit_file bertahap (maks ~60 baris per panggilan) dan kirim beberapa edit_file sekaligus dalam satu ronde bila lokasinya sudah dibaca. Gunakan propose_write_file untuk file baru/pendek, move_file untuk pindah/rename, delete_file untuk usulan hapus, dan run_command untuk test/build/git (selalu menunggu persetujuan pengguna).`
    );
    if (autoApply) {
      lines.push(
        'Mode Auto-tulis aktif: edit_file, propose_write_file, dan move_file langsung tersimpan ke disk. JANGAN membaca ulang file yang baru saja sukses kamu edit kecuali ada error edit atau kamu membutuhkan baris lain yang belum dibaca. delete_file dan run_command tetap memerlukan persetujuan manual pengguna.'
      );
    }
  }
  if (enableWeb) {
    lines.push('Tool web_search tersedia untuk informasi terbaru dari internet.');
  }
  if (memories.length > 0) {
    lines.push('Catatan memori pengguna:');
    for (const mem of memories.slice(0, 12)) {
      lines.push(`- ${mem.content}`);
    }
  }
  return lines.join('\n');
}

function formatMessageForApi(msg, allowImages) {
  const images = allowImages
    ? (msg.attachments || []).filter((a) => a.type === 'image' && a.dataUrl)
    : [];
  const textFiles = (msg.attachments || []).filter((a) => a.type === 'text' && a.content);

  let textBody = collapseRepeatedText(msg.content || '');
  if (textFiles.length > 0) {
    const blocks = textFiles.map((f) => `[Lampiran: ${f.name}]\n${f.content.slice(0, 12000)}`);
    textBody = `${textBody}\n\n${blocks.join('\n\n')}`.trim();
  }

  if (msg.role === 'user' && images.length > 0) {
    const parts = [];
    if (textBody) parts.push({ type: 'text', text: textBody });
    for (const img of images) {
      parts.push({ type: 'image_url', image_url: { url: img.dataUrl } });
    }
    return { role: 'user', content: parts };
  }
  return { role: msg.role, content: textBody };
}

const DEFAULT_FIRST_BYTE_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_CHUNK_IDLE_TIMEOUT_MS = 90 * 1000;

function createAbortError(message = 'Aborted') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function isContextOverflowError(err) {
  return (
    err?.statusCode === 400 &&
    /context size|n_ctx|exceeds|too many tokens|maximum context/i.test(
      `${err.message || ''} ${err.responseBody || ''}`
    )
  );
}

function isTransientStreamError(err) {
  if (!err || err.name === 'AbortError') return false;
  if ([429, 502, 503, 504].includes(err.statusCode)) return true;
  if (
    ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', 'ERR_STREAM_PREMATURE_CLOSE', 'STREAM_STALL'].includes(
      err.code
    )
  ) {
    return true;
  }
  return /socket hang up|terminated|fetch failed|premature close/i.test(String(err.message || ''));
}

export function formatRuntimeCrashDiagnostic(err, target, runtime) {
  if (err?.name === 'AbortError') return 'Generasi dihentikan oleh pengguna.';
  if (target?.provider === 'llama-server' && !err?.statusCode && typeof runtime?.getStatus === 'function') {
    const status = runtime.getStatus();
    if (status && (status.state === 'error' || status.state === 'stopped')) {
      const logTail = Array.isArray(status.logs) ? status.logs.slice(-20).join('\n') : '';
      if (/out of memory|cudamalloc|failed to allocate|alloc_tensor|vram|ggml_assert/i.test(logTail)) {
        return 'llama-server berhenti mendadak karena VRAM/memori GPU tidak cukup. Turunkan Context Size (misal ke 8192) atau kurangi GPU Layers di menu Runtime & GPU, lalu nyalakan ulang model.';
      }
      return `llama-server berhenti mendadak di tengah generasi (${status.lastError || 'proses keluar'}). Periksa log di menu Runtime & GPU lalu nyalakan ulang model.`;
    }
  }
  return err?.message || 'Terjadi kesalahan saat memanggil model.';
}

function postCompletionStream(urlStr, { headers, bodyStr, signal, firstByteTimeoutMs, chunkIdleTimeoutMs }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(createAbortError());
    const url = new URL(urlStr);
    const transport = url.protocol === 'https:' ? https : http;
    const payloadBuf = Buffer.from(bodyStr, 'utf8');

    let settled = false;
    let firstByteTimer = null;
    let chunkIdleTimer = null;
    let abortReason = null;
    let activeRes = null;

    const clearTimers = () => {
      if (firstByteTimer) {
        clearTimeout(firstByteTimer);
        firstByteTimer = null;
      }
      if (chunkIdleTimer) {
        clearTimeout(chunkIdleTimer);
        chunkIdleTimer = null;
      }
    };

    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Length': payloadBuf.length,
          'Accept-Encoding': 'identity'
        }
      },
      (res) => {
        if (firstByteTimer) {
          clearTimeout(firstByteTimer);
          firstByteTimer = null;
        }
        if (settled) {
          res.resume();
          return;
        }
        settled = true;
        activeRes = res;

        const armIdleTimer = () => {
          if (chunkIdleTimer) clearTimeout(chunkIdleTimer);
          if (!(chunkIdleTimeoutMs > 0)) return;
          chunkIdleTimer = setTimeout(() => {
            const sec = Math.max(1, Math.round(chunkIdleTimeoutMs / 1000));
            abortReason = Object.assign(
              new Error(`Stream model macet (tidak ada token baru selama ${sec} detik).`),
              { code: 'STREAM_STALL', retryable: true }
            );
            res.destroy(abortReason);
            req.destroy();
          }, chunkIdleTimeoutMs);
          chunkIdleTimer.unref?.();
        };

        armIdleTimer();
        res.on('end', clearTimers);
        res.on('close', clearTimers);
        res.on('error', clearTimers);

        resolve({
          res,
          resetIdleTimer: armIdleTimer,
          getAbortReason: () => abortReason,
          cleanup: () => {
            clearTimers();
            signal?.removeEventListener('abort', onAbort);
            if (!res.destroyed) res.destroy();
            if (!req.destroyed) req.destroy();
          }
        });
      }
    );

    const onAbort = () => {
      clearTimers();
      abortReason = createAbortError();
      if (activeRes && !activeRes.destroyed) activeRes.destroy(abortReason);
      req.destroy();
      if (!settled) {
        settled = true;
        reject(abortReason);
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    if (firstByteTimeoutMs > 0) {
      firstByteTimer = setTimeout(() => {
        const sec = Math.max(1, Math.round(firstByteTimeoutMs / 1000));
        abortReason = Object.assign(
          new Error(`Model tidak merespons setelah ${sec} detik (waktu tunggu prefill habis).`),
          { code: 'FIRST_BYTE_TIMEOUT', retryable: false }
        );
        req.destroy();
        if (!settled) {
          settled = true;
          signal?.removeEventListener('abort', onAbort);
          reject(abortReason);
        }
      }, firstByteTimeoutMs);
      firstByteTimer.unref?.();
    }

    req.on('error', (err) => {
      clearTimers();
      signal?.removeEventListener('abort', onAbort);
      if (!settled) {
        settled = true;
        reject(abortReason || err);
      }
    });

    req.write(payloadBuf);
    req.end();
  });
}

async function streamCompletionOnce({
  target,
  apiMessages,
  tools,
  enableThinking,
  signal,
  firstByteTimeoutMs = DEFAULT_FIRST_BYTE_TIMEOUT_MS,
  chunkIdleTimeoutMs = DEFAULT_CHUNK_IDLE_TIMEOUT_MS,
  onThinkingDelta,
  onContentDelta
}) {
  const headers = { 'Content-Type': 'application/json' };
  if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`;

  const configuredMax = Math.max(256, Number(target.settings.maxTokens ?? 4096));
  const promptEst = estimateApiMessagesTokens(apiMessages, tools);
  const ctxCap = Math.max(256, (Number(target.ctxSize) || 8192) - promptEst - 224);
  const effectiveMaxTokens = Math.min(configuredMax, ctxCap);

  const body = {
    model: target.model,
    messages: apiMessages,
    temperature: Number(target.settings.temperature ?? 0.6),
    max_tokens: effectiveMaxTokens,
    stream: true,
    stream_options: { include_usage: true }
  };

  if (tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  if (target.provider === 'llama-server') {
    body.chat_template_kwargs = { enable_thinking: Boolean(enableThinking) };
    // Coding-safe anti-repetition sampling defaults to prevent Qwen3/4B verbatim loops
    body.top_p = 0.92;
    body.min_p = 0.05;
    body.repeat_penalty = 1.08;
    body.repeat_last_n = 256;
    body.presence_penalty = 0.45;
  }

  const localAbort = new AbortController();
  const onParentAbort = () => localAbort.abort();
  if (signal) {
    if (signal.aborted) localAbort.abort();
    else signal.addEventListener('abort', onParentAbort, { once: true });
  }

  const startMs = Date.now();
  let stream;
  try {
    stream = await postCompletionStream(`${target.baseUrl}/chat/completions`, {
      headers,
      bodyStr: JSON.stringify(body),
      signal: localAbort.signal,
      firstByteTimeoutMs,
      chunkIdleTimeoutMs
    });
  } catch (err) {
    signal?.removeEventListener('abort', onParentAbort);
    throw err;
  }

  const { res } = stream;
  const statusCode = res.statusCode || 0;
  if (statusCode < 200 || statusCode >= 300) {
    let errText = '';
    try {
      for await (const chunk of res) {
        errText += chunk.toString('utf8');
        if (errText.length >= 4096) break;
      }
    } catch {}
    stream.cleanup();
    signal?.removeEventListener('abort', onParentAbort);
    throw Object.assign(new Error(`Model API error (HTTP ${statusCode}): ${errText.slice(0, 280)}`), {
      statusCode,
      responseBody: errText
    });
  }

  const decoder = new TextDecoder();
  const tagParser = createThinkTagParser();

  let buffer = '';
  let fullContent = '';
  let fullThinking = '';
  let finishReason = null;
  let usage = null;
  let timings = null;
  let completionChunks = 0;
  let loopDetected = false;
  let loopSource = null;
  let lastContentLoopCheck = 0;
  let lastThinkLoopCheck = 0;
  const toolCallsMap = new Map();

  const processSseLine = (rawLine) => {
    if (!rawLine || !rawLine.startsWith('data:')) return;
    const payload = rawLine.slice(5).trim();
    if (payload === '[DONE]') return;

    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }

    if (parsed.error) {
      const errMsg = parsed.error.message || JSON.stringify(parsed.error);
      throw new Error(`Model API stream error: ${String(errMsg).slice(0, 260)}`);
    }
    if (parsed.usage) usage = parsed.usage;
    if (parsed.timings) timings = parsed.timings;

    const choice = parsed.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;

    const delta = choice.delta || {};

    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
      completionChunks++;
      fullThinking += delta.reasoning_content;
      onThinkingDelta(delta.reasoning_content);
    }

    if (typeof delta.content === 'string' && delta.content.length > 0) {
      completionChunks++;
      const split = tagParser.push(delta.content);
      if (split.thinking) {
        fullThinking += split.thinking;
        onThinkingDelta(split.thinking);
      }
      if (split.content) {
        fullContent += split.content;
        onContentDelta(split.content);
      }
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        if (!toolCallsMap.has(idx)) {
          toolCallsMap.set(idx, {
            id: tc.id || `call_${idx}_${Date.now()}`,
            type: 'function',
            function: { name: '', arguments: '' }
          });
        }
        const entry = toolCallsMap.get(idx);
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.function.name += tc.function.name;
        if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
      }
    }

    if (fullContent.length - lastContentLoopCheck >= 48 && detectRepetitionLoop(fullContent)) {
      lastContentLoopCheck = fullContent.length;
      loopDetected = true;
      loopSource = 'content';
      finishReason = 'repetition_loop';
      localAbort.abort();
      return;
    }
    if (fullContent.length - lastContentLoopCheck >= 48) {
      lastContentLoopCheck = fullContent.length;
    }

    if (fullThinking.length - lastThinkLoopCheck >= 64 && detectRepetitionLoop(fullThinking)) {
      lastThinkLoopCheck = fullThinking.length;
      loopDetected = true;
      loopSource = 'thinking';
      finishReason = 'repetition_loop';
      localAbort.abort();
      return;
    }
    if (fullThinking.length - lastThinkLoopCheck >= 64) {
      lastThinkLoopCheck = fullThinking.length;
    }
  };

  try {
    for await (const chunk of res) {
      stream.resetIdleTimer();
      buffer += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const rawLine = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        processSseLine(rawLine);
        if (loopDetected) break;
      }
      if (loopDetected) break;
    }
    if (!loopDetected) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const rawLine of buffer.split(/\r?\n/)) {
          processSseLine(rawLine.trim());
          if (loopDetected) break;
        }
      }
    }
  } catch (err) {
    if (!loopDetected) {
      throw stream.getAbortReason() || err;
    }
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
    stream.cleanup();
  }

  const tail = tagParser.flush();
  if (tail.thinking) {
    fullThinking += tail.thinking;
    onThinkingDelta(tail.thinking);
  }
  if (tail.content) {
    fullContent += tail.content;
    onContentDelta(tail.content);
  }

  const elapsedSec = Math.max(0.05, (Date.now() - startMs) / 1000);
  let tokensPerSec = null;
  if (timings?.predicted_per_second) {
    tokensPerSec = Math.round(Number(timings.predicted_per_second) * 10) / 10;
  } else if (usage?.completion_tokens) {
    tokensPerSec = Math.round((usage.completion_tokens / elapsedSec) * 10) / 10;
  } else if (completionChunks > 2) {
    tokensPerSec = Math.round((completionChunks / elapsedSec) * 10) / 10;
  }

  const toolCalls = Array.from(toolCallsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, val]) => val)
    .filter((tc) => tc.function.name);

  return {
    content: loopDetected ? collapseRepeatedText(fullContent) : fullContent,
    thinking: loopDetected ? collapseRepeatedText(fullThinking) : fullThinking,
    toolCalls,
    finishReason,
    loopDetected,
    loopSource,
    effectiveMaxTokens,
    usage,
    tokensPerSec,
    elapsedMs: Date.now() - startMs
  };
}

export function createAgentService({ db, runtime, proposals, commands = createCommandGate() }) {
  const activeStreams = new Map();

  function abortChat(chatId) {
    commands.cancelForChat(chatId);
    const controller = activeStreams.get(chatId);
    if (!controller) return false;
    controller.abort();
    activeStreams.delete(chatId);
    return true;
  }

  async function executeToolCall({
    chatId,
    workspacePath,
    name,
    rawArgs,
    autoApply = false,
    agentMode = 'act',
    ctxSize = 8192,
    webSearchConfig = {},
    signal,
    sendEvent
  }) {
    if (agentMode === 'plan' && MUTATING_TOOLS.has(name)) {
      throw new Error('Mode Plan aktif (hanya baca). Alihkan ke mode Act untuk mengubah file atau menjalankan perintah.');
    }
    let args = {};
    try {
      args = rawArgs ? JSON.parse(rawArgs) : {};
    } catch {
      throw new Error(`Argumen JSON tidak valid untuk tool ${name}.`);
    }

    if (name === 'get_system_info') {
      const info = await getSystemInfo({
        scope: args.scope || 'summary',
        getGpuStats: typeof runtime.getGpuStats === 'function' ? runtime.getGpuStats : null
      });
      const procNote = Array.isArray(info.topProcesses) ? `, ${info.topProcesses.length} proses` : '';
      return {
        label: `Info sistem (${info.scope})`,
        detail: `RAM ${info.memory.ramUsedMiB}/${info.memory.ramTotalMiB} MiB${procNote}`,
        output: JSON.stringify(info)
      };
    }

    if (name === 'list_files') {
      const res = listWorkspaceTree(workspacePath, args.subdir || '.', 120);
      const items = res.items.map((i) => `${i.type === 'dir' ? '[DIR] ' : ''}${i.path}`);
      return {
        label: `Daftar file: ${args.subdir || '.'}`,
        detail: `${res.items.length} item${res.truncated ? ' (terpotong)' : ''}`,
        output: JSON.stringify(
          res.truncated
            ? { truncated: true, hint: 'Gunakan parameter subdir untuk melihat isi subfolder.', items }
            : items
        )
      };
    }

    if (name === 'search_files') {
      const res = searchWorkspaceFiles(workspacePath, args.query, {
        filePattern: args.file_pattern || '',
        maxResults: 30
      });
      return {
        label: `Mencari di file: ${res.query}`,
        detail: `${res.matchedFileCount} file`,
        output: JSON.stringify({
          matchedFileCount: res.matchedFileCount,
          matches: res.matches
        })
      };
    }

    if (name === 'read_file') {
      const readCharCap = ctxSize <= 4096 ? 4500 : ctxSize <= 8192 ? 8500 : 14000;
      const res = readWorkspaceFile(workspacePath, args.path, {
        startLine: args.start_line,
        endLine: args.end_line,
        maxChars: readCharCap,
        withLineNumbers: true
      });
      const pendingForFile = proposals
        .list(chatId)
        .filter((p) => p.status === 'pending' && p.path === res.path);
      return {
        label: `Membaca file: ${res.path}`,
        detail: `baris ${res.startLine}-${res.endLine} / ${res.totalLines}`,
        filePath: res.path,
        output: JSON.stringify({
          path: res.path,
          lines: `${res.startLine}-${res.endLine} / ${res.totalLines}`,
          truncated: res.truncated,
          ...(res.truncated ? { hint: 'Output dipotong; panggil read_file lagi dengan start_line dan end_line.' } : {}),
          ...(pendingForFile.length > 0
            ? {
                pendingProposalsNote: `Ada ${pendingForFile.length} usulan perubahan yang masih menunggu persetujuan pengguna di file ini (belum tertulis ke disk). JANGAN ulangi edit yang sama atau baca ulang baris yang sama.`
              }
            : {}),
          content: res.content
        })
      };
    }

    if (name === 'edit_file') {
      const proposal = proposals.createEdit({
        chatId,
        workspaceDir: workspacePath,
        relativePath: args.path,
        target: args.target,
        replacement: args.replacement ?? '',
        replaceAll: Boolean(args.replace_all),
        summary: args.summary || ''
      });
      if (autoApply) {
        proposals.approve(proposal.id, { autoApplied: true });
      }
      return {
        label: `${autoApply ? 'Edit file' : 'Usulan edit file'}: ${proposal.path}`,
        detail: `+${proposal.diff.added} / -${proposal.diff.removed} baris (${autoApply ? 'diterapkan otomatis' : 'menunggu persetujuan'})`,
        filePath: proposal.path,
        proposal: stripProposalSecrets(proposal),
        output: JSON.stringify({
          status: autoApply ? 'applied' : 'pending_approval',
          proposalId: proposal.id,
          path: proposal.path,
          added: proposal.diff.added,
          removed: proposal.diff.removed,
          message: autoApply
            ? 'Edit parsial berhasil diterapkan langsung ke disk.'
            : 'Usulan edit parsial sudah ditampilkan ke pengguna sebagai diff untuk ditinjau dan disetujui.'
        })
      };
    }

    if (name === 'propose_write_file') {
      const proposal = proposals.create({
        chatId,
        workspaceDir: workspacePath,
        relativePath: args.path,
        newContent: args.content ?? '',
        summary: args.summary || ''
      });
      if (autoApply) {
        proposals.approve(proposal.id, { autoApplied: true });
      }
      return {
        label: `${autoApply ? 'Tulis file' : 'Usulan ubah file'}: ${proposal.path}`,
        detail: `+${proposal.diff.added} / -${proposal.diff.removed} baris (${autoApply ? 'diterapkan otomatis' : 'menunggu persetujuan'})`,
        filePath: proposal.path,
        proposal: stripProposalSecrets(proposal),
        output: JSON.stringify({
          status: autoApply ? 'applied' : 'pending_approval',
          proposalId: proposal.id,
          path: proposal.path,
          message: autoApply
            ? 'Perubahan file berhasil ditulis langsung ke disk.'
            : 'Perubahan sudah ditampilkan ke pengguna untuk ditinjau dan disetujui sebelum ditulis ke disk.'
        })
      };
    }

    if (name === 'move_file') {
      const proposal = proposals.createMove({
        chatId,
        workspaceDir: workspacePath,
        fromPath: args.from,
        toPath: args.to,
        summary: args.summary || ''
      });
      if (autoApply) {
        proposals.approve(proposal.id, { autoApplied: true });
      }
      return {
        label: `${autoApply ? 'Pindah file' : 'Usulan pindah file'}: ${proposal.path} -> ${proposal.toPath}`,
        detail: autoApply ? 'diterapkan otomatis' : 'menunggu persetujuan',
        filePath: autoApply ? proposal.toPath : proposal.path,
        proposal: stripProposalSecrets(proposal),
        output: JSON.stringify({
          status: autoApply ? 'applied' : 'pending_approval',
          proposalId: proposal.id,
          from: proposal.path,
          to: proposal.toPath,
          message: autoApply
            ? 'File berhasil dipindahkan di folder kerja.'
            : 'Usulan pemindahan file sudah ditampilkan ke pengguna untuk disetujui.'
        })
      };
    }

    if (name === 'delete_file') {
      // Destructive action always requires explicit user approval, even when autoApply is enabled
      const proposal = proposals.createDelete({
        chatId,
        workspaceDir: workspacePath,
        relativePath: args.path,
        summary: args.summary || ''
      });
      return {
        label: `Usulan hapus file: ${proposal.path}`,
        detail: 'menunggu persetujuan manual',
        proposal: stripProposalSecrets(proposal),
        output: JSON.stringify({
          status: 'pending_approval',
          proposalId: proposal.id,
          path: proposal.path,
          message: 'Penghapusan file selalu memerlukan persetujuan manual pengguna sebelum dieksekusi.'
        })
      };
    }

    if (name === 'run_command') {
      const { record, waitForDecision } = commands.request({
        chatId,
        workspaceDir: workspacePath,
        subdir: args.subdir || '.',
        command: args.command,
        reason: args.reason || '',
        timeoutSec: args.timeout_sec
      });
      sendEvent('command_request', record);
      const decision = await waitForDecision(signal);
      if (decision.cancelled) {
        const cancelled = { ...record, status: 'cancelled' };
        sendEvent('command_update', cancelled);
        return {
          label: `Perintah dibatalkan: ${record.command}`,
          detail: 'dibatalkan',
          commandMeta: cancelled,
          output: JSON.stringify({ status: 'cancelled', message: 'Eksekusi perintah dibatalkan.' })
        };
      }
      if (!decision.approved) {
        const rejected = { ...record, status: 'rejected' };
        sendEvent('command_update', rejected);
        return {
          label: `Perintah ditolak: ${record.command}`,
          detail: 'ditolak pengguna',
          commandMeta: rejected,
          output: JSON.stringify({
            status: 'rejected',
            command: record.command,
            message: 'Pengguna menolak menjalankan perintah ini.'
          })
        };
      }

      sendEvent('command_update', { ...record, status: 'running' });
      const finished = await commands.executeApproved(record.id, { signal });
      sendEvent('command_update', finished);
      return {
        label: `Perintah: ${finished.command}`,
        detail: finished.timedOut ? 'waktu habis (timeout)' : `exit ${finished.exitCode}`,
        commandMeta: finished,
        output: JSON.stringify({
          status: finished.status,
          command: finished.command,
          cwd: finished.relCwd,
          exitCode: finished.exitCode,
          timedOut: finished.timedOut,
          truncated: finished.truncated,
          output: finished.output
        })
      };
    }

    if (name === 'web_search') {
      const res = await runWebSearch(args.query, 5, { ...webSearchConfig, signal });
      return {
        label: `Mencari di web: ${res.query}`,
        detail: `${res.results.length} hasil (${res.provider || 'web'})`,
        output: JSON.stringify({
          provider: res.provider,
          results: res.results,
          ...(res.notice ? { notice: res.notice } : {})
        })
      };
    }

    throw new Error(`Tool tidak dikenal: ${name}`);
  }

  async function runChatTurn({
    chatId,
    userText,
    attachments = [],
    enableThinking = true,
    enableWeb = false,
    conciseMode = false,
    autoApply = false,
    agentMode = 'act',
    regenerate = false,
    maxRounds = 24,
    autoCompactThreshold = 80,
    firstByteTimeoutMs = DEFAULT_FIRST_BYTE_TIMEOUT_MS,
    chunkIdleTimeoutMs = DEFAULT_CHUNK_IDLE_TIMEOUT_MS,
    retryDelayMs = 800,
    sendEvent
  }) {
    const mode = agentMode === 'plan' ? 'plan' : 'act';
    const effectiveAutoApply = mode === 'act' && Boolean(autoApply);
    const chat = db.getChat(chatId);
    if (!chat) throw new Error('Chat tidak ditemukan.');

    const target = runtime.getActiveInferenceTarget();
    const hasImages = attachments.some((a) => a.type === 'image');
    if (hasImages && !target.hasVision) {
      throw new Error(
        'Lampiran gambar membutuhkan file proyektor vision (mmproj). Unduh dan aktifkan mmproj-Q8_0 di menu Runtime & GPU terlebih dahulu.'
      );
    }

    // Abort any existing stream for this chat
    abortChat(chatId);
    const controller = new AbortController();
    activeStreams.set(chatId, controller);

    const collectedToolEvents = [];
    let totalThinking = '';
    let totalContent = '';
    let lastMetrics = {};

    try {
      if (regenerate) {
        db.deleteLastAssistantMessage(chatId);
      } else {
        const cleanedText = String(userText || '').trim();
        if (!cleanedText && attachments.length === 0) {
          throw new Error('Pesan tidak boleh kosong.');
        }
        const existingMsgs = db.getMessages(chatId);
        // Auto-compact older turns before context nears overflow (>= 80% CTX) to prevent 4B model degradation
        const preUsage = estimateContextUsage(existingMsgs, target.ctxSize);
        const alreadyFreshSummary = Boolean(existingMsgs[0]?.metrics?.compactedCount) && existingMsgs.length <= 4;
        if (
          autoCompactThreshold > 0 &&
          existingMsgs.length >= 4 &&
          !alreadyFreshSummary &&
          preUsage.percent >= autoCompactThreshold
        ) {
          try {
            sendEvent('compacting', { beforePercent: preUsage.percent });
            const compacted = await compactChat(chatId, { signal: controller.signal });
            sendEvent('chat_compacted', {
              beforePercent: preUsage.percent,
              contextUsage: compacted.contextUsage,
              messages: compacted.messages
            });
          } catch (compactErr) {
            if (compactErr?.name === 'AbortError') throw compactErr;
            // Non-fatal: fall back cleanly to trimApiMessagesForContext
          }
        }

        const userMsg = db.addMessage({
          chatId,
          role: 'user',
          content: cleanedText,
          attachments
        });
        sendEvent('user_message', userMsg);

        if (existingMsgs.length === 0 && chat.title === 'Chat baru') {
          const newTitle = deriveChatTitle(cleanedText || attachments[0]?.name || 'Chat baru');
          const updated = db.updateChat(chatId, { title: newTitle });
          sendEvent('chat_updated', updated);
        }
      }

      const history = db.getMessages(chatId);
      const memories = db.listMemories();
      const workspacePath = chat.workspacePath || '';
      const tools = getOpenAiToolDefinitions({
        hasWorkspace: Boolean(workspacePath),
        enableWeb: Boolean(enableWeb),
        agentMode: mode
      });

      const apiMessages = [
        {
          role: 'system',
          content: buildSystemPrompt({
            settings: target.settings,
            workspacePath,
            memories,
            conciseMode,
            enableWeb,
            autoApply: effectiveAutoApply,
            agentMode: mode
          })
        },
        ...history.map((m) => formatMessageForApi(m, target.hasVision))
      ];

      const MAX_ROUNDS = Math.max(2, Number(maxRounds) || 24);
      const READ_TOOLS = new Set(['read_file', 'list_files', 'search_files']);
      const seenReadCalls = new Set();
      const seenPendingEdits = new Set();
      const priorRoundNarratives = [];
      let consecutiveLoopHits = 0;
      let consecutiveToolErrors = 0;
      let forceWrapUp = false;
      let lengthContinueCount = 0;
      let xmlRecoveryCount = 0;
      let phantomActionRetries = 0;
      let isContinuationRound = false;

      for (let round = 0; round < MAX_ROUNDS; round++) {
        // Disable tools on the final round or after repeated identical calls so the model wraps up cleanly
        const isFinalRound = round === MAX_ROUNDS - 1 || forceWrapUp;
        const roundTools = isFinalRound ? [] : tools;
        const wrapUpInstruction = forceWrapUp
          ? 'Terdeteksi pengulangan panggilan tool yang sama berturut-turut. JANGAN memanggil tool atau menulis tag <tool_call> lagi. Rangkum perubahan yang sudah dibuat dan tanyakan apakah pengguna ingin menyetujui atau melanjutkan ke langkah berikutnya.'
          : 'Batas maksimum langkah tool dalam satu giliran telah tercapai. JANGAN memanggil tool atau menulis tag <tool_call> lagi. Rangkum progres yang sudah selesai, sebutkan langkah tersisa secara singkat, dan beri tahu pengguna bahwa mereka dapat mengetik "lanjutkan" untuk meneruskan.';
        const roundInputMessages =
          isFinalRound && round > 0 && tools.length > 0
            ? [...apiMessages, { role: 'system', content: wrapUpInstruction }]
            : apiMessages;
        const guarded = trimApiMessagesForContext(roundInputMessages, {
          ctxSize: target.ctxSize,
          maxTokens: target.settings.maxTokens,
          tools: roundTools
        });

        let finalRoundBuf = '';
        let roundEmittedContent = false;
        const continuingMidSentence = isContinuationRound;
        isContinuationRound = false;
        const roundContentStart = totalContent.length;

        const runAttempt = async (attemptMsgs, attemptThinking, onFirstEmit) => {
          const markEmit = () => onFirstEmit();
          return streamCompletionOnce({
            target,
            apiMessages: attemptMsgs,
            tools: roundTools,
            enableThinking: attemptThinking,
            signal: controller.signal,
            firstByteTimeoutMs,
            chunkIdleTimeoutMs,
            onThinkingDelta(delta) {
              if (delta) markEmit();
              totalThinking += delta;
              sendEvent('thinking', { delta });
            },
            onContentDelta(delta) {
              if (delta) markEmit();
              if (isFinalRound && round > 0 && tools.length > 0) {
                finalRoundBuf += delta;
                return;
              }
              if (
                !continuingMidSentence &&
                !roundEmittedContent &&
                delta &&
                totalContent.length > 0 &&
                !totalContent.endsWith('\n\n')
              ) {
                const sep = totalContent.endsWith('\n') ? '\n' : '\n\n';
                totalContent += sep;
                sendEvent('content', { delta: sep });
              }
              if (delta) roundEmittedContent = true;
              totalContent += delta;
              sendEvent('content', { delta });
            }
          });
        };

        let result;
        let retriedTransient = false;
        let retriedCtxOverflow = false;
        let retriedThinkLoop = false;
        let activeMsgs = guarded.messages;
        // Smart Thinking: in Act mode with tools, think only on Round 0 so follow-up execution rounds run fast without re-deliberating the plan
        const skipFollowUpThinking = mode === 'act' && round > 0 && tools.length > 0;
        let activeThinking = Boolean(enableThinking) && !skipFollowUpThinking;

        while (true) {
          let attemptEmitted = false;
          try {
            result = await runAttempt(activeMsgs, activeThinking, () => {
              attemptEmitted = true;
            });

            // If a repetition loop happened solely inside <think> with no answer/tool yet, retry once without thinking
            if (
              result.loopDetected &&
              result.loopSource === 'thinking' &&
              !result.content.trim() &&
              !result.toolCalls.length &&
              activeThinking &&
              !retriedThinkLoop &&
              !controller.signal.aborted
            ) {
              retriedThinkLoop = true;
              activeThinking = false;
              totalThinking = collapseRepeatedText(totalThinking);
              continue;
            }
            break;
          } catch (roundErr) {
            if (controller.signal.aborted || roundErr?.name === 'AbortError') {
              throw roundErr;
            }
            if (!attemptEmitted && !retriedCtxOverflow && isContextOverflowError(roundErr)) {
              retriedCtxOverflow = true;
              const tighter = trimApiMessagesForContext(roundInputMessages, {
                ctxSize: target.ctxSize,
                maxTokens: target.settings.maxTokens,
                tools: roundTools,
                safetyFactor: 0.6
              });
              activeMsgs = tighter.messages;
              continue;
            }
            const rtDead =
              target.provider === 'llama-server' &&
              typeof runtime.getStatus === 'function' &&
              ['error', 'stopped'].includes(runtime.getStatus()?.state);
            if (!attemptEmitted && !retriedTransient && !rtDead && isTransientStreamError(roundErr)) {
              retriedTransient = true;
              if (retryDelayMs > 0) {
                await new Promise((r) => setTimeout(r, retryDelayMs));
              }
              if (controller.signal.aborted) throw createAbortError();
              continue;
            }
            throw roundErr;
          }
        }

        if (isFinalRound && round > 0 && tools.length > 0) {
          let cleanedFinal = finalRoundBuf
            .replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/gi, '')
            .trim();
          const fallbackNote = forceWrapUp
            ? 'Sesi dijeda otomatis untuk mencegah pengulangan langkah yang sama. Tinjau perubahan di panel Changes, lalu ketik "lanjutkan" jika masih ada bagian yang perlu diselesaikan.'
            : 'Batas langkah tool dalam satu giliran tercapai. Ketik "lanjutkan" agar saya meneruskan langkah berikutnya.';
          if (!cleanedFinal) {
            cleanedFinal = fallbackNote;
          } else if (cleanedFinal !== finalRoundBuf.trim()) {
            cleanedFinal += `\n\n${fallbackNote}`;
          }
          const sep = totalContent && !totalContent.endsWith('\n\n') ? (totalContent.endsWith('\n') ? '\n' : '\n\n') : '';
          const emitted = `${sep}${cleanedFinal}`;
          totalContent += emitted;
          sendEvent('content', { delta: emitted });
        }

        lastMetrics = {
          tokensPerSec: result.tokensPerSec,
          promptTokens: result.usage?.prompt_tokens ?? null,
          completionTokens: result.usage?.completion_tokens ?? null,
          model: target.model,
          elapsedMs: result.elapsedMs,
          truncatedByLength: false
        };

        if (result.loopDetected) {
          totalContent = collapseRepeatedText(totalContent);
          totalThinking = collapseRepeatedText(totalThinking);
          const loopNotice =
            '\n\n[Pengulangan teks dari model otomatis dihentikan agar konteks tidak penuh. Klik Compact di kanan atas atau mulai sesi baru jika percakapan sudah panjang.]';
          totalContent += loopNotice;
          sendEvent('content', { delta: loopNotice });
          break;
        }

        // Recover XML <tool_call> tags emitted as plain text when llama-server --jinja misses slightly off-spec output
        if (
          !isFinalRound &&
          roundTools.length > 0 &&
          !result.toolCalls.length &&
          /<tool_call>/i.test(result.content)
        ) {
          const xmlFallback = extractFallbackXmlToolCalls(
            result.content,
            roundTools.map((t) => t.function.name)
          );
          if (xmlFallback.toolCalls.length > 0) {
            result.toolCalls = xmlFallback.toolCalls;
            result.content = xmlFallback.cleanedContent;
            const prefix = totalContent.slice(0, roundContentStart);
            const sep = prefix && xmlFallback.cleanedContent && !prefix.endsWith('\n\n') ? '\n\n' : '';
            totalContent = `${prefix}${sep}${xmlFallback.cleanedContent}`;
          } else if (xmlFallback.hasMalformedTag && xmlRecoveryCount < 1 && round < MAX_ROUNDS - 1) {
            xmlRecoveryCount++;
            const stripped = result.content.replace(/<tool_call>[\s\S]*$/gi, '').trim();
            const prefix = totalContent.slice(0, roundContentStart);
            totalContent = stripped ? `${prefix}${prefix ? '\n\n' : ''}${stripped}` : prefix;
            apiMessages.push(
              { role: 'assistant', content: stripped || '[Tag tool_call tidak lengkap]' },
              {
                role: 'user',
                content:
                  '[Instruksi Sistem] Panggilan tool sebelumnya tidak lengkap atau tidak terbaca parser. Panggil tool yang dibutuhkan dengan format argumen yang ringkas dan valid tanpa menulis tag <tool_call> terpotong.'
              }
            );
            continue;
          }
        }

        if (!result.toolCalls.length) {
          // Intercept hallucinated "klik Setujui / sudah aku edit" prose when zero tools were actually invoked in Act mode
          if (
            mode === 'act' &&
            !isFinalRound &&
            roundTools.length > 0 &&
            collectedToolEvents.length === 0 &&
            detectPhantomActionClaim(result.content)
          ) {
            if (phantomActionRetries < 1 && round < MAX_ROUNDS - 1) {
              phantomActionRetries++;
              totalContent = totalContent.slice(0, roundContentStart);
              sendEvent('content_reset', { content: totalContent });
              apiMessages.push(
                { role: 'assistant', content: result.content },
                {
                  role: 'user',
                  content:
                    '[Instruksi Sistem] Kamu belum memanggil satu pun tool (edit_file, propose_write_file, atau run_command) di giliran ini, sehingga TIDAK ADA kartu Changes atau Terminal yang muncul untuk diklik Setujui/Jalankan! Jangan berpura-pura sudah mengedit atau meminta klik Setujui. Panggil tool yang dibutuhkan SEKARANG secara nyata, atau panggil list_files / read_file terlebih dahulu jika belum memastikan nama filenya.'
                }
              );
              continue;
            }
            const phantomNote =
              '\n\n[Catatan sistem: Model belum memanggil tool apa pun pada giliran ini sehingga belum ada kartu baru di panel Changes/Terminal. Coba nyalakan toggle Mikir atau sebut nama file/perintah secara eksplisit.]';
            totalContent += phantomNote;
            sendEvent('content', { delta: phantomNote });
            break;
          }

          if (result.finishReason === 'length') {
            if (
              !isFinalRound &&
              round < MAX_ROUNDS - 1 &&
              lengthContinueCount < 1 &&
              result.effectiveMaxTokens >= 512 &&
              result.content.trim().length > 0
            ) {
              lengthContinueCount++;
              isContinuationRound = true;
              apiMessages.push(
                { role: 'assistant', content: result.content },
                {
                  role: 'user',
                  content:
                    'Lanjutkan persis dari karakter terakhir jawabanmu yang terpotong tanpa mengulang bagian yang sudah ditulis.'
                }
              );
              continue;
            }
            lastMetrics.truncatedByLength = true;
          }
          break;
        }

        if (isFinalRound) {
          break;
        }

        const sanitizedToolCalls = result.toolCalls.map((tc) => {
          const argCheck = sanitizeToolCallArgs(tc.function.arguments);
          return {
            tc,
            argCheck,
            safeTc: {
              ...tc,
              function: { ...tc.function, arguments: argCheck.safeJson }
            }
          };
        });

        // Deduplicate near-identical pre-tool chatter across rounds so 4B models do not stack repeated intros
        const roundText = String(result.content || '').trim();
        if (roundText) {
          if (isNearDuplicateNarrative(roundText, priorRoundNarratives)) {
            totalContent = totalContent.slice(0, roundContentStart);
          } else {
            priorRoundNarratives.push(roundText);
          }
        }

        // Omit verbose pre-tool prose from Act tool-call history to break few-shot chatter mimicry on 4B models
        apiMessages.push({
          role: 'assistant',
          content: mode === 'act' ? null : result.content || null,
          tool_calls: sanitizedToolCalls.map((item) => item.safeTc)
        });

        for (const { tc, argCheck } of sanitizedToolCalls) {
          const eventId = tc.id || `tool_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
          const previewArg = argCheck.valid
            ? argCheck.args.command ||
              argCheck.args.query ||
              argCheck.args.path ||
              argCheck.args.from ||
              argCheck.args.subdir ||
              argCheck.args.scope ||
              ''
            : argCheck.hintPath;

          const toolEvent = {
            id: eventId,
            name: tc.function.name,
            label: `${tc.function.name}${previewArg ? `: ${previewArg}` : ''}`,
            detail: 'Menjalankan...',
            status: 'running'
          };
          collectedToolEvents.push(toolEvent);
          sendEvent('tool_start', toolEvent);

          if (!argCheck.valid) {
            consecutiveToolErrors++;
            const wasTruncated = result.finishReason === 'length';
            const recoveryMsg = wasTruncated
              ? `Argumen JSON untuk ${tc.function.name} terpotong karena mencapai batas output (${result.effectiveMaxTokens} token). JANGAN menulis ulang seluruh file dalam satu panggilan tool. Pecah perubahan menjadi beberapa panggilan edit_file kecil (maks ~60 baris per panggilan), atau buat kerangka file dulu lalu lengkapi bertahap dengan edit_file.`
              : `Argumen JSON tidak valid atau terpotong untuk tool ${tc.function.name} (${String(tc.function.arguments || '').length} karakter). Kirim ulang dengan JSON valid dan pecah perubahan besar menjadi beberapa edit_file kecil.`;
            toolEvent.status = 'error';
            toolEvent.detail = wasTruncated
              ? 'Argumen terpotong batas token; meminta model memecah perubahan...'
              : 'Argumen JSON tidak lengkap; meminta model mengulang lebih ringkas...';
            sendEvent('tool_done', toolEvent);
            apiMessages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: JSON.stringify({
                error: recoveryMsg,
                truncated: wasTruncated,
                path: argCheck.hintPath || undefined
              })
            });
            if (consecutiveToolErrors >= 3) forceWrapUp = true;
            continue;
          }

          // Guard against 4B model loops repeating identical read calls or duplicate pending edits
          const canonicalKey = `${tc.function.name}:${JSON.stringify(argCheck.args)}`;
          if (READ_TOOLS.has(tc.function.name) && seenReadCalls.has(canonicalKey)) {
            consecutiveLoopHits++;
            toolEvent.status = 'done';
            toolEvent.detail = 'Sudah dibaca sebelumnya (lewati pengulangan)';
            sendEvent('tool_done', toolEvent);
            apiMessages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: JSON.stringify({
                notice:
                  'Hasil pembacaan persis ini sudah ada di riwayat ronde sebelumnya dan file belum berubah. JANGAN panggil tool yang sama lagi; langsung lanjutkan edit atau selesaikan jawaban.'
              })
            });
            if (consecutiveLoopHits >= 2) forceWrapUp = true;
            continue;
          }

          if (!effectiveAutoApply && (tc.function.name === 'edit_file' || tc.function.name === 'propose_write_file') && seenPendingEdits.has(canonicalKey)) {
            consecutiveLoopHits++;
            toolEvent.status = 'done';
            toolEvent.detail = 'Usulan edit identik sudah menunggu persetujuan';
            sendEvent('tool_done', toolEvent);
            apiMessages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: JSON.stringify({
                status: 'already_pending',
                message:
                  'Usulan edit persis sama sudah ada dan menunggu persetujuan pengguna. JANGAN ulangi edit ini; lanjutkan ke bagian lain atau rangkum perubahan.'
              })
            });
            if (consecutiveLoopHits >= 2) forceWrapUp = true;
            continue;
          }

          try {
            const execRes = await executeToolCall({
              chatId,
              workspacePath,
              name: tc.function.name,
              rawArgs: tc.function.arguments,
              autoApply: effectiveAutoApply,
              agentMode: mode,
              ctxSize: target.ctxSize,
              webSearchConfig: {
                provider: target.settings.webSearchProvider || 'auto',
                apiKey: target.settings.webSearchApiKey || '',
                cx: target.settings.webSearchCx || '',
                baseUrl: target.settings.webSearchBaseUrl || ''
              },
              signal: controller.signal,
              sendEvent
            });
            consecutiveLoopHits = 0;
            consecutiveToolErrors = 0;
            if (READ_TOOLS.has(tc.function.name)) {
              seenReadCalls.add(canonicalKey);
            } else if (MUTATING_TOOLS.has(tc.function.name)) {
              if (tc.function.name === 'run_command') {
                seenReadCalls.clear();
              } else if (effectiveAutoApply) {
                const touchedPath = String(execRes.filePath || argCheck.args?.path || '');
                if (touchedPath) {
                  for (const key of Array.from(seenReadCalls)) {
                    if (key.includes(JSON.stringify(touchedPath))) seenReadCalls.delete(key);
                  }
                }
              } else if (tc.function.name === 'edit_file' || tc.function.name === 'propose_write_file') {
                seenPendingEdits.add(canonicalKey);
              }
            }
            toolEvent.label = execRes.label;
            toolEvent.detail = execRes.detail;
            toolEvent.status = execRes.commandMeta?.status === 'error' ? 'error' : 'done';
            if (execRes.filePath) {
              toolEvent.filePath = execRes.filePath;
            }
            if (execRes.proposal) {
              toolEvent.proposalId = execRes.proposal.id;
              sendEvent('proposal', execRes.proposal);
            }
            if (execRes.commandMeta) {
              toolEvent.commandMeta = execRes.commandMeta;
            }
            sendEvent('tool_done', toolEvent);

            apiMessages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: execRes.output
            });
          } catch (err) {
            consecutiveToolErrors++;
            toolEvent.status = 'error';
            toolEvent.detail = err.message;
            sendEvent('tool_done', toolEvent);
            apiMessages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: JSON.stringify({ error: err.message })
            });
            if (consecutiveToolErrors >= 3) forceWrapUp = true;
          }
        }
      }

      const assistantMsg = db.addMessage({
        chatId,
        role: 'assistant',
        content: totalContent.trim(),
        thinking: totalThinking.trim(),
        toolEvents: collectedToolEvents,
        metrics: { ...lastMetrics, agentMode: mode }
      });

      const updatedMsgs = db.getMessages(chatId);
      const contextUsage = estimateContextUsage(updatedMsgs, target.ctxSize);
      sendEvent('done', { message: assistantMsg, contextUsage });
    } catch (err) {
      const isAbort = err?.name === 'AbortError' || controller.signal.aborted;
      const displayErr = formatRuntimeCrashDiagnostic(err, target, runtime);
      const hasPartialProgress =
        totalContent.trim().length > 0 || totalThinking.trim().length > 0 || collectedToolEvents.length > 0;

      let partialMessage = null;
      let contextUsage = null;
      if (hasPartialProgress) {
        for (const te of collectedToolEvents) {
          if (te.status === 'running') {
            te.status = 'error';
            te.detail = isAbort ? 'Dihentikan pengguna' : 'Terhenti karena gangguan';
          }
        }
        try {
          partialMessage = db.addMessage({
            chatId,
            role: 'assistant',
            content: collapseRepeatedText(totalContent).trim(),
            thinking: collapseRepeatedText(totalThinking).trim(),
            toolEvents: collectedToolEvents,
            metrics: {
              ...lastMetrics,
              agentMode: mode,
              interrupted: true,
              interruptType: isAbort ? 'aborted' : 'error',
              interruptReason: isAbort ? 'Dihentikan oleh pengguna.' : displayErr
            }
          });
          contextUsage = estimateContextUsage(db.getMessages(chatId), target.ctxSize);
        } catch {}
      }

      if (isAbort) {
        sendEvent('aborted', {
          message: partialMessage
            ? 'Generasi dihentikan. Progres sebagian tetap disimpan.'
            : 'Generasi dihentikan oleh pengguna.',
          ...(partialMessage ? { partialMessage, contextUsage } : {})
        });
      } else {
        sendEvent('error', {
          message: displayErr,
          ...(partialMessage ? { partialMessage, contextUsage } : {})
        });
      }
    } finally {
      if (activeStreams.get(chatId) === controller) {
        activeStreams.delete(chatId);
      }
    }
  }

  async function compactChat(chatId, { signal = null } = {}) {
    const chat = db.getChat(chatId);
    if (!chat) throw new Error('Chat tidak ditemukan.');
    const messages = db.getMessages(chatId);
    if (messages.length < 4) {
      throw new Error('Percakapan masih pendek (minimal 4 pesan untuk diringkas).');
    }

    const target = runtime.getActiveInferenceTarget();
    const keepRecent = messages.slice(-2).map((m) => ({
      ...m,
      content: collapseRepeatedText(m.content || ''),
      thinking: collapseRepeatedText(m.thinking || '')
    }));
    const toSummarize = messages.slice(0, -2);
    const maxTranscriptChars = Math.max(3000, Math.floor((Number(target.ctxSize) || 8192) * 3.8 * 0.55));
    let transcript = toSummarize
      .map((m) => `${m.role === 'user' ? 'Pengguna' : 'Asisten'}: ${collapseRepeatedText(m.content || '').slice(0, 1200)}`)
      .join('\n\n');
    if (transcript.length > maxTranscriptChars) {
      transcript = `...[bagian awal dipangkas agar muat konteks]...\n\n${transcript.slice(-maxTranscriptChars)}`;
    }

    const headers = { 'Content-Type': 'application/json' };
    if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`;
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(45000)])
      : AbortSignal.timeout(45000);

    const res = await fetch(`${target.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: target.model,
        temperature: 0.2,
        max_tokens: 600,
        messages: [
          {
            role: 'system',
            content:
              'Ringkas riwayat percakapan berikut menjadi poin fakta, keputusan, dan nama file penting yang perlu diingat untuk kelanjutan percakapan. Gunakan bahasa Indonesia yang padat.'
          },
          { role: 'user', content: transcript }
        ],
        ...(target.provider === 'llama-server'
          ? {
              chat_template_kwargs: { enable_thinking: false },
              repeat_penalty: 1.06,
              presence_penalty: 0.3
            }
          : {})
      }),
      signal: reqSignal
    });

    if (!res.ok) {
      throw new Error(`Gagal meringkas percakapan (HTTP ${res.status}).`);
    }
    const data = await res.json();
    const summaryText = collapseRepeatedText(data.choices?.[0]?.message?.content?.trim() || '');
    if (!summaryText) throw new Error('Model mengembalikan ringkasan kosong.');

    const compacted = db.replaceMessages(chatId, [
      {
        role: 'assistant',
        content: `**Ringkasan percakapan sebelumnya:**\n\n${summaryText}`,
        metrics: { compactedCount: toSummarize.length }
      },
      ...keepRecent
    ]);

    return {
      messages: compacted,
      contextUsage: estimateContextUsage(compacted, target.ctxSize)
    };
  }

  return {
    runChatTurn,
    abortChat,
    compactChat
  };
}
