import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createDb } from './db.js';
import { createRuntimeManager } from './runtime.js';
import {
  listWorkspaceTree,
  readWorkspaceFile,
  resolveSafePath,
  createProposalStore,
  createCommandGate,
  stripProposalSecrets
} from './tools.js';
import { createAgentService, estimateContextUsage } from './agent.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB for image attachments

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Ukuran permintaan melebihi batas 25 MB.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Body JSON tidak valid.'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, rel);
  const normPub = process.platform === 'win32' ? PUBLIC_DIR.toLowerCase() : PUBLIC_DIR;
  const normFile = process.platform === 'win32' ? fullPath.toLowerCase() : fullPath;

  if (!normFile.startsWith(normPub + path.sep) && normFile !== normPub) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache'
  });
  fs.createReadStream(fullPath).pipe(res);
}

function pickFolderDialogWindows() {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      return reject(new Error('Dialog folder native hanya tersedia di Windows.'));
    }
    const ps = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$d.Description = "Pilih folder kerja proyek untuk Nori AI"',
      '$d.UseDescriptionForTitle = $true',
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }'
    ].join('; ');
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { timeout: 120000 }, (err, stdout) => {
      if (err) return reject(err);
      resolve(stdout.trim());
    });
  });
}

export function createApp({ rootDir = ROOT_DIR, dbPath = path.join(ROOT_DIR, 'data', 'nori.db') } = {}) {
  const db = createDb(dbPath);
  const runtime = createRuntimeManager({ rootDir, db });
  const proposals = createProposalStore({ db });
  const commands = createCommandGate();
  const agent = createAgentService({ db, runtime, proposals, commands });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = decodeURIComponent(url.pathname);
    const method = req.method || 'GET';

    if (!pathname.startsWith('/api/')) {
      return serveStatic(req, res, pathname);
    }

    try {
      // --- Health & System ---
      if (method === 'GET' && pathname === '/api/health') {
        const gpu = await runtime.getGpuStats();
        return sendJson(res, 200, {
          ok: true,
          runtime: runtime.getStatus(),
          gpu,
          settings: db.getSettings()
        });
      }

      if (method === 'GET' && pathname === '/api/gpu') {
        return sendJson(res, 200, await runtime.getGpuStats());
      }

      // --- Settings ---
      if (method === 'GET' && pathname === '/api/settings') {
        return sendJson(res, 200, db.getSettings());
      }

      if (method === 'PUT' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, db.saveSettings(body));
      }

      // --- Runtime & Models ---
      if (method === 'GET' && pathname === '/api/runtime/status') {
        return sendJson(res, 200, runtime.getStatus());
      }

      if (method === 'POST' && pathname === '/api/runtime/start') {
        const body = await readJsonBody(req);
        const status = await runtime.start(Object.keys(body).length ? body : null);
        return sendJson(res, 200, status);
      }

      if (method === 'POST' && pathname === '/api/runtime/stop') {
        return sendJson(res, 200, await runtime.stop());
      }

      if (method === 'POST' && pathname === '/api/runtime/test-external') {
        const body = await readJsonBody(req);
        const result = await runtime.testExternalEndpoint(body.baseUrl, body.apiKey);
        return sendJson(res, 200, result);
      }

      if (method === 'GET' && pathname === '/api/models') {
        return sendJson(res, 200, await runtime.listLocalModels());
      }

      if (method === 'POST' && pathname === '/api/models/download') {
        const body = await readJsonBody(req);
        const rec = runtime.startDownload({ url: body.url, filename: body.filename });
        return sendJson(res, 202, rec);
      }

      if (method === 'POST' && pathname === '/api/models/download/cancel') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { cancelled: runtime.cancelDownload(body.filename) });
      }

      if (method === 'DELETE' && pathname.startsWith('/api/models/')) {
        const filename = decodeURIComponent(pathname.slice('/api/models/'.length));
        runtime.deleteLocalModel(filename);
        return sendJson(res, 200, { deleted: true });
      }

      // --- Chats ---
      if (method === 'GET' && pathname === '/api/chats') {
        const q = url.searchParams.get('q') || '';
        return sendJson(res, 200, { chats: db.listChats(q) });
      }

      if (method === 'POST' && pathname === '/api/chats') {
        const body = await readJsonBody(req);
        const settings = db.getSettings();
        const chat = db.createChat({
          title: body.title || 'Chat baru',
          workspacePath: body.workspacePath ?? settings.defaultWorkspace ?? ''
        });
        return sendJson(res, 201, chat);
      }

      const chatIdMatch = pathname.match(/^\/api\/chats\/([^/]+)$/);
      if (chatIdMatch) {
        const id = chatIdMatch[1];
        if (method === 'GET') {
          const chat = db.getChat(id);
          if (!chat) return sendJson(res, 404, { error: 'Chat tidak ditemukan.' });
          const messages = db.getMessages(id);
          const ctxSize = Number(db.getSettings().ctxSize) || 8192;
          return sendJson(res, 200, {
            chat,
            messages,
            proposals: proposals.list(id),
            contextUsage: estimateContextUsage(messages, ctxSize)
          });
        }
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          if (body.workspacePath) {
            resolveSafePath(body.workspacePath, '.');
          }
          const updated = db.updateChat(id, body);
          if (!updated) return sendJson(res, 404, { error: 'Chat tidak ditemukan.' });
          return sendJson(res, 200, updated);
        }
        if (method === 'DELETE') {
          agent.abortChat(id);
          const deleted = db.deleteChat(id);
          return sendJson(res, deleted ? 200 : 404, { deleted });
        }
      }

      // --- Chat Message (SSE stream) ---
      const msgMatch = pathname.match(/^\/api\/chats\/([^/]+)\/message$/);
      if (method === 'POST' && msgMatch) {
        const chatId = msgMatch[1];
        const body = await readJsonBody(req);

        res.setTimeout(0);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no'
        });

        const sendEvent = (event, data) => {
          if (res.writableEnded || res.destroyed) return;
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        const heartbeat = setInterval(() => {
          if (!res.writableEnded && !res.destroyed) {
            res.write(': ping\n\n');
          }
        }, 15000);
        heartbeat.unref?.();

        // Use res.on('close') instead of req.on('close') so finishing the request body never aborts the SSE stream
        res.on('close', () => {
          clearInterval(heartbeat);
          if (!res.writableEnded) agent.abortChat(chatId);
        });

        try {
          await agent.runChatTurn({
            chatId,
            userText: body.content,
            attachments: Array.isArray(body.attachments) ? body.attachments : [],
            enableThinking: body.enableThinking !== false,
            enableWeb: Boolean(body.enableWeb),
            conciseMode: Boolean(body.conciseMode),
            autoApply: Boolean(body.autoApply),
            agentMode: body.agentMode === 'plan' ? 'plan' : 'act',
            regenerate: Boolean(body.regenerate),
            sendEvent
          });
        } catch (turnErr) {
          sendEvent('error', { message: turnErr.message || 'Terjadi kesalahan saat memproses giliran agent.' });
        } finally {
          clearInterval(heartbeat);
          if (!res.writableEnded) res.end();
        }
        return;
      }

      const stopMatch = pathname.match(/^\/api\/chats\/([^/]+)\/stop$/);
      if (method === 'POST' && stopMatch) {
        return sendJson(res, 200, { stopped: agent.abortChat(stopMatch[1]) });
      }

      const compactMatch = pathname.match(/^\/api\/chats\/([^/]+)\/compact$/);
      if (method === 'POST' && compactMatch) {
        const result = await agent.compactChat(compactMatch[1]);
        return sendJson(res, 200, result);
      }

      // --- Memories ---
      if (method === 'GET' && pathname === '/api/memories') {
        return sendJson(res, 200, { memories: db.listMemories() });
      }
      if (method === 'POST' && pathname === '/api/memories') {
        const body = await readJsonBody(req);
        return sendJson(res, 201, db.addMemory(body.content));
      }
      const memMatch = pathname.match(/^\/api\/memories\/([^/]+)$/);
      if (method === 'DELETE' && memMatch) {
        return sendJson(res, 200, { deleted: db.deleteMemory(memMatch[1]) });
      }

      // --- Workspace & File Canvas ---
      if (method === 'POST' && pathname === '/api/workspace/pick') {
        const picked = await pickFolderDialogWindows();
        return sendJson(res, 200, { path: picked });
      }

      if (method === 'GET' && pathname === '/api/workspace/tree') {
        const dir = url.searchParams.get('dir') || '';
        return sendJson(res, 200, listWorkspaceTree(dir, '.', 250));
      }

      if (method === 'GET' && pathname === '/api/workspace/file') {
        const dir = url.searchParams.get('dir') || '';
        const filePath = url.searchParams.get('path') || '';
        return sendJson(res, 200, readWorkspaceFile(dir, filePath));
      }

      if (method === 'PUT' && pathname === '/api/workspace/file') {
        const body = await readJsonBody(req);
        const { fullPath, relPath } = resolveSafePath(body.dir, body.path);
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, String(body.content ?? ''), 'utf8');
        return sendJson(res, 200, { saved: true, path: relPath });
      }

      // --- Human-in-the-loop Proposals ---
      const bulkPropMatch = pathname.match(/^\/api\/chats\/([^/]+)\/proposals\/resolve-all$/);
      if (method === 'POST' && bulkPropMatch) {
        const body = await readJsonBody(req);
        return sendJson(res, 200, proposals.resolveAll(bulkPropMatch[1], body.action));
      }

      const approveMatch = pathname.match(/^\/api\/proposals\/([^/]+)\/approve$/);
      if (method === 'POST' && approveMatch) {
        const p = proposals.approve(approveMatch[1]);
        return sendJson(res, 200, stripProposalSecrets(p));
      }

      const rejectMatch = pathname.match(/^\/api\/proposals\/([^/]+)\/reject$/);
      if (method === 'POST' && rejectMatch) {
        const p = proposals.reject(rejectMatch[1]);
        return sendJson(res, 200, stripProposalSecrets(p));
      }

      const undoMatch = pathname.match(/^\/api\/proposals\/([^/]+)\/undo$/);
      if (method === 'POST' && undoMatch) {
        const p = proposals.undo(undoMatch[1]);
        return sendJson(res, 200, stripProposalSecrets(p));
      }

      // --- Interactive Command Execution Approval ---
      const cmdApproveMatch = pathname.match(/^\/api\/commands\/([^/]+)\/approve$/);
      if (method === 'POST' && cmdApproveMatch) {
        return sendJson(res, 200, commands.approve(cmdApproveMatch[1]));
      }

      const cmdRejectMatch = pathname.match(/^\/api\/commands\/([^/]+)\/reject$/);
      if (method === 'POST' && cmdRejectMatch) {
        return sendJson(res, 200, commands.reject(cmdRejectMatch[1]));
      }

      sendJson(res, 404, { error: 'Endpoint API tidak ditemukan.' });
    } catch (err) {
      const code = err.statusCode || 400;
      if (!res.headersSent) {
        sendJson(res, code, { error: err.message || 'Terjadi kesalahan server.' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Disable Node's 5-minute default requestTimeout so multi-round SSE turns and command approval waits never drop silently
  server.requestTimeout = 0;

  async function close() {
    await runtime.stop();
    db.close();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { server, db, runtime, proposals, commands, close };
}

// Direct CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const port = process.env.PORT !== undefined ? Number(process.env.PORT) : 3456;
  const host = '127.0.0.1';
  const app = createApp();

  app.server.listen(port, host, () => {
    const addr = app.server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`READY_PORT:${actualPort}`);
    console.log(`Nori AI berjalan di http://${host}:${actualPort}`);
  });

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
