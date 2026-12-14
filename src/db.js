import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_SETTINGS = {
  provider: 'llama-server', // 'llama-server' | 'external'
  externalBaseUrl: 'http://127.0.0.1:11434/v1',
  externalApiKey: '',
  externalModel: '',
  llamaHost: '127.0.0.1',
  llamaPort: 11435,
  modelPath: '',
  mmprojPath: '',
  mmprojOffload: false, // false keeps vision projector in RAM on 4 GB VRAM GPUs
  ctxSize: 8192,
  gpuLayers: 99,
  flashAttn: 'on',
  cacheTypeK: 'q8_0',
  cacheTypeV: 'q8_0',
  temperature: 0.6,
  maxTokens: 4096,
  defaultWorkspace: '',
  systemPrompt: '',
  webSearchProvider: 'auto', // 'auto' | 'google-cse' | 'serper' | 'tavily' | 'brave' | 'searxng' | 'google-news' | 'wikipedia'
  webSearchApiKey: '',
  webSearchCx: '',
  webSearchBaseUrl: '',
  theme: 'dark'
};

export function createDb(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      workspace_path TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      thinking TEXT NOT NULL DEFAULT '',
      tool_events_json TEXT NOT NULL DEFAULT '[]',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      metrics_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_messages_chat_created
      ON messages (chat_id, created_at);

    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS proposals (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'write',
      workspace_dir TEXT NOT NULL,
      path TEXT NOT NULL,
      to_path TEXT NOT NULL DEFAULT '',
      is_new_file INTEGER NOT NULL DEFAULT 0,
      summary TEXT NOT NULL DEFAULT '',
      new_content TEXT,
      prev_content TEXT,
      prev_existed INTEGER NOT NULL DEFAULT 0,
      can_undo INTEGER NOT NULL DEFAULT 1,
      edit_json TEXT,
      diff_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      auto_applied INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      resolved_at INTEGER,
      reverted_at INTEGER,
      FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_proposals_chat_created
      ON proposals (chat_id, created_at DESC);
  `);

  function safeParse(str, fallback) {
    try {
      return JSON.parse(str);
    } catch {
      return fallback;
    }
  }

  function hydrateMessage(row) {
    if (!row) return null;
    return {
      id: row.id,
      chatId: row.chat_id,
      role: row.role,
      content: row.content,
      thinking: row.thinking,
      toolEvents: safeParse(row.tool_events_json, []),
      attachments: safeParse(row.attachments_json, []),
      metrics: safeParse(row.metrics_json, {}),
      createdAt: row.created_at
    };
  }

  function hydrateChat(row) {
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      workspacePath: row.workspace_path,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: row.message_count ?? undefined
    };
  }

  function hydrateProposal(row) {
    if (!row) return null;
    return {
      id: row.id,
      chatId: row.chat_id,
      kind: row.kind || 'write',
      workspaceDir: row.workspace_dir,
      path: row.path,
      toPath: row.to_path || '',
      isNewFile: Boolean(row.is_new_file),
      summary: row.summary || '',
      newContent: row.new_content ?? null,
      prevContent: row.prev_content ?? null,
      prevExisted: Boolean(row.prev_existed),
      canUndo: Boolean(row.can_undo),
      edit: row.edit_json ? safeParse(row.edit_json, null) : null,
      diff: safeParse(row.diff_json, { added: 0, removed: 0, lines: [] }),
      status: row.status || 'pending',
      autoApplied: Boolean(row.auto_applied),
      createdAt: row.created_at,
      resolvedAt: row.resolved_at ?? null,
      revertedAt: row.reverted_at ?? null
    };
  }

  return {
    close() {
      db.close();
    },

    getSettings() {
      const rows = db.prepare('SELECT key, value FROM settings').all();
      const merged = { ...DEFAULT_SETTINGS };
      for (const row of rows) {
        if (Object.hasOwn(DEFAULT_SETTINGS, row.key)) {
          merged[row.key] = safeParse(row.value, DEFAULT_SETTINGS[row.key]);
        }
      }
      return merged;
    },

    saveSettings(patch = {}) {
      const stmt = db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      );
      for (const [key, val] of Object.entries(patch)) {
        if (!Object.hasOwn(DEFAULT_SETTINGS, key)) continue;
        stmt.run(key, JSON.stringify(val));
      }
      return this.getSettings();
    },

    listChats(search = '') {
      const q = String(search || '').trim();
      if (!q) {
        const rows = db
          .prepare(`
            SELECT c.*, COUNT(m.id) AS message_count
            FROM chats c
            LEFT JOIN messages m ON m.chat_id = c.id
            GROUP BY c.id
            ORDER BY c.updated_at DESC
          `)
          .all();
        return rows.map(hydrateChat);
      }
      const like = `%${q}%`;
      const rows = db
        .prepare(`
          SELECT DISTINCT c.*, (SELECT COUNT(*) FROM messages m2 WHERE m2.chat_id = c.id) AS message_count
          FROM chats c
          LEFT JOIN messages m ON m.chat_id = c.id
          WHERE c.title LIKE ? OR m.content LIKE ?
          ORDER BY c.updated_at DESC
        `)
        .all(like, like);
      return rows.map(hydrateChat);
    },

    createChat({ title = 'Chat baru', workspacePath = '' } = {}) {
      const id = crypto.randomUUID();
      const now = Date.now();
      db.prepare(
        'INSERT INTO chats (id, title, workspace_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
      ).run(id, title, workspacePath, now, now);
      return { id, title, workspacePath, createdAt: now, updatedAt: now, messageCount: 0 };
    },

    getChat(id) {
      const row = db.prepare('SELECT * FROM chats WHERE id = ?').get(id);
      return hydrateChat(row);
    },

    updateChat(id, patch = {}) {
      const existing = this.getChat(id);
      if (!existing) return null;
      const title = patch.title !== undefined ? String(patch.title) : existing.title;
      const workspacePath =
        patch.workspacePath !== undefined ? String(patch.workspacePath) : existing.workspacePath;
      const now = Date.now();
      db.prepare('UPDATE chats SET title = ?, workspace_path = ?, updated_at = ? WHERE id = ?').run(
        title,
        workspacePath,
        now,
        id
      );
      return this.getChat(id);
    },

    deleteChat(id) {
      const info = db.prepare('DELETE FROM chats WHERE id = ?').run(id);
      return info.changes > 0;
    },

    getMessages(chatId) {
      const rows = db
        .prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at ASC, rowid ASC')
        .all(chatId);
      return rows.map(hydrateMessage);
    },

    addMessage({
      chatId,
      role,
      content = '',
      thinking = '',
      toolEvents = [],
      attachments = [],
      metrics = {}
    }) {
      const id = crypto.randomUUID();
      const now = Date.now();
      db.prepare(
        `INSERT INTO messages
          (id, chat_id, role, content, thinking, tool_events_json, attachments_json, metrics_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        chatId,
        role,
        String(content),
        String(thinking),
        JSON.stringify(toolEvents),
        JSON.stringify(attachments),
        JSON.stringify(metrics),
        now
      );
      db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(now, chatId);
      return hydrateMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(id));
    },

    replaceMessages(chatId, messages) {
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM messages WHERE chat_id = ?').run(chatId);
        const stmt = db.prepare(
          `INSERT INTO messages
            (id, chat_id, role, content, thinking, tool_events_json, attachments_json, metrics_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        const firstExistingTs = messages.find((m) => Number.isFinite(m.createdAt))?.createdAt;
        let lastTs = firstExistingTs ? Math.min(Date.now(), firstExistingTs - messages.length - 1) : Date.now() - 1;
        for (const msg of messages) {
          const nextTs = Number.isFinite(msg.createdAt) ? Math.max(msg.createdAt, lastTs + 1) : lastTs + 1;
          lastTs = nextTs;
          stmt.run(
            msg.id || crypto.randomUUID(),
            chatId,
            msg.role,
            String(msg.content || ''),
            String(msg.thinking || ''),
            JSON.stringify(msg.toolEvents || []),
            JSON.stringify(msg.attachments || []),
            JSON.stringify(msg.metrics || {}),
            nextTs
          );
        }
        db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(Date.now(), chatId);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return this.getMessages(chatId);
    },

    deleteLastAssistantMessage(chatId) {
      const last = db
        .prepare('SELECT id, role FROM messages WHERE chat_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
        .get(chatId);
      if (last && last.role === 'assistant') {
        db.prepare('DELETE FROM messages WHERE id = ?').run(last.id);
        return true;
      }
      return false;
    },

    listMemories() {
      return db
        .prepare('SELECT id, content, created_at AS createdAt FROM memories ORDER BY created_at DESC')
        .all();
    },

    addMemory(content) {
      const text = String(content || '').trim();
      if (!text) throw new Error('Isi memori tidak boleh kosong.');
      const id = crypto.randomUUID();
      const now = Date.now();
      db.prepare('INSERT INTO memories (id, content, created_at) VALUES (?, ?, ?)').run(
        id,
        text,
        now
      );
      return { id, content: text, createdAt: now };
    },

    deleteMemory(id) {
      const info = db.prepare('DELETE FROM memories WHERE id = ?').run(id);
      return info.changes > 0;
    },

    saveProposal(p) {
      db.prepare(`
        INSERT INTO proposals (
          id, chat_id, kind, workspace_dir, path, to_path, is_new_file, summary,
          new_content, prev_content, prev_existed, can_undo, edit_json, diff_json,
          status, auto_applied, created_at, resolved_at, reverted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          new_content = excluded.new_content,
          prev_content = excluded.prev_content,
          prev_existed = excluded.prev_existed,
          can_undo = excluded.can_undo,
          diff_json = excluded.diff_json,
          status = excluded.status,
          auto_applied = excluded.auto_applied,
          resolved_at = excluded.resolved_at,
          reverted_at = excluded.reverted_at
      `).run(
        p.id,
        p.chatId,
        p.kind || 'write',
        p.workspaceDir,
        p.path,
        p.toPath || '',
        p.isNewFile ? 1 : 0,
        p.summary || '',
        p.newContent ?? null,
        p.prevContent ?? null,
        p.prevExisted ? 1 : 0,
        p.canUndo === false ? 0 : 1,
        p.edit ? JSON.stringify(p.edit) : null,
        JSON.stringify(p.diff || {}),
        p.status || 'pending',
        p.autoApplied ? 1 : 0,
        p.createdAt || Date.now(),
        p.resolvedAt ?? null,
        p.revertedAt ?? null
      );
      return this.getProposal(p.id);
    },

    getProposal(id) {
      const row = db.prepare('SELECT * FROM proposals WHERE id = ?').get(id);
      return hydrateProposal(row);
    },

    listProposals(chatId = '') {
      const rows = chatId
        ? db.prepare('SELECT * FROM proposals WHERE chat_id = ? ORDER BY created_at DESC').all(chatId)
        : db.prepare('SELECT * FROM proposals ORDER BY created_at DESC').all();
      return rows.map(hydrateProposal);
    }
  };
}
