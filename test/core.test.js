import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDb } from '../src/db.js';
import {
  resolveSafePath,
  searchWorkspaceFiles,
  readWorkspaceFile,
  applyTextEdit,
  buildLineDiff,
  createProposalStore,
  createCommandGate,
  getSystemInfo,
  runWebSearch,
  getOpenAiToolDefinitions
} from '../src/tools.js';
import {
  createThinkTagParser,
  estimateContextUsage,
  estimateToolsTokens,
  estimateApiMessagesTokens,
  detectRepetitionLoop,
  collapseRepeatedText,
  extractFallbackXmlToolCalls,
  detectPhantomActionClaim,
  formatRuntimeCrashDiagnostic,
  sanitizeToolCallArgs,
  trimApiMessagesForContext,
  deriveChatTitle,
  createAgentService
} from '../src/agent.js';
import { createRuntimeManager } from '../src/runtime.js';
import { createApp } from '../src/server.js';

test('resolveSafePath blocks path traversal outside workspace', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-ws-'));
  try {
    fs.writeFileSync(path.join(tmp, 'hello.txt'), 'halo', 'utf8');
    const safe = resolveSafePath(tmp, 'hello.txt');
    assert.equal(safe.relPath, 'hello.txt');

    assert.throws(() => resolveSafePath(tmp, '../outside.txt'), /di luar folder kerja/);
    assert.throws(() => resolveSafePath(tmp, '..\\..\\Windows\\win.ini'), /di luar folder kerja/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('searchWorkspaceFiles, readWorkspaceFile, and human-in-the-loop proposal approval work', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-tools-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'chat.js'), 'export function deriveTitle(s) {\n  return s.trim();\n}\n', 'utf8');

    const found = searchWorkspaceFiles(tmp, 'deriveTitle');
    assert.equal(found.matchedFileCount, 1);
    assert.equal(found.matches[0].file, 'src/chat.js');
    assert.equal(found.matches[0].line, 1);

    const read = readWorkspaceFile(tmp, 'src/chat.js');
    assert.match(read.content, /deriveTitle/);

    const proposals = createProposalStore();
    const prop = proposals.create({
      chatId: 'c1',
      workspaceDir: tmp,
      relativePath: 'src/chat.js',
      newContent: 'export function deriveTitle(s) {\n  return s.trim().slice(0, 40);\n}\n',
      summary: 'Batasi panjang judul'
    });
    assert.equal(prop.status, 'pending');
    assert.equal(prop.diff.added, 1);
    assert.equal(prop.diff.removed, 1);

    // File must NOT change before explicit approval
    assert.doesNotMatch(fs.readFileSync(path.join(tmp, 'src', 'chat.js'), 'utf8'), /slice\(0, 40\)/);

    const approved = proposals.approve(prop.id);
    assert.equal(approved.status, 'approved');
    assert.match(fs.readFileSync(path.join(tmp, 'src', 'chat.js'), 'utf8'), /slice\(0, 40\)/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('createThinkTagParser splits streamed <think> tags across arbitrary chunks', () => {
  const parser = createThinkTagParser();
  const chunks = ['<th', 'ink>Langkah 1', ' + Langkah 2</th', 'ink>Jawaban ', 'akhir.'];
  let thinking = '';
  let content = '';
  for (const ch of chunks) {
    const out = parser.push(ch);
    thinking += out.thinking;
    content += out.content;
  }
  const tail = parser.flush();
  thinking += tail.thinking;
  content += tail.content;

  assert.equal(thinking, 'Langkah 1 + Langkah 2');
  assert.equal(content, 'Jawaban akhir.');
});

test('SQLite db CRUD for chats, messages, memories, and settings', () => {
  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Uji Coba', workspacePath: 'C:\\Nori AI' });
    db.addMessage({ chatId: chat.id, role: 'user', content: 'Halo Nori' });
    db.addMessage({ chatId: chat.id, role: 'assistant', content: 'Halo juga', thinking: 'sapa balik' });

    const msgs = db.getMessages(chat.id);
    assert.equal(msgs.length, 2);
    assert.equal(msgs[1].thinking, 'sapa balik');

    const searchRes = db.listChats('Halo Nori');
    assert.equal(searchRes.length, 1);

    const mem = db.addMemory('Gunakan Bahasa Indonesia.');
    assert.equal(db.listMemories().length, 1);
    assert.equal(db.deleteMemory(mem.id), true);

    const saved = db.saveSettings({ ctxSize: 16384, theme: 'dark' });
    assert.equal(saved.ctxSize, 16384);
    assert.equal(saved.theme, 'dark');
  } finally {
    db.close();
  }
});

test('buildLineDiff and helper utilities behave cleanly', () => {
  const diff = buildLineDiff('a\nb\nc', 'a\nb2\nc\nd');
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 1);
  assert.equal(deriveChatTitle('   Halo   dunia   '), 'Halo dunia');
  const ctx = estimateContextUsage([{ content: 'a'.repeat(380), thinking: '' }], 1000);
  assert.ok(ctx.percent > 5 && ctx.percent < 20);
});

test('readWorkspaceFile supports numbered lines and custom maxChars without altering raw mode', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-read-'));
  try {
    fs.writeFileSync(path.join(tmp, 'sample.txt'), 'a\nb\nc\nd', 'utf8');
    const raw = readWorkspaceFile(tmp, 'sample.txt');
    assert.equal(raw.content, 'a\nb\nc\nd');

    const numbered = readWorkspaceFile(tmp, 'sample.txt', {
      startLine: 2,
      endLine: 3,
      withLineNumbers: true
    });
    assert.equal(numbered.content, '2: b\n3: c');
    assert.equal(numbered.truncated, false);

    fs.writeFileSync(path.join(tmp, 'big.txt'), 'x'.repeat(1200), 'utf8');
    const capped = readWorkspaceFile(tmp, 'big.txt', { maxChars: 500, withLineNumbers: true });
    assert.equal(capped.truncated, true);
    assert.equal(capped.content.length, 500);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('applyTextEdit preserves CRLF, keeps $ literals intact, and rejects ambiguous or missing targets', () => {
  const crlf = 'line1\r\nline2\r\nline3\r\n';
  const edited = applyTextEdit(crlf, {
    target: 'line2\nline3',
    replacement: 'line2 $&\nline3 $$',
    fileLabel: 'win.txt'
  });
  assert.equal(edited.replacements, 1);
  assert.equal(edited.newText, 'line1\r\nline2 $&\r\nline3 $$\r\n');

  assert.throws(
    () => applyTextEdit('foo\nfoo\n', { target: 'foo', replacement: 'bar', fileLabel: 'dup.txt' }),
    /ditemukan 2 kali/
  );
  const all = applyTextEdit('foo\nfoo\n', { target: 'foo', replacement: 'bar', replaceAll: true });
  assert.equal(all.replacements, 2);
  assert.equal(all.newText, 'bar\nbar\n');

  assert.throws(() => applyTextEdit('abc', { target: '', replacement: 'x' }), /tidak boleh kosong/);
  assert.throws(() => applyTextEdit('abc', { target: 'abc', replacement: 'abc' }), /tidak ada perubahan/);
  assert.throws(() => applyTextEdit('abc', { target: 'zzz', replacement: 'x' }), /tidak ditemukan/);
});

test('partial edit proposals compose without clobbering and reject stale conflicts on approve', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-edit-'));
  try {
    const file = path.join(tmp, 'app.js');
    fs.writeFileSync(file, 'export const a = 1;\nexport const b = 2;\n', 'utf8');

    const proposals = createProposalStore();
    const p1 = proposals.createEdit({
      chatId: 'c1',
      workspaceDir: tmp,
      relativePath: 'app.js',
      target: 'export const a = 1;',
      replacement: 'export const a = 10;'
    });
    const p2 = proposals.createEdit({
      chatId: 'c1',
      workspaceDir: tmp,
      relativePath: 'app.js',
      target: 'export const b = 2;',
      replacement: 'export const b = 20;'
    });
    const pConflict = proposals.createEdit({
      chatId: 'c1',
      workspaceDir: tmp,
      relativePath: 'app.js',
      target: 'export const a = 1;',
      replacement: 'export const a = 99;'
    });

    proposals.approve(p1.id);
    proposals.approve(p2.id);
    assert.equal(fs.readFileSync(file, 'utf8'), 'export const a = 10;\nexport const b = 20;\n');
    assert.throws(() => proposals.approve(pConflict.id), /tidak ditemukan/);

    const defs = getOpenAiToolDefinitions({ hasWorkspace: true, enableWeb: false });
    const names = defs.map((d) => d.function.name);
    assert.ok(names.includes('get_system_info'));
    assert.ok(names.includes('edit_file'));
    assert.ok(names.includes('propose_write_file'));
    assert.ok(names.includes('move_file'));
    assert.ok(names.includes('delete_file'));
    assert.ok(names.includes('run_command'));

    const noWsDefs = getOpenAiToolDefinitions({ hasWorkspace: false, enableWeb: false });
    assert.deepEqual(
      noWsDefs.map((d) => d.function.name),
      ['get_system_info']
    );

    const planDefs = getOpenAiToolDefinitions({ hasWorkspace: true, enableWeb: false, agentMode: 'plan' });
    assert.deepEqual(
      planDefs.map((d) => d.function.name),
      ['get_system_info', 'list_files', 'search_files', 'read_file']
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('move_file and delete_file proposals enforce sandbox, no-overwrite, and file-only safety', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-fsops-'));
  try {
    fs.mkdirSync(path.join(tmp, 'sub'));
    fs.writeFileSync(path.join(tmp, 'a.txt'), 'isi a\nbaris 2', 'utf8');
    fs.writeFileSync(path.join(tmp, 'existing.txt'), 'jangan timpa', 'utf8');

    const proposals = createProposalStore();

    assert.throws(
      () => proposals.createMove({ chatId: 'c1', workspaceDir: tmp, fromPath: 'a.txt', toPath: 'existing.txt' }),
      /sudah ada/
    );
    assert.throws(
      () => proposals.createMove({ chatId: 'c1', workspaceDir: tmp, fromPath: 'a.txt', toPath: '../escape.txt' }),
      /di luar folder kerja/
    );
    assert.throws(
      () => proposals.createDelete({ chatId: 'c1', workspaceDir: tmp, relativePath: 'sub' }),
      /bukan folder/
    );
    assert.throws(
      () => proposals.createDelete({ chatId: 'c1', workspaceDir: tmp, relativePath: '.' }),
      /folder kerja utama/
    );

    const mv = proposals.createMove({
      chatId: 'c1',
      workspaceDir: tmp,
      fromPath: 'a.txt',
      toPath: 'nested/b.txt'
    });
    assert.equal(mv.kind, 'move');
    proposals.approve(mv.id);
    assert.equal(fs.existsSync(path.join(tmp, 'a.txt')), false);
    assert.equal(fs.readFileSync(path.join(tmp, 'nested', 'b.txt'), 'utf8'), 'isi a\nbaris 2');

    const del = proposals.createDelete({
      chatId: 'c1',
      workspaceDir: tmp,
      relativePath: 'nested/b.txt'
    });
    assert.equal(del.kind, 'delete');
    assert.equal(del.diff.removed, 2);
    assert.equal(fs.existsSync(path.join(tmp, 'nested', 'b.txt')), true);
    proposals.approve(del.id);
    assert.equal(fs.existsSync(path.join(tmp, 'nested', 'b.txt')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('autoApply writes edit_file immediately for same-turn readback while keeping delete_file manual', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-auto-'));
  const fileA = path.join(tmp, 'note.txt');
  const fileB = path.join(tmp, 'keep.txt');
  fs.writeFileSync(fileA, 'status = lama\n', 'utf8');
  fs.writeFileSync(fileB, 'penting\n', 'utf8');

  let turnCall = 0;
  let observedReadback = '';
  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      turnCall++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const sendChunk = (delta, finishReason = null) => {
        res.write(
          `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`
        );
      };

      if (turnCall === 1) {
        sendChunk({
          tool_calls: [
            {
              index: 0,
              id: 'tc_edit',
              function: {
                name: 'edit_file',
                arguments: JSON.stringify({
                  path: 'note.txt',
                  target: 'status = lama',
                  replacement: 'status = baru'
                })
              }
            },
            {
              index: 1,
              id: 'tc_del',
              function: {
                name: 'delete_file',
                arguments: JSON.stringify({ path: 'keep.txt' })
              }
            }
          ]
        }, 'tool_calls');
      } else if (turnCall === 2) {
        sendChunk({
          tool_calls: [
            {
              index: 0,
              id: 'tc_read',
              function: { name: 'read_file', arguments: JSON.stringify({ path: 'note.txt' }) }
            }
          ]
        }, 'tool_calls');
      } else {
        const lastTool = payload.messages.filter((m) => m.role === 'tool').at(-1);
        observedReadback = lastTool ? lastTool.content : '';
        sendChunk({ content: 'Selesai diedit.' }, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Auto Test', workspacePath: tmp });
    const proposals = createProposalStore();
    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'external',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-model',
        ctxSize: 8192,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals });
    const events = [];

    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Edit note.txt dan hapus keep.txt',
      autoApply: true,
      sendEvent: (ev, data) => events.push({ ev, data })
    });

    assert.equal(fs.readFileSync(fileA, 'utf8'), 'status = baru\n');
    assert.equal(fs.existsSync(fileB), true);
    assert.match(observedReadback, /1: status = baru/);

    const propEvents = events.filter((e) => e.ev === 'proposal').map((e) => e.data);
    const editProp = propEvents.find((p) => p.kind === 'edit');
    const delProp = propEvents.find((p) => p.kind === 'delete');
    assert.equal(editProp.status, 'approved');
    assert.equal(editProp.autoApplied, true);
    assert.equal(delProp.status, 'pending');
    assert.equal(delProp.autoApplied, false);

    const saved = db.getMessages(chat.id).at(-1);
    const editEv = saved.toolEvents.find((e) => e.name === 'edit_file');
    const readEv = saved.toolEvents.find((e) => e.name === 'read_file');
    assert.equal(editEv.filePath, 'note.txt');
    assert.equal(readEv.filePath, 'note.txt');
  } finally {
    db.close();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('proposals persist in SQLite across restarts and support 1-click Undo with conflict guard', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-undo-'));
  const dbPath = path.join(tmp, 'nori-test.db');
  const ws = path.join(tmp, 'ws');
  fs.mkdirSync(ws);
  fs.writeFileSync(path.join(ws, 'edit.txt'), 'versi 1\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'move.txt'), 'isi pindah\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'del.txt'), 'isi hapus\n', 'utf8');

  let chatId;
  let pEditId;
  let pWriteId;
  let pMoveId;
  let pDelId;

  const db1 = createDb(dbPath);
  try {
    chatId = db1.createChat({ title: 'Persist Undo', workspacePath: ws }).id;
    const store1 = createProposalStore({ db: db1 });

    const pEdit = store1.createEdit({
      chatId,
      workspaceDir: ws,
      relativePath: 'edit.txt',
      target: 'versi 1',
      replacement: 'versi 2'
    });
    store1.approve(pEdit.id, { autoApplied: true });
    pEditId = pEdit.id;

    const pWrite = store1.create({
      chatId,
      workspaceDir: ws,
      relativePath: 'baru.txt',
      newContent: 'file baru\n'
    });
    store1.approve(pWrite.id, { autoApplied: true });
    pWriteId = pWrite.id;

    const pMove = store1.createMove({
      chatId,
      workspaceDir: ws,
      fromPath: 'move.txt',
      toPath: 'arsip/moved.txt'
    });
    store1.approve(pMove.id, { autoApplied: true });
    pMoveId = pMove.id;

    const pDel = store1.createDelete({
      chatId,
      workspaceDir: ws,
      relativePath: 'del.txt'
    });
    store1.approve(pDel.id);
    pDelId = pDel.id;
  } finally {
    db1.close();
  }

  // Reopen database to prove proposals survive restart and undo cleanly
  const db2 = createDb(dbPath);
  try {
    const store2 = createProposalStore({ db: db2 });
    const listed = store2.list(chatId);
    assert.equal(listed.length, 4);

    assert.equal(store2.undo(pEditId).status, 'reverted');
    assert.equal(fs.readFileSync(path.join(ws, 'edit.txt'), 'utf8'), 'versi 1\n');

    assert.equal(store2.undo(pWriteId).status, 'reverted');
    assert.equal(fs.existsSync(path.join(ws, 'baru.txt')), false);

    assert.equal(store2.undo(pMoveId).status, 'reverted');
    assert.equal(fs.existsSync(path.join(ws, 'arsip', 'moved.txt')), false);
    assert.equal(fs.readFileSync(path.join(ws, 'move.txt'), 'utf8'), 'isi pindah\n');

    assert.equal(store2.undo(pDelId).status, 'reverted');
    assert.equal(fs.readFileSync(path.join(ws, 'del.txt'), 'utf8'), 'isi hapus\n');

    // Undo refuses to overwrite external manual edits made after apply
    const pConflict = store2.createEdit({
      chatId,
      workspaceDir: ws,
      relativePath: 'edit.txt',
      target: 'versi 1',
      replacement: 'versi 3'
    });
    store2.approve(pConflict.id, { autoApplied: true });
    fs.writeFileSync(path.join(ws, 'edit.txt'), 'edit manual pengguna\n', 'utf8');
    assert.throws(() => store2.undo(pConflict.id), /sudah berubah/);
  } finally {
    db2.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('getSystemInfo returns local hardware summary and disks safely', async () => {
  const info = await getSystemInfo({
    scope: 'summary',
    getGpuStats: async () => ({
      gpuAvailable: true,
      gpuName: 'Mock GPU',
      vramUsedMiB: 500,
      vramFreeMiB: 3500,
      vramTotalMiB: 4000,
      gpuUtilPct: 12,
      gpuTempC: 45
    })
  });
  assert.equal(info.os.platform, process.platform);
  assert.ok(info.cpu.logicalCores >= 1);
  assert.ok(info.memory.ramTotalMiB > 0);
  assert.equal(info.gpu.name, 'Mock GPU');
  assert.ok(Array.isArray(info.disks) && info.disks.length >= 1);
});

test('trimApiMessagesForContext compacts older tool outputs and preserves system prompt + recent turns', () => {
  const bigTool = 'x'.repeat(6000);
  const msgs = [
    { role: 'system', content: 'System prompt inti' },
    { role: 'user', content: 'Pesan lama 1 '.repeat(120) },
    { role: 'assistant', content: 'Balasan lama 1 '.repeat(120) },
    { role: 'user', content: 'Tugas aktif sekarang' },
    { role: 'assistant', content: null, tool_calls: [{ id: '1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: '1', content: `OLD_TOOL_1 ${bigTool}` },
    { role: 'tool', tool_call_id: '2', content: `OLD_TOOL_2 ${bigTool}` },
    { role: 'tool', tool_call_id: '3', content: 'RECENT_TOOL_3_KEEP' },
    { role: 'tool', tool_call_id: '4', content: 'RECENT_TOOL_4_KEEP' }
  ];

  const { messages, trimmed } = trimApiMessagesForContext(msgs, { ctxSize: 4096, maxTokens: 1024 });
  assert.equal(trimmed, true);
  assert.equal(messages[0].content, 'System prompt inti');
  assert.ok(estimateApiMessagesTokens(messages) <= 2900);
  assert.ok(messages.some((m) => m.role === 'user' && m.content === 'Tugas aktif sekarang'));
  assert.ok(messages.some((m) => m.role === 'tool' && m.content === 'RECENT_TOOL_3_KEEP'));
  assert.ok(messages.some((m) => m.role === 'tool' && m.content === 'RECENT_TOOL_4_KEEP'));
  assert.ok(messages.some((m) => m.role === 'tool' && m.content.includes('dipangkas')));
  // Strict Jinja compatibility (Qwen3.5-9B / Llama-3): system role must ONLY appear at index 0
  assert.equal(messages[0].role, 'system');
  assert.equal(messages.slice(1).some((m) => m.role === 'system'), false);
});

test('run_command validates inputs and enforces live user approve/reject inside agent turn', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-cmd-'));
  const gate = createCommandGate();
  assert.throws(() => gate.request({ chatId: 'c1', workspaceDir: tmp, command: '' }), /tidak boleh kosong/);
  assert.throws(() => gate.request({ chatId: 'c1', workspaceDir: tmp, command: 'echo a\necho b' }), /satu baris/);
  assert.throws(
    () => gate.request({ chatId: 'c1', workspaceDir: tmp, subdir: '../', command: 'echo hi' }),
    /di luar folder kerja/
  );

  let turnCall = 0;
  let observedToolOutputs = [];
  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      turnCall++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const sendChunk = (delta, finishReason = null) => {
        res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`);
      };
      if (turnCall === 1) {
        sendChunk({
          tool_calls: [
            {
              index: 0,
              id: 'cmd_ok',
              function: {
                name: 'run_command',
                arguments: JSON.stringify({ command: 'node -e "console.log(40+2)"', reason: 'Hitung cepat' })
              }
            },
            {
              index: 1,
              id: 'cmd_no',
              function: {
                name: 'run_command',
                arguments: JSON.stringify({ command: 'echo harus_ditolak', reason: 'Tes tolak' })
              }
            }
          ]
        }, 'tool_calls');
      } else {
        observedToolOutputs = payload.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
        sendChunk({ content: 'Hasil 42, perintah kedua ditolak.' }, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Cmd Test', workspacePath: tmp });
    const proposals = createProposalStore({ db });
    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'external',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-model',
        ctxSize: 8192,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals, commands: gate });
    const cmdEvents = [];

    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Jalankan tes perintah',
      sendEvent: (ev, data) => {
        if (ev === 'command_request') {
          cmdEvents.push(data);
          setImmediate(() => {
            if (data.command.includes('40+2')) gate.approve(data.id);
            else gate.reject(data.id);
          });
        }
      }
    });

    assert.equal(cmdEvents.length, 2);
    assert.equal(observedToolOutputs[0].exitCode, 0);
    assert.equal(observedToolOutputs[0].output, '42');
    assert.equal(observedToolOutputs[1].status, 'rejected');

    const savedAssistant = db.getMessages(chat.id).at(-1);
    assert.equal(savedAssistant.toolEvents.length, 2);
    assert.equal(savedAssistant.toolEvents[0].commandMeta.output, '42');
    assert.equal(savedAssistant.toolEvents[1].commandMeta.status, 'rejected');
  } finally {
    db.close();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Plan mode blocks mutating tools even if model hallucinates edit_file and records agentMode=plan', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-plan-'));
  const file = path.join(tmp, 'doc.txt');
  fs.writeFileSync(file, 'isi awal\n', 'utf8');

  let turnCall = 0;
  let sentToolsInPlan = [];
  let observedToolOutputs = [];
  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      turnCall++;
      if (turnCall === 1) sentToolsInPlan = (payload.tools || []).map((t) => t.function.name);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const sendChunk = (delta, finishReason = null) => {
        res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`);
      };
      if (turnCall === 1) {
        sendChunk({
          tool_calls: [
            { index: 0, id: 'p_read', function: { name: 'read_file', arguments: JSON.stringify({ path: 'doc.txt' }) } },
            {
              index: 1,
              id: 'p_edit',
              function: {
                name: 'edit_file',
                arguments: JSON.stringify({ path: 'doc.txt', target: 'isi awal', replacement: 'tidak boleh berubah' })
              }
            }
          ]
        }, 'tool_calls');
      } else {
        observedToolOutputs = payload.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
        sendChunk({ content: 'Rencana kerja siap.' }, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Plan Test', workspacePath: tmp });
    const proposals = createProposalStore({ db });
    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'external',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-model',
        ctxSize: 8192,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals });

    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Susun rencana ubah doc.txt',
      agentMode: 'plan',
      autoApply: true,
      sendEvent: () => {}
    });

    assert.equal(sentToolsInPlan.includes('edit_file'), false);
    assert.equal(sentToolsInPlan.includes('run_command'), false);
    assert.match(observedToolOutputs[0].content, /1: isi awal/);
    assert.match(observedToolOutputs[1].error, /Mode Plan aktif/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'isi awal\n');

    const saved = db.getMessages(chat.id).at(-1);
    assert.equal(saved.metrics.agentMode, 'plan');
  } finally {
    db.close();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('bulk proposal resolve-all API approves edits chronologically, skips deletes, and rejects remaining', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-bulk-'));
  const file = path.join(tmp, 'mod.js');
  const keepFile = path.join(tmp, 'keep.txt');
  fs.writeFileSync(file, 'const x = 1;\nconst y = 2;\n', 'utf8');
  fs.writeFileSync(keepFile, 'jangan hapus massal\n', 'utf8');

  const app = createApp({ rootDir: tmp, dbPath: ':memory:' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const chat = await fetch(`${base}/api/chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Bulk Uji', workspacePath: tmp })
    }).then((r) => r.json());

    app.proposals.createEdit({
      chatId: chat.id,
      workspaceDir: tmp,
      relativePath: 'mod.js',
      target: 'const x = 1;',
      replacement: 'const x = 10;'
    });
    app.proposals.createEdit({
      chatId: chat.id,
      workspaceDir: tmp,
      relativePath: 'mod.js',
      target: 'const y = 2;',
      replacement: 'const y = 20;'
    });
    app.proposals.createDelete({
      chatId: chat.id,
      workspaceDir: tmp,
      relativePath: 'keep.txt'
    });

    const bulkApprove = await fetch(`${base}/api/chats/${chat.id}/proposals/resolve-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve' })
    }).then((r) => r.json());

    assert.equal(bulkApprove.succeeded.length, 2);
    assert.equal(bulkApprove.failed.length, 0);
    assert.equal(bulkApprove.skippedDeletes, 1);
    assert.equal(fs.readFileSync(file, 'utf8'), 'const x = 10;\nconst y = 20;\n');
    assert.equal(fs.existsSync(keepFile), true);

    const bulkReject = await fetch(`${base}/api/chats/${chat.id}/proposals/resolve-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reject' })
    }).then((r) => r.json());

    assert.equal(bulkReject.succeeded.length, 1);
    assert.equal(bulkReject.proposals.filter((p) => p.status === 'pending').length, 0);
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('truncated tool_call JSON is sanitized before next LLM round so strict llama-server never returns HTTP 500', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-trunc-'));
  const file = path.join(tmp, 'app.js');
  fs.writeFileSync(file, 'export const a = 1;\n', 'utf8');

  let turnCall = 0;
  let observedRecoveryMsg = '';
  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      // Emulate llama-server --jinja strict JSON.parse on every historical assistant tool_call
      for (const m of payload.messages || []) {
        for (const tc of m.tool_calls || []) {
          try {
            JSON.parse(tc.function.arguments);
          } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { code: 500, message: `Failed to parse tool call arguments as JSON: ${e.message}` } }));
            return;
          }
        }
      }

      turnCall++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const sendChunk = (delta, finishReason = null) => {
        res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`);
      };
      if (turnCall === 1) {
        // Simulated max_tokens truncation mid-string (exact failure mode from llama-server)
        sendChunk({
          tool_calls: [
            {
              index: 0,
              id: 'call_trunc',
              function: {
                name: 'propose_write_file',
                arguments: '{"path":"app.js","content":"import { DarkFrameGenerato'
              }
            }
          ]
        }, 'length');
      } else if (turnCall === 2) {
        const toolMsg = payload.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_trunc');
        observedRecoveryMsg = toolMsg ? JSON.parse(toolMsg.content).error : '';
        sendChunk({
          tool_calls: [
            {
              index: 0,
              id: 'call_ok',
              function: {
                name: 'edit_file',
                arguments: JSON.stringify({ path: 'app.js', target: 'export const a = 1;', replacement: 'export const a = 2;' })
              }
            }
          ]
        }, 'tool_calls');
      } else {
        sendChunk({ content: 'Perubahan berhasil dipecah ke edit_file.' }, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Truncate Recovery', workspacePath: tmp });
    const proposals = createProposalStore({ db });
    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'llama-server',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-qwen',
        ctxSize: 8192,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals });
    const errors = [];

    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Tulis ulang app.js',
      autoApply: true,
      sendEvent: (ev, data) => {
        if (ev === 'error') errors.push(data.message);
      }
    });

    assert.equal(errors.length, 0);
    assert.equal(turnCall, 3);
    assert.match(observedRecoveryMsg, /terpotong/i);
    assert.match(observedRecoveryMsg, /edit_file/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'export const a = 2;\n');

    // Also verify sanitizeToolCallArgs + trimApiMessagesForContext compaction keep valid JSON
    const badCheck = sanitizeToolCallArgs('{"path":"foo.ts","content":"unterminated');
    assert.equal(badCheck.valid, false);
    assert.equal(badCheck.hintPath, 'foo.ts');
    assert.equal(JSON.parse(badCheck.safeJson)._invalid_json, true);

    const hugeArgs = JSON.stringify({ path: 'big.ts', content: 'x'.repeat(12000) });
    const trimmedRes = trimApiMessagesForContext(
      [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'edit' },
        { role: 'assistant', content: null, tool_calls: [{ id: '1', type: 'function', function: { name: 'propose_write_file', arguments: hugeArgs } }] },
        { role: 'tool', tool_call_id: '1', content: '{"status":"applied"}' },
        { role: 'assistant', content: null, tool_calls: [{ id: '2', type: 'function', function: { name: 'read_file', arguments: '{"path":"big.ts"}' } }] },
        { role: 'tool', tool_call_id: '2', content: 'ok' }
      ],
      { ctxSize: 4096, maxTokens: 1024 }
    );
    assert.equal(trimmedRes.trimmed, true);
    const compactedTc = JSON.parse(trimmedRes.messages[2].tool_calls[0].function.arguments);
    assert.equal(compactedTc._compacted, true);
    assert.equal(compactedTc.path, 'big.ts');
  } finally {
    db.close();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('final round injects wrap-up notice and strips leaked raw <tool_call> tags', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-final-round-'));
  fs.writeFileSync(path.join(tmp, 'a.txt'), 'baris 1\nbaris 2\n', 'utf8');

  let turnCall = 0;
  let sawWrapUpNotice = false;
  let finalRoundToolsCount = -1;
  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      turnCall++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const sendChunk = (delta, finishReason = null) => {
        res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`);
      };
      if (turnCall === 1) {
        sendChunk({
          tool_calls: [
            { index: 0, id: 'c1', function: { name: 'read_file', arguments: JSON.stringify({ path: 'a.txt' }) } }
          ]
        }, 'tool_calls');
      } else {
        // Emulate strict Qwen3.5-9B Jinja rule: system message must only appear at index 0
        if (payload.messages.slice(1).some((m) => m.role === 'system')) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 500, message: 'Jinja Exception: System message must be at the beginning!' } }));
          return;
        }
        finalRoundToolsCount = (payload.tools || []).length;
        sawWrapUpNotice = payload.messages.some(
          (m) => m.role === 'system' && String(m.content || '').includes('Batas maksimum langkah tool')
        );
        sendChunk({
          content: 'Mari kita baca file lain:\n\n<tool_call>\n<function=read_file>\n<parameter=path>b.txt</parameter>\n</function>\n</tool_call>'
        }, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Final Round Test', workspacePath: tmp });
    const proposals = createProposalStore({ db });
    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'llama-server',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-qwen',
        ctxSize: 8192,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals });
    let streamedContent = '';

    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Baca a.txt lalu b.txt',
      maxRounds: 2,
      sendEvent: (ev, data) => {
        if (ev === 'content') streamedContent += data.delta || '';
      }
    });

    assert.equal(finalRoundToolsCount, 0);
    assert.equal(sawWrapUpNotice, true);
    assert.equal(streamedContent.includes('<tool_call>'), false);
    assert.match(streamedContent, /lanjutkan/i);

    const saved = db.getMessages(chat.id).at(-1);
    assert.equal(saved.content.includes('<tool_call>'), false);
    assert.match(saved.content, /lanjutkan/i);
  } finally {
    db.close();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildLineDiff trims common prefix/suffix for large files and agent loop blocks duplicate edits/reads with clean paragraph breaks', async () => {
  // Large 700-line file with a 2-line edit should produce exact +2/-0 diff instead of full-file fallback
  const baseLines = Array.from({ length: 700 }, (_, i) => `line_${i + 1}`);
  const editedLines = [...baseLines];
  editedLines.splice(350, 0, 'added_a', 'added_b');
  const largeDiff = buildLineDiff(baseLines.join('\n'), editedLines.join('\n'));
  assert.equal(largeDiff.added, 2);
  assert.equal(largeDiff.removed, 0);
  assert.ok(largeDiff.lines.length < 15);

  // Agent loop deduplicates identical pending edits + repeated reads and inserts paragraph break between rounds
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-loop-'));
  fs.writeFileSync(path.join(tmp, 'test.cs'), 'RunA();\nRunB();\n', 'utf8');

  let turnCall = 0;
  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      turnCall++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const sendChunk = (delta, finishReason = null) => {
        res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`);
      };
      if (turnCall === 1) {
        sendChunk({ content: 'Langkah pertama:' });
        sendChunk({
          tool_calls: [
            {
              index: 0,
              id: 'e1',
              function: {
                name: 'edit_file',
                arguments: JSON.stringify({ path: 'test.cs', target: 'RunB();', replacement: 'RunB();\nRunC();' })
              }
            }
          ]
        }, 'tool_calls');
      } else if (turnCall === 2) {
        sendChunk({ content: 'Ulangi edit:' });
        sendChunk({
          tool_calls: [
            {
              index: 0,
              id: 'e2',
              function: {
                name: 'edit_file',
                arguments: JSON.stringify({ path: 'test.cs', target: 'RunB();', replacement: 'RunB();\nRunC();' })
              }
            }
          ]
        }, 'tool_calls');
      } else if (turnCall === 3) {
        sendChunk({
          tool_calls: [
            {
              index: 0,
              id: 'e3',
              function: {
                name: 'edit_file',
                arguments: JSON.stringify({ path: 'test.cs', target: 'RunB();', replacement: 'RunB();\nRunC();' })
              }
            }
          ]
        }, 'tool_calls');
      } else {
        sendChunk({ content: 'Selesai dirangkum.' }, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Loop Guard', workspacePath: tmp });
    const proposals = createProposalStore({ db });
    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'llama-server',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-qwen',
        ctxSize: 8192,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals });

    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Tambahkan RunC',
      autoApply: false,
      maxRounds: 10,
      sendEvent: () => {}
    });

    // Stopped at round 4 (forced wrap-up) instead of spinning 10 rounds, and created only 1 proposal
    assert.equal(turnCall, 4);
    assert.equal(proposals.list(chat.id).length, 1);

    const saved = db.getMessages(chat.id).at(-1);
    assert.ok(saved.content.includes('Langkah pertama:\n\nUlangi edit:'));
    assert.ok(saved.content.includes('Selesai dirangkum.'));
  } finally {
    db.close();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('streaming repetition loop circuit-breaker aborts runaway Qwen loop, sets penalties, and sanitizes poisoned history', async () => {
  const repeatedLine =
    'Sempurna! Sekarang mari saya baca file `MainWindow.xaml.cs` untuk melihat semua yang baru ditambahkan:';
  assert.equal(detectRepetitionLoop(Array(4).fill(repeatedLine).join('\n')), true);
  assert.equal(
    detectRepetitionLoop('function a() {\n  return 1;\n}\nfunction b() {\n  return 2;\n}\n'),
    false
  );
  const collapsed = collapseRepeatedText(Array(25).fill(repeatedLine).join('\n') + '\nSempurna! Sekarang mari');
  assert.equal(collapsed, repeatedLine);

  let sentPayload = null;
  let chunksWritten = 0;
  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      sentPayload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      let i = 0;
      const timer = setInterval(() => {
        if (res.destroyed || i >= 80) {
          clearInterval(timer);
          if (!res.writableEnded) {
            res.write('data: [DONE]\n\n');
            res.end();
          }
          return;
        }
        i++;
        chunksWritten++;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `${repeatedLine}\n` } }] })}\n\n`);
      }, 5);
      res.on('close', () => clearInterval(timer));
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Loop Breaker Test' });
    // Pre-populate a poisoned 30-line repeated message in history to verify formatMessageForApi sanitizes it
    db.addMessage({ chatId: chat.id, role: 'user', content: 'tes awal' });
    db.addMessage({
      chatId: chat.id,
      role: 'assistant',
      content: Array(30).fill(repeatedLine).join('\n')
    });

    const proposals = createProposalStore({ db });
    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'llama-server',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-qwen',
        ctxSize: 8192,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals });

    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'lanjut ya',
      sendEvent: () => {}
    });

    // 1. Sampling penalties were sent for llama-server
    assert.ok(sentPayload.repeat_penalty > 1);
    assert.ok(sentPayload.presence_penalty > 0);
    assert.ok(sentPayload.min_p > 0);

    // 2. Poisoned historical assistant message was collapsed before hitting the model
    const histAssistant = sentPayload.messages.find((m) => m.role === 'assistant');
    assert.equal(histAssistant.content, repeatedLine);

    // 3. Runaway stream was aborted quickly (far below 80 chunks) and saved cleanly without 80x spam
    assert.ok(chunksWritten < 15, `expected early abort, got ${chunksWritten} chunks`);
    const saved = db.getMessages(chat.id).at(-1);
    assert.match(saved.content, /Pengulangan teks dari model otomatis dihentikan/);
    assert.equal(saved.content.split(repeatedLine).length - 1, 1);
  } finally {
    db.close();
    mockLlm.closeAllConnections?.();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
  }
});

test('auto-compact triggers automatically at >= 80% CTX before new turn while preserving proposals and Undo', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-autocompact-'));
  const file = path.join(tmp, 'note.txt');
  fs.writeFileSync(file, 'awal\n', 'utf8');

  let compactRequests = 0;
  let chatRequests = 0;
  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!payload.stream) {
        compactRequests++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: 'Ringkasan padat: file note.txt sudah dibahas.' } }]
          })
        );
        return;
      }
      chatRequests++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Siap lanjut dengan konteks segar.' }, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Auto Compact', workspacePath: tmp });
    const proposals = createProposalStore({ db });
    const prop = proposals.createEdit({
      chatId: chat.id,
      workspaceDir: tmp,
      relativePath: 'note.txt',
      target: 'awal',
      replacement: 'berubah'
    });
    proposals.approve(prop.id);

    // Seed 6 long messages to push context above 80% of a 2048-token ctxSize
    for (let i = 0; i < 3; i++) {
      db.addMessage({ chatId: chat.id, role: 'user', content: `Permintaan ${i}: ` + 'a'.repeat(1200) });
      db.addMessage({ chatId: chat.id, role: 'assistant', content: `Jawaban ${i}: ` + 'b'.repeat(1200) });
    }

    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'llama-server',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-qwen',
        ctxSize: 2048,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals });
    const events = [];

    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Lanjutkan sekarang',
      sendEvent: (ev, data) => events.push({ ev, data })
    });

    assert.equal(compactRequests, 1);
    assert.equal(chatRequests, 1);
    const compactedEv = events.find((e) => e.ev === 'chat_compacted');
    assert.ok(compactedEv);
    assert.ok(compactedEv.data.beforePercent >= 80);
    assert.ok(compactedEv.data.contextUsage.percent < compactedEv.data.beforePercent);

    // Messages compacted cleanly and Undo proposal remains intact
    const finalMsgs = db.getMessages(chat.id);
    assert.match(finalMsgs[0].content, /Ringkasan percakapan sebelumnya/);
    assert.equal(proposals.list(chat.id).length, 1);
    proposals.undo(prop.id);
    assert.equal(fs.readFileSync(file, 'utf8'), 'awal\n');
  } finally {
    db.close();
    mockLlm.closeAllConnections?.();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HTTP API routes respond cleanly end-to-end', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-http-'));
  const app = createApp({ rootDir: tmp, dbPath: ':memory:' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.runtime.provider, 'llama-server');

    const created = await fetch(`${base}/api/chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Sesi Uji' })
    }).then((r) => r.json());
    assert.equal(created.title, 'Sesi Uji');

    const fetched = await fetch(`${base}/api/chats/${created.id}`).then((r) => r.json());
    assert.equal(fetched.chat.id, created.id);

    const models = await fetch(`${base}/api/models`).then((r) => r.json());
    assert.ok(Array.isArray(models.catalog) && models.catalog.length >= 4);

    // Reject non-HF download URL
    const badDl = await fetch(`${base}/api/models/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/evil.gguf' })
    });
    assert.equal(badDl.status, 400);

    // SSE server disables 5-min requestTimeout and reports pre-stream runtime errors as SSE error events
    assert.equal(app.server.requestTimeout, 0);
    const sseText = await fetch(`${base}/api/chats/${created.id}/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'Halo' })
    }).then((r) => r.text());
    assert.match(sseText, /event: error/);
    assert.match(sseText, /llama-server belum berjalan/);
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('transient 503 retry, mid-stream stall watchdog, partial progress save, and VRAM crash diagnostic work', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-resilience-'));
  fs.writeFileSync(path.join(tmp, 'item.txt'), 'isi berkas\n', 'utf8');

  let mode = 'retry503';
  let callCount = 0;
  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      callCount++;
      if (mode === 'retry503' && callCount === 1) {
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        res.end('Service temporarily busy');
        return;
      }
      if (mode === 'retry503') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Pulih setelah retry.' }, finish_reason: 'stop' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if (mode === 'partial_round2') {
        if (callCount === 1) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Progres ronde 1 tersimpan.' } }] })}\n\n`);
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: 'r1', function: { name: 'read_file', arguments: JSON.stringify({ path: 'item.txt' }) } }
                    ]
                  },
                  finish_reason: 'tool_calls'
                }
              ]
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end('{"error":"upstream failed"}');
        }
        return;
      }
      if (mode === 'stall') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Sebagian sebelum macet.' } }] })}\n\n`);
        // Intentionally never end or write again to trigger chunkIdleTimeoutMs
      }
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Resilience Test', workspacePath: tmp });
    const proposals = createProposalStore({ db });
    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'external',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-model',
        ctxSize: 8192,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals });

    // 1. Transient HTTP 503 recovers automatically via 1x retry
    const ev1 = [];
    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Coba retry',
      retryDelayMs: 10,
      sendEvent: (ev, data) => ev1.push({ ev, data })
    });
    assert.equal(callCount, 2);
    assert.equal(ev1.some((e) => e.ev === 'error'), false);
    assert.equal(db.getMessages(chat.id).at(-1).content, 'Pulih setelah retry.');

    // 2. Round 2 failure preserves Round 1 content + toolEvents in SQLite and emits partialMessage
    mode = 'partial_round2';
    callCount = 0;
    const ev2 = [];
    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Baca item lalu gagal',
      retryDelayMs: 10,
      sendEvent: (ev, data) => ev2.push({ ev, data })
    });
    const errEv2 = ev2.find((e) => e.ev === 'error');
    assert.ok(errEv2?.data?.partialMessage);
    assert.equal(errEv2.data.partialMessage.metrics.interrupted, true);
    assert.equal(errEv2.data.partialMessage.toolEvents.length, 1);
    assert.match(errEv2.data.partialMessage.content, /Progres ronde 1 tersimpan/);

    // 3. Mid-stream chunk stall triggers watchdog quickly and preserves already-streamed content
    mode = 'stall';
    callCount = 0;
    const ev3 = [];
    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Tes stall',
      chunkIdleTimeoutMs: 120,
      retryDelayMs: 10,
      sendEvent: (ev, data) => ev3.push({ ev, data })
    });
    const errEv3 = ev3.find((e) => e.ev === 'error');
    assert.ok(errEv3);
    assert.match(errEv3.data.message, /Stream model macet/);
    assert.match(errEv3.data.partialMessage?.content || '', /Sebagian sebelum macet/);

    // 4. VRAM OOM crash diagnostic translates raw socket error into actionable GPU guidance
    const diag = formatRuntimeCrashDiagnostic(
      new Error('socket hang up'),
      { provider: 'llama-server' },
      {
        getStatus: () => ({
          state: 'error',
          lastError: 'llama-server berhenti (kode 1)',
          logs: ['[12:00:00] ggml_cuda_op_mul_mat: CUDA error: out of memory']
        })
      }
    );
    assert.match(diag, /VRAM\/memori GPU tidak cukup/);
  } finally {
    db.close();
    mockLlm.closeAllConnections?.();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('tool schema token budget, HTTP 400 n_ctx auto-recovery, finish_reason length continuation, XML fallback, and think-loop retry work', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-parsers-'));
  fs.writeFileSync(path.join(tmp, 'info.txt'), 'kode_rahasia = 777\n', 'utf8');

  // 1. Tool overhead is counted in token estimation & code fences tolerate legitimate repetition
  const defs = getOpenAiToolDefinitions({ hasWorkspace: true, enableWeb: true, agentMode: 'act' });
  const toolsTok = estimateToolsTokens(defs);
  assert.ok(toolsTok > 1000, `expected >1000 tool tokens, got ${toolsTok}`);
  const sampleMsgs = [{ role: 'user', content: 'Halo' }];
  assert.equal(estimateApiMessagesTokens(sampleMsgs, defs), estimateApiMessagesTokens(sampleMsgs) + toolsTok);

  const codeLine = '  <Button Style="{StaticResource ActionButton}" Content="Test" />';
  assert.equal(detectRepetitionLoop(`\`\`\`xml\n${Array(5).fill(codeLine).join('\n')}`), false);
  assert.equal(detectRepetitionLoop(Array(4).fill(codeLine).join('\n')), true);

  // 2. XML fallback parser handles both Qwen3 <function=...> and JSON-in-XML safely
  const parsedXml = extractFallbackXmlToolCalls(
    'Membaca file:\n<tool_call>\n<function=read_file>\n<parameter=path>\ninfo.txt\n</parameter>\n<parameter=start_line>\n1\n</parameter>\n</function>\n</tool_call>',
    ['read_file']
  );
  assert.equal(parsedXml.toolCalls.length, 1);
  assert.equal(parsedXml.toolCalls[0].function.name, 'read_file');
  assert.deepEqual(JSON.parse(parsedXml.toolCalls[0].function.arguments), { path: 'info.txt', start_line: 1 });
  assert.equal(parsedXml.cleanedContent.includes('<tool_call>'), false);

  let scenario = 'ctx400';
  let step = 0;
  let observedPayloadLengths = [];
  let observedReadResult = '';
  let observedEnableThinking = [];

  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      step++;
      if (scenario === 'ctx400') {
        observedPayloadLengths.push(JSON.stringify(payload.messages).length);
        if (step === 1) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'request exceeds the available context size (n_ctx)' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Muat setelah dipangkas.' }, finish_reason: 'stop' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if (scenario === 'length_continue') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (step === 1) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Bagian satu ' }, finish_reason: 'length' }] })}\n\n`);
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'bersambung.' }, finish_reason: 'length' }] })}\n\n`);
        }
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if (scenario === 'xml_tool') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (step === 1) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    content:
                      'Saya cek dulu:\n<tool_call>\n<function=read_file>\n<parameter=path>\ninfo.txt\n</parameter>\n</function>\n</tool_call>'
                  },
                  finish_reason: 'stop'
                }
              ]
            })}\n\n`
          );
        } else {
          const lastTool = payload.messages.filter((m) => m.role === 'tool').at(-1);
          observedReadResult = lastTool ? lastTool.content : '';
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Kodenya 777.' }, finish_reason: 'stop' }] })}\n\n`);
        }
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      if (scenario === 'think_loop') {
        observedEnableThinking.push(payload.chat_template_kwargs?.enable_thinking);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (step === 1) {
          const thinkLine = 'Saya sedang menimbang ulang langkah yang persis sama berulang kali.\n';
          for (let i = 0; i < 8; i++) {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: thinkLine } }] })}\n\n`);
          }
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Berhasil keluar dari loop mikir.' }, finish_reason: 'stop' }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Recovery Suite', workspacePath: tmp });
    const proposals = createProposalStore({ db });
    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'llama-server',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-qwen',
        ctxSize: 8192,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals });

    // Seed long history that fits Attempt 1 budget but gets dropped on tighter HTTP 400 retry
    db.addMessage({ chatId: chat.id, role: 'user', content: 'lama ' + 'x'.repeat(2200) });
    db.addMessage({ chatId: chat.id, role: 'assistant', content: 'balas ' + 'y'.repeat(2200) });

    // A. HTTP 400 context overflow triggers stricter trim + 1x retry
    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Tes 400 recovery',
      autoCompactThreshold: 0,
      sendEvent: () => {}
    });
    assert.equal(step, 2);
    assert.ok(observedPayloadLengths[1] < observedPayloadLengths[0]);
    assert.equal(db.getMessages(chat.id).at(-1).content, 'Muat setelah dipangkas.');

    // B. finish_reason=length auto-continues seamlessly (no split newline) and flags truncatedByLength if still cut
    scenario = 'length_continue';
    step = 0;
    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Tulis panjang',
      autoCompactThreshold: 0,
      sendEvent: () => {}
    });
    const lenMsg = db.getMessages(chat.id).at(-1);
    assert.equal(step, 2);
    assert.equal(lenMsg.content, 'Bagian satu bersambung.');
    assert.equal(lenMsg.metrics.truncatedByLength, true);

    // C. Raw XML <tool_call> on normal round is parsed, executed, and stripped from saved content
    scenario = 'xml_tool';
    step = 0;
    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Baca info.txt',
      autoCompactThreshold: 0,
      sendEvent: () => {}
    });
    const xmlMsg = db.getMessages(chat.id).at(-1);
    assert.equal(step, 2);
    assert.match(observedReadResult, /kode_rahasia = 777/);
    assert.equal(xmlMsg.content.includes('<tool_call>'), false);
    assert.match(xmlMsg.content, /Kodenya 777/);

    // D. Repetition loop inside <think> retries once with enable_thinking=false and completes cleanly
    scenario = 'think_loop';
    step = 0;
    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Jawab langsung',
      autoCompactThreshold: 0,
      enableThinking: true,
      sendEvent: () => {}
    });
    assert.deepEqual(observedEnableThinking, [true, false]);
    assert.equal(db.getMessages(chat.id).at(-1).content, 'Berhasil keluar dari loop mikir.');
  } finally {
    db.close();
    mockLlm.closeAllConnections?.();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runtime.start rejects occupied llama-server port before spawning', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-port-'));
  fs.mkdirSync(path.join(tmp, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'models'), { recursive: true });
  const fakeBin = path.join(tmp, 'bin', 'llama-server.exe');
  const fakeModel = path.join(tmp, 'models', 'dummy.gguf');
  fs.writeFileSync(fakeBin, 'stub', 'utf8');
  fs.writeFileSync(fakeModel, 'stub', 'utf8');

  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const { port } = blocker.address();

  const db = createDb(':memory:');
  try {
    const runtime = createRuntimeManager({ rootDir: tmp, db });
    await assert.rejects(
      () => runtime.start({ provider: 'llama-server', modelPath: fakeModel, llamaHost: '127.0.0.1', llamaPort: port }),
      /sudah dipakai proses lain/
    );
  } finally {
    db.close();
    await new Promise((resolve) => blocker.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runWebSearch supports auto (Wikipedia + Google News RSS fallback), Google CSE, Serper, Tavily, Brave, and SearXNG', async () => {
  const mockJson = (obj, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => obj,
    text: async () => JSON.stringify(obj)
  });
  const mockText = (txt, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => txt
  });

  // 1. Auto mode merges Wikipedia extract + Google News RSS cleanly
  const autoFetch = async (url) => {
    if (url.includes('wikipedia.org') && url.includes('list=search')) {
      return mockJson({ query: { search: [{ pageid: 101, title: 'Ace Combat', snippet: 'Flight game' }] } });
    }
    if (url.includes('wikipedia.org') && url.includes('prop=extracts')) {
      return mockJson({
        query: {
          pages: {
            101: { pageid: 101, title: 'Ace Combat', fullurl: 'https://en.wikipedia.org/wiki/Ace_Combat', extract: 'Ace Combat is a combat flight simulation series.' }
          }
        }
      });
    }
    if (url.includes('news.google.com/rss')) {
      return mockText(
        '<rss><channel><item><title>Ace Combat 8 Announced</title><link>https://news.google.com/articles/1</link><source>Bandai Namco</source><pubDate>Sun, 13 Dec 2026 GMT</pubDate></item></channel></rss>'
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  const autoRes = await runWebSearch('Ace Combat lore overview', 5, { provider: 'auto', fetchImpl: autoFetch });
  assert.equal(autoRes.provider, 'Wikipedia + Google News');
  assert.equal(autoRes.results.length, 2);
  assert.equal(autoRes.results[0].title, 'Ace Combat');
  assert.match(autoRes.results[0].snippet, /flight simulation/);
  assert.equal(autoRes.results[1].title, 'Ace Combat 8 Announced');

  // 2. Auto mode still succeeds when one upstream fails
  const partialAuto = await runWebSearch('Ace Combat', 3, {
    provider: 'auto',
    fetchImpl: async (url) => {
      if (url.includes('wikipedia.org')) throw new Error('wiki down');
      return autoFetch(url);
    }
  });
  assert.equal(partialAuto.provider, 'Google News');
  assert.equal(partialAuto.results.length, 1);

  // 3. Google Custom Search API & validation
  await assert.rejects(() => runWebSearch('test', 3, { provider: 'google-cse' }), /API Key dan Search Engine ID/);
  const cseRes = await runWebSearch('nori ai', 3, {
    provider: 'google-cse',
    apiKey: 'k1',
    cx: 'cx1',
    fetchImpl: async (url) => {
      assert.match(url, /googleapis\.com\/customsearch\/v1/);
      return mockJson({ items: [{ title: 'Nori AI', link: 'https://github.com/NorisukiNZk/Nori-Ai', snippet: 'Local studio' }] });
    }
  });
  assert.equal(cseRes.provider, 'Google CSE');
  assert.equal(cseRes.results[0].url, 'https://github.com/NorisukiNZk/Nori-Ai');

  // 4. Serper.dev Google API (answerBox + organic)
  const serperRes = await runWebSearch('node 24', 3, {
    provider: 'serper',
    apiKey: 'sk_test',
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://google.serper.dev/search');
      assert.equal(init.headers['X-API-KEY'], 'sk_test');
      return mockJson({
        answerBox: { title: 'Node 24', answer: 'Built-in sqlite' },
        organic: [{ title: 'Node.js Docs', link: 'https://nodejs.org', snippet: 'Runtime docs' }]
      });
    }
  });
  assert.equal(serperRes.results.length, 2);
  assert.equal(serperRes.results[0].snippet, 'Built-in sqlite');

  // 5. Tavily, Brave, and SearXNG
  const tavilyRes = await runWebSearch('q', 2, {
    provider: 'tavily',
    apiKey: 'tv_1',
    fetchImpl: async () => mockJson({ results: [{ title: 'T1', url: 'https://a.test', content: 'Tavily text' }] })
  });
  assert.equal(tavilyRes.results[0].source, 'Tavily');

  const braveRes = await runWebSearch('q', 2, {
    provider: 'brave',
    apiKey: 'br_1',
    fetchImpl: async () => mockJson({ web: { results: [{ title: 'B1', url: 'https://b.test', description: 'Brave <b>text</b>' }] } })
  });
  assert.equal(braveRes.results[0].snippet, 'Brave text');

  const searxRes = await runWebSearch('q', 2, {
    provider: 'searxng',
    baseUrl: 'https://searx.local/',
    fetchImpl: async (url) => {
      assert.equal(url, 'https://searx.local/search?q=q&format=json');
      return mockJson({ results: [{ title: 'S1', url: 'https://s.test', content: 'SearXNG snippet' }] });
    }
  });
  assert.equal(searxRes.results[0].source, 'SearXNG');

  // 6. Long multi-word queries relax progressively to core entity terms and never crash on 0 HTTP-200 hits
  const relaxedRes = await runWebSearch('Ace Combat lore Acepedia wiki history timeline settings', 4, {
    provider: 'auto',
    fetchImpl: async (url) => {
      if (url.includes('srsearch=Ace%20Combat&')) {
        return mockJson({ query: { search: [{ pageid: 1, title: 'Ace Combat', snippet: 'Flight series' }] } });
      }
      if (url.includes('prop=extracts')) {
        return mockJson({
          query: { pages: { 1: { pageid: 1, title: 'Ace Combat', fullurl: 'https://en.wikipedia.org/wiki/Ace_Combat', extract: 'Strangereal flight combat lore.' } } }
        });
      }
      if (url.includes('wikipedia.org')) return mockJson({ query: { search: [] } });
      if (url.includes('news.google.com/rss')) return mockText('<rss><channel></channel></rss>');
      throw new Error(`Unexpected URL: ${url}`);
    }
  });
  assert.equal(relaxedRes.results.length, 1);
  assert.equal(relaxedRes.results[0].title, 'Ace Combat');

  const emptyOk = await runWebSearch('zzzxxyyynonexistent123', 3, {
    provider: 'auto',
    fetchImpl: async (url) => {
      if (url.includes('wikipedia.org')) return mockJson({ query: { search: [] } });
      return mockText('<rss><channel></channel></rss>');
    }
  });
  assert.deepEqual(emptyOk.results, []);
  assert.match(emptyOk.notice, /2-4 kata kunci/);
});

test('Act mode disables follow-up thinking, deduplicates repeated pre-tool chatter, nulls tool-call prose, and caps consecutive tool errors', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-act-fast-'));
  fs.writeFileSync(path.join(tmp, 'a.txt'), 'alpha = 1\n', 'utf8');
  fs.writeFileSync(path.join(tmp, 'b.txt'), 'beta = 2\n', 'utf8');

  let turnCall = 0;
  const observedThinkingFlags = [];
  let secondRoundAssistantContent = 'unset';

  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      turnCall++;
      observedThinkingFlags.push(payload.chat_template_kwargs?.enable_thinking);
      if (turnCall === 2) {
        const prevAssistant = payload.messages.find((m) => m.role === 'assistant' && Array.isArray(m.tool_calls));
        secondRoundAssistantContent = prevAssistant ? prevAssistant.content : 'missing';
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const sendChunk = (delta, finishReason = null) => {
        res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`);
      };

      if (turnCall === 1) {
        sendChunk({ content: 'Baik, sekarang mari kita tambahkan event handler dan logika interaktif untuk slider di berkas ini!' });
        sendChunk(
          {
            tool_calls: [
              {
                index: 0,
                id: 'err_1',
                function: { name: 'edit_file', arguments: JSON.stringify({ path: 'a.txt', target: 'tidak_ada_1', replacement: 'x' }) }
              }
            ]
          },
          'tool_calls'
        );
      } else if (turnCall === 2) {
        sendChunk({ content: 'Baik, sekarang mari kita tambahkan event handler untuk interaksi slider di berkas ini!' });
        sendChunk(
          {
            tool_calls: [
              {
                index: 0,
                id: 'err_2',
                function: { name: 'edit_file', arguments: JSON.stringify({ path: 'a.txt', target: 'tidak_ada_2', replacement: 'x' }) }
              }
            ]
          },
          'tool_calls'
        );
      } else if (turnCall === 3) {
        sendChunk({ content: 'Baik, sekarang mari kita tambahkan event handler dan logika interaktif untuk slider!' });
        sendChunk(
          {
            tool_calls: [
              {
                index: 0,
                id: 'err_3',
                function: { name: 'edit_file', arguments: JSON.stringify({ path: 'a.txt', target: 'tidak_ada_3', replacement: 'x' }) }
              }
            ]
          },
          'tool_calls'
        );
      } else {
        sendChunk({ content: 'Target tidak cocok di a.txt, perlu dicek ulang.' }, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Fast Act Test', workspacePath: tmp });
    const proposals = createProposalStore({ db });
    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'llama-server',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-qwen',
        ctxSize: 8192,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals });

    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Tambahkan slider sekarang',
      agentMode: 'act',
      autoApply: true,
      enableThinking: true,
      maxRounds: 10,
      sendEvent: () => {}
    });

    // 1. Stopped at round 4 (forced wrap-up after 3 consecutive tool errors) instead of spinning 10 rounds
    assert.equal(turnCall, 4);
    // 2. Thinking enabled only on Round 0, disabled automatically on follow-up Act rounds
    assert.deepEqual(observedThinkingFlags, [true, false, false, false]);
    // 3. Pre-tool chatter omitted from Act tool-call history to break few-shot mimicry
    assert.equal(secondRoundAssistantContent, null);
    // 4. Near-duplicate pre-tool intros deduplicated so saved message keeps only 1 copy + final wrap-up
    const saved = db.getMessages(chat.id).at(-1);
    const introMatches = saved.content.match(/Baik, sekarang mari kita tambahkan/g) || [];
    assert.equal(introMatches.length, 1);
    assert.match(saved.content, /Target tidak cocok/);
  } finally {
    db.close();
    mockLlm.closeAllConnections?.();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Act mode intercepts phantom "klik Setujui" claims when zero tools were called and recovers with a real tool call', async () => {
  assert.equal(detectPhantomActionClaim('Sini klik **Setujui** buat nge-edit file app.py!'), true);
  assert.equal(detectPhantomActionClaim('Cek tab Changes dulu sebelum lanjut.'), true);
  assert.equal(detectPhantomActionClaim('File ini mengatur koneksi SQLite.'), false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nori-phantom-'));
  fs.writeFileSync(path.join(tmp, 'main.py'), 'print("lama")\n', 'utf8');

  let callNum = 0;
  const mockLlm = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      callNum++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const sendChunk = (delta, finishReason = null) => {
        res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`);
      };
      if (callNum === 1) {
        // Model roleplays saying "klik Setujui" without actually emitting any tool_call
        sendChunk({ content: 'Sini klik **Setujui** buat nge-edit file main.py sekarang!' }, 'stop');
      } else if (callNum === 2) {
        // After system nudge, model emits a real edit_file tool_call
        sendChunk(
          {
            tool_calls: [
              {
                index: 0,
                id: 'real_edit',
                function: {
                  name: 'edit_file',
                  arguments: JSON.stringify({ path: 'main.py', target: 'print("lama")', replacement: 'print("baru")' })
                }
              }
            ]
          },
          'tool_calls'
        );
      } else {
        sendChunk({ content: 'Usulan edit main.py sudah masuk ke tab Changes, silakan cek diff-nya.' }, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const { port } = mockLlm.address();

  const db = createDb(':memory:');
  try {
    const chat = db.createChat({ title: 'Phantom Guard', workspacePath: tmp });
    const proposals = createProposalStore({ db });
    const runtime = {
      getActiveInferenceTarget: () => ({
        provider: 'llama-server',
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: '',
        model: 'mock-qwen-9b',
        ctxSize: 8192,
        hasVision: false,
        settings: db.getSettings()
      })
    };
    const agent = createAgentService({ db, runtime, proposals });
    const events = [];

    await agent.runChatTurn({
      chatId: chat.id,
      userText: 'Ubah main.py jadi baru',
      agentMode: 'act',
      autoApply: false,
      sendEvent: (ev, data) => events.push({ ev, data })
    });

    assert.equal(callNum, 3);
    assert.equal(events.some((e) => e.ev === 'content_reset'), true);
    assert.equal(proposals.list(chat.id).length, 1);
    const saved = db.getMessages(chat.id).at(-1);
    assert.equal(saved.content.includes('Sini klik **Setujui**'), false);
    assert.match(saved.content, /Usulan edit main\.py sudah masuk/);
  } finally {
    db.close();
    mockLlm.closeAllConnections?.();
    await new Promise((resolve) => mockLlm.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
