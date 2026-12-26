import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { HermesOrchestrator } from '../src/harness/orchestrator.mjs';
import { createSubscriptionEnv } from '../src/bridge/native-cli.mjs';
import { resolveAutoTransport } from '../src/bridge/index.mjs';
import { wireHermesConfig, wireOpenClawConfig } from '../src/install/wire.mjs';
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

test('resolveAutoTransport routes open GUI IDEs directly to ui-ghost', () => {
  assert.equal(resolveAutoTransport({ provider: 'antigravity', isWindowOpen: true }), 'ui-ghost');
  assert.equal(resolveAutoTransport({ provider: 'kiro', isWindowOpen: true }), 'ui-ghost');
  assert.equal(resolveAutoTransport({ provider: 'cursor', isWindowOpen: false }), 'ui-ghost');
  assert.equal(resolveAutoTransport({ provider: 'cursor', isWindowOpen: true }), 'ui-ghost');
});

test('ghost-type.ps1 accepts integer AutoSubmit flag without parameter binding error', () => {
  const ghostScript = path.join(PROJECT_ROOT, 'scripts', 'ghost-type.ps1');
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
});
