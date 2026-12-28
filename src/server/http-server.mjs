import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { getRuntimePaths, loadConfig, saveConfig, detectBinaries } from '../config.mjs';
import { SessionRegistry } from '../discovery/index.mjs';
import { HermesOrchestrator } from '../harness/orchestrator.mjs';
import { dispatchToSession } from '../bridge/index.mjs';
import { buildHarnessPrompt } from '../harness/prompt-builder.mjs';
import { listWorkspaceFiles, readWorkspaceFileWithDiff } from '../workspace/inspector.mjs';
import {
  getIntegrationStatus,
  wireHermesConfig,
  wireOpenClawConfig,
  installVscodeRelay,
  isVscodeRelayRunning
} from '../install/wire.mjs';
import { SseHub } from './sse.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function getAllowedHealthOrigin(originHeader) {
  if (!originHeader || typeof originHeader !== 'string') return null;
  const trimmed = originHeader.trim();
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/i.test(trimmed)) return trimmed;
  if (/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/i.test(trimmed)) return trimmed;
  return null;
}

function isLoopbackHost(hostHeader) {
  if (!hostHeader) return true;
  const trimmed = String(hostHeader).trim().toLowerCase();
  let hostname = trimmed;
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    hostname = closeIdx >= 0 ? trimmed.slice(0, closeIdx + 1) : trimmed;
  } else {
    const colonIdx = trimmed.lastIndexOf(':');
    if (colonIdx > 0) hostname = trimmed.slice(0, colonIdx);
  }
  return ALLOWED_HOSTS.has(hostname);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Request body too large.'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload.'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function extractPromptFromMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return '';
  const systemParts = [];
  let lastUser = '';
  const history = [];

  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    let text = '';
    if (typeof msg.content === 'string') text = msg.content;
    else if (Array.isArray(msg.content)) {
      text = msg.content
        .filter((p) => p && (p.type === 'text' || typeof p === 'string'))
        .map((p) => (typeof p === 'string' ? p : p.text || ''))
        .join('\n');
    }
    text = text.trim();
    if (!text) continue;
    if (msg.role === 'system' || msg.role === 'developer') {
      systemParts.push(text);
    } else if (msg.role === 'user') {
      lastUser = text;
      history.push(`User: ${text}`);
    } else if (msg.role === 'assistant') {
      history.push(`Assistant: ${text}`);
    }
  }

  if (history.length <= 2 && systemParts.length === 0) return lastUser;
  const parts = [];
  if (systemParts.length > 0) parts.push(`System Context:\n${systemParts.join('\n')}`);
  if (history.length > 1) parts.push(`Recent Context:\n${history.slice(-6, -1).join('\n')}`);
  if (lastUser) parts.push(lastUser);
  return parts.join('\n\n').trim();
}

function resolveModelToSession(registry, modelName) {
  const m = String(modelName || 'bridge/latest').trim();
  if (!m || m === 'bridge/latest' || m === 'latest') {
    return registry.getSession('latest');
  }
  if (m.startsWith('bridge/session/')) {
    return registry.getSession(m.slice('bridge/session/'.length));
  }
  if (m.startsWith('bridge/')) {
    return registry.getSession(m.slice('bridge/'.length));
  }
  return registry.getSession(m) || registry.getSession('latest');
}

