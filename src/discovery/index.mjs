import { EventEmitter } from 'node:events';
import path from 'node:path';
import { loadConfig } from '../config.mjs';
import { detectDefaultVerifyCmd } from '../harness/verifier.mjs';
import { listActiveIdeWindows, formatRelativeAgo, matchClaudeWindow } from './windows.mjs';
import { discoverClaudeSessions, loadClaudeHistory } from './claude.mjs';
import { discoverAntigravitySessions, loadAntigravityHistory } from './antigravity.mjs';
import { discoverVscodeSessions, loadVscodeHistory } from './vscode.mjs';
import { discoverCursorSessions, loadCursorHistory } from './cursor.mjs';
import { discoverKiroSessions, loadKiroHistory } from './kiro.mjs';

const PROVIDER_LABELS = {
  'claude-desktop': { name: 'Claude App', short: 'CD', kind: 'Desktop', subscription: 'Claude Sub' },
  'claude-code': { name: 'Claude Code', short: 'CC', kind: 'CLI', subscription: 'Claude Sub' },
  antigravity: { name: 'Antigravity', short: 'AG', kind: 'IDE', subscription: 'Gemini Sub' },
  vscode: { name: 'VS Code', short: 'VS', kind: 'Copilot Chat', subscription: 'GitHub Copilot' },
  cursor: { name: 'Cursor', short: 'CU', kind: 'IDE', subscription: 'Cursor Sub' },
  kiro: { name: 'Kiro', short: 'KR', kind: 'Spec IDE', subscription: 'Kiro Sub' }
};

export class SessionRegistry extends EventEmitter {
  constructor() {
    super();
    this.sessions = [];
    this.windows = [];
    this.timer = null;
    this.refreshing = null;
    this.lastUpdatedAt = 0;
  }

