import fs from 'node:fs';
import path from 'node:path';
import { getRuntimePaths } from '../config.mjs';
import { decodeWorkspaceUri, cleanSnippet, formatShortModel } from './windows.mjs';

function extractResponseText(resp) {
  if (!resp) return '';
  if (typeof resp === 'string') return resp;
  if (Array.isArray(resp)) {
    return resp
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item.value === 'string') return item.value;
        if (item && typeof item.content === 'string') return item.content;
        return '';
      })
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  if (typeof resp.value === 'string') return resp.value;
  return '';
}

function parseVscodeSessionFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw.trim()) return null;

  let doc = null;
  if (filePath.endsWith('.json')) {
    doc = JSON.parse(raw);
  } else {
    const lines = raw.split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      let patch;
      try { patch = JSON.parse(line); } catch { continue; }
      if (!patch || typeof patch !== 'object') continue;
      if (patch.kind === 0 && patch.v && typeof patch.v === 'object') {
        doc = patch.v;
      } else if (doc && patch.kind === 1 && Array.isArray(patch.k)) {
        let target = doc;
        for (let i = 0; i < patch.k.length - 1; i += 1) {
          const seg = patch.k[i];
          if (target[seg] === undefined || typeof target[seg] !== 'object') {
            target[seg] = typeof patch.k[i + 1] === 'number' ? [] : {};
          }
          target = target[seg];
        }
        target[patch.k[patch.k.length - 1]] = patch.v;
      } else if (doc && patch.kind === 2 && Array.isArray(patch.k) && Array.isArray(patch.v)) {
        let target = doc;
        for (let i = 0; i < patch.k.length - 1; i += 1) {
          const seg = patch.k[i];
          if (target[seg] === undefined || typeof target[seg] !== 'object') {
            target[seg] = typeof patch.k[i + 1] === 'number' ? [] : {};
          }
          target = target[seg];
        }
        const key = patch.k[patch.k.length - 1];
        if (!Array.isArray(target[key])) target[key] = [];
        target[key].push(...patch.v);
      }
    }
  }
  return doc;
}

export async function discoverVscodeSessions(limit = 15) {
  const { vscodeWorkspaceStorageDir } = getRuntimePaths();
  if (!fs.existsSync(vscodeWorkspaceStorageDir)) return [];

  const candidates = [];
  let wsDirs = [];
  try {
    wsDirs = fs.readdirSync(vscodeWorkspaceStorageDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of wsDirs) {
    if (!entry.isDirectory()) continue;
    const wsDir = path.join(vscodeWorkspaceStorageDir, entry.name);
    const chatDir = path.join(wsDir, 'chatSessions');
    if (!fs.existsSync(chatDir)) continue;
    let files = [];
    try {
      files = fs.readdirSync(chatDir);
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl') && !f.endsWith('.json')) continue;
      const fp = path.join(chatDir, f);
      try {
        const st = fs.statSync(fp);
        if (st.isFile() && st.size > 0) {
          candidates.push({ filePath: fp, wsDir, size: st.size, mtimeMs: st.mtimeMs });
        }
      } catch {}
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const results = [];

  for (const item of candidates.slice(0, limit)) {
    try {
      let workspace = '';
      const wsJson = path.join(item.wsDir, 'workspace.json');
      if (fs.existsSync(wsJson)) {
        try {
          const meta = JSON.parse(fs.readFileSync(wsJson, 'utf8'));
          workspace = decodeWorkspaceUri(meta.folder || meta.workspace || '');
        } catch {}
      }

      const doc = parseVscodeSessionFile(item.filePath);
      const sessionId = String(doc?.sessionId || path.basename(item.filePath, path.extname(item.filePath)));
      const workDir = doc?.workingDirectory ? decodeWorkspaceUri(doc.workingDirectory) : '';
      const finalWorkspace = workDir || workspace;
      const folderName = finalWorkspace ? path.basename(finalWorkspace) : sessionId.slice(0, 8);
      const reqs = Array.isArray(doc?.requests) ? doc.requests : [];
      let preview = '';
      for (let i = reqs.length - 1; i >= 0; i -= 1) {
        const r = reqs[i];
        const msg = r?.message?.text || extractResponseText(r?.response);
        if (msg) {
          preview = cleanSnippet(msg);
          break;
        }
      }

      const lastActivityMs = Math.max(item.mtimeMs, Number(doc?.lastMessageDate || doc?.creationDate || 0));
      const rawTitle = doc?.customTitle
        ? String(doc.customTitle).replace(/^VS Code\s*[-–]\s*/i, '').trim()
        : '';
      const firstReqText = reqs.length > 0 && reqs[0]?.message?.text
        ? cleanSnippet(String(reqs[0].message.text), 64)
        : '';
      const title = rawTitle || firstReqText || `${folderName} (${sessionId.slice(0, 6)})`;
      const finalModel = doc?.inputState?.selectedModel?.identifier || 'copilot';

      results.push({
        id: `vscode:${sessionId}`,
        provider: 'vscode',
        providerName: 'VS Code',
        short: 'VS',
        kind: 'Copilot Chat',
        nativeSessionId: sessionId,
        title,
        workspace: finalWorkspace,
        workspaceName: folderName,
        subscription: doc?.responderUsername || 'GitHub Copilot',
        model: finalModel,
        modelShort: formatShortModel(finalModel),
        lastActivityMs,
        preview: preview || `Session in ${folderName}`,
        sourcePath: item.filePath,
        sourceSize: item.size
      });
    } catch {}
  }

  return results;
}

export async function loadVscodeHistory(sourcePath, maxMessages = 30) {
  if (!sourcePath || !fs.existsSync(sourcePath)) return [];
  const doc = parseVscodeSessionFile(sourcePath);
  const reqs = Array.isArray(doc?.requests) ? doc.requests : [];
  const messages = [];

  for (const r of reqs) {
    if (r?.message?.text) {
      messages.push({
        role: 'user',
        text: String(r.message.text),
        timestamp: r.timestamp ? new Date(r.timestamp).toISOString() : null
      });
    }
    const reply = extractResponseText(r?.response);
    if (reply) {
      messages.push({
        role: 'assistant',
        text: reply.length > 4000 ? `${reply.slice(0, 4000)}...` : reply,
        timestamp: r.timestamp ? new Date(r.timestamp).toISOString() : null
      });
    }
  }

  return messages.slice(-maxMessages);
}
