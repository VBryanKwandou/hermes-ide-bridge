import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { detectBinaries, getRuntimePaths } from '../config.mjs';
import { readFileTail } from '../discovery/windows.mjs';

const ANSI_PATTERN = /\u001b\[[0-9;]*[A-Za-z]/g;

export function stripAnsi(text) {
  return String(text || '').replace(ANSI_PATTERN, '');
}

export function createSubscriptionEnv() {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.OPENAI_API_KEY;
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
}

function safeCwd(workspace) {
  if (workspace && typeof workspace === 'string' && fs.existsSync(workspace)) {
    try {
      if (fs.statSync(workspace).isDirectory()) return workspace;
    } catch {}
  }
  return os.homedir();
}

function isUuid(str) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ''));
}

function parseClaudeStreamLine(line) {
  let obj;
  try { obj = JSON.parse(line); } catch { return ''; }
  if (!obj || typeof obj !== 'object') return '';
  if (obj.type === 'result' && typeof obj.result === 'string') return obj.result;
  if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
    return obj.message.content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('');
  }
  if (obj.type === 'content_block_delta' && typeof obj.delta?.text === 'string') {
    return obj.delta.text;
  }
  return '';
}

function parseAgyStreamLine(line) {
  let obj;
  try { obj = JSON.parse(line); } catch { return line; }
  if (!obj || typeof obj !== 'object') return '';
  if (typeof obj.text === 'string') return obj.text;
  if (typeof obj.result === 'string') return obj.result;
  if (typeof obj.content === 'string') return obj.content;
  if (typeof obj.delta?.text === 'string') return obj.delta.text;
  if (Array.isArray(obj.message?.content)) {
    return obj.message.content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('');
  }
  return '';
}

