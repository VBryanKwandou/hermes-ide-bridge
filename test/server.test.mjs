import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createBridgeServer } from '../src/server/http-server.mjs';
import { SessionRegistry } from '../src/discovery/index.mjs';
import { HermesOrchestrator } from '../src/harness/orchestrator.mjs';
import { PROJECT_ROOT } from '../src/config.mjs';

function rawGetWithHost(port, reqPath, hostHeader) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method: 'GET', headers: { Host: hostHeader } },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('HTTP server serves health, sessions, models, SSE, and rejects Host spoofing and path traversal', async () => {
  const registry = new SessionRegistry();
  const orchestrator = new HermesOrchestrator(registry, {
    persist: false,
    dispatchFn: async () => ({ transport: 'ui-ghost', reply: 'ok' })
  });
  const bridge = createBridgeServer({ port: 0, registry, orchestrator });
  const addr = await bridge.start();
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.apiCostUsd, 0);

    for (const logo of ['claude.png', 'gemini.png', 'gpt.png']) {
      const logoRes = await fetch(`${base}/assets/logos/${logo}`);
      assert.equal(logoRes.status, 200, `Expected ${logo} to return 200`);
      assert.equal(logoRes.headers.get('content-type'), 'image/png', `Expected ${logo} MIME image/png`);
    }

    const trustedOrigin = 'https://hermes-ide-bridge.vercel.app';
    const corsOk = await fetch(`${base}/api/health`, { headers: { Origin: trustedOrigin } });
    assert.equal(corsOk.status, 200);
    assert.equal(corsOk.headers.get('access-control-allow-origin'), trustedOrigin);
    assert.equal(corsOk.headers.get('access-control-allow-private-network'), 'true');

    const corsPreflight = await fetch(`${base}/api/health`, {
      method: 'OPTIONS',
      headers: { Origin: trustedOrigin }
    });
    assert.equal(corsPreflight.status, 204);
    assert.equal(corsPreflight.headers.get('access-control-allow-origin'), trustedOrigin);

    const corsBlocked = await fetch(`${base}/api/health`, {
      headers: { Origin: 'https://untrusted.example' }
    });
    assert.equal(corsBlocked.status, 200);
    assert.equal(corsBlocked.headers.get('access-control-allow-origin'), null);

    const modelsRes = await fetch(`${base}/v1/models`);
    assert.equal(modelsRes.status, 200);
    const models = await modelsRes.json();
    assert.ok(models.data.some((m) => m.id === 'bridge/latest'));
    assert.ok(models.data.some((m) => m.id === 'bridge/claude-desktop'));

    const treeRes = await fetch(`${base}/api/workspace/tree?workspace=${encodeURIComponent(PROJECT_ROOT)}`);
    assert.equal(treeRes.status, 200);
    const tree = await treeRes.json();
    assert.ok(tree.files.some((f) => f.path === 'package.json'));

    const travRes = await fetch(`${base}/api/workspace/file?workspace=${encodeURIComponent(PROJECT_ROOT)}&path=../../Windows/win.ini`);
    assert.equal(travRes.status, 403);

    const spoofRes = await rawGetWithHost(addr.port, '/api/health', 'evil.example:4789');
    assert.equal(spoofRes.status, 403);

    const sseRes = await fetch(`${base}/api/events`, { signal: AbortSignal.timeout(2000) });
    assert.equal(sseRes.status, 200);
    assert.ok((sseRes.headers.get('content-type') || '').includes('text/event-stream'));
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const text = new TextDecoder().decode(firstChunk.value);
    assert.ok(text.includes('event: connected'));
    await reader.cancel();

    const sessRes = await fetch(`${base}/api/sessions`);
    const sessData = await sessRes.json();
    const queueable = (sessData.sessions || []).find((s) => s.provider !== 'claude-code' && s.provider !== 'claude-desktop');
    if (queueable) {
      const sid = queueable.id;
      const qPost = await fetch(`${base}/api/runs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: sid, goal: 'queued check item', forceQueue: true })
      });
      assert.equal(qPost.status, 202);
      const qBody = await qPost.json();
      assert.equal(qBody.queued, true);
      const qid = qBody.queueItem.queueId;

      const qGet = await fetch(`${base}/api/queue?sessionId=${encodeURIComponent(sid)}`);
      assert.equal(qGet.status, 200);
      const qList = await qGet.json();
      assert.ok(qList.queue.some((item) => item.queueId === qid));

      const qPatch = await fetch(`${base}/api/queue/${encodeURIComponent(qid)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal: 'queued check updated' })
      });
      assert.equal(qPatch.status, 200);
      const qPatched = await qPatch.json();
      assert.equal(qPatched.goal, 'queued check updated');

      const qDel = await fetch(`${base}/api/queue/${encodeURIComponent(qid)}`, { method: 'DELETE' });
      assert.equal(qDel.status, 200);
    }
  } finally {
    await bridge.close();
  }
});

test('MCP stdio server handles initialize, tools/list, and list_active_sessions', async () => {
  const mcpPath = path.join(PROJECT_ROOT, 'bin', 'mcp-server.mjs');
  const child = spawn(process.execPath, [mcpPath], { stdio: ['pipe', 'pipe', 'pipe'] });

  const responses = new Map();
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined) responses.set(msg.id, msg);
    }
  });

  const sendAndWait = async (id, method, params = {}) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    const start = Date.now();
    while (!responses.has(id) && Date.now() - start < 60000) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(responses.has(id), `Timed out waiting for MCP response id=${id}`);
    return responses.get(id);
  };

  try {
    const init = await sendAndWait(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {} });
    assert.equal(init.result.serverInfo.name, 'hermes-ide-bridge');

    const tools = await sendAndWait(2, 'tools/list');
    assert.ok(tools.result.tools.some((t) => t.name === 'list_active_sessions'));
    assert.ok(tools.result.tools.some((t) => t.name === 'run_harness_loop'));

    const call = await sendAndWait(3, 'tools/call', { name: 'list_active_sessions', arguments: {} });
    assert.ok(Array.isArray(call.result.content));
    const parsed = JSON.parse(call.result.content[0].text);
    assert.ok(Array.isArray(parsed));
  } finally {
    child.kill();
  }
});
