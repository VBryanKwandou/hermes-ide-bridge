function isLoopbackHost(hostHeader, port) {
  if (!hostHeader) return true;
  const h = String(hostHeader).trim().toLowerCase();
  if (h === '127.0.0.1' || h === 'localhost') return true;
  return h === `127.0.0.1:${port}` || h === `localhost:${port}` || /^127\.0\.0\.1:479\d$/.test(h) || /^localhost:479\d$/.test(h);
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(data));
}

function readJson(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function findClaudeTerminal(vscode) {
  const terminals = vscode.window.terminals || [];
  return terminals.find((t) => /claude/i.test(String(t.name || ''))) || null;
}

function getTabLabels(vscode) {
  try {
    const groups = (vscode.window.tabGroups && vscode.window.tabGroups.all) || [];
    const labels = [];
    for (const g of groups) {
      for (const t of (g.tabs || [])) {
        const lbl = String(t && t.label ? t.label : '').trim();
        if (lbl) labels.push(lbl);
        if (labels.length >= 20) return labels;
      }
    }
    return labels;
  } catch {
    return [];
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = async function handleRequest(req, res, ctx) {
  const { vscode, port } = ctx;
  try {
    if (!isLoopbackHost(req.headers.host, port)) {
      return sendJson(res, 403, { ok: false, error: 'Non-loopback host rejected.' });
    }
    const method = String(req.method || 'GET').toUpperCase();
    const urlPath = String(req.url || '/').split('?')[0];

    if (method === 'GET' && urlPath === '/health') {
      const terminals = (vscode.window.terminals || []).map((t) => t.name);
      const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
      const tabLabels = getTabLabels(vscode);
      return sendJson(res, 200, {
        ok: true,
        service: 'hermes-vscode-relay',
        version: '1.0.0',
        port,
        hotReload: true,
        hasClaudeTerminal: Boolean(findClaudeTerminal(vscode)),
        terminals,
        folders,
        tabLabels
      });
    }

    if (method === 'POST' && urlPath === '/dispatch') {
      const body = await readJson(req);
      const target = String(body.target || '').trim().toLowerCase();
      const prompt = typeof body.prompt === 'string' ? body.prompt : '';

      if (!prompt.trim()) {
        return sendJson(res, 400, { ok: false, error: 'Prompt text is required.' });
      }

      if (target === 'claude-terminal') {
        const term = findClaudeTerminal(vscode);
        if (!term) {
          return sendJson(res, 404, { ok: false, error: 'No terminal matching Claude found.' });
        }
        term.sendText(prompt, true);
        return sendJson(res, 200, { ok: true, mode: 'vscode-terminal-sendText', terminal: term.name });
      }

      if (target === 'vscode-copilot') {
        await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt });
        return sendJson(res, 200, { ok: true, mode: 'vscode-chat-open' });
      }

      if (target === 'antigravity-focus') {
        let focused = false;
        try {
          await vscode.commands.executeCommand('antigravity.panel.focus');
          focused = true;
        } catch {}
        if (!focused) {
          try {
            await vscode.commands.executeCommand('antigravity.toggleChatFocus');
            focused = true;
          } catch {}
        }
        if (focused) {
          return sendJson(res, 200, { ok: true, mode: 'antigravity-panel-focused', needsPaste: true });
        }
        return sendJson(res, 404, { ok: false, error: 'Antigravity panel command unavailable.' });
      }

      if (target === 'claude-vscode') {
        const term = findClaudeTerminal(vscode);
        if (term && prompt !== '__focus_only__') {
          term.sendText(prompt, true);
          return sendJson(res, 200, { ok: true, mode: 'vscode-terminal-sendText', terminal: term.name });
        }
        let focused = false;
        try {
          await vscode.commands.executeCommand('claude-vscode.editor.openLast');
          focused = true;
        } catch { }
        await delay(120);
        try {
          await vscode.commands.executeCommand('claude-vscode.focus', 'fromElsewhere');
          focused = true;
        } catch { }
        if (focused) {
          return sendJson(res, 200, { ok: true, mode: 'vscode-claude-focused', needsPaste: true });
        }
        return sendJson(res, 404, { ok: false, error: 'Claude Code VS Code command unavailable.' });
      }

      return sendJson(res, 400, { ok: false, error: `Unknown target: ${target}` });
    }

    return sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err && err.message ? err.message : 'Relay error' });
  }
};