function runProcess({ exe, args, cwd, stdinText, timeoutMs, signal, parseLine, onEvent }) {
  return new Promise((resolve, reject) => {
    let stdoutBuf = '';
    let stderrBuf = '';
    let lineRemainder = '';
    let finalText = '';
    let settled = false;

    const child = spawn(exe, args, {
      cwd,
      env: createSubscriptionEnv(),
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const timeoutHandle = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { child.kill(); } catch {}
        reject(new Error(`Native CLI timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }
    }, timeoutMs);

    const onAbort = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timeoutHandle);
        try { child.kill(); } catch {}
        reject(new Error('Dispatch cancelled.'));
      }
    };

    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout.on('data', (chunk) => {
      const str = stripAnsi(chunk.toString('utf8'));
      stdoutBuf += str;
      if (stdoutBuf.length > 512 * 1024) stdoutBuf = stdoutBuf.slice(-512 * 1024);

      if (parseLine) {
        lineRemainder += str;
        const parts = lineRemainder.split(/\r?\n/);
        lineRemainder = parts.pop() || '';
        for (const line of parts) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const extracted = parseLine(trimmed);
          if (extracted) {
            if (extracted.startsWith(finalText)) {
              const delta = extracted.slice(finalText.length);
              finalText = extracted;
              if (delta && onEvent) onEvent({ type: 'stream', chunk: delta });
            } else {
              finalText += (finalText ? '\n' : '') + extracted;
              if (onEvent) onEvent({ type: 'stream', chunk: `${extracted}\n` });
            }
          }
        }
      } else if (onEvent) {
        onEvent({ type: 'stream', chunk: str });
      }
    });

    child.stderr.on('data', (chunk) => {
      const str = stripAnsi(chunk.toString('utf8'));
      stderrBuf += str;
      if (stderrBuf.length > 64 * 1024) stderrBuf = stderrBuf.slice(-64 * 1024);
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      if (signal) signal.removeEventListener('abort', onAbort);

      if (parseLine && lineRemainder.trim()) {
        const extracted = parseLine(lineRemainder.trim());
        if (extracted) finalText += (finalText ? '\n' : '') + extracted;
      }

      const reply = (finalText || stdoutBuf).trim();
      if (code === 0) {
        resolve({ exitCode: code, reply, stderr: stderrBuf.trim() });
      } else {
        reject(new Error(stderrBuf.trim() || reply || `CLI exited with code ${code}`));
      }
    });

    if (stdinText !== undefined && stdinText !== null) {
      child.stdin.write(stdinText, 'utf8');
    }
    child.stdin.end();
  });
}

function findNewestVscodeSessionSize() {
  const { vscodeWorkspaceStorageDir } = getRuntimePaths();
  if (!fs.existsSync(vscodeWorkspaceStorageDir)) return { filePath: '', size: 0 };
  let newest = { filePath: '', size: 0, mtimeMs: 0 };
  try {
    for (const d of fs.readdirSync(vscodeWorkspaceStorageDir)) {
      const chatDir = path.join(vscodeWorkspaceStorageDir, d, 'chatSessions');
      if (!fs.existsSync(chatDir)) continue;
      for (const f of fs.readdirSync(chatDir)) {
        if (!f.endsWith('.jsonl') && !f.endsWith('.json')) continue;
        const fp = path.join(chatDir, f);
        try {
          const st = fs.statSync(fp);
          if (st.mtimeMs > newest.mtimeMs) {
            newest = { filePath: fp, size: st.size, mtimeMs: st.mtimeMs };
          }
        } catch {}
      }
    }
  } catch {}
  return newest;
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
    }
  });
}

export async function dispatchViaNativeCli({ session, prompt, options = {}, onEvent, signal }) {
  const bins = detectBinaries();
  const cwd = safeCwd(session.workspace);
  const timeoutMs = options.timeoutMs || 180000;

  if (session.provider === 'claude-code') {
    if (!bins.claude) throw new Error('claude.exe not found on this machine.');
    const args = [];
    if (isUuid(session.nativeSessionId)) {
      args.push('--resume', session.nativeSessionId);
    }
    args.push('-p', '--output-format', 'stream-json', '--verbose');
    try {
      const res = await runProcess({
        exe: bins.claude,
        args,
        cwd,
        stdinText: prompt,
        timeoutMs,
        signal,
        parseLine: parseClaudeStreamLine,
        onEvent
      });
      return { transport: 'native-cli', reply: res.reply, exitCode: res.exitCode };
    } catch (err) {
      if (args[0] === '--resume' && /no conversation|not found|invalid session/i.test(err.message)) {
        const res = await runProcess({
          exe: bins.claude,
          args: ['-p', '--output-format', 'stream-json', '--verbose'],
          cwd,
          stdinText: prompt,
          timeoutMs,
          signal,
          parseLine: parseClaudeStreamLine,
          onEvent
        });
        return { transport: 'native-cli', reply: res.reply, exitCode: res.exitCode };
      }
      throw err;
    }
  }

  if (session.provider === 'antigravity') {
    if (!bins.agy) throw new Error('agy.exe not found on this machine.');
    const canPassArg = prompt.length <= 6000;
    const baseArgs = ['--print', '--output-format', 'stream-json'];
    const resumeArgs = isUuid(session.nativeSessionId)
      ? ['--resume', session.nativeSessionId, ...baseArgs]
      : [...baseArgs];
    const runArgs = canPassArg ? [...resumeArgs, prompt] : resumeArgs;
    try {
      const res = await runProcess({
        exe: bins.agy,
        args: runArgs,
        cwd,
        stdinText: canPassArg ? null : prompt,
        timeoutMs,
        signal,
        parseLine: parseAgyStreamLine,
        onEvent
      });
      return { transport: 'native-cli', reply: res.reply, exitCode: res.exitCode };
    } catch (err) {
      if (resumeArgs[0] === '--resume' && /not found|unknown|conversation/i.test(err.message)) {
        const fallbackArgs = canPassArg ? [...baseArgs, prompt] : baseArgs;
        const res = await runProcess({
          exe: bins.agy,
          args: fallbackArgs,
          cwd,
          stdinText: canPassArg ? null : prompt,
          timeoutMs,
          signal,
          parseLine: parseAgyStreamLine,
          onEvent
        });
        return { transport: 'native-cli', reply: res.reply, exitCode: res.exitCode };
      }
      throw err;
    }
  }

  if (session.provider === 'kiro') {
    if (!bins.kiroCli) throw new Error('kiro-cli.exe not found on this machine.');
    const baseArgs = ['chat', '--no-interactive', '--trust-all-tools'];
    const withResume = session.nativeSessionId && !session.nativeSessionId.startsWith('window-')
      ? [...baseArgs, '--resume-id', session.nativeSessionId, prompt]
      : [...baseArgs, prompt];
    try {
      const res = await runProcess({
        exe: bins.kiroCli,
        args: withResume,
        cwd,
        stdinText: null,
        timeoutMs,
        signal,
        parseLine: null,
        onEvent
      });
      return { transport: 'native-cli', reply: res.reply, exitCode: res.exitCode };
    } catch (err) {
      if (withResume.includes('--resume-id')) {
        const res = await runProcess({
          exe: bins.kiroCli,
          args: [...baseArgs, prompt],
          cwd,
          stdinText: null,
          timeoutMs,
          signal,
          parseLine: null,
          onEvent
        });
        return { transport: 'native-cli', reply: res.reply, exitCode: res.exitCode };
      }
      throw err;
    }
  }

  if (session.provider === 'vscode') {
    if (!bins.code) throw new Error('code.cmd not found on this machine.');
    const pre = findNewestVscodeSessionSize();
    const cmdExe = process.env.ComSpec || 'cmd.exe';
    const cmdLine = `"${bins.code}" chat -m agent -r -`;

    await runProcess({
      exe: cmdExe,
      args: ['/d', '/s', '/c', cmdLine],
      cwd,
      stdinText: prompt,
      timeoutMs: 30000,
      signal,
      parseLine: null,
      onEvent
    });

    if (options.fireAndForget) {
      return { transport: 'native-cli', reply: 'Prompt submitted to VS Code Copilot Chat.', exitCode: 0 };
    }

    const settleTimeoutMs = options.settleTimeoutMs || 60000;
    const start = Date.now();
    let watchedFile = pre.filePath;
    let lastSize = pre.size;
    let lastGrowthAt = 0;

    while (Date.now() - start < settleTimeoutMs) {
      if (signal?.aborted) break;
      if (options.shouldStopWaiting && options.shouldStopWaiting()) break;
      await sleep(1000, signal);
      const cur = findNewestVscodeSessionSize();
      if (cur.filePath && (cur.filePath !== watchedFile || cur.size > lastSize)) {
        watchedFile = cur.filePath;
        lastSize = cur.size;
        lastGrowthAt = Date.now();
        if (onEvent) {
          onEvent({ type: 'stream', chunk: `[VS Code chat updated: ${path.basename(watchedFile)}]\n` });
        }
      }
      if (lastGrowthAt > 0 && Date.now() - lastGrowthAt >= 4500) break;
    }

    let summary = 'Prompt dispatched to active VS Code Copilot Chat session.';
    if (watchedFile && fs.existsSync(watchedFile) && lastGrowthAt > 0) {
      const tail = readFileTail(watchedFile, 8192);
      if (tail.text.trim()) {
        summary = `VS Code Copilot Chat updated (${lastSize} bytes).`;
      }
    }
    return { transport: 'native-cli', reply: summary, exitCode: 0 };
  }

  throw new Error(`Native CLI transport is not available for ${session.providerName}. Use ui-ghost transport.`);
}
