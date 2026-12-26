#!/usr/bin/env node
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { loadConfig, detectBinaries } from '../src/config.mjs';
import { SessionRegistry } from '../src/discovery/index.mjs';
import { createBridgeServer } from '../src/server/http-server.mjs';
import {
  getIntegrationStatus,
  wireHermesConfig,
  wireOpenClawConfig,
  installVscodeRelay,
  isVscodeRelayRunning
} from '../src/install/wire.mjs';

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] || 'start';
  let port = loadConfig().port || 4789;
  let json = false;

  for (let i = 1; i < args.length; i += 1) {
    if (args[i] === '--port' && args[i + 1]) {
      const p = Number(args[i + 1]);
      if (Number.isInteger(p) && p > 0 && p < 65536) port = p;
      i += 1;
    } else if (args[i] === '--json') {
      json = true;
    }
  }
  return { cmd, port, json };
}

async function isServerHealthy(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(1200)
    });
    return res.ok;
  } catch {
    return false;
  }
}

function findDesktopBrowser() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function launchDesktopWindow(url) {
  const browser = findDesktopBrowser();
  if (browser) {
    const child = spawn(browser, [`--app=${url}`, '--window-size=1320,860'], {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();
    return true;
  }
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${url}"`], {
    detached: true,
    stdio: 'ignore'
  });
  child.unref();
  return false;
}

async function main() {
  const { cmd, port, json } = parseArgs(process.argv);

  if (cmd === 'mcp') {
    await import('./mcp-server.mjs');
    return;
  }

  if (cmd === 'sessions') {
    const registry = new SessionRegistry();
    const list = await registry.refresh();
    if (json) {
      console.log(JSON.stringify(list, null, 2));
      return;
    }
    if (list.length === 0) {
      console.log('No active IDE/CLI sessions discovered.');
      return;
    }
    console.log(`Discovered ${list.length} session(s) sorted by latest activity:`);
    for (const s of list.slice(0, 20)) {
      const winFlag = s.isWindowOpen ? '[OPEN]' : '[IDLE]';
      console.log(`  ${winFlag} ${s.short} | ${s.agoLabel.padEnd(8)} | ${s.title} (${s.id})`);
    }
    return;
  }

  if (cmd === 'status') {
    const healthy = await isServerHealthy(port);
    const bins = detectBinaries();
    const integrations = getIntegrationStatus({ port });
    integrations.vscodeRelay.running = await isVscodeRelayRunning();
    const report = { daemonRunning: healthy, port, url: `http://127.0.0.1:${port}`, binaries: bins, integrations };
    if (json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(`Hermes IDE Bridge status`);
    console.log(`  Daemon:   ${healthy ? 'RUNNING' : 'STOPPED'} (http://127.0.0.1:${port})`);
    console.log(`  OpenAI:   http://127.0.0.1:${port}/v1`);
    console.log(`  Binaries:`);
    for (const [k, v] of Object.entries(bins)) {
      console.log(`    ${k.padEnd(10)} ${v || 'NOT FOUND'}`);
    }
    console.log(`  Hermes:   ${integrations.hermes.wired ? 'WIRED' : 'NOT WIRED'} (${integrations.hermes.configPath})`);
    console.log(`  OpenClaw: ${integrations.openclaw.wired ? 'WIRED' : 'NOT WIRED'} (${integrations.openclaw.configPath})`);
    console.log(`  VS Relay: ${integrations.vscodeRelay.installed ? 'INSTALLED' : 'NOT INSTALLED'} / ${integrations.vscodeRelay.running ? 'RUNNING' : 'STOPPED'} (${integrations.vscodeRelay.targetDir})`);
    return;
  }

  if (cmd === 'wire-hermes') {
    const res = wireHermesConfig({ port });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'wire-openclaw') {
    const res = wireOpenClawConfig({ port });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'wire-vscode-relay') {
    const res = installVscodeRelay();
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'desktop') {
    const url = `http://127.0.0.1:${port}`;
    const alreadyUp = await isServerHealthy(port);
    if (alreadyUp) {
      launchDesktopWindow(url);
      console.log(`Opened Hermes IDE Bridge desktop window connected to ${url}`);
      return;
    }
    const bridge = createBridgeServer({ port });
    const addr = await bridge.start();
    const liveUrl = `http://${addr.host}:${addr.port}`;
    console.log(`Hermes IDE Bridge listening at ${liveUrl}`);
    console.log(`OpenAI-compatible endpoint: ${liveUrl}/v1`);
    console.log(`Active sessions discovered: ${bridge.registry.getSessions().length}`);
    console.log('Dashboard opened automatically. Keep this window open while using Hermes IDE Bridge.');
    launchDesktopWindow(liveUrl);
    return;
  }

  if (cmd === 'start') {
    const bridge = createBridgeServer({ port });
    const addr = await bridge.start();
    console.log(`Hermes IDE Bridge listening at http://${addr.host}:${addr.port}`);
    console.log(`OpenAI-compatible endpoint: http://${addr.host}:${addr.port}/v1`);
    console.log(`Active sessions discovered: ${bridge.registry.getSessions().length}`);
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  console.error('Usage: hermes-bridge <start|desktop|sessions|status|mcp|wire-hermes|wire-openclaw|wire-vscode-relay> [--port 4789] [--json]');
  process.exit(1);
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
