import fs from 'node:fs';
import path from 'node:path';
import { getRuntimePaths } from '../config.mjs';
import { readFileHead, readFileTail, cleanSnippet, formatShortModel } from './windows.mjs';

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

function isUsableUserPrompt(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (t.startsWith('<') || t.startsWith('Caveat:') || t.startsWith('[Request interrupted')) return false;
  return true;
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
      const head = readFileHead(item.filePath, 32768);
      const tail = readFileTail(item.filePath, 131072);
      const headLines = head.text.split('\n').filter(Boolean);
      const tailLines = tail.text.split('\n').filter(Boolean);
      const sessionId = path.basename(item.filePath, '.jsonl');
      let cwd = '';
      let lastActivityMs = item.mtimeMs;
      let preview = '';
      let model = '';
      let customTitle = '';
      let aiTitle = '';
      let summary = '';
      let firstUserPrompt = '';

      for (const rawLine of headLines) {
        let obj;
        try { obj = JSON.parse(rawLine); } catch { continue; }
        if (!obj || typeof obj !== 'object') continue;
        if (obj.cwd && !cwd) cwd = String(obj.cwd);
        if (!customTitle && obj.customTitle && typeof obj.customTitle === 'string') {
          customTitle = obj.customTitle.trim();
        }
        if (!aiTitle && obj.aiTitle && typeof obj.aiTitle === 'string') {
          aiTitle = obj.aiTitle.trim();
        }
        if (!summary && obj.type === 'summary' && typeof obj.summary === 'string') {
          summary = obj.summary.trim();
        }
        if (!firstUserPrompt && obj.type === 'user') {
          const text = extractMessageText(obj.message?.content);
          if (isUsableUserPrompt(text)) {
            firstUserPrompt = cleanSnippet(text, 64);
          }
        }
        if ((customTitle || aiTitle) && summary && firstUserPrompt && cwd) break;
      }

      for (let i = tailLines.length - 1; i >= 0; i -= 1) {
        let obj;
        try { obj = JSON.parse(tailLines[i]); } catch { continue; }
        if (!obj || typeof obj !== 'object') continue;
        if (obj.cwd && !cwd) cwd = String(obj.cwd);
        if (obj.message?.model && obj.message.model !== '<synthetic>' && !model) model = String(obj.message.model);
        if (!customTitle && obj.customTitle && typeof obj.customTitle === 'string') {
          customTitle = obj.customTitle.trim();
        }
        if (!aiTitle && obj.aiTitle && typeof obj.aiTitle === 'string') {
          aiTitle = obj.aiTitle.trim();
        }
        if (!summary && obj.type === 'summary' && typeof obj.summary === 'string') {
          summary = obj.summary.trim();
        }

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
        if (cwd && preview && model && (customTitle || aiTitle)) break;
      }

      const workspace = cwd || item.projectKey;
      const folderName = workspace ? path.basename(workspace) : sessionId.slice(0, 8);
      const workspaceName = folderName || sessionId.slice(0, 6);
      const title = customTitle
        ? cleanSnippet(customTitle, 64)
        : aiTitle
          ? cleanSnippet(aiTitle, 64)
          : summary
            ? cleanSnippet(summary, 64)
            : firstUserPrompt || `${workspaceName} (${sessionId.slice(0, 6)})`;
      const finalModel = model || 'claude';

      results.push({
        id: `claude-code:${sessionId}`,
        provider: 'claude-code',
        providerName: 'Claude Code',
        short: 'CC',
        kind: 'CLI',
        nativeSessionId: sessionId,
        title,
        workspace,
        workspaceName,
        subscription: 'Claude Sub',
        model: finalModel,
        modelShort: formatShortModel(finalModel),
        lastActivityMs,
        preview: preview || `Active session in ${workspaceName}`,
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