  async refresh() {
    if (this.refreshing) return this.refreshing;

    this.refreshing = (async () => {
      const cfg = loadConfig();
      const [winRes, claudeRes, agRes, vscRes, curRes, kiroRes] = await Promise.allSettled([
        listActiveIdeWindows(),
        discoverClaudeSessions(15),
        discoverAntigravitySessions(15),
        discoverVscodeSessions(15),
        discoverCursorSessions(15),
        discoverKiroSessions(15)
      ]);

      const windows = winRes.status === 'fulfilled' ? winRes.value : [];
      const collected = [
        ...(claudeRes.status === 'fulfilled' ? claudeRes.value : []),
        ...(agRes.status === 'fulfilled' ? agRes.value : []),
        ...(vscRes.status === 'fulfilled' ? vscRes.value : []),
        ...(curRes.status === 'fulfilled' ? curRes.value : []),
        ...(kiroRes.status === 'fulfilled' ? kiroRes.value : [])
      ];

      const windowsByProvider = new Map();
      for (const w of windows) {
        if (!windowsByProvider.has(w.provider)) windowsByProvider.set(w.provider, []);
        windowsByProvider.get(w.provider).push(w);
      }

      const nowMs = Date.now();
      const coveredProviders = new Set();

      const enriched = collected.map((sess) => {
        coveredProviders.add(sess.provider);
        const providerWins = windowsByProvider.get(sess.provider) || [];
        const wsName = sess.workspaceName || (sess.workspace ? path.basename(sess.workspace) : '');
        const base = wsName.toLowerCase();
        let matchedWin = null;

        if (sess.provider === 'antigravity') {
          const sortedAg = [...providerWins].sort((a, b) => {
            const aMain = a.title.includes(' - ') ? 1 : 0;
            const bMain = b.title.includes(' - ') ? 1 : 0;
            if (bMain !== aMain) return bMain - aMain;
            return (b.width || 0) - (a.width || 0);
          });
          matchedWin = sortedAg[0] || null;
        } else if (sess.provider === 'claude-code') {
          const vscWins = windowsByProvider.get('vscode') || [];
          matchedWin = matchClaudeWindow({ ...sess, workspaceName: wsName }, providerWins, vscWins);
        } else {
          if (base) {
            matchedWin = providerWins.find((w) => w.title.toLowerCase().includes(base)) || null;
          }
          if (!matchedWin) {
            matchedWin = providerWins[0] || null;
          }
        }

        const overrideVerify = cfg.sessionVerifyCmds[sess.id];
        const autoVerify = sess.workspace ? detectDefaultVerifyCmd(sess.workspace) : '';
        const transport = cfg.sessionTransports[sess.id] || cfg.defaultTransport;

        return {
          ...sess,
          workspaceName: wsName,
          isWindowOpen: Boolean(matchedWin),
          windowPid: matchedWin ? matchedWin.pid : null,
          windowHwnd: matchedWin ? (matchedWin.hwnd || null) : null,
          windowTitle: matchedWin ? matchedWin.title : '',
          windowProcess: matchedWin ? matchedWin.processName : '',
          verifyCmd: overrideVerify !== undefined ? overrideVerify : autoVerify,
          transport,
          agoLabel: formatRelativeAgo(sess.lastActivityMs, nowMs)
        };
      });

      const desktopWins = windowsByProvider.get('claude-desktop') || [];
      if (desktopWins.length > 0) {
        coveredProviders.add('claude-desktop');
        for (const w of desktopWins) {
          const sid = `claude-desktop:window-${w.hwnd || w.pid}`;
          const cleanTitle = String(w.title || 'Claude App').replace(/\s+-\s+Claude$/i, '').trim() || 'Claude App';
          enriched.push({
            id: sid,
            provider: 'claude-desktop',
            providerName: 'Claude App',
            short: 'CD',
            kind: 'Desktop',
            nativeSessionId: `window-${w.hwnd || w.pid}`,
            title: cleanTitle,
            workspace: '',
            workspaceName: 'Claude App',
            subscription: 'Claude Sub',
            model: 'claude',
            modelShort: 'desktop',
            lastActivityMs: nowMs,
            preview: `Open Claude App window: ${w.title}`,
            sourcePath: '',
            sourceSize: 0,
            isWindowOpen: true,
            windowPid: w.pid,
            windowHwnd: w.hwnd || null,
            windowTitle: w.title,
            windowProcess: w.processName || 'claude',
            verifyCmd: cfg.sessionVerifyCmds[sid] || '',
            transport: cfg.sessionTransports[sid] || 'ui-ghost',
            agoLabel: 'just now'
          });
        }
      }

      for (const [provider, wins] of windowsByProvider.entries()) {
        if (coveredProviders.has(provider) || wins.length === 0) continue;
        const meta = PROVIDER_LABELS[provider];
        if (!meta) continue;
        const win = wins[0];
        const sid = `${provider}:window-${win.pid}`;
        enriched.push({
          id: sid,
          provider,
          providerName: meta.name,
          short: meta.short,
          kind: meta.kind,
          nativeSessionId: `window-${win.pid}`,
          title: win.title,
          workspace: '',
          subscription: meta.subscription,
          model: provider,
          lastActivityMs: nowMs,
          preview: `Open window: ${win.title}`,
          sourcePath: '',
          sourceSize: 0,
          isWindowOpen: true,
          windowPid: win.pid,
          windowHwnd: win.hwnd || null,
          windowTitle: win.title,
          windowProcess: win.processName || '',
          verifyCmd: cfg.sessionVerifyCmds[sid] || '',
          transport: cfg.sessionTransports[sid] || 'ui-ghost',
          agoLabel: 'just now'
        });
      }

      enriched.sort((a, b) => b.lastActivityMs - a.lastActivityMs);

      const prevSig = this.sessions.slice(0, 12).map((s) => `${s.id}:${Math.floor(s.lastActivityMs / 1000)}:${s.isWindowOpen}`).join('|');
      const nextSig = enriched.slice(0, 12).map((s) => `${s.id}:${Math.floor(s.lastActivityMs / 1000)}:${s.isWindowOpen}`).join('|');

      this.windows = windows;
      this.sessions = enriched;
      this.lastUpdatedAt = nowMs;

      if (prevSig !== nextSig) {
        this.emit('sessions_updated', enriched);
      }

      return enriched;
    })();

    try {
      return await this.refreshing;
    } finally {
      this.refreshing = null;
    }
  }

  getSessions() {
    const nowMs = Date.now();
    return this.sessions.map((s) => ({
      ...s,
      agoLabel: formatRelativeAgo(s.lastActivityMs, nowMs)
    }));
  }

  getWindows() {
    return this.windows;
  }

  getSession(id) {
    if (!id) return null;
    if (id === 'latest' || id === 'bridge/latest') return this.sessions[0] || null;
    const direct = this.sessions.find((s) => s.id === id || s.nativeSessionId === id);
    if (direct) return direct;
    const byProvider = this.sessions.find((s) => s.provider === id);
    return byProvider || null;
  }

  async getSessionHistory(id, maxMessages = 30) {
    const session = this.getSession(id);
    if (!session) return [];
    if (session.provider === 'claude-code') return loadClaudeHistory(session.sourcePath, maxMessages);
    if (session.provider === 'antigravity') return loadAntigravityHistory(session.sourcePath, maxMessages);
    if (session.provider === 'vscode') return loadVscodeHistory(session.sourcePath, maxMessages);
    if (session.provider === 'cursor') return loadCursorHistory(session.nativeSessionId, maxMessages);
    if (session.provider === 'kiro') return loadKiroHistory(session.sourcePath, maxMessages);
    return [];
  }

  startPolling(intervalMs = 4000) {
    this.stopPolling();
    this.timer = setInterval(() => {
      this.refresh().catch(() => {});
    }, intervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stopPolling() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
