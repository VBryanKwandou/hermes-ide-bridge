import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { HermesOrchestrator } from '../src/harness/orchestrator.mjs';
import { createSubscriptionEnv } from '../src/bridge/native-cli.mjs';
import { resolveAutoTransport } from '../src/bridge/index.mjs';
import { wireHermesConfig, wireOpenClawConfig, wireVscodeKeybinding } from '../src/install/wire.mjs';
import { matchClaudeWindow, mapProcessToProvider } from '../src/discovery/windows.mjs';
import { PROJECT_ROOT } from '../src/config.mjs';

test('createSubscriptionEnv strips paid API key environment variables', () => {
  process.env.ANTHROPIC_API_KEY = 'sk-check-1';
  process.env.OPENAI_API_KEY = 'sk-check-2';
  process.env.GEMINI_API_KEY = 'sk-check-3';
  process.env.GOOGLE_API_KEY = 'sk-check-4';
  try {
    const clean = createSubscriptionEnv();
    assert.equal(clean.ANTHROPIC_API_KEY, undefined);
    assert.equal(clean.OPENAI_API_KEY, undefined);
    assert.equal(clean.GEMINI_API_KEY, undefined);
    assert.equal(clean.GOOGLE_API_KEY, undefined);
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
  }
});

test('HermesOrchestrator auto-retries real git repo verifier failure and passes on loop 2', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-orch-'));
  try {
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'ci@local.invalid'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'CI'], { cwd: repoDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(repoDir, 'math.mjs'), 'export function add(a, b) { return a - b; }\n', 'utf8');
    fs.writeFileSync(
      path.join(repoDir, 'check.mjs'),
      "import assert from 'node:assert/strict'; import { add } from './math.mjs'; assert.equal(add(2, 3), 5);\n",
      'utf8'
    );
    execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    const session = {
      id: 'claude-code:local-run',
      provider: 'claude-code',
      providerName: 'Claude Code',
      workspace: repoDir,
      verifyCmd: 'node check.mjs',
      transport: 'native-cli'
    };
    const registry = {
      getSession: (id) => (id === session.id ? session : null)
    };

    let calls = 0;
    const orchestrator = new HermesOrchestrator(registry, {
      persist: false,
      dispatchFn: async () => {
        calls += 1;
        if (calls === 2) {
          fs.writeFileSync(path.join(repoDir, 'math.mjs'), 'export function add(a, b) { return a + b; }\n', 'utf8');
        }
        return { transport: 'native-cli', reply: `Attempt ${calls} completed.` };
      }
    });

    const finished = new Promise((resolve) => {
      orchestrator.on('run_finished', (run) => resolve(run));
    });

    await orchestrator.startRun({
      sessionId: session.id,
      goal: 'Make add(a, b) return the sum.',
      verifyCmd: 'node check.mjs',
      guardrails: { autoLoop: true, maxRetries: 3 }
    });

    const result = await finished;
    assert.equal(result.status, 'completed');
    assert.equal(result.loopCount, 2);
    assert.equal(result.verifier.passed, true);
    assert.equal(result.verifier.exitCode, 0);
    assert.equal(result.diff.totalAdded, 1);
    assert.equal(result.diff.totalRemoved, 1);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('wireHermesConfig and wireOpenClawConfig create backups and preserve existing settings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-wire-'));
  try {
    const hermesCfg = path.join(dir, 'config.yaml');
    fs.writeFileSync(hermesCfg, 'model: default\ncustom_providers: []\nmcp_servers: {}\n', 'utf8');
    const hRes = wireHermesConfig({ configPath: hermesCfg, port: 4789, mcpScriptPath: 'C:\\bridge\\mcp-server.mjs' });
    assert.equal(hRes.ok, true);
    assert.ok(fs.existsSync(hRes.backupPath));
    const hText = fs.readFileSync(hermesCfg, 'utf8');
    assert.ok(hText.includes('hermes-ide-bridge'));
    assert.ok(hText.includes('http://127.0.0.1:4789/v1'));
    assert.ok(hText.includes('model: default'));

    const ocCfg = path.join(dir, 'openclaw.json');
    fs.writeFileSync(ocCfg, JSON.stringify({ models: { mode: 'merge', providers: { existing: { baseUrl: 'http://127.0.0.1:11434' } } } }, null, 2), 'utf8');
    const oRes = wireOpenClawConfig({ configPath: ocCfg, port: 4789 });
    assert.equal(oRes.ok, true);
    assert.ok(fs.existsSync(oRes.backupPath));
    const oJson = JSON.parse(fs.readFileSync(ocCfg, 'utf8'));
    assert.ok(oJson.models.providers.existing);
    assert.equal(oJson.models.providers['hermes-ide-bridge'].baseUrl, 'http://127.0.0.1:4789/v1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('wireVscodeKeybinding creates backup, preserves existing bindings, and is idempotent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-kb-'));
  try {
    const kbPath = path.join(dir, 'keybindings.json');
    fs.writeFileSync(
      kbPath,
      JSON.stringify([{ key: 'ctrl+alt+r', command: 'claude-vscode.reopenClosedSession' }], null, 2),
      'utf8'
    );
    const first = wireVscodeKeybinding({ keybindingsPath: kbPath });
    assert.equal(first.ok, true);
    assert.equal(first.added, true);
    assert.ok(fs.existsSync(first.backupPath));
    const parsed1 = JSON.parse(fs.readFileSync(kbPath, 'utf8'));
    assert.equal(parsed1.length, 2);
    assert.equal(parsed1[0].command, 'claude-vscode.reopenClosedSession');
    assert.equal(parsed1[1].key, 'ctrl+alt+shift+y');
    assert.equal(parsed1[1].command, 'claude-vscode.focus');
    assert.equal(parsed1[1].args, 'fromElsewhere');

    const second = wireVscodeKeybinding({ keybindingsPath: kbPath });
    assert.equal(second.ok, true);
    assert.equal(second.added, false);
    const parsed2 = JSON.parse(fs.readFileSync(kbPath, 'utf8'));
    assert.equal(parsed2.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('matchClaudeWindow prioritizes matching VS Code window over Claude Desktop', () => {
  const providerWins = [
    { provider: 'claude-code', processName: 'claude', pid: 32508, hwnd: 2558986, title: 'Greeting - Claude' }
  ];
  const vscWins = [
    { provider: 'vscode', processName: 'Code', pid: 20016, hwnd: 3212750, title: 'Audit livestreamer affil. - AlterCast - Visual Studio Code' },
    { provider: 'vscode', processName: 'Code', pid: 20016, hwnd: 656844, title: 'Penerimaan skripsi semes. - SKRIPSI JUDUL AGENTIC STARTUP - Visual Studio Code' }
  ];

  const alterSess = { workspaceName: 'AlterCast', title: 'AlterCast (987be9)' };
  const alterWin = matchClaudeWindow(alterSess, providerWins, vscWins);
  assert.equal(alterWin.hwnd, 3212750);
  assert.equal(alterWin.processName, 'Code');

  const forkedSess = { workspaceName: 'Download', title: 'BUAT NOVEL + ANIMASI' };
  const forkedWin = matchClaudeWindow(forkedSess, providerWins, vscWins);
  assert.equal(forkedWin.processName, 'Code');
  assert.notEqual(forkedWin.hwnd, 2558986);
});

test('mapProcessToProvider separates claude-desktop, claude-code, and vscode', () => {
  assert.equal(mapProcessToProvider('claude'), 'claude-desktop');
  assert.equal(mapProcessToProvider('Claude'), 'claude-desktop');
  assert.equal(mapProcessToProvider('WindowsTerminal'), 'claude-code');
  assert.equal(mapProcessToProvider('Code'), 'vscode');
  assert.equal(mapProcessToProvider('Antigravity IDE'), 'antigravity');
});

test('resolveAutoTransport routes open GUI IDEs directly to ui-ghost', () => {
  assert.equal(resolveAutoTransport({ provider: 'claude-desktop', isWindowOpen: true }), 'ui-ghost');
  assert.equal(resolveAutoTransport({ provider: 'antigravity', isWindowOpen: true }), 'ui-ghost');
  assert.equal(resolveAutoTransport({ provider: 'vscode', isWindowOpen: true }), 'ui-ghost');
  assert.equal(resolveAutoTransport({ provider: 'claude-code', isWindowOpen: true, windowProcess: 'Code' }), 'ui-ghost');
  assert.equal(resolveAutoTransport({ provider: 'kiro', isWindowOpen: true }), 'ui-ghost');
  assert.equal(resolveAutoTransport({ provider: 'cursor', isWindowOpen: false }), 'ui-ghost');
  assert.equal(resolveAutoTransport({ provider: 'cursor', isWindowOpen: true }), 'ui-ghost');
});

test('ghost-type.ps1 accepts integer AutoSubmit, TargetHwnd, TargetKind, SessionTitle, alt+y, contains UIA InvokePattern helpers, zero SW_MINIMIZE/SwitchToThisWindow, has IsWindowVisible guard, and reports missing window cleanly', () => {
  const ghostScript = path.join(PROJECT_ROOT, 'scripts', 'ghost-type.ps1');
  const scriptSrc = fs.readFileSync(ghostScript, 'utf8');
  assert.doesNotMatch(scriptSrc, /SW_MINIMIZE/);
  assert.doesNotMatch(scriptSrc, /SwitchToThisWindow/);
  assert.match(scriptSrc, /IsWindowVisible/);
  assert.match(scriptSrc, /InvokePattern/);
  assert.match(scriptSrc, /Send message/);
  assert.match(scriptSrc, /Toggle Chat/);
  assert.match(scriptSrc, /EnablePerMonitorDpi/);
  assert.match(scriptSrc, /ClickPhysicalPoint/);
  assert.match(scriptSrc, /HermesWin32\.v9\.dll/);
  const relaySrc = fs.readFileSync(path.join(PROJECT_ROOT, 'vscode-relay', 'handler.js'), 'utf8');
  assert.match(relaySrc, /activateMatchingTab/);
  assert.match(relaySrc, /isPartialQuery/);
  const claudeDiscSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'src', 'discovery', 'claude.mjs'), 'utf8');
  assert.match(claudeDiscSrc, /obj\.aiTitle/);
  for (const flagVal of ['1', '0']) {
    const res = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-STA',
        '-File',
        ghostScript,
        '-TargetPid',
        '999999',
        '-TargetHwnd',
        '0',
        '-TargetKind',
        'claude-vscode',
        '-SessionTitle',
        'Proyek arbiter',
        '-Shortcut',
        'ctrl+alt+shift+y',
        '-PromptFile',
        path.join(os.tmpdir(), 'missing-hermes-prompt-file.utf8'),
        '-AutoSubmit',
        flagVal
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 45000 }
    );
    assert.doesNotMatch(String(res.stderr || ''), /ParameterArgumentTransformationError/i);
    const parsed = JSON.parse(String(res.stdout || '').trim());
    assert.equal(parsed.ok, false);
    assert.equal(parsed.error, 'Prompt file not found.');
  }

  const tmpFile = path.join(os.tmpdir(), 'hermes-missing-win-check.utf8');
  fs.writeFileSync(tmpFile, 'check', 'utf8');
  try {
    const res = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-STA',
        '-File',
        ghostScript,
        '-TargetPid',
        '999999',
        '-TargetHwnd',
        '0',
        '-Shortcut',
        'ctrl+alt+shift+y',
        '-ProcessName',
        'NoSuchIdeProc',
        '-PromptFile',
        tmpFile,
        '-AutoSubmit',
        '0'
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 45000 }
    );
    assert.equal(res.status, 2);
    const parsed = JSON.parse(String(res.stdout || '').trim());
    assert.equal(parsed.ok, false);
    assert.match(parsed.error, /No matching active IDE window found/i);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
});

