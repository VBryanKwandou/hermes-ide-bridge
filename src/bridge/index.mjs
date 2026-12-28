import { detectBinaries, loadConfig } from '../config.mjs';
import { dispatchViaNativeCli } from './native-cli.mjs';
import { dispatchViaUiGhost, tryVscodeRelay, findMatchingVscodeRelay } from './ui-ghost.mjs';

export function hasNativeCli(provider) {
  const bins = detectBinaries();
  if (provider === 'claude-code') return Boolean(bins.claude);
  if (provider === 'antigravity') return Boolean(bins.agy);
  if (provider === 'vscode') return Boolean(bins.code);
  if (provider === 'kiro') return Boolean(bins.kiroCli);
  return false;
}

const GUI_FIRST_PROVIDERS = new Set(['antigravity', 'vscode', 'cursor', 'kiro', 'claude-desktop']);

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
  const matchedRelay = await findMatchingVscodeRelay({
    workspace: session.workspace,
    title: session.title
  });

  if (matchedRelay && matchedRelay.hasClaudeTerminal) {
    const termRes = await tryVscodeRelay({
      relayUrl: matchedRelay.url,
      target: 'claude-terminal',
      prompt,
      workspace: session.workspace,
      title: session.title
    });
    if (termRes.ok && termRes.mode === 'vscode-terminal-sendText') {
      if (onEvent) {
        onEvent({
          type: 'stream',
          chunk: `Sent directly to VS Code Claude terminal (${termRes.terminal || 'claude'}) via screen-bypass relay.\n`
        });
      }
      return {
        transport: 'vscode-relay',
        mode: termRes.mode,
        reply: `Sent directly to VS Code Claude terminal (${termRes.terminal || 'claude'}) via screen-bypass relay.`
      };
    }
  }

  const nextOptions = {
    ...options,
    shortcut: 'ctrl+alt+shift+y',
    targetKind: 'claude-vscode',
    sessionTitle: session.title || ''
  };
  if (matchedRelay) {
    nextOptions.postFocusUrl = `${matchedRelay.url}/dispatch`;
    nextOptions.postFocusBody = JSON.stringify({
      target: 'claude-vscode',
      prompt: '__focus_only__',
      sessionTitle: session.title || '',
      sessionId: session.nativeSessionId || ''
    });
  }

  if (onEvent) {
    const targetDesc = `${session.windowTitle || 'VS Code'} (HWND ${session.windowHwnd || session.windowPid || 'auto'})`;
    const focusDesc = matchedRelay
      ? `post-focus relay (${matchedRelay.url}) with direct keybinding (Ctrl+Alt+Shift+Y -> claude-vscode.focus) fallback`
      : 'direct keybinding (Ctrl+Alt+Shift+Y -> claude-vscode.focus)';
    onEvent({
      type: 'stream',
      chunk: `Targeting ${targetDesc} and focusing Claude input via ${focusDesc}.\n`
    });
  }

  return dispatchViaUiGhost({
    session,
    prompt,
    options: nextOptions,
    onEvent,
    signal
  });
}

export async function dispatchToSession({ session, prompt, transport, options = {}, onEvent, signal }) {
  if (!session) throw new Error('Target session is required.');
  const cfg = loadConfig();
  const mode = transport || session.transport || cfg.defaultTransport || 'auto';

  if (session.provider === 'claude-desktop') {
    return dispatchViaUiGhost({
      session,
      prompt,
      options: {
        ...options,
        shortcut: 'none',
        targetKind: 'claude-desktop',
        sessionTitle: session.title || ''
      },
      onEvent,
      signal
    });
  }

  if (mode === 'ui-ghost') {
    if (session.provider === 'claude-code' && session.windowProcess === 'Code') {
      return dispatchClaudeViaCodeWindow({ session, prompt, options, onEvent, signal });
    }
    const nextOpts = session.provider === 'vscode'
      ? { ...options, targetKind: 'vscode-copilot', sessionTitle: session.title || '' }
      : options;
    return dispatchViaUiGhost({ session, prompt, options: nextOpts, onEvent, signal });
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
      const relayRes = await tryVscodeRelay({
        target: 'vscode-copilot',
        prompt,
        workspace: session.workspace,
        title: session.title
      });
      if (relayRes.ok) {
        return { transport: 'vscode-relay', mode: relayRes.mode, reply: 'Opened VS Code Copilot Chat with prompt via relay.' };
      }
      return dispatchViaUiGhost({
        session,
        prompt,
        options: { ...options, targetKind: 'vscode-copilot', sessionTitle: session.title || '' },
        onEvent,
        signal
      });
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
