import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getRuntimePaths, detectBinaries } from '../config.mjs';
import { readFileTail, cleanSnippet, formatShortModel } from './windows.mjs';

const execFileAsync = promisify(execFile);

let agyCache = { items: [], fetchedAt: 0, inFlight: false };

function parseAgyListOutput(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  const items = [];
  for (const line of lines) {
    const match = line.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+(\S+\s+\S+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(\S+)\s+(.+)$/i);
    if (!match) continue;
    const [, id, , modStr, status, title] = match;
    const parsedTs = Date.parse(modStr.replace(' ', 'T'));
    items.push({
      id: id.trim(),
      modifiedMs: Number.isFinite(parsedTs) ? parsedTs : 0,
      status: status.trim(),
      title: title.trim()
    });
  }
  return items;
}

function refreshAgyListBackground() {
  if (agyCache.inFlight) return;
  if (Date.now() - agyCache.fetchedAt < 60000) return;
  const { agy } = detectBinaries();
  if (!agy) return;

  agyCache.inFlight = true;
  execFileAsync(agy, ['conversations', 'list', '--limit', '0'], {
    timeout: 8000,
    windowsHide: true,
    maxBuffer: 1024 * 1024
  })
    .then(({ stdout }) => {
      agyCache.items = parseAgyListOutput(stdout);
      agyCache.fetchedAt = Date.now();
    })
    .catch(() => {
      agyCache.fetchedAt = Date.now();
    })
    .finally(() => {
      agyCache.inFlight = false;
    });
}

function extractTranscriptText(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (typeof entry.content === 'string') return entry.content;
  if (Array.isArray(entry.content)) {
    return entry.content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join(' ')
      .trim();
  }
  if (typeof entry.text === 'string') return entry.text;
  if (typeof entry.message === 'string') return entry.message;
  return '';
}

export async function discoverAntigravitySessions(limit = 15) {
  refreshAgyListBackground();
  const { antigravityBrainDir } = getRuntimePaths();
  const byId = new Map();

  for (const cliItem of agyCache.items) {
    byId.set(cliItem.id, {
      id: `antigravity:${cliItem.id}`,
      provider: 'antigravity',
      providerName: 'Antigravity',
      short: 'AG',
      kind: 'IDE',
      nativeSessionId: cliItem.id,
      title: cliItem.title && cliItem.title !== '(untitled)' ? cliItem.title : `Session ${cliItem.id.slice(0, 8)}`,
      workspace: '',
      workspaceName: 'Antigravity',
      subscription: 'Gemini Sub',
      model: 'gemini',
      modelShort: formatShortModel('gemini'),
      lastActivityMs: cliItem.modifiedMs || 0,
      preview: cliItem.title || `Status: ${cliItem.status}`,
      sourcePath: '',
      sourceSize: 0
    });
  }

  if (fs.existsSync(antigravityBrainDir)) {
    let entries = [];
    try {
      entries = fs.readdirSync(antigravityBrainDir, { withFileTypes: true });
    } catch {
      entries = [];
    }

    const dirs = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'tempmediaStorage') continue;
      const dirPath = path.join(antigravityBrainDir, entry.name);
      const transcriptPath = path.join(dirPath, '.system_generated', 'logs', 'transcript.jsonl');
      let mtimeMs = 0;
      let size = 0;
      try {
        const target = fs.existsSync(transcriptPath) ? transcriptPath : dirPath;
        const st = fs.statSync(target);
        mtimeMs = st.mtimeMs;
        size = st.isFile() ? st.size : 0;
      } catch {
        continue;
      }
      dirs.push({ id: entry.name, dirPath, transcriptPath, mtimeMs, size });
    }

    dirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const d of dirs.slice(0, limit)) {
      let lastActivityMs = d.mtimeMs;
      let preview = '';
      let model = '';
      let sourcePath = fs.existsSync(d.transcriptPath) ? d.transcriptPath : '';

      if (sourcePath && d.size > 0) {
        try {
          const tail = readFileTail(sourcePath, 131072);
          const lines = tail.text.split('\n').filter(Boolean);
          for (let i = lines.length - 1; i >= 0; i -= 1) {
            let obj;
            try { obj = JSON.parse(lines[i]); } catch { continue; }
            if (obj.model && !model) model = String(obj.model);
            if (obj.created_at) {
              const parsedTs = Date.parse(obj.created_at);
              if (Number.isFinite(parsedTs) && parsedTs > lastActivityMs) {
                lastActivityMs = parsedTs;
              }
            }
            if (!preview && (obj.source === 'user' || obj.source === 'assistant' || obj.type === 'USER_INPUT' || obj.type === 'PLANNER_RESPONSE')) {
              const text = extractTranscriptText(obj);
              if (text) preview = cleanSnippet(text.replace(/<[^>]+>/g, ' '));
            }
            if (model && preview) break;
          }
        } catch {}
      }

      const existing = byId.get(d.id);
      if (existing) {
        existing.lastActivityMs = Math.max(existing.lastActivityMs, lastActivityMs);
        existing.sourcePath = sourcePath;
        existing.sourceSize = d.size;
        if (model) {
          existing.model = model;
          existing.modelShort = formatShortModel(model);
        }
        if (preview) existing.preview = preview;
      } else {
        const finalModel = model || 'gemini';
        byId.set(d.id, {
          id: `antigravity:${d.id}`,
          provider: 'antigravity',
          providerName: 'Antigravity',
          short: 'AG',
          kind: 'IDE',
          nativeSessionId: d.id,
          title: preview ? cleanSnippet(preview, 54) : `Antigravity ${d.id.slice(0, 8)}`,
          workspace: '',
          workspaceName: 'Antigravity',
          subscription: 'Gemini Sub',
          model: finalModel,
          modelShort: formatShortModel(finalModel),
          lastActivityMs,
          preview: preview || `Transcript ${d.id.slice(0, 8)}`,
          sourcePath,
          sourceSize: d.size
        });
      }
    }
  }

  return [...byId.values()]
    .sort((a, b) => b.lastActivityMs - a.lastActivityMs)
    .slice(0, limit);
}

export async function loadAntigravityHistory(sourcePath, maxMessages = 30) {
  if (!sourcePath || !fs.existsSync(sourcePath)) return [];
  const tail = readFileTail(sourcePath, 524288);
  const lines = tail.text.split('\n').filter(Boolean);
  const messages = [];

  for (const line of lines) {
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const text = extractTranscriptText(obj);
    if (!text) continue;
    const isUser = obj.source === 'user' || obj.type === 'USER_INPUT';
    const isAssistant = obj.source === 'assistant' || obj.type === 'PLANNER_RESPONSE';
    if (!isUser && !isAssistant) continue;
    messages.push({
      role: isUser ? 'user' : 'assistant',
      text: text.length > 4000 ? `${text.slice(0, 4000)}...` : text,
      timestamp: obj.created_at || null,
      model: obj.model || null
    });
  }

  return messages.slice(-maxMessages);
}