test('HermesOrchestrator queues goals FIFO, supports edit/delete, and auto-drains on completion', async () => {
  const session = {
    id: 'antigravity:queue-check',
    provider: 'antigravity',
    providerName: 'Antigravity',
    workspace: '',
    verifyCmd: '',
    transport: 'ui-ghost'
  };
  const registry = {
    getSession: (id) => (id === session.id ? session : null)
  };

  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const dispatched = [];
  const finishedRuns = [];

  const orchestrator = new HermesOrchestrator(registry, {
    persist: false,
    dispatchFn: async ({ prompt }) => {
      dispatched.push(prompt);
      if (dispatched.length === 1) await firstGate;
      return { transport: 'ui-ghost', reply: `Done ${dispatched.length}` };
    }
  });

  const allDone = new Promise((resolve) => {
    orchestrator.on('run_finished', (run) => {
      finishedRuns.push(run);
      if (finishedRuns.length === 2) resolve();
    });
  });

  const r1 = await orchestrator.startRun({ sessionId: session.id, goal: 'goal one' });
  assert.equal(Boolean(r1.runId), true);

  const r2 = await orchestrator.startRun({ sessionId: session.id, goal: 'goal two' });
  assert.equal(r2.queued, true);
  const r3 = await orchestrator.startRun({ sessionId: session.id, goal: 'goal three' });
  assert.equal(r3.queued, true);
  assert.equal(orchestrator.getQueue(session.id).length, 2);

  const edited = orchestrator.updateQueuedItem(r2.queueItem.queueId, 'goal two edited');
  assert.equal(edited.goal, 'goal two edited');
  assert.equal(orchestrator.removeQueuedItem(r3.queueItem.queueId), true);
  assert.equal(orchestrator.getQueue(session.id).length, 1);

  releaseFirst();
  await allDone;

  assert.equal(dispatched.length, 2);
  assert.match(dispatched[0], /goal one/);
  assert.match(dispatched[1], /goal two edited/);
  assert.equal(orchestrator.getQueue(session.id).length, 0);
});

