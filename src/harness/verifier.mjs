import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'target', '.next', '__pycache__', '.venv', 'venv']);

export function detectDefaultVerifyCmd(workspacePath) {
  if (!workspacePath || !fs.existsSync(workspacePath)) return '';
  try {
    if (!fs.statSync(workspacePath).isDirectory()) return '';
  } catch {
    return '';
  }

  const pkgPath = path.join(workspacePath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg.scripts || {};
      if (scripts.test && !/no test specified/i.test(String(scripts.test))) return 'npm test';
      if (scripts.typecheck) return 'npm run typecheck';
      if (scripts.lint) return 'npm run lint';
      if (scripts.build) return 'npm run build';
    } catch {}
  }

  if (fs.existsSync(path.join(workspacePath, 'Cargo.toml'))) return 'cargo test';
  if (fs.existsSync(path.join(workspacePath, 'pyproject.toml')) || fs.existsSync(path.join(workspacePath, 'pytest.ini'))) {
    return 'pytest';
  }
  if (fs.existsSync(path.join(workspacePath, 'prisma', 'schema.prisma'))) return 'npx prisma validate';

  return '';
}

function scanShallowFiles(root, dir = root, depth = 0, out = new Map()) {
  if (depth > 3 || out.size > 600) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanShallowFiles(root, full, depth + 1, out);
    } else if (entry.isFile()) {
      try {
        const st = fs.statSync(full);
        const rel = path.relative(root, full).replace(/\\/g, '/');
        out.set(rel, { size: st.size, mtimeMs: st.mtimeMs });
      } catch {}
    }
  }
  return out;
}

async function isGitRepo(workspacePath) {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: workspacePath,
      timeout: 10000,
      windowsHide: true
    });
    return stdout.trim() === 'true';
  } catch {
    return false;
  }
}

async function getGitDiffStats(workspacePath) {
  const [statusRes, numstatRes] = await Promise.all([
    execFileAsync('git', ['status', '--porcelain'], { cwd: workspacePath, timeout: 15000, windowsHide: true }),
    execFileAsync('git', ['diff', '--numstat'], { cwd: workspacePath, timeout: 15000, windowsHide: true })
  ]);

  const statusMap = new Map();
  for (const line of String(statusRes.stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const code = line.slice(0, 2).trim() || 'M';
    const file = line.slice(3).trim().replace(/\\/g, '/');
    if (file) statusMap.set(file, code);
  }

  const numMap = new Map();
  for (const line of String(numstatRes.stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const added = parts[0] === '-' ? 0 : Number(parts[0]) || 0;
    const removed = parts[1] === '-' ? 0 : Number(parts[1]) || 0;
    const file = parts[2].trim().replace(/\\/g, '/');
    numMap.set(file, { added, removed });
  }

  const allFiles = new Set([...statusMap.keys(), ...numMap.keys()]);
  const changedFiles = [];
  let totalAdded = 0;
  let totalRemoved = 0;

  for (const file of allFiles) {
    const stat = numMap.get(file) || { added: 0, removed: 0 };
    totalAdded += stat.added;
    totalRemoved += stat.removed;
    changedFiles.push({
      file,
      status: statusMap.get(file) || 'M',
      added: stat.added,
      removed: stat.removed
    });
  }

  return { isGit: true, changedFiles, totalAdded, totalRemoved };
}

export async function captureWorkspaceSnapshot(workspacePath) {
  if (!workspacePath || !fs.existsSync(workspacePath)) {
    return { isGit: false, valid: false, files: new Map(), git: null };
  }
  const git = await isGitRepo(workspacePath);
  if (git) {
    try {
      const stats = await getGitDiffStats(workspacePath);
      return { isGit: true, valid: true, files: null, git: stats };
    } catch {}
  }
  return { isGit: false, valid: true, files: scanShallowFiles(workspacePath), git: null };
}

export async function computeWorkspaceDiff(workspacePath, beforeSnapshot) {
  if (!workspacePath || !fs.existsSync(workspacePath) || !beforeSnapshot?.valid) {
    return { isGit: false, changedFiles: [], totalAdded: 0, totalRemoved: 0, summary: 'No workspace diff' };
  }

  if (beforeSnapshot.isGit) {
    try {
      const after = await getGitDiffStats(workspacePath);
      const summary = after.changedFiles.length > 0
        ? `${after.changedFiles.length} file(s) changed (+${after.totalAdded} -${after.totalRemoved})`
        : 'No git changes detected';
      return { ...after, summary };
    } catch {}
  }

  const afterFiles = scanShallowFiles(workspacePath);
  const changedFiles = [];
  const beforeFiles = beforeSnapshot.files || new Map();

  for (const [file, info] of afterFiles.entries()) {
    const prev = beforeFiles.get(file);
    if (!prev) {
      changedFiles.push({ file, status: 'A', added: 0, removed: 0 });
    } else if (prev.mtimeMs !== info.mtimeMs || prev.size !== info.size) {
      changedFiles.push({ file, status: 'M', added: 0, removed: 0 });
    }
  }
  for (const file of beforeFiles.keys()) {
    if (!afterFiles.has(file)) {
      changedFiles.push({ file, status: 'D', added: 0, removed: 0 });
    }
  }

  const summary = changedFiles.length > 0
    ? `${changedFiles.length} file(s) modified`
    : 'No file changes detected';
  return { isGit: false, changedFiles, totalAdded: 0, totalRemoved: 0, summary };
}

export function runLocalVerifier({ workspacePath, command, timeoutMs = 120000, onOutput, signal }) {
  const trimmed = String(command || '').trim();
  if (!trimmed) {
    return Promise.resolve({
      skipped: true,
      passed: true,
      exitCode: 0,
      output: 'No verifier command configured.',
      durationMs: 0
    });
  }

  if (!workspacePath || !fs.existsSync(workspacePath)) {
    return Promise.resolve({
      skipped: true,
      passed: false,
      exitCode: 1,
      output: `Workspace directory not found: ${workspacePath || '(empty)'}`,
      durationMs: 0
    });
  }

  const startedAt = Date.now();
  const maxBytes = 256 * 1024;
  const cmdExe = process.env.ComSpec || 'cmd.exe';

  return new Promise((resolve) => {
    let output = '';
    let settled = false;

    const child = spawn(cmdExe, ['/d', '/s', '/c', trimmed], {
      cwd: workspacePath,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({
        skipped: false,
        passed: exitCode === 0,
        exitCode: typeof exitCode === 'number' ? exitCode : 1,
        output: output.trim(),
        durationMs: Date.now() - startedAt
      });
    };

    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      output += `\nVerifier timed out after ${Math.round(timeoutMs / 1000)}s.`;
      finish(124);
    }, timeoutMs);

    const onAbort = () => {
      try { child.kill(); } catch {}
      output += '\nVerifier cancelled.';
      finish(130);
    };

    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const append = (chunk) => {
      const text = chunk.toString('utf8');
      if (output.length < maxBytes) {
        output += text.slice(0, maxBytes - output.length);
      }
      if (onOutput) onOutput(text);
    };

    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (err) => {
      output += `\n${err.message}`;
      finish(1);
    });
    child.on('close', (code) => finish(code));
  });
}