export function createBridgeServer(options = {}) {
  const cfg = loadConfig();
  const port = options.port !== undefined ? options.port : (cfg.port || 4789);
  const host = '127.0.0.1';
  const registry = options.registry || new SessionRegistry();
  const orchestrator = options.orchestrator || new HermesOrchestrator(registry);
  const sse = new SseHub();
  const { uiDir, projectRoot } = getRuntimePaths();

  registry.on('sessions_updated', (sessions) => {
    sse.broadcast('sessions_updated', { sessions });
  });

  for (const evt of ['run_created', 'run_stage', 'dispatch_stream', 'ghost_typing', 'verifier_output', 'run_finished', 'queue_updated']) {
    orchestrator.on(evt, (payload) => sse.broadcast(evt, payload));
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!isLoopbackHost(req.headers.host)) {
        return sendJson(res, 403, { error: 'Non-loopback Host header rejected.' });
      }

      const url = new URL(req.url || '/', `http://${host}:${port}`);
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();

      if (method === 'OPTIONS' && pathname === '/api/health') {
        const allowedOrigin = getAllowedHealthOrigin(req.headers.origin);
        if (!allowedOrigin) {
          res.writeHead(403, { 'Cache-Control': 'no-store' });
          return res.end();
        }
        res.writeHead(204, {
          'Access-Control-Allow-Origin': allowedOrigin,
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Access-Control-Allow-Private-Network': 'true',
          Vary: 'Origin',
          'Cache-Control': 'no-store'
        });
        return res.end();
      }

      if (method === 'GET' && pathname === '/api/health') {
        const allowedOrigin = getAllowedHealthOrigin(req.headers.origin);
        const healthHeaders = {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store'
        };
        if (allowedOrigin) {
          healthHeaders['Access-Control-Allow-Origin'] = allowedOrigin;
          healthHeaders['Access-Control-Allow-Private-Network'] = 'true';
          healthHeaders.Vary = 'Origin';
        }
        res.writeHead(200, healthHeaders);
        return res.end(JSON.stringify({
          ok: true,
          service: 'hermes-ide-bridge',
          version: '1.0.0',
          host,
          port: server.address()?.port || port,
          sessionCount: registry.getSessions().length,
          openWindows: registry.getWindows().length,
          binaries: detectBinaries(),
          apiCostUsd: 0
        }));
      }

      if (method === 'GET' && pathname === '/api/events') {
        sse.addClient(res);
        return;
      }

      if (method === 'GET' && pathname === '/api/sessions') {
        if (url.searchParams.get('refresh') === '1' || registry.lastUpdatedAt === 0) {
          await registry.refresh();
        }
        return sendJson(res, 200, {
          sessions: registry.getSessions(),
          windows: registry.getWindows(),
          lastUpdatedAt: registry.lastUpdatedAt
        });
      }

      const histMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/history$/);
      if (method === 'GET' && histMatch) {
        const sid = decodeURIComponent(histMatch[1]);
        const messages = await registry.getSessionHistory(sid, 40);
        return sendJson(res, 200, { sessionId: sid, messages });
      }

      if (method === 'GET' && pathname === '/api/config') {
        return sendJson(res, 200, loadConfig());
      }

      if (method === 'PATCH' && pathname === '/api/config') {
        const body = await readJsonBody(req);
        const updated = saveConfig(body);
        await registry.refresh();
        return sendJson(res, 200, updated);
      }

      if (method === 'GET' && pathname === '/api/runs') {
        const sid = url.searchParams.get('sessionId') || '';
        return sendJson(res, 200, { runs: orchestrator.listRuns(sid) });
      }

      const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
      if (method === 'GET' && runMatch) {
        const run = orchestrator.getRun(decodeURIComponent(runMatch[1]));
        if (!run) return sendJson(res, 404, { error: 'Run not found.' });
        return sendJson(res, 200, run);
      }

      if (method === 'POST' && pathname === '/api/runs') {
        const body = await readJsonBody(req);
        if (!registry.getSession(body.sessionId)) {
          await registry.refresh();
        }
        const run = await orchestrator.startRun({
          sessionId: body.sessionId,
          goal: body.goal,
          transport: body.transport,
          verifyCmd: body.verifyCmd,
          guardrails: body.guardrails,
          forceQueue: Boolean(body.forceQueue),
          sendNow: Boolean(body.sendNow)
        });
        return sendJson(res, 202, run);
      }

      if (method === 'GET' && pathname === '/api/queue') {
        const sid = url.searchParams.get('sessionId') || '';
        return sendJson(res, 200, { sessionId: sid, queue: orchestrator.getQueue(sid) });
      }

      const queueSendMatch = pathname.match(/^\/api\/queue\/([^/]+)\/send-now$/);
      if (method === 'POST' && queueSendMatch) {
        const qid = decodeURIComponent(queueSendMatch[1]);
        const started = await orchestrator.sendQueuedNow(qid);
        if (!started) return sendJson(res, 404, { error: 'Queue item not found.' });
        return sendJson(res, 202, started);
      }

      const queueItemMatch = pathname.match(/^\/api\/queue\/([^/]+)$/);
      if (method === 'PATCH' && queueItemMatch) {
        const qid = decodeURIComponent(queueItemMatch[1]);
        const body = await readJsonBody(req);
        const updated = orchestrator.updateQueuedItem(qid, body.goal);
        if (!updated) return sendJson(res, 404, { error: 'Queue item not found.' });
        return sendJson(res, 200, updated);
      }

      if (method === 'DELETE' && queueItemMatch) {
        const qid = decodeURIComponent(queueItemMatch[1]);
        const ok = orchestrator.removeQueuedItem(qid);
        if (!ok) return sendJson(res, 404, { error: 'Queue item not found.' });
        return sendJson(res, 200, { ok: true });
      }

      const cancelMatch = pathname.match(/^\/api\/runs\/([^/]+)\/cancel$/);
      if (method === 'POST' && cancelMatch) {
        const ok = orchestrator.cancelRun(decodeURIComponent(cancelMatch[1]));
        return sendJson(res, ok ? 200 : 404, { ok });
      }

      const verifyMatch = pathname.match(/^\/api\/runs\/([^/]+)\/verify$/);
      if (method === 'POST' && verifyMatch) {
        const ok = orchestrator.triggerManualVerify(decodeURIComponent(verifyMatch[1]));
        return sendJson(res, ok ? 200 : 404, { ok });
      }

      if (method === 'GET' && pathname === '/api/workspace/tree') {
        const sid = url.searchParams.get('sessionId') || '';
        const session = sid ? registry.getSession(sid) : null;
        const workspace = url.searchParams.get('workspace') || session?.workspace || projectRoot;
        const tree = await listWorkspaceFiles(workspace);
        return sendJson(res, 200, tree);
      }

      if (method === 'GET' && pathname === '/api/workspace/file') {
        const sid = url.searchParams.get('sessionId') || '';
        const session = sid ? registry.getSession(sid) : null;
        const workspace = url.searchParams.get('workspace') || session?.workspace || projectRoot;
        const relPath = url.searchParams.get('path') || '';
        const fileData = await readWorkspaceFileWithDiff(workspace, relPath);
        return sendJson(res, 200, fileData);
      }

      if (method === 'GET' && pathname === '/api/integrations/status') {
        const activePort = server.address()?.port || port;
        const status = getIntegrationStatus({ port: activePort });
        status.vscodeRelay.running = await isVscodeRelayRunning();
        return sendJson(res, 200, status);
      }

      if (method === 'POST' && pathname === '/api/integrations/wire') {
        const body = await readJsonBody(req);
        const activePort = server.address()?.port || port;
        const target = String(body.target || '').toLowerCase();
        if (target === 'hermes') {
          const result = wireHermesConfig({ port: activePort });
          return sendJson(res, 200, result);
        }
        if (target === 'openclaw') {
          const result = wireOpenClawConfig({ port: activePort });
          return sendJson(res, 200, result);
        }
        if (target === 'vscode-relay') {
          const result = installVscodeRelay();
          return sendJson(res, 200, result);
        }
        return sendJson(res, 400, { error: 'Unknown integration target.' });
      }

      if (method === 'GET' && pathname === '/v1/models') {
        if (registry.lastUpdatedAt === 0) await registry.refresh();
        const now = Math.floor(Date.now() / 1000);
        const models = [
          'bridge/latest',
          'bridge/claude-desktop',
          'bridge/claude-code',
          'bridge/antigravity',
          'bridge/vscode',
          'bridge/cursor',
          'bridge/kiro',
          ...registry.getSessions().slice(0, 20).map((s) => `bridge/session/${s.id}`)
        ];
        return sendJson(res, 200, {
          object: 'list',
          data: models.map((id) => ({ id, object: 'model', created: now, owned_by: 'hermes-ide-bridge' }))
        });
      }

      if (method === 'POST' && pathname === '/v1/chat/completions') {
        const body = await readJsonBody(req, 2 * 1024 * 1024);
        if (registry.lastUpdatedAt === 0) await registry.refresh();
        const session = resolveModelToSession(registry, body.model);
        if (!session) {
          return sendJson(res, 503, { error: { message: 'No active IDE chat sessions discovered.' } });
        }
        const rawPrompt = extractPromptFromMessages(body.messages);
        if (!rawPrompt) {
          return sendJson(res, 400, { error: { message: 'No user prompt text found in messages.' } });
        }
        const prompt = buildHarnessPrompt({
          goal: rawPrompt,
          session,
          guardrails: loadConfig().guardrails,
          verifyCmd: session.verifyCmd || '',
          loopNumber: 1
        });
        const id = `chatcmpl-${crypto.randomBytes(6).toString('hex')}`;
        const created = Math.floor(Date.now() / 1000);

        if (body.stream) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive'
          });
          const sendChunk = (delta, finishReason = null) => {
            const chunk = {
              id,
              object: 'chat.completion.chunk',
              created,
              model: body.model || 'bridge/latest',
              choices: [{ index: 0, delta, finish_reason: finishReason }]
            };
            res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          };
          sendChunk({ role: 'assistant', content: '' });
          const result = await dispatchToSession({
            session,
            prompt,
            onEvent: (ev) => {
              if (ev.type === 'stream' && ev.chunk) {
                sendChunk({ content: ev.chunk });
              }
            }
          });
          if (!result.reply) {
            sendChunk({ content: 'Dispatched cleanly.' });
          }
          sendChunk({}, 'stop');
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        const result = await dispatchToSession({ session, prompt });
        return sendJson(res, 200, {
          id,
          object: 'chat.completion',
          created,
          model: body.model || 'bridge/latest',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: result.reply || '' },
              finish_reason: 'stop'
            }
          ],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
        });
      }

      if (method === 'GET' || method === 'HEAD') {
        const safePath = pathname === '/' ? '/index.html' : pathname;
        const resolved = path.resolve(uiDir, `.${safePath}`);
        const uiPrefix = uiDir.endsWith(path.sep) ? uiDir : uiDir + path.sep;
        if (!resolved.startsWith(uiPrefix)) {
          return sendJson(res, 403, { error: 'Forbidden' });
        }
        if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          const ext = path.extname(resolved).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'no-cache'
          });
          if (method === 'HEAD') return res.end();
          fs.createReadStream(resolved).pipe(res);
          return;
        }
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const code = Number(err?.statusCode) || 500;
      if (!res.headersSent) {
        return sendJson(res, code, { error: err?.message || 'Internal server error' });
      }
      res.end();
    }
  });

  const start = async () => {
    await registry.refresh();
    registry.startPolling(cfg.pollIntervalMs || 4000);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
    return { host, port: server.address().port };
  };

  const close = async () => {
    registry.stopPolling();
    sse.close();
    await new Promise((resolve) => server.close(() => resolve()));
  };

  return { server, registry, orchestrator, sse, start, close };
}