test('claude-code always sends immediately without queueing while antigravity supports queue and sendNow', async () => {
  const claudeSession = {
    id: 'claude-code:direct-check',
    provider: 'claude-code',
    providerName: 'Claude Code',
    workspace: '',
    verifyCmd: '',
    transport: 'native-cli'
  };
  const agSession = {
    id: 'antigravity:dual-check',
    provider: 'antigravity',
    providerName: 'Antigravity',
    workspace: '',
    verifyCmd: '',
    transport: 'ui-ghost'
  };
  const map = new Map([[claudeSession.id, claudeSession], [agSession.id, agSession]]);
  const registry = { getSession: (id) => map.get(id) || null };

  const releases = [];
  const calls = [];
  const orchestrator = new HermesOrchestrator(registry, {
    persist: false,
    dispatchFn: async ({ session, prompt }) => {
      calls.push({ id: session.id, prompt });
      await new Promise((resolve) => releases.push(resolve));
      return { transport: session.transport, reply: 'ok' };
    }
  });

  const c1 = await orchestrator.startRun({ sessionId: claudeSession.id, goal: 'claude first', forceQueue: true });
  const c2 = await orchestrator.startRun({ sessionId: claudeSession.id, goal: 'claude second' });
  assert.equal(Boolean(c1.runId), true);
  assert.equal(Boolean(c2.runId), true);
  assert.equal(orchestrator.getQueue(claudeSession.id).length, 0);

  const a1 = await orchestrator.startRun({ sessionId: agSession.id, goal: 'ag active' });
  const aQ = await orchestrator.startRun({ sessionId: agSession.id, goal: 'ag queued', forceQueue: true });
  const aNow = await orchestrator.startRun({ sessionId: agSession.id, goal: 'ag immediate', sendNow: true });
  assert.equal(Boolean(a1.runId), true);
  assert.equal(aQ.queued, true);
  assert.equal(Boolean(aNow.runId), true);
  assert.equal(orchestrator.getQueue(agSession.id).length, 1);

  while (releases.length > 0) {
    const fn = releases.shift();
    fn();
    await new Promise((r) => setTimeout(r, 20));
  }
  await new Promise((r) => setTimeout(r, 80));
  while (releases.length > 0) {
    const fn = releases.shift();
    fn();
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(orchestrator.getQueue(agSession.id).length, 0);
});
