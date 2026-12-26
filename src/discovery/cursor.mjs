import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getRuntimePaths } from '../config.mjs';
import { decodeWorkspaceUri, cleanSnippet, formatShortModel } from './windows.mjs';

function resolveCursorWorkspace(workspaceId) {
  if (!workspaceId || workspaceId === 'empty-window') return '';
  const { cursorWorkspaceStorageDir } = getRuntimePaths();
  const wsJson = path.join(cursorWorkspaceStorageDir, workspaceId, 'workspace.json');
  if (!fs.existsSync(wsJson)) return '';
  try {
    const meta = JSON.parse(fs.readFileSync(wsJson, 'utf8'));
    return decodeWorkspaceUri(meta.folder || meta.workspace || '');
  } catch {
    return '';
  }
}

export async function discoverCursorSessions(limit = 15) {
  const { cursorGlobalDb } = getRuntimePaths();
  if (!fs.existsSync(cursorGlobalDb)) return [];

  let db = null;
  try {
    db = new DatabaseSync(cursorGlobalDb, { readOnly: true });
    try { db.exec('PRAGMA busy_timeout = 500'); } catch {}

    const hasHeaders = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='composerHeaders'")
      .get();
    if (!hasHeaders) return [];

    const rows = db
      .prepare(
        "SELECT composerId, workspaceId, createdAt, lastUpdatedAt, isArchived, value FROM composerHeaders WHERE isSubagent = 0 AND composerId != 'empty-state-draft' ORDER BY lastUpdatedAt DESC LIMIT ?"
      )
      .all(limit);

    const hasKv = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cursorDiskKV'")
      .get();

    const results = [];
    for (const row of rows) {
      let header = {};
      try { header = JSON.parse(row.value || '{}'); } catch {}
      const workspace = resolveCursorWorkspace(row.workspaceId);
      const folderName = workspace ? path.basename(workspace) : 'Cursor';
      const rawTitle = header.name ? String(header.name).replace(/^Cursor\s*[-–]\s*/i, '').trim() : '';
      const title = rawTitle || `${folderName} (${String(row.composerId).slice(0, 6)})`;
      let preview = '';

      if (hasKv) {
        try {
          const kv = db
            .prepare('SELECT value FROM cursorDiskKV WHERE key = ?')
            .get(`composerData:${row.composerId}`);
          if (kv?.value) {
            const data = JSON.parse(kv.value);
            if (typeof data.text === 'string' && data.text.trim()) {
              preview = cleanSnippet(data.text);
            }
          }
        } catch {}
      }

      results.push({
        id: `cursor:${row.composerId}`,
        provider: 'cursor',
        providerName: 'Cursor',
        short: 'CU',
        kind: header.unifiedMode === 'agent' ? 'Agent' : 'IDE',
        nativeSessionId: String(row.composerId),
        title,
        workspace,
        workspaceName: folderName,
        subscription: 'Cursor Sub',
        model: 'cursor',
        modelShort: formatShortModel('cursor'),
        lastActivityMs: Number(row.lastUpdatedAt || row.createdAt || 0),
        preview: preview || (row.isArchived ? `Archived composer in ${folderName}` : `Composer in ${folderName}`),
        sourcePath: cursorGlobalDb,
        sourceSize: 0
      });
    }

    return results;
  } catch {
    return [];
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

export async function loadCursorHistory(nativeSessionId, maxMessages = 30) {
  const { cursorGlobalDb } = getRuntimePaths();
  if (!fs.existsSync(cursorGlobalDb) || !nativeSessionId) return [];

  let db = null;
  try {
    db = new DatabaseSync(cursorGlobalDb, { readOnly: true });
    try { db.exec('PRAGMA busy_timeout = 500'); } catch {}

    const kv = db
      .prepare('SELECT value FROM cursorDiskKV WHERE key = ?')
      .get(`composerData:${nativeSessionId}`);
    if (!kv?.value) return [];

    const data = JSON.parse(kv.value);
    const messages = [];
    const headers = Array.isArray(data.fullConversationHeadersOnly) ? data.fullConversationHeadersOnly : [];

    for (const h of headers.slice(-maxMessages)) {
      const bubble = db
        .prepare('SELECT value FROM cursorDiskKV WHERE key = ?')
        .get(`bubbleId:${nativeSessionId}:${h.bubbleId}`);
      if (!bubble?.value) continue;
      let b;
      try { b = JSON.parse(bubble.value); } catch { continue; }
      const text = typeof b.text === 'string' ? b.text.trim() : '';
      if (!text) continue;
      messages.push({
        role: b.type === 1 ? 'user' : 'assistant',
        text: text.length > 4000 ? `${text.slice(0, 4000)}...` : text,
        timestamp: b.createdAt ? new Date(b.createdAt).toISOString() : null
      });
    }

    return messages;
  } catch {
    return [];
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}
