#!/usr/bin/env node
import readline from 'node:readline';
import { loadConfig } from '../src/config.mjs';
import { SessionRegistry } from '../src/discovery/index.mjs';
import { dispatchToSession } from '../src/bridge/index.mjs';
import { runLocalVerifier } from '../src/harness/verifier.mjs';
import { HermesOrchestrator } from '../src/harness/orchestrator.mjs';

const PROTOCOL_VERSION = '2024-11-05';
const registry = new SessionRegistry();
const orchestrator = new HermesOrchestrator(registry, { persist: false });

const TOOLS = [
  {
    name: 'list_active_sessions',
    description: 'List active local IDE and CLI chat sessions sorted by most recent activity descending.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', description: 'Optional filter: claude-code, antigravity, vscode, cursor, kiro' }
      }
    }
  },
  {
    name: 'get_session_context',
    description: 'Read recent message history and metadata from a specific IDE chat session.',
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string' },
        maxMessages: { type: 'number' }
      }
    }
  },
  {
    name: 'dispatch_to_session',
    description: 'Send a prompt directly into an active IDE chat session using subscription CLI or UI ghost-typing.',
    inputSchema: {
      type: 'object',
      required: ['sessionId', 'prompt'],
      properties: {
        sessionId: { type: 'string' },
        prompt: { type: 'string' },
        transport: { type: 'string', enum: ['auto', 'native-cli', 'ui-ghost'] }
      }
    }
  },
  {
    name: 'run_harness_loop',
    description: 'Run the Hermes closed-loop harness (wrap prompt, dispatch to IDE session, compute diff, run local verifier, auto-retry).',
    inputSchema: {
      type: 'object',
      required: ['sessionId', 'goal'],
      properties: {
        sessionId: { type: 'string' },
        goal: { type: 'string' },
        verifyCmd: { type: 'string' },
        transport: { type: 'string', enum: ['auto', 'native-cli', 'ui-ghost'] }
      }
    }
  },
  {
    name: 'verify_workspace',
    description: 'Execute a verification command inside a workspace directory and return exit code plus output.',
    inputSchema: {
      type: 'object',
      required: ['workspacePath', 'command'],
      properties: {
        workspacePath: { type: 'string' },
        command: { type: 'string' }
      }
    }
  }
];

function writeRpc(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function daemonUrl() {
  const cfg = loadConfig();
  return `http://127.0.0.1:${cfg.port || 4789}`;
}

async function tryDaemonPost(route, payload) {
  try {
    const res = await fetch(`${daemonUrl()}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(2000)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function handleToolCall(name, args = {}) {
  await registry.refresh();

  if (name === 'list_active_sessions') {
    const list = registry.getSessions();
    const filtered = args.provider ? list.filter((s) => s.provider === args.provider) : list;
    return filtered.map((s) => ({
      id: s.id,
      provider: s.providerName,
      title: s.title,
      workspace: s.workspace,
      lastActivity: s.agoLabel,
      isWindowOpen: s.isWindowOpen,
      verifyCmd: s.verifyCmd,
      preview: s.preview
    }));
  }

  if (name === 'get_session_context') {
    const session = registry.getSession(args.sessionId);
    if (!session) throw new Error(`Session not found: ${args.sessionId}`);
    const messages = await registry.getSessionHistory(session.id, args.maxMessages || 25);
    return { session, messages };
  }

  if (name === 'dispatch_to_session') {
    const session = registry.getSession(args.sessionId);
    if (!session) throw new Error(`Session not found: ${args.sessionId}`);
    return dispatchToSession({
      session,
      prompt: String(args.prompt || ''),
      transport: args.transport
    });
  }

  if (name === 'run_harness_loop') {
    const remote = await tryDaemonPost('/api/runs', {
      sessionId: args.sessionId,
      goal: args.goal,
      verifyCmd: args.verifyCmd,
      transport: args.transport
    });
    if (remote) {
      return { routedViaDaemon: true, run: remote };
    }
    const started = await orchestrator.startRun({
      sessionId: args.sessionId,
      goal: args.goal,
      verifyCmd: args.verifyCmd,
      transport: args.transport
    });
    return new Promise((resolve) => {
      const onFinish = (done) => {
        if (done.runId === started.runId) {
          orchestrator.off('run_finished', onFinish);
          resolve({ routedViaDaemon: false, run: done });
        }
      };
      orchestrator.on('run_finished', onFinish);
    });
  }

  if (name === 'verify_workspace') {
    return runLocalVerifier({
      workspacePath: String(args.workspacePath || ''),
      command: String(args.command || '')
    });
  }

  throw new Error(`Unknown tool: ${name}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  if (req.id === undefined || req.id === null) return;

  try {
    if (req.method === 'initialize') {
      return writeRpc({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'hermes-ide-bridge', version: '1.0.0' }
        }
      });
    }

    if (req.method === 'tools/list') {
      return writeRpc({
        jsonrpc: '2.0',
        id: req.id,
        result: { tools: TOOLS }
      });
    }

    if (req.method === 'tools/call') {
      const data = await handleToolCall(req.params?.name, req.params?.arguments || {});
      return writeRpc({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
        }
      });
    }

    if (req.method === 'ping') {
      return writeRpc({ jsonrpc: '2.0', id: req.id, result: {} });
    }

    return writeRpc({
      jsonrpc: '2.0',
      id: req.id,
      error: { code: -32601, message: `Method not found: ${req.method}` }
    });
  } catch (err) {
    return writeRpc({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        isError: true,
        content: [{ type: 'text', text: err?.message || String(err) }]
      }
    });
  }
});
