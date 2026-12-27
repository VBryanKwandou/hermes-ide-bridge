const http = require('http');
const vscode = require('vscode');

const HOST = '127.0.0.1';
const BASE_PORT = 4791;
const MAX_PORT = 4799;
let server = null;
let boundPort = BASE_PORT;

function tryListen(port) {
  if (!server || port > MAX_PORT) return;
  const onError = (err) => {
    if (err && err.code === 'EADDRINUSE' && port < MAX_PORT) {
      server.removeListener('error', onError);
      tryListen(port + 1);
    }
  };
  server.once('error', onError);
  server.listen(port, HOST, () => {
    server.removeListener('error', onError);
    boundPort = port;
  });
}

function activate() {
  if (server) return;
  server = http.createServer(async (req, res) => {
    try {
      const handlerPath = require.resolve('./handler.js');
      delete require.cache[handlerPath];
      const handleRequest = require('./handler.js');
      await handleRequest(req, res, { vscode, port: boundPort });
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

  tryListen(BASE_PORT);
}

function deactivate() {
  if (server) {
    try { server.close(); } catch {}
    server = null;
  }
}

module.exports = { activate, deactivate };
