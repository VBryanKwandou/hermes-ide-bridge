import { detectBinaries, loadConfig } from '../config.mjs';
import { dispatchViaNativeCli } from './native-cli.mjs';
import { dispatchViaUiGhost } from './ui-ghost.mjs';

export function hasNativeCli(provider) {
  const bins = detectBinaries();
  if (provider === 'claude-code') return Boolean(bins.claude);
  if (provider === 'antigravity') return Boolean(bins.agy);
  if (provider === 'vscode') return Boolean(bins.code);
  if (provider === 'kiro') return Boolean(bins.kiroCli);
  return false;
}

const GUI_FIRST_PROVIDERS = new Set(['antigravity', 'cursor', 'kiro']);

export function resolveAutoTransport(session) {
  if (!session) return 'native-cli';
  if (session.provider === 'cursor') return 'ui-ghost';
  if (GUI_FIRST_PROVIDERS.has(session.provider) && session.isWindowOpen) {
    return 'ui-ghost';
  }
  if (hasNativeCli(session.provider)) return 'native-cli';
  return 'ui-ghost';
}

export async function dispatchToSession({ session, prompt, transport, options = {}, onEvent, signal }) {
  if (!session) throw new Error('Target session is required.');
  const cfg = loadConfig();
  const mode = transport || session.transport || cfg.defaultTransport || 'auto';

  if (mode === 'ui-ghost') {
    return dispatchViaUiGhost({ session, prompt, options, onEvent, signal });
  }

  if (mode === 'native-cli') {
    return dispatchViaNativeCli({ session, prompt, options, onEvent, signal });
  }

  const preferred = resolveAutoTransport(session);
  if (preferred === 'ui-ghost') {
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
      return dispatchViaUiGhost({ session, prompt, options, onEvent, signal });
    }
    throw err;
  }
}
