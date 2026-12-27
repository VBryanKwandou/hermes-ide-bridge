import { detectBinaries, loadConfig } from '../config.mjs';
import { dispatchViaNativeCli } from './native-cli.mjs';
import { dispatchViaUiGhost, tryVscodeRelay } from './ui-ghost.mjs';

export function hasNativeCli(provider) {
  const bins = detectBinaries();
  if (provider === 'claude-code') return Boolean(bins.claude);
  if (provider === 'antigravity') return Boolean(bins.agy);
  if (provider === 'vscode') return Boolean(bins.code);
  if (provider === 'kiro') return Boolean(bins.kiroCli);
  return false;
}

const GUI_FIRST_PROVIDERS = new Set(['antigravity', 'vscode', 'cursor', 'kiro']);

export function resolveAutoTransport(session) {
  if (!session) return 'native-cli';
  if (session.provider === 'cursor') return 'ui-ghost';
  if (session.provider === 'claude-code' && session.windowProcess === 'Code') {
    return 'ui-ghost';
  }
  if (GUI_FIRST_PROVIDERS.has(session.provider) && session.isWindowOpen) {
    return 'ui-ghost';
  }
  if (hasNativeCli(session.provider)) return 'native-cli';
  return 'ui-ghost';
}

async function dispatchClaudeViaCodeWindow({ session, prompt, options = {}, onEvent, signal }) {
  const relayRes = await tryVscodeRelay({
    target: 'claude-vscode',
    prompt,
    workspace: session.workspace
  });

  if (relayRes.ok && relayRes.mode === 'vscode-terminal-sendText') {
    if (onEvent) {
      onEvent({
        type: 'stream',
        chunk: `Sent directly to VS Code Claude terminal (${relayRes.terminal || 'claude'}) via screen-bypass relay.\n`
      });
    }
    return {
      transport: 'vscode-relay',
      mode: relayRes.mode,
      reply: `Sent directly to VS Code Claude terminal (${relayRes.terminal || 'claude'}) via screen-bypass relay.`
    };
  }

  const shortcut = relayRes.ok && relayRes.needsPaste ? 'none' : 'ctrl+escape';
  if (onEvent && relayRes.ok && relayRes.needsPaste) {
    onEvent({
      type: 'stream',
      chunk: 'VS Code relay focused Claude Code input; pasting prompt via UI-Ghost.\n'
    });
  }

  return dispatchViaUiGhost({
    session,
    prompt,
    options: { ...options, shortcut },
    onEvent,
    signal
  });
}

export async function dispatchToSession({ session, prompt, transport, options = {}, onEvent, signal }) {
  if (!session) throw new Error('Target session is required.');
  const cfg = loadConfig();
  const mode = transport || session.transport || cfg.defaultTransport || 'auto';

  if (mode === 'ui-ghost') {
    if (session.provider === 'claude-code' && session.windowProcess === 'Code') {
      return dispatchClaudeViaCodeWindow({ session, prompt, options, onEvent, signal });
    }
    return dispatchViaUiGhost({ session, prompt, options, onEvent, signal });
  }

  if (mode === 'native-cli') {
    return dispatchViaNativeCli({ session, prompt, options, onEvent, signal });
  }

  const preferred = resolveAutoTransport(session);
  if (preferred === 'ui-ghost') {
    if (session.provider === 'claude-code' && session.windowProcess === 'Code') {
      return dispatchClaudeViaCodeWindow({ session, prompt, options, onEvent, signal });
    }
    if (session.provider === 'vscode' && session.isWindowOpen) {
      const relayRes = await tryVscodeRelay({ target: 'vscode-copilot', prompt, workspace: session.workspace });
      if (relayRes.ok) {
        return { transport: 'vscode-relay', mode: relayRes.mode, reply: 'Opened VS Code Copilot Chat with prompt via relay.' };
      }
    }
    return dispatchViaUiGhost({ session, prompt, options, onEvent, signal });
  }

  try {
    return await dispatchViaNativeCli({ session, prompt, options, onEvent, signal });
  } catch (err) {
    if (session.isWindowOpen && !signal?.aborted) {
      if (onEvent) {
        onEvent({
          type: 'stream',
          chunk: `[Native CLI unavailable (${err.message}); falling back to UI ghost-typing]\n`
        });
      }
      if (session.provider === 'claude-code' && session.windowProcess === 'Code') {
        return dispatchClaudeViaCodeWindow({ session, prompt, options, onEvent, signal });
      }
      return dispatchViaUiGhost({ session, prompt, options, onEvent, signal });
    }
    throw err;
  }
}
