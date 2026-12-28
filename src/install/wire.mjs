import fs from 'node:fs';
import path from 'node:path';
import { getRuntimePaths } from '../config.mjs';

function timestampSuffix() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function makeBackup(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const backupPath = `${filePath}.bak.${timestampSuffix()}`;
  fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

export function buildMcpSnippet(mcpScriptPath) {
  return {
    mcpServers: {
      'hermes-ide-bridge': {
        command: process.execPath,
        args: [mcpScriptPath]
      }
    }
  };
}

export function getVscodeRelayPaths() {
  const paths = getRuntimePaths();
  const sourceDir = path.join(paths.projectRoot, 'vscode-relay');
  const targetDir = path.join(paths.home, '.vscode', 'extensions', 'hermes.vscode-relay-1.0.0');
  return { sourceDir, targetDir };
}

export async function isVscodeRelayRunning() {
  try {
    const res = await fetch('http://127.0.0.1:4791/health', {
      signal: AbortSignal.timeout(800)
    });
    return res.ok;
  } catch {
    return false;
  }
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(srcPath, destPath);
    else if (entry.isFile()) fs.copyFileSync(srcPath, destPath);
  }
}

function parseKeybindingsJsonc(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    const stripped = trimmed
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,\s*([}\]])/g, '$1');
    const parsed = JSON.parse(stripped);
    return Array.isArray(parsed) ? parsed : [];
  }
}

export function wireVscodeKeybinding({ keybindingsPath } = {}) {
  const { appData } = getRuntimePaths();
  const targetPath = keybindingsPath || path.join(appData, 'Code', 'User', 'keybindings.json');
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const backupPath = makeBackup(targetPath);

  let items = [];
  if (fs.existsSync(targetPath)) {
    const raw = fs.readFileSync(targetPath, 'utf8');
    items = parseKeybindingsJsonc(raw);
  }

  const alreadyExists = items.some(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      String(entry.key || '').toLowerCase() === 'ctrl+alt+shift+y' &&
      String(entry.command || '') === 'claude-vscode.focus'
  );

  if (!alreadyExists) {
    items.push({
      key: 'ctrl+alt+shift+y',
      command: 'claude-vscode.focus',
      args: 'fromElsewhere'
    });
    fs.writeFileSync(targetPath, `${JSON.stringify(items, null, 2)}\n`, 'utf8');
  }

  return { ok: true, keybindingsPath: targetPath, backupPath, added: !alreadyExists };
}

export function installVscodeRelay() {
  const { sourceDir, targetDir } = getVscodeRelayPaths();
  if (!fs.existsSync(sourceDir)) {
    throw new Error(`VS Code relay source directory missing at ${sourceDir}`);
  }
  if (fs.existsSync(targetDir)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
  copyDirRecursive(sourceDir, targetDir);

  let antigravityTargetDir = null;
  const { home } = getRuntimePaths();
  const agExtRoot = path.join(home, '.antigravity-ide', 'extensions');
  if (fs.existsSync(agExtRoot)) {
    antigravityTargetDir = path.join(agExtRoot, 'hermes.vscode-relay-1.0.0');
    if (fs.existsSync(antigravityTargetDir)) {
      fs.rmSync(antigravityTargetDir, { recursive: true, force: true });
    }
    copyDirRecursive(sourceDir, antigravityTargetDir);
  }

  let keybindingWired = false;
  let keybindingsPath = null;
  try {
    const kbRes = wireVscodeKeybinding();
    keybindingWired = Boolean(kbRes.ok);
    keybindingsPath = kbRes.keybindingsPath;
  } catch {}

  return { ok: true, sourceDir, targetDir, antigravityTargetDir, keybindingWired, keybindingsPath, port: 4791 };
}

export function getIntegrationStatus({ port = 4789 } = {}) {
  const paths = getRuntimePaths();
  const relay = getVscodeRelayPaths();
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  let hermesWired = false;
  if (fs.existsSync(paths.hermesConfig)) {
    try {
      const content = fs.readFileSync(paths.hermesConfig, 'utf8');
      hermesWired = content.includes('hermes-ide-bridge');
    } catch {}
  }

  let openclawWired = false;
  if (fs.existsSync(paths.openclawConfig)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(paths.openclawConfig, 'utf8'));
      openclawWired = Boolean(parsed?.models?.providers?.['hermes-ide-bridge']);
    } catch {}
  }

  return {
    baseUrl,
    mcpScriptPath: paths.mcpScript,
    mcpSnippet: buildMcpSnippet(paths.mcpScript),
    hermes: {
      configPath: paths.hermesConfig,
      exists: fs.existsSync(paths.hermesConfig),
      wired: hermesWired
    },
    openclaw: {
      configPath: paths.openclawConfig,
      exists: fs.existsSync(paths.openclawConfig),
      wired: openclawWired
    },
    vscodeRelay: {
      installed: fs.existsSync(path.join(relay.targetDir, 'extension.js')),
      running: false,
      targetDir: relay.targetDir
    }
  };
}

