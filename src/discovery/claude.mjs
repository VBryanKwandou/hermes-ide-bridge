import fs from 'node:fs';
import path from 'node:path';
import { getRuntimePaths } from '../config.mjs';
import { readFileTail, cleanSnippet } from './windows.mjs';

function extractMessageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n').trim();
}

export async function discoverClaudeSessions(limit = 15) {
  const { claudeProjectsDir } = getRuntimePaths();
  if (!fs.existsSync(claudeProjectsDir)) return [];

  const candidates = [];
  let projectDirs = [];
  try {
    projectDirs = fs.readdirSync(claudeProjectsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of projectDirs) {
    if (!entry.isDirectory()) continue;
    const pDir = path.join(claudeProjectsDir, entry.name);
    let files = [];
    try {
      files = fs.readdirSync(pDir);
    } catch {
      continue;
    }
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      const fp = path.join(pDir, file);
      try {
        const stat = fs.statSync(fp);
        if (stat.isFile() && stat.size > 0) {
          candidates.push({ filePath: fp, projectKey: entry.name, size: stat.size, mtimeMs: stat.mtimeMs });
        }
      } catch {}
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const selected = candidates.slice(0, limit);
  const results = [];

  for (const item of selected) {
    try {
      const tail = readFileTail(item.filePath, 131072);
      const lines = tail.text.split('\n').filter(Boolean);
      let sessionId = path.basename(item.filePath, '.jsonl');
      let cwd = '';
      let lastActivityMs = item.mtimeMs;
      let preview = '';
      let model = '';

      for (let i = lines.length - 1; i >= 0; i -= 1) {
        let obj;
        try { obj = JSON.parse(lines[i]); } catch { continue; }
        if (!obj || typeof obj !== 'object') continue;
        if (obj.sessionId && !sessionId) sessionId = String(obj.sessionId);
        if (obj.cwd && !cwd) cwd = String(obj.cwd);
        if (obj.message?.model && !model) model = String(obj.message.model);

        const ts = obj.timestamp || obj.ts;
        if (ts) {
          const parsedTs = Date.parse(ts);
          if (Number.isFinite(parsedTs) && parsedTs > lastActivityMs) {
            lastActivityMs = parsedTs;
          }
        }

        if (!preview && (obj.type === 'assistant' || obj.type === 'user')) {
          const text = extractMessageText(obj.message?.content);
          if (text && !text.startsWith('<command-')) {
            preview = cleanSnippet(text);
          }
        }
        if (cwd && preview && model) break;
      }

      const workspace = cwd || item.projectKey;
      const folderName = workspace ? path.basename(workspace) : sessionId.slice(0, 8);

      results.push({
        id: `claude-code:${sessionId}`,
        provider: 'claude-code',
        providerName: 'Claude Code',
        short: 'CC',
        kind: 'CLI',
        nativeSessionId: sessionId,
        title: `Claude Code - ${folderName}`,
        workspace,
        subscription: 'Claude Sub',
        model: model || 'claude',
        lastActivityMs,
        preview: preview || `Active session in ${folderName}`,
        sourcePath: item.filePath,
        sourceSize: item.size
      });
    } catch {}
  }

  return results;
}

export async function loadClaudeHistory(sourcePath, maxMessages = 30) {
  if (!sourcePath || !fs.existsSync(sourcePath)) return [];
  const tail = readFileTail(sourcePath, 524288);
  const lines = tail.text.split('\n').filter(Boolean);
  const messages = [];

  for (const line of lines) {
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (!obj || (obj.type !== 'user' && obj.type !== 'assistant')) continue;
    const text = extractMessageText(obj.message?.content);
    if (!text) continue;
    messages.push({
      role: obj.type === 'user' ? 'user' : 'assistant',
      text: text.length > 4000 ? `${text.slice(0, 4000)}...` : text,
      timestamp: obj.timestamp || obj.ts || null,
      model: obj.message?.model || null
    });
  }

  return messages.slice(-maxMessages);
}
