import fs from 'node:fs';
import path from 'node:path';
import { getRuntimePaths } from '../config.mjs';
import { readFileTail, cleanSnippet, formatShortModel } from './windows.mjs';

function walkSessionJson(dir, depth = 0, out = []) {
  if (depth > 3 || !fs.existsSync(dir)) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSessionJson(full, depth + 1, out);
    } else if (entry.name === 'session.json') {
      try {
        const st = fs.statSync(full);
        if (st.isFile()) out.push({ filePath: full, mtimeMs: st.mtimeMs });
      } catch {}
    }
  }
  return out;
}

function extractKiroMessageText(payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (typeof payload.content === 'string') return payload.content;
  if (Array.isArray(payload.content)) {
    return payload.content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  if (typeof payload.text === 'string') return payload.text;
  return '';
}

export async function discoverKiroSessions(limit = 15) {
  const { kiroSessionsDir, kiroSpecSessionsDir } = getRuntimePaths();
  const found = [
    ...walkSessionJson(kiroSessionsDir),
    ...walkSessionJson(kiroSpecSessionsDir)
  ];
  if (found.length === 0) return [];

  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const results = [];

  for (const item of found.slice(0, limit)) {
    try {
      const meta = JSON.parse(fs.readFileSync(item.filePath, 'utf8'));
      const sessionId = String(meta.id || path.basename(path.dirname(item.filePath)));
      const workspace = Array.isArray(meta.workspacePaths) && meta.workspacePaths[0]
        ? String(meta.workspacePaths[0])
        : Array.isArray(meta.rootPaths) && meta.rootPaths[0]
          ? String(meta.rootPaths[0])
          : '';
      const messagesPath = path.join(path.dirname(item.filePath), 'messages.jsonl');
      let preview = '';
      let size = 0;

      if (fs.existsSync(messagesPath)) {
        try {
          const tail = readFileTail(messagesPath, 131072);
          size = tail.size;
          const lines = tail.text.split('\n').filter(Boolean);
          for (let i = lines.length - 1; i >= 0; i -= 1) {
            let msg;
            try { msg = JSON.parse(lines[i]); } catch { continue; }
            const t = msg?.payload?.type;
            if (t === 'agent_note') continue;
            const text = extractKiroMessageText(msg?.payload);
            if (text) {
              preview = cleanSnippet(text);
              break;
            }
          }
        } catch {}
      }

      const modMs = meta.lastModifiedAt ? Date.parse(meta.lastModifiedAt) : 0;
      const lastActivityMs = Math.max(item.mtimeMs, Number.isFinite(modMs) ? modMs : 0);
      const folderName = workspace ? path.basename(workspace) : sessionId.slice(0, 8);
      const rawTitle = meta.title ? String(meta.title).replace(/^Kiro\s*[-–]\s*/i, '').trim() : '';
      const finalModel = meta.modelId ? String(meta.modelId) : 'kiro';

      results.push({
        id: `kiro:${sessionId}`,
        provider: 'kiro',
        providerName: 'Kiro',
        short: 'KR',
        kind: meta.agentMode ? String(meta.agentMode) : 'Spec IDE',
        nativeSessionId: sessionId,
        title: rawTitle || `${folderName} (${sessionId.slice(0, 6)})`,
        workspace,
        workspaceName: folderName,
        subscription: 'Kiro Sub',
        model: finalModel,
        modelShort: formatShortModel(finalModel),
        lastActivityMs,
        preview: preview || `Session in ${folderName}`,
        sourcePath: fs.existsSync(messagesPath) ? messagesPath : item.filePath,
        sourceSize: size
      });
    } catch {}
  }

  return results;
}

export async function loadKiroHistory(sourcePath, maxMessages = 30) {
  if (!sourcePath || !fs.existsSync(sourcePath) || !sourcePath.endsWith('.jsonl')) return [];
  const tail = readFileTail(sourcePath, 524288);
  const lines = tail.text.split('\n').filter(Boolean);
  const messages = [];

  for (const line of lines) {
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const p = obj?.payload;
    if (!p || p.type === 'agent_note') continue;
    const text = extractKiroMessageText(p);
    if (!text) continue;
    const isUser = p.type === 'user' || p.role === 'user' || p.sender === 'user';
    messages.push({
      role: isUser ? 'user' : 'assistant',
      text: text.length > 4000 ? `${text.slice(0, 4000)}...` : text,
      timestamp: obj.timestamp || null
    });
  }

  return messages.slice(-maxMessages);
}
