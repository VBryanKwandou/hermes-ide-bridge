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

  if (session.provider === 'cursor') {
    return dispatchViaUiGhost({ session, prompt, options, onEvent, signal });
  }

  if (hasNativeCli(session.provider)) {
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

  return dispatchViaUiGhost({ session, prompt, options, onEvent, signal });
}
