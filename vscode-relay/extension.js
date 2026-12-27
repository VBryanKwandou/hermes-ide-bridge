const http = require('http');
const vscode = require('vscode');

const HOST = '127.0.0.1';
const PORT = 4791;
let server = null;

function activate() {
  if (server) return;
  server = http.createServer(async (req, res) => {
    try {
      const handlerPath = require.resolve('./handler.js');
      delete require.cache[handlerPath];
      const handleRequest = require('./handler.js');
      await handleRequest(req, res, { vscode, port: PORT });
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(JSON.stringify({ ok: false, error: err && err.message ? err.message : 'Relay load error' }));
      } else {
        res.end();
      }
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
