import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(MODULE_DIR, '..');

export function getRuntimePaths() {
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const stateDir = path.join(home, '.hermes-ide-bridge');

  return {
    home,
    localAppData,
    appData,
    stateDir,
    configFile: path.join(stateDir, 'config.json'),
    runsFile: path.join(stateDir, 'runs.json'),
    projectRoot: PROJECT_ROOT,
    uiDir: path.join(PROJECT_ROOT, 'ui'),
    ghostScript: path.join(PROJECT_ROOT, 'scripts', 'ghost-type.ps1'),
    mcpScript: path.join(PROJECT_ROOT, 'bin', 'mcp-server.mjs'),
    hermesConfig: path.join(localAppData, 'hermes', 'config.yaml'),
    openclawConfig: path.join(home, '.openclaw', 'openclaw.json'),
    claudeProjectsDir: path.join(home, '.claude', 'projects'),
    antigravityBrainDir: path.join(home, '.gemini', 'antigravity', 'brain'),
    vscodeWorkspaceStorageDir: path.join(appData, 'Code', 'User', 'workspaceStorage'),
    cursorGlobalDb: path.join(appData, 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
    cursorWorkspaceStorageDir: path.join(appData, 'Cursor', 'User', 'workspaceStorage'),
    kiroSessionsDir: path.join(home, '.kiro', 'sessions'),
    kiroSpecSessionsDir: path.join(home, '.kiro', 'spec-sessions')
  };
}

export const DEFAULT_CONFIG = Object.freeze({
  host: '127.0.0.1',
  port: 4789,
  defaultTransport: 'auto',
  pollIntervalMs: 12000,
  ghostTypingMode: 'paste',
  ghostAutoSubmit: true,
  ghostShortcutMode: 'none',
  guardrails: {
    autoLoop: true,
    noHallucination: true,
    strictDiff: true,
    scopeLock: true,
    maxRetries: 3
  },
  sessionVerifyCmds: {},
  sessionTransports: {}
});

function mergeConfig(base, patch) {
  const next = {
    ...base,
    guardrails: { ...base.guardrails },
    sessionVerifyCmds: { ...base.sessionVerifyCmds },
    sessionTransports: { ...base.sessionTransports }
  };

  if (!patch || typeof patch !== 'object') return next;

  if (typeof patch.port === 'number' && Number.isInteger(patch.port) && patch.port > 0 && patch.port < 65536) {
    next.port = patch.port;
  }
  if (patch.defaultTransport === 'auto' || patch.defaultTransport === 'native-cli' || patch.defaultTransport === 'ui-ghost') {
    next.defaultTransport = patch.defaultTransport;
  }
  if (typeof patch.pollIntervalMs === 'number' && patch.pollIntervalMs >= 1500 && patch.pollIntervalMs <= 60000) {
    next.pollIntervalMs = Math.round(patch.pollIntervalMs);
  }
  if (patch.ghostTypingMode === 'paste' || patch.ghostTypingMode === 'keystroke') {
    next.ghostTypingMode = patch.ghostTypingMode;
  }
  if (typeof patch.ghostAutoSubmit === 'boolean') {
    next.ghostAutoSubmit = patch.ghostAutoSubmit;
  }
  if (patch.ghostShortcutMode === 'none' || patch.ghostShortcutMode === 'ctrl+l' || patch.ghostShortcutMode === 'ctrl+alt+i') {
    next.ghostShortcutMode = patch.ghostShortcutMode;
  }
  if (patch.guardrails && typeof patch.guardrails === 'object') {
    for (const key of ['autoLoop', 'noHallucination', 'strictDiff', 'scopeLock']) {
      if (typeof patch.guardrails[key] === 'boolean') {
        next.guardrails[key] = patch.guardrails[key];
      }
    }
    if (typeof patch.guardrails.maxRetries === 'number' && Number.isInteger(patch.guardrails.maxRetries)) {
      next.guardrails.maxRetries = Math.max(1, Math.min(8, patch.guardrails.maxRetries));
    }
  }
  if (patch.sessionVerifyCmds && typeof patch.sessionVerifyCmds === 'object') {
    for (const [sid, cmd] of Object.entries(patch.sessionVerifyCmds)) {
      if (typeof sid === 'string' && typeof cmd === 'string') {
        const trimmed = cmd.trim();
        if (trimmed) next.sessionVerifyCmds[sid] = trimmed;
        else delete next.sessionVerifyCmds[sid];
      }
    }
  }
  if (patch.sessionTransports && typeof patch.sessionTransports === 'object') {
    for (const [sid, mode] of Object.entries(patch.sessionTransports)) {
      if (typeof sid === 'string' && (mode === 'auto' || mode === 'native-cli' || mode === 'ui-ghost')) {
        next.sessionTransports[sid] = mode;
      }
    }
  }

  return next;
}

export function loadConfig() {
  const { configFile } = getRuntimePaths();
  try {
    if (!fs.existsSync(configFile)) {
      return mergeConfig(DEFAULT_CONFIG, {});
    }
    const raw = fs.readFileSync(configFile, 'utf8');
    const parsed = JSON.parse(raw);
    return mergeConfig(DEFAULT_CONFIG, parsed);
  } catch {
    return mergeConfig(DEFAULT_CONFIG, {});
  }
}

export function saveConfig(patch) {
  const { stateDir, configFile } = getRuntimePaths();
  const current = loadConfig();
  const next = mergeConfig(current, patch);
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function findOnPath(commandName) {
  try {
    const out = execFileSync('where.exe', [commandName], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2500
    });
    const first = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && fs.existsSync(line));
    return first || null;
  } catch {
    return null;
  }
}