export function wireHermesConfig({ configPath, port = 4789, mcpScriptPath } = {}) {
  const paths = getRuntimePaths();
  const targetPath = configPath || paths.hermesConfig;
  const resolvedMcp = mcpScriptPath || paths.mcpScript;
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const backupPath = makeBackup(targetPath);
  const existing = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '';

  const providerBlock = [
    '  - name: hermes-ide-bridge',
    `    base_url: ${baseUrl}`,
    '    api_key: hermes-bridge-local',
    '    model: bridge/latest',
    '    discover_models: true'
  ].join('\n');

  const mcpBlock = [
    '  hermes-ide-bridge:',
    `    command: "${process.execPath.replace(/\\/g, '\\\\')}"`,
    '    args:',
    `      - "${resolvedMcp.replace(/\\/g, '\\\\')}"`
  ].join('\n');

  let updated = existing;

  if (!updated.includes('hermes-ide-bridge') || !updated.includes(baseUrl)) {
    if (/^custom_providers:\s*\[\s*\]/m.test(updated)) {
      updated = updated.replace(/^custom_providers:\s*\[\s*\]/m, `custom_providers:\n${providerBlock}`);
    } else if (/^custom_providers:\s*$/m.test(updated)) {
      if (!updated.includes('- name: hermes-ide-bridge')) {
        updated = updated.replace(/^custom_providers:\s*$/m, `custom_providers:\n${providerBlock}`);
      }
    } else if (!updated.includes('- name: hermes-ide-bridge')) {
      const sep = updated.endsWith('\n') || !updated ? '' : '\n';
      updated += `${sep}\ncustom_providers:\n${providerBlock}\n`;
    }
  }

  if (/^mcp_servers:\s*\{\s*\}/m.test(updated)) {
    updated = updated.replace(/^mcp_servers:\s*\{\s*\}/m, `mcp_servers:\n${mcpBlock}`);
  } else if (/^mcp_servers:\s*$/m.test(updated)) {
    if (!updated.includes('  hermes-ide-bridge:')) {
      updated = updated.replace(/^mcp_servers:\s*$/m, `mcp_servers:\n${mcpBlock}`);
    }
  } else if (!updated.includes('  hermes-ide-bridge:')) {
    const sep = updated.endsWith('\n') || !updated ? '' : '\n';
    updated += `${sep}\nmcp_servers:\n${mcpBlock}\n`;
  }

  fs.writeFileSync(targetPath, updated, 'utf8');
  return { ok: true, configPath: targetPath, backupPath, baseUrl };
}

export function wireOpenClawConfig({ configPath, port = 4789 } = {}) {
  const paths = getRuntimePaths();
  const targetPath = configPath || paths.openclawConfig;
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const backupPath = makeBackup(targetPath);

  let data = {};
  if (fs.existsSync(targetPath)) {
    const raw = fs.readFileSync(targetPath, 'utf8');
    data = raw.trim() ? JSON.parse(raw) : {};
  }

  if (!data.models || typeof data.models !== 'object') data.models = {};
  if (!data.models.providers || typeof data.models.providers !== 'object') data.models.providers = {};

  data.models.providers['hermes-ide-bridge'] = {
    baseUrl,
    apiKey: 'hermes-bridge-local',
    api: 'openai-completions',
    models: [
      { id: 'bridge/latest', name: 'Hermes IDE Bridge (Latest Active)' },
      { id: 'bridge/claude-code', name: 'Claude Code Active Session' },
      { id: 'bridge/antigravity', name: 'Antigravity Active Session' },
      { id: 'bridge/vscode', name: 'VS Code Copilot Chat' },
      { id: 'bridge/cursor', name: 'Cursor Active Session' },
      { id: 'bridge/kiro', name: 'Kiro Active Session' }
    ]
  };

  fs.writeFileSync(targetPath, JSON.stringify(data, null, 2), 'utf8');
  return { ok: true, configPath: targetPath, backupPath, baseUrl };
}
