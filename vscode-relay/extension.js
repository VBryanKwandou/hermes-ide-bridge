const http = require('http');
const vscode = require('vscode');

const HOST = '127.0.0.1';
const PORT = 4791;
let server = null;

function isLoopbackHost(hostHeader) {
  if (!hostHeader) return true;
  const h = String(hostHeader).trim().toLowerCase();
  return h === '127.0.0.1' || h === `127.0.0.1:${PORT}` || h === 'localhost' || h === `localhost:${PORT}`;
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

function findClaudeTerminal() {
  const terminals = vscode.window.terminals || [];
  return terminals.find((t) => /claude/i.test(String(t.name || ''))) || null;
}

function activate() {
  if (server) return;
  server = http.createServer(async (req, res) => {
    try {
      if (!isLoopbackHost(req.headers.host)) {
        return sendJson(res, 403, { ok: false, error: 'Non-loopback host rejected.' });
      }
      const method = String(req.method || 'GET').toUpperCase();
      const urlPath = String(req.url || '/').split('?')[0];

      if (method === 'GET' && urlPath === '/health') {
        const terminals = (vscode.window.terminals || []).map((t) => t.name);
        const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
        return sendJson(res, 200, {
          ok: true,
          service: 'hermes-vscode-relay',
          version: '1.0.0',
          port: PORT,
          hasClaudeTerminal: Boolean(findClaudeTerminal()),
          terminals,
          folders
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
          const term = findClaudeTerminal();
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

        if (target === 'claude-vscode') {
          const term = findClaudeTerminal();
          if (term) {
            term.sendText(prompt, true);
            return sendJson(res, 200, { ok: true, mode: 'vscode-terminal-sendText', terminal: term.name });
          }
          let focused = false;
          try {
            await vscode.commands.executeCommand('claude-vscode.editor.openLast');
            focused = true;
          } catch {}
          try {
            await vscode.commands.executeCommand('claude-vscode.focus');
            focused = true;
          } catch {}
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
  });

  server.on('error', () => {
    // Another VS Code window may already hold 127.0.0.1:4791.
  });

  server.listen(PORT, HOST);
}

function deactivate() {
  if (server) {
    try { server.close(); } catch {}
    server = null;
  }
}

module.exports = { activate, deactivate };
