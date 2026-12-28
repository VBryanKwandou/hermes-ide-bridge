function isLoopbackHost(hostHeader, port) {
  if (!hostHeader) return true;
  const h = String(hostHeader).trim().toLowerCase();
  if (h === '127.0.0.1' || h === 'localhost') return true;
  return h === `127.0.0.1:${port}` || h === `localhost:${port}` || /^127\.0\.0\.1:479\d$/.test(h) || /^localhost:479\d$/.test(h);
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(data));
}

function readJson(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function findClaudeTerminal(vscode) {
  const terminals = vscode.window.terminals || [];
  return terminals.find((t) => /claude/i.test(String(t.name || ''))) || null;
}

function getTabLabels(vscode) {
  try {
    const groups = (vscode.window.tabGroups && vscode.window.tabGroups.all) || [];
    const labels = [];
    for (const g of groups) {
      for (const t of (g.tabs || [])) {
        const lbl = String(t && t.label ? t.label : '').trim();
        if (lbl) labels.push(lbl);
        if (labels.length >= 20) return labels;
      }
    }
    return labels;
  } catch {
    return [];
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeTitle(text) {
  if (!text) return '';
  return String(text)
    .toLowerCase()
    .replace(/\u2026/g, ' ')
    .replace(/\.\.\./g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function titlesMatch(aText, bText) {
  const a = normalizeTitle(aText);
  const b = normalizeTitle(bText);
  if (!a || !b) return false;
  const minLen = Math.min(a.length, b.length);
  if (minLen >= 10 && a.slice(0, 10) === b.slice(0, 10)) return true;
  if (minLen >= 8 && (a.includes(b) || b.includes(a))) return true;
  const wordsA = [...new Set(a.split(' ').filter((w) => w.length >= 4))];
  const wordsB = new Set(b.split(' ').filter((w) => w.length >= 4));
  let shared = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) shared += 1;
  }
  return shared >= 2;
}

const FOCUS_GROUP_CMDS = [
  'workbench.action.focusFirstEditorGroup',
  'workbench.action.focusSecondEditorGroup',
  'workbench.action.focusThirdEditorGroup',
  'workbench.action.focusFourthEditorGroup',
  'workbench.action.focusFifthEditorGroup',
  'workbench.action.focusSixthEditorGroup',
  'workbench.action.focusSeventhEditorGroup',
  'workbench.action.focusEighthEditorGroup'
];

async function activateMatchingTab(vscode, sessionTitle) {
  const clean = String(sessionTitle || '').trim();
  if (!clean) return { matched: false, label: '' };
  const groups = (vscode.window.tabGroups && vscode.window.tabGroups.all) || [];
  let targetGroupIdx = -1;
  let targetGroup = null;
  let targetTabIdx = -1;
  let targetTabLabel = '';

  for (let gi = 0; gi < groups.length; gi += 1) {
    const g = groups[gi];
    const tabs = g.tabs || [];
    for (let ti = 0; ti < tabs.length; ti += 1) {
      const lbl = String(tabs[ti] && tabs[ti].label ? tabs[ti].label : '').trim();
      if (lbl && titlesMatch(lbl, clean)) {
        targetGroupIdx = gi;
        targetGroup = g;
        targetTabIdx = ti;
        targetTabLabel = lbl;
        break;
      }
    }
    if (targetGroup) break;
  }

  if (!targetGroup) return { matched: false, label: '' };

  try {
    if (!targetGroup.isActive) {
      if (targetGroupIdx >= 0 && targetGroupIdx < FOCUS_GROUP_CMDS.length) {
        await vscode.commands.executeCommand(FOCUS_GROUP_CMDS[targetGroupIdx]);
        await delay(60);
      }
      for (let step = 0; step < 24; step += 1) {
        const cur = vscode.window.tabGroups.activeTabGroup;
        if (cur && cur.viewColumn === targetGroup.viewColumn) break;
        await vscode.commands.executeCommand('workbench.action.focusNextGroup');
        await delay(45);
      }
    }
  } catch {}

  try {
    const activeGroup = vscode.window.tabGroups.activeTabGroup;
    const activeLbl = String(activeGroup && activeGroup.activeTab ? activeGroup.activeTab.label : '').trim();
    if (!titlesMatch(activeLbl, clean)) {
      try {
        await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', targetTabIdx);
        await delay(80);
      } catch {}
      const afterOpen = vscode.window.tabGroups.activeTabGroup;
      const afterLbl = String(afterOpen && afterOpen.activeTab ? afterOpen.activeTab.label : '').trim();
      if (!titlesMatch(afterLbl, clean)) {
        const count = (afterOpen && afterOpen.tabs ? afterOpen.tabs.length : 0);
        for (let step = 0; step < count; step += 1) {
          await vscode.commands.executeCommand('workbench.action.nextEditorInGroup');
          await delay(50);
          const curLbl = String(
            vscode.window.tabGroups.activeTabGroup && vscode.window.tabGroups.activeTabGroup.activeTab
              ? vscode.window.tabGroups.activeTabGroup.activeTab.label
              : ''
          ).trim();
          if (titlesMatch(curLbl, clean)) break;
        }
      }
    }
  } catch {}

  return { matched: true, label: targetTabLabel };
}

module.exports = async function handleRequest(req, res, ctx) {
  const { vscode, port } = ctx;
  try {
    if (!isLoopbackHost(req.headers.host, port)) {
      return sendJson(res, 403, { ok: false, error: 'Non-loopback host rejected.' });
    }
    const method = String(req.method || 'GET').toUpperCase();
    const urlPath = String(req.url || '/').split('?')[0];

    if (method === 'GET' && urlPath === '/health') {
      const terminals = (vscode.window.terminals || []).map((t) => t.name);
      const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
      const tabLabels = getTabLabels(vscode);
      return sendJson(res, 200, {
        ok: true,
        service: 'hermes-vscode-relay',
        version: '1.0.0',
        port,
        hotReload: true,
        hasClaudeTerminal: Boolean(findClaudeTerminal(vscode)),
        terminals,
        folders,
        tabLabels
      });
    }

    if (method === 'POST' && urlPath === '/dispatch') {
      const body = await readJson(req);
      const target = String(body.target || '').trim().toLowerCase();
      const prompt = typeof body.prompt === 'string' ? body.prompt : '';

      if (!prompt.trim()) {
        return sendJson(res, 400, { ok: false, error: 'Prompt text is required.' });
      }

      if (target === 'claude-terminal') {
        const term = findClaudeTerminal(vscode);
        if (!term) {
          return sendJson(res, 404, { ok: false, error: 'No terminal matching Claude found.' });
        }
        term.sendText(prompt, true);
        return sendJson(res, 200, { ok: true, mode: 'vscode-terminal-sendText', terminal: term.name });
      }

      if (target === 'vscode-copilot') {
        await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt, isPartialQuery: false });
        return sendJson(res, 200, { ok: true, mode: 'vscode-chat-open' });
      }

      if (target === 'antigravity-focus') {
        let focused = false;
        try {
          await vscode.commands.executeCommand('antigravity.panel.focus');
          focused = true;
        } catch {}
        if (!focused) {
          try {
            await vscode.commands.executeCommand('antigravity.toggleChatFocus');
            focused = true;
          } catch {}
        }
        if (focused) {
          return sendJson(res, 200, { ok: true, mode: 'antigravity-panel-focused', needsPaste: true });
        }
        return sendJson(res, 404, { ok: false, error: 'Antigravity panel command unavailable.' });
      }

      if (target === 'claude-vscode') {
        const term = findClaudeTerminal(vscode);
        if (term && prompt !== '__focus_only__') {
          term.sendText(prompt, true);
          return sendJson(res, 200, { ok: true, mode: 'vscode-terminal-sendText', terminal: term.name });
        }
        const sessionTitle = typeof body.sessionTitle === 'string' ? body.sessionTitle.trim() : '';
        const tabRes = await activateMatchingTab(vscode, sessionTitle);
        let focused = false;
        if (tabRes.matched) {
          await delay(120);
          try {
            await vscode.commands.executeCommand('claude-vscode.focus', 'fromElsewhere');
            focused = true;
          } catch { }
        } else {
          try {
            await vscode.commands.executeCommand('claude-vscode.editor.openLast');
            focused = true;
          } catch { }
          await delay(120);
          try {
            await vscode.commands.executeCommand('claude-vscode.focus', 'fromElsewhere');
            focused = true;
          } catch { }
        }
        if (focused || tabRes.matched) {
          return sendJson(res, 200, {
            ok: true,
            mode: 'vscode-claude-focused',
            needsPaste: true,
            tabMatched: tabRes.matched,
            matchedTab: tabRes.label
          });
        }
        return sendJson(res, 404, { ok: false, error: 'Claude Code VS Code command unavailable.' });
      }

      return sendJson(res, 400, { ok: false, error: `Unknown target: ${target}` });
    }

    return sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err && err.message ? err.message : 'Relay error' });
  }
};
