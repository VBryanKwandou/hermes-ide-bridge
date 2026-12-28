import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getRuntimePaths, loadConfig } from '../config.mjs';
import { listActiveIdeWindows, readFileTail, matchClaudeWindow } from '../discovery/windows.mjs';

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
  'claude-desktop': 'claude',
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

function normalizeFsPath(p) {
  return String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export async function findMatchingVscodeRelay({ workspace, title } = {}) {
  const ports = [];
  for (let p = 4791; p <= 4799; p += 1) ports.push(p);

  const [probeResults, wins] = await Promise.all([
    Promise.all(
      ports.map(async (port) => {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/health`, {
            signal: AbortSignal.timeout(500)
          });
          if (!res.ok) return null;
          const data = await res.json();
          if (!data || !data.ok) return null;
          return {
            port,
            url: `http://127.0.0.1:${port}`,
            folders: Array.isArray(data.folders) ? data.folders : [],
            tabLabels: Array.isArray(data.tabLabels) ? data.tabLabels : [],
            hasClaudeTerminal: Boolean(data.hasClaudeTerminal)
          };
        } catch {
          return null;
        }
      })
    ),
    listActiveIdeWindows().catch(() => [])
  ]);

  const relays = probeResults.filter(Boolean);
  if (relays.length === 0) return null;

  const normWs = normalizeFsPath(workspace);
  const wsBase = workspace ? path.basename(workspace).toLowerCase() : '';

  if (normWs || wsBase) {
    const byFolder = relays.find((r) =>
      r.folders.some((f) => {
        const nf = normalizeFsPath(f);
        if (!nf) return false;
        if (normWs && (nf === normWs || normWs.startsWith(`${nf}\\`) || nf.startsWith(`${normWs}\\`))) {
          return true;
        }
        if (wsBase && path.basename(f).toLowerCase() === wsBase) {
          return true;
        }
        return false;
      })
    );
    if (byFolder) return byFolder;
  }

  const titlePrefix = String(title || '').slice(0, 16).trim().toLowerCase();
  if (titlePrefix.length >= 6) {
    const byTab = relays.find((r) =>
      r.tabLabels.some((lbl) => String(lbl || '').toLowerCase().includes(titlePrefix))
    );
    if (byTab) return byTab;
  }

  const openVscCount = wins.filter((w) => w.provider === 'vscode').length;
  if (relays.length === 1 && openVscCount <= 1) {
    return relays[0];
  }

  return null;
}

export async function tryVscodeRelay({ target, prompt, workspace, title, relayUrl }) {
  try {
    let url = relayUrl ? String(relayUrl).replace(/\/+$/, '') : '';
    if (!url) {
      const matched = await findMatchingVscodeRelay({ workspace, title });
      if (!matched) return { ok: false };
      url = matched.url;
    }
    const res = await fetch(`${url}/dispatch`, {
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
  if (session.windowHwnd) {
    const exactHwnd = wins.find((w) => w.hwnd && w.hwnd === session.windowHwnd);
    if (exactHwnd) return exactHwnd;
  }
  const providerWins = wins.filter((w) => w.provider === session.provider);
  if (session.provider === 'claude-desktop') {
    if (session.windowPid) {
      const exactPid = providerWins.find((w) => w.pid === session.windowPid);
      if (exactPid) return exactPid;
    }
    return providerWins[0] || null;
  }
  if (session.provider === 'antigravity') {
    const sortedAg = [...providerWins].sort((a, b) => {
      const aMain = a.title.includes(' - ') ? 1 : 0;
      const bMain = b.title.includes(' - ') ? 1 : 0;
      if (bMain !== aMain) return bMain - aMain;
      return (b.width || 0) - (a.width || 0);
    });
    if (sortedAg.length > 0) return sortedAg[0];
  }
  if (session.provider === 'claude-code') {
    const vscWins = wins.filter((w) => w.provider === 'vscode');
    const matched = matchClaudeWindow(session, providerWins, vscWins);
    if (matched) return matched;
  }
  if (session.windowPid) {
    const exactPid = providerWins.find((w) => w.pid === session.windowPid);
    if (exactPid) return exactPid;
  }
  if (session.workspace) {
    const base = path.basename(session.workspace).toLowerCase();
    const byTitle = providerWins.find((w) => w.title.toLowerCase().includes(base));
    if (byTitle) return byTitle;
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

  const targetKind = options.targetKind || (
    session.provider === 'claude-desktop'
      ? 'claude-desktop'
      : (session.provider === 'claude-code' && targetWin.processName === 'Code')
        ? 'claude-vscode'
        : session.provider === 'vscode'
          ? 'vscode-copilot'
          : 'generic'
  );
  const sessionTitle = String(options.sessionTitle || session.title || '');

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
      '-TargetHwnd',
      String(targetWin.hwnd || 0),
      '-ProcessName',
      targetWin.processName || PROVIDER_PROCESS_NAMES[session.provider] || '',
      '-TargetKind',
      targetKind,
      '-SessionTitle',
      sessionTitle,
      '-PromptFile',
      promptFilePath,
      '-Shortcut',
      shortcut,
      '-TypingMode',
      typingMode,
      '-AutoSubmit',
      autoSubmit ? '1' : '0'
    ];
    if (options.postFocusUrl) {
      args.push('-PostFocusUrl', String(options.postFocusUrl));
      args.push('-PostFocusBody', String(options.postFocusBody || '{}'));
    }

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

    const viaParts = [];
    if (result.submittedVia) viaParts.push(`via ${result.submittedVia}`);
    if (result.uiaTarget) viaParts.push(`into ${result.uiaTarget}`);
    const viaDetail = viaParts.length > 0 ? ` (${viaParts.join(' ')})` : '';

    if (onEvent) {
      onEvent({
        type: 'ghost_typing',
        text: prompt,
        status: 'submitted',
        targetPid: result.pid,
        windowTitle: result.windowTitle,
        mode: result.mode,
        charsSent: result.charsSent,
        uiaTarget: result.uiaTarget || '',
        submittedVia: result.submittedVia || ''
      });
      onEvent({
        type: 'stream',
        chunk: `Prompt injected into ${result.windowTitle || session.providerName} (PID ${result.pid})${viaDetail} and queued in active chat.\n`
      });
    }

    if (options.fireAndForget) {
      return {
        transport: 'ui-ghost',
        reply: `Prompt injected into ${result.windowTitle || session.providerName} (PID ${result.pid})${viaDetail} via ${result.mode} mode.`,
        pid: result.pid,
        windowTitle: result.windowTitle,
        uiaTarget: result.uiaTarget || '',
        submittedVia: result.submittedVia || ''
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
      ? `Prompt injected into ${result.windowTitle} (PID ${result.pid})${viaDetail} and queued in active chat. Transcript grew by ${deltaBytes} bytes.`
      : `Prompt injected into ${result.windowTitle} (PID ${result.pid})${viaDetail} and queued in active chat.`;

    return {
      transport: 'ui-ghost',
      reply,
      pid: result.pid,
      windowTitle: result.windowTitle,
      uiaTarget: result.uiaTarget || '',
      submittedVia: result.submittedVia || '',
      transcriptDeltaBytes: deltaBytes
    };
  } finally {
    try {
      if (fs.existsSync(promptFilePath)) fs.unlinkSync(promptFilePath);
    } catch {}
  }
}