function resolveBinary(commandNames, candidatePaths) {
  for (const candidate of candidatePaths) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  for (const name of commandNames) {
    const found = findOnPath(name);
    if (found) return found;
  }
  return null;
}

function parseSemverParts(verStr) {
  const m = String(verStr || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemverDesc(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return b[i] - a[i];
  }
  return 0;
}

function findLatestVscodeClaudeBinary(home) {
  const extRoot = path.join(home, '.vscode', 'extensions');
  if (!fs.existsSync(extRoot)) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(extRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const matches = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('anthropic.claude-code-')) continue;
    const binPath = path.join(extRoot, entry.name, 'resources', 'native-binary', 'claude.exe');
    if (fs.existsSync(binPath)) {
      matches.push({ binPath, ver: parseSemverParts(entry.name) });
    }
  }
  matches.sort((a, b) => compareSemverDesc(a.ver, b.ver));
  return matches.map((m) => m.binPath);
}

let cachedBinaries = null;
let cachedBinariesAt = 0;

export function detectBinaries(force = false) {
  if (!force && cachedBinaries && Date.now() - cachedBinariesAt < 600000) {
    return cachedBinaries;
  }
  const { home, localAppData } = getRuntimePaths();
  cachedBinaries = {
    claude: resolveBinary(['claude.exe', 'claude'], [
      ...findLatestVscodeClaudeBinary(home),
      path.join(home, '.local', 'bin', 'claude.exe')
    ]),
    agy: resolveBinary(['agy.exe', 'agy'], [
      path.join(localAppData, 'agy', 'bin', 'agy.exe')
    ]),
    code: resolveBinary(['code.cmd', 'code'], [
      path.join(localAppData, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd')
    ]),
    cursor: resolveBinary(['cursor.cmd', 'cursor'], [
      path.join(localAppData, 'Programs', 'cursor', 'resources', 'app', 'bin', 'cursor.cmd')
    ]),
    kiro: resolveBinary(['kiro.cmd', 'kiro'], [
      path.join(localAppData, 'Programs', 'Kiro', 'bin', 'kiro.cmd')
    ]),
    kiroCli: resolveBinary(['kiro-cli.exe', 'kiro-cli'], [
      path.join(localAppData, 'Kiro-Cli', 'kiro-cli.exe')
    ])
  };
  cachedBinariesAt = Date.now();
  return cachedBinaries;
}
