import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'target',
  '.next',
  '__pycache__',
  '.venv',
  'venv',
  '.dart_tool'
]);

function isSensitiveName(name) {
  const lower = String(name || '').toLowerCase();
  if (lower === '.env' || lower.startsWith('.env.')) {
    return lower !== '.env.example';
  }
  if (lower.endsWith('.pem') || lower.endsWith('.key') || lower.endsWith('.pfx') || lower.endsWith('.p12')) {
    return true;
  }
  if (lower === 'id_rsa' || lower === 'id_ed25519' || lower === 'credentials.json') {
    return true;
  }
  return false;
}

export function resolveSafeWorkspacePath(workspaceRoot, relativePath) {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
    const err = new Error('Workspace directory does not exist.');
    err.statusCode = 404;
    throw err;
  }
  if (!relativePath || typeof relativePath !== 'string') {
    const err = new Error('Relative file path is required.');
    err.statusCode = 400;
    throw err;
  }
  const normalizedRoot = path.resolve(workspaceRoot);
  const candidate = path.resolve(normalizedRoot, relativePath);
  const prefix = normalizedRoot.endsWith(path.sep) ? normalizedRoot : normalizedRoot + path.sep;
  if (!candidate.toLowerCase().startsWith(prefix.toLowerCase())) {
    const err = new Error('Path traversal outside workspace root is forbidden.');
    err.statusCode = 403;
    throw err;
  }

  const relParts = path.relative(normalizedRoot, candidate).split(path.sep);
  for (const part of relParts) {
    if (SKIP_DIRS.has(part) || isSensitiveName(part)) {
      const err = new Error('Access to sensitive or ignored path is forbidden.');
      err.statusCode = 403;
      throw err;
    }
  }
  return candidate;
}

function detectLanguage(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.js': 'JavaScript',
    '.mjs': 'JavaScript',
    '.cjs': 'JavaScript',
    '.ts': 'TypeScript',
    '.tsx': 'TypeScript',
    '.jsx': 'JavaScript',
    '.json': 'JSON',
    '.md': 'Markdown',
    '.py': 'Python',
    '.rs': 'Rust',
    '.go': 'Go',
    '.java': 'Java',
    '.cs': 'C#',
    '.html': 'HTML',
    '.css': 'CSS',
    '.yaml': 'YAML',
    '.yml': 'YAML',
    '.toml': 'TOML',
    '.prisma': 'Prisma',
    '.sql': 'SQL',
    '.ps1': 'PowerShell',
    '.sh': 'Shell'
  };
  return map[ext] || 'Text';
}

async function getGitStatusMap(workspaceRoot) {
  const map = new Map();
  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain'], {
      cwd: workspaceRoot,
      timeout: 3500,
      windowsHide: true
    });
    for (const line of String(stdout || '').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const code = line.slice(0, 2).trim();
      const rel = line.slice(3).trim().replace(/\\/g, '/');
      if (rel) map.set(rel, code.includes('?') ? '?' : code.includes('A') ? 'A' : 'M');
    }
  } catch {}
  return map;
}

function walkTree(root, dir, depth, maxFiles, gitStatus, out) {
  if (depth > 4 || out.length >= maxFiles) return;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  for (const entry of entries) {
    if (out.length >= maxFiles) return;
    if (SKIP_DIRS.has(entry.name) || isSensitiveName(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTree(root, full, depth + 1, maxFiles, gitStatus, out);
    } else if (entry.isFile()) {
      const rel = path.relative(root, full).replace(/\\/g, '/');
      out.push({
        path: rel,
        name: entry.name,
        status: gitStatus.get(rel) || ''
      });
    }
  }
}

export async function listWorkspaceFiles(workspaceRoot, maxFiles = 200) {
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
    return { workspace: workspaceRoot || '', files: [] };
  }
  const normalizedRoot = path.resolve(workspaceRoot);
  const gitStatus = await getGitStatusMap(normalizedRoot);
  const files = [];
  walkTree(normalizedRoot, normalizedRoot, 0, maxFiles, gitStatus, files);
  files.sort((a, b) => {
    const aMod = a.status ? 0 : 1;
    const bMod = b.status ? 0 : 1;
    if (aMod !== bMod) return aMod - bMod;
    return a.path.localeCompare(b.path);
  });
  return { workspace: normalizedRoot, files };
}

async function getAddedLineNumbers(workspaceRoot, relativePath) {
  const added = new Set();
  try {
    const { stdout } = await execFileAsync('git', ['diff', '--unified=0', '--', relativePath], {
      cwd: workspaceRoot,
      timeout: 3500,
      windowsHide: true,
      maxBuffer: 512 * 1024
    });
    let currentLine = 0;
    for (const line of String(stdout || '').split(/\r?\n/)) {
      const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
      if (hunk) {
        currentLine = Number(hunk[1]) || 0;
        continue;
      }
      if (line.startsWith('+') && !line.startsWith('+++')) {
        if (currentLine > 0) added.add(currentLine);
        currentLine += 1;
      }
    }
  } catch {}
  return added;
}

export async function readWorkspaceFileWithDiff(workspaceRoot, relativePath) {
  const target = resolveSafeWorkspacePath(workspaceRoot, relativePath);
  if (!fs.existsSync(target)) {
    const err = new Error('File not found.');
    err.statusCode = 404;
    throw err;
  }
  const stat = fs.statSync(target);
  if (!stat.isFile()) {
    const err = new Error('Target is not a file.');
    err.statusCode = 400;
    throw err;
  }
  if (stat.size > 512 * 1024) {
    const err = new Error('File exceeds 512KB viewer limit.');
    err.statusCode = 413;
    throw err;
  }

  const rawBuf = fs.readFileSync(target);
  const checkLen = Math.min(4096, rawBuf.length);
  for (let i = 0; i < checkLen; i += 1) {
    if (rawBuf[i] === 0) {
      const err = new Error('Binary file cannot be displayed.');
      err.statusCode = 415;
      throw err;
    }
  }

  const text = rawBuf.toString('utf8');
  const normRel = path.relative(path.resolve(workspaceRoot), target).replace(/\\/g, '/');
  const addedLines = await getAddedLineNumbers(path.resolve(workspaceRoot), normRel);
  const rawLines = text.split(/\r?\n/);

  return {
    path: normRel,
    language: detectLanguage(target),
    size: stat.size,
    lines: rawLines.map((lineText, idx) => ({
      num: idx + 1,
      text: lineText,
      add: addedLines.has(idx + 1)
    }))
  };
}
