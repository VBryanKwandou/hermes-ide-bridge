import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getRuntimePaths, loadConfig } from '../config.mjs';
import { listActiveIdeWindows, readFileTail } from '../discovery/windows.mjs';

const execFileAsync = promisify(execFile);

let uiGhostChain = Promise.resolve();
function withUiGhostLock(fn) {
  const next = uiGhostChain.then(fn, fn);
  uiGhostChain = next.then(() => {}, () => {});
  return next;
}

const PROVIDER_PROCESS_NAMES = {
  antigravity: 'Antigravity IDE',
  vscode: 'Code',
  cursor: 'Cursor',
  kiro: 'Kiro',
  'claude-code': 'WindowsTerminal'
};

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
    }
  });
}

export async function tryVscodeRelay({ target, prompt, workspace }) {
  try {
    const res = await fetch('http://127.0.0.1:4791/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, prompt, workspace: workspace || '' }),
      signal: AbortSignal.timeout(2500)
    });
    if (!res.ok) return { ok: false, status: res.status };
    const data = await res.json();
    return data && typeof data === 'object' ? data : { ok: false };
  } catch {
    return { ok: false };
  }
}

async function resolveWindowForSession(session) {
  const wins = await listActiveIdeWindows();
  if (session.windowPid) {
    const exactPid = wins.find((w) => w.pid === session.windowPid);
    if (exactPid) return exactPid;
  }
  const providerWins = wins.filter((w) => w.provider === session.provider);
  if (session.workspace) {
    const base = path.basename(session.workspace).toLowerCase();
    const byTitle = providerWins.find((w) => w.title.toLowerCase().includes(base));
    if (byTitle) return byTitle;
    if (session.provider === 'claude-code') {
      const codeWin = wins.find((w) => w.provider === 'vscode' && w.title.toLowerCase().includes(base));
      if (codeWin) return codeWin;
    }
  }
  return providerWins[0] || null;
}

export async function dispatchViaUiGhost({ session, prompt, options = {}, onEvent, signal }) {
  const cfg = loadConfig();
  const { ghostScript } = getRuntimePaths();

  if (!fs.existsSync(ghostScript)) {
    throw new Error(`Ghost-type script missing at ${ghostScript}`);
  }

  const targetWin = await resolveWindowForSession(session);
  if (!targetWin) {
    throw new Error(
      `No open ${session.providerName} window detected. Open ${session.providerName} first or switch transport to native-cli.`
    );
  }

  const typingMode = options.typingMode || cfg.ghostTypingMode || 'paste';
  let shortcut = options.shortcut || cfg.ghostShortcutMode || 'none';
  if (!options.shortcut && shortcut === 'none' && session.provider === 'vscode') {
    shortcut = 'ctrl+alt+i';
  }
  const autoSubmit = typeof options.autoSubmit === 'boolean' ? options.autoSubmit : Boolean(cfg.ghostAutoSubmit);

  const preSize = session.sourcePath && fs.existsSync(session.sourcePath)
    ? fs.statSync(session.sourcePath).size
    : 0;

  const uniqueId = crypto.randomBytes(8).toString('hex');
  const promptFilePath = path.join(os.tmpdir(), `hermes-ghost-${uniqueId}.utf8`);

  if (onEvent) {
    onEvent({ type: 'ghost_typing', text: prompt, status: 'injecting', targetPid: targetWin.pid, windowTitle: targetWin.title });
  }

  try {
    fs.writeFileSync(promptFilePath, prompt, 'utf8');
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-STA',
      '-File',
      ghostScript,
      '-TargetPid',
      String(targetWin.pid),
      '-ProcessName',
      targetWin.processName || PROVIDER_PROCESS_NAMES[session.provider] || '',
      '-PromptFile',
      promptFilePath,
      '-Shortcut',
      shortcut,
      '-TypingMode',
      typingMode,
      '-AutoSubmit',
      autoSubmit ? '1' : '0'
    ];

    let stdout = '';
    try {
      const execRes = await withUiGhostLock(() =>
        execFileAsync('powershell.exe', args, {
          timeout: 45000,
          windowsHide: true,
          maxBuffer: 256 * 1024
        })
      );
      stdout = execRes.stdout || '';
    } catch (err) {
      if (err && (err.killed || err.signal === 'SIGTERM')) {
        throw new Error('UI ghost-typing timed out after 45s.');
      }
      const errLastLine = String(err?.stdout || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .pop();
      if (errLastLine) {
        let parsed = null;
        try {
          parsed = JSON.parse(errLastLine);
        } catch {}
        if (parsed && parsed.error) {
          throw new Error(String(parsed.error));
        }
      }
      throw new Error(String(err?.stderr || err?.message || 'UI ghost typing failed.').trim());
    }

    const lastLine = String(stdout || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .pop();

    let result = { ok: false, error: 'Empty response from ghost-type helper.' };
    if (lastLine) {
      try {
        result = JSON.parse(lastLine);
      } catch {
        result = { ok: false, error: `Unexpected ghost-type output: ${lastLine}` };
      }
    }

    if (!result.ok) {
      throw new Error(result.error || 'UI ghost typing failed.');
    }

    if (onEvent) {
      onEvent({
        type: 'ghost_typing',
        text: prompt,
        status: 'submitted',
        targetPid: result.pid,
        windowTitle: result.windowTitle,
        mode: result.mode,
        charsSent: result.charsSent
      });
      onEvent({
        type: 'stream',
        chunk: `Prompt injected into ${result.windowTitle || session.providerName} (PID ${result.pid}) and queued in active chat.\n`
      });
    }

    if (options.fireAndForget) {
      return {
        transport: 'ui-ghost',
        reply: `Prompt injected into ${result.windowTitle || session.providerName} (PID ${result.pid}) via ${result.mode} mode.`,
        pid: result.pid,
        windowTitle: result.windowTitle
      };
    }

    const settleTimeoutMs = options.settleTimeoutMs || 15000;
    const settleQuietMs = 3500;
    const startTime = Date.now();
    let lastSize = preSize;
    let lastGrowthAt = 0;

    while (Date.now() - startTime < settleTimeoutMs) {
      if (signal?.aborted) break;
      if (options.shouldStopWaiting && options.shouldStopWaiting()) break;
      await sleep(1000, signal);

      if (session.sourcePath && fs.existsSync(session.sourcePath)) {
        try {
          const st = fs.statSync(session.sourcePath);
          if (st.size > lastSize) {
            lastSize = st.size;
            lastGrowthAt = Date.now();
            const tail = readFileTail(session.sourcePath, 8192);
            const snippet = tail.text.split('\n').filter(Boolean).slice(-1)[0] || '';
            if (onEvent && snippet) {
              onEvent({ type: 'stream', chunk: `[Session file updated +${st.size - preSize}B]\n` });
            }
          }
        } catch {}
      }

      if (lastGrowthAt > 0 && Date.now() - lastGrowthAt >= settleQuietMs) {
        break;
      }
    }

    const deltaBytes = Math.max(0, lastSize - preSize);
    const reply = deltaBytes > 0
      ? `Prompt injected into ${result.windowTitle} (PID ${result.pid}) and queued in active chat. Transcript grew by ${deltaBytes} bytes.`
      : `Prompt injected into ${result.windowTitle} (PID ${result.pid}) and queued in active chat.`;

    return {
      transport: 'ui-ghost',
      reply,
      pid: result.pid,
      windowTitle: result.windowTitle,
      transcriptDeltaBytes: deltaBytes
    };
  } finally {
    try {
      if (fs.existsSync(promptFilePath)) fs.unlinkSync(promptFilePath);
    } catch {}
  }
}
