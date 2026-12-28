const SVG_CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
const SVG_CROSS = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
const SVG_CHEV_RIGHT = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';
const SVG_CHEV_DOWN = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
const SVG_ARROW_RIGHT = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>';
const SVG_PENCIL = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const SVG_TRASH = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';

const state = {
  connected: false,
  sessions: [],
  activeSessionId: '',
  activeView: 'chatbox',
  providerFilter: 'all',
  searchQuery: '',
  sidebarCollapsed: false,
  theme: 'light',
  promptDraft: '',
  config: {
    defaultTransport: 'auto',
    guardrails: {
      autoLoop: true,
      noHallucination: true,
      strictDiff: true,
      scopeLock: true,
      maxRetries: 3
    },
    sessionVerifyCmds: {},
    sessionTransports: {}
  },
  historyBySession: {},
  runsById: {},
  queuesBySession: {},
  queueCollapsed: false,
  editingQueueId: '',
  activeRunId: '',
  openTraces: {},
  ghostMirrorText: '',
  workspaceTree: [],
  workspaceRoot: '',
  selectedFile: '',
  fileView: null,
  integrations: null,
  integrationNotice: ''
};

const $ = (id) => document.getElementById(id);

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getActiveSession() {
  return state.sessions.find((s) => s.id === state.activeSessionId) || state.sessions[0] || null;
}

function getFilteredSessions() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.sessions.filter((s) => {
    if (state.providerFilter !== 'all' && s.provider !== state.providerFilter) return false;
    if (!q) return true;
    return (
      (s.title || '').toLowerCase().includes(q) ||
      (s.providerName || '').toLowerCase().includes(q) ||
      (s.workspace || '').toLowerCase().includes(q) ||
      (s.preview || '').toLowerCase().includes(q)
    );
  });
}

function sessionSupportsQueue(s) {
  return Boolean(s && s.provider !== 'claude-code' && s.provider !== 'claude-desktop');
}

function getHostLabel(s) {
  if (!s) return '';
  if (s.provider === 'claude-desktop') return 'Claude App';
  if (s.provider === 'claude-code' && s.windowProcess === 'Code') return 'Claude Code (VS Code)';
  if (s.provider === 'claude-code') return 'Claude Code';
  if (s.provider === 'vscode') return 'VS Code Copilot';
  if (s.provider === 'antigravity') return 'Antigravity';
  return s.providerName || s.provider || '';
}

function getRunsForSession(sessionId) {
  return Object.values(state.runsById)
    .filter((r) => r.sessionId === sessionId)
    .sort((a, b) => a.createdAt - b.createdAt);
}

function getActiveRun() {
  if (state.activeRunId && state.runsById[state.activeRunId]) {
    return state.runsById[state.activeRunId];
  }
  const active = getActiveSession();
  if (!active) return null;
  const list = getRunsForSession(active.id);
  return list.length > 0 ? list[list.length - 1] : null;
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function loadInitialData() {
  try {
    const [cfg, sessData, runsData, queueData] = await Promise.all([
      apiJson('/api/config'),
      apiJson('/api/sessions'),
      apiJson('/api/runs'),
      apiJson('/api/queue')
    ]);
    state.config = cfg;
    state.sessions = sessData.sessions || [];
    if (!state.activeSessionId && state.sessions[0]) {
      state.activeSessionId = state.sessions[0].id;
    }
    state.runsById = {};
    for (const r of runsData.runs || []) {
      state.runsById[r.runId] = r;
      if (r.active) state.activeRunId = r.runId;
    }
    state.queuesBySession = {};
    for (const q of queueData.queue || []) {
      if (!state.queuesBySession[q.sessionId]) state.queuesBySession[q.sessionId] = [];
      state.queuesBySession[q.sessionId].push(q);
    }
    renderAll();
    if (state.activeSessionId) {
      await loadSessionHistory(state.activeSessionId);
      if (state.activeView === 'workspace') {
        await loadWorkspaceTree(state.activeSessionId);
      }
    }
  } catch (err) {
    console.error(err);
  }
}

async function refreshSessions() {
  const data = await apiJson('/api/sessions?refresh=1');
  state.sessions = data.sessions || [];
  if (!state.sessions.some((s) => s.id === state.activeSessionId)) {
    state.activeSessionId = state.sessions[0]?.id || '';
  }
  renderAll();
}

async function loadSessionHistory(sessionId) {
  if (!sessionId) return;
  try {
    const data = await apiJson(`/api/sessions/${encodeURIComponent(sessionId)}/history`);
    state.historyBySession[sessionId] = data.messages || [];
    if (sessionId === state.activeSessionId) renderMainStage();
  } catch {
    state.historyBySession[sessionId] = [];
  }
}

async function loadWorkspaceTree(sessionId) {
  try {
    const data = await apiJson(`/api/workspace/tree?sessionId=${encodeURIComponent(sessionId || '')}`);
    state.workspaceRoot = data.workspace || '';
    state.workspaceTree = data.files || [];
    if (state.workspaceTree.length > 0) {
      const stillExists = state.workspaceTree.some((f) => f.path === state.selectedFile);
      const nextFile = stillExists ? state.selectedFile : state.workspaceTree[0].path;
      await loadWorkspaceFile(sessionId, nextFile);
    } else {
      state.selectedFile = '';
      state.fileView = null;
      renderMainStage();
    }
  } catch {
    state.workspaceTree = [];
    state.fileView = null;
    renderMainStage();
  }
}

async function loadWorkspaceFile(sessionId, relPath) {
  if (!relPath) return;
  state.selectedFile = relPath;
  try {
    const data = await apiJson(
      `/api/workspace/file?sessionId=${encodeURIComponent(sessionId || '')}&path=${encodeURIComponent(relPath)}`
    );
    state.fileView = data;
  } catch (err) {
    state.fileView = { path: relPath, language: 'Error', lines: [{ num: 1, text: err.message, add: false }] };
  }
  renderMainStage();
}

async function updateConfig(patch) {
  const updated = await apiJson('/api/config', {
    method: 'PATCH',
    body: JSON.stringify(patch)
  });
  state.config = updated;
  await refreshSessions();
}

async function startHarnessRun(customGoal, { forceQueue = false, sendNow = false } = {}) {
  const s = getActiveSession();
  if (!s) return;
  const goal = String(customGoal ?? state.promptDraft).trim();
  if (!goal) return;
  state.promptDraft = '';
  state.ghostMirrorText = '';

  const res = await apiJson('/api/runs', {
    method: 'POST',
    body: JSON.stringify({
      sessionId: s.id,
      goal,
      transport: s.transport || state.config.defaultTransport,
      verifyCmd: s.verifyCmd,
      forceQueue,
      sendNow
    })
  });
  if (res.queued) {
    state.queuesBySession[s.id] = res.queue || [];
  } else {
    state.runsById[res.runId] = res;
    state.activeRunId = res.runId;
  }
  renderAll();
  const stream = $('chatStream');
  if (stream) stream.scrollTop = stream.scrollHeight;
}

async function sendQueuedItemNow(queueId) {
  const res = await apiJson(`/api/queue/${encodeURIComponent(queueId)}/send-now`, { method: 'POST' });
  if (res && res.runId) {
    state.runsById[res.runId] = res;
    state.activeRunId = res.runId;
  }
  renderAll();
}

async function saveQueuedItemEdit(queueId, goal) {
  const trimmed = String(goal || '').trim();
  state.editingQueueId = '';
  if (!trimmed) {
    renderMainStage();
    return;
  }
  await apiJson(`/api/queue/${encodeURIComponent(queueId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ goal: trimmed })
  });
  renderMainStage();
}

async function deleteQueuedItem(queueId) {
  await apiJson(`/api/queue/${encodeURIComponent(queueId)}`, { method: 'DELETE' });
}

async function cancelActiveRun() {
  const run = getActiveRun();
  if (!run || !run.active) return;
  await apiJson(`/api/runs/${encodeURIComponent(run.runId)}/cancel`, { method: 'POST' });
}

async function triggerManualVerify(runId) {
  await apiJson(`/api/runs/${encodeURIComponent(runId)}/verify`, { method: 'POST' });
}

function connectEvents() {
  const es = new EventSource('/api/events');
  es.addEventListener('connected', () => {
    state.connected = true;
    renderChrome();
  });
  es.addEventListener('sessions_updated', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      if (Array.isArray(payload.sessions)) {
        state.sessions = payload.sessions;
        if (!state.activeSessionId && state.sessions[0]) {
          state.activeSessionId = state.sessions[0].id;
        }
        renderChrome();
      }
    } catch {}
  });
  for (const name of ['run_created', 'run_stage', 'run_finished']) {
    es.addEventListener(name, (ev) => {
      try {
        const run = JSON.parse(ev.data);
        state.runsById[run.runId] = run;
        if (run.active) state.activeRunId = run.runId;
        renderAll();
        const stream = $('chatStream');
        if (stream) stream.scrollTop = stream.scrollHeight;
      } catch {}
    });
  }
  es.addEventListener('queue_updated', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      if (payload.sessionId) {
        state.queuesBySession[payload.sessionId] = payload.queue || [];
        renderMainStage();
      }
    } catch {}
  });
  es.addEventListener('dispatch_stream', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      const r = state.runsById[payload.runId];
      if (r) {
        r.replyText = payload.text;
        const mirror = $('splitReplyCard');
        if (mirror) mirror.textContent = r.replyText;
      }
    } catch {}
  });
  es.addEventListener('ghost_typing', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      state.ghostMirrorText = payload.text || '';
      const box = $('splitMirrorInput');
      if (box) box.textContent = state.ghostMirrorText;
    } catch {}
  });
  es.addEventListener('verifier_output', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      const box = $('liveVerifierOutput');
      if (box) {
        box.textContent += payload.chunk || '';
        box.scrollTop = box.scrollHeight;
      }
    } catch {}
  });
  es.onerror = () => {
    state.connected = false;
    renderChrome();
  };
}

function getSessionLogoUrl(s) {
  const model = String(s?.model || '').toLowerCase();
  const provider = String(s?.provider || '').toLowerCase();
  if (provider === 'vscode') return '/assets/logos/vscode.png';
  if (provider === 'claude-desktop') return '/assets/logos/claude.png';
  if (/gpt|o1|o3|o4|codex/.test(model)) return '/assets/logos/gpt.png';
  if (/claude/.test(model)) return '/assets/logos/claude.png';
  if (/gemini/.test(model)) return '/assets/logos/gemini.png';
  if (provider === 'claude-code') return '/assets/logos/claude.png';
  if (provider === 'antigravity') return '/assets/logos/gemini.png';
  if (provider === 'cursor') return '/assets/logos/cursor.png';
  if (provider === 'kiro') return '/assets/logos/kiro.png';
  return '/assets/logos/gpt.png';
}

function getSidebarWidth() {
  const saved = Number(localStorage.getItem('hermes_sidebar_w'));
  if (Number.isFinite(saved) && saved >= 240 && saved <= 560) return Math.round(saved);
  return 310;
}

function applySidebarWidth(widthPx) {
  const clamped = Math.max(240, Math.min(560, Math.round(widthPx)));
  document.documentElement.style.setProperty('--sidebar-w', `${clamped}px`);
  localStorage.setItem('hermes_sidebar_w', String(clamped));
  const wideBtn = $('sidebarWideBtn');
  if (wideBtn) {
    const isWide = clamped >= 400;
    wideBtn.textContent = isWide ? 'Compact' : 'Wide';
    wideBtn.classList.toggle('active', isWide);
  }
}

function renderChrome() {
  const filtered = getFilteredSessions();

  $('sessionTabs').innerHTML = state.sessions.slice(0, 8).map((s) => {
    const running = getRunsForSession(s.id).some((r) => r.active);
    const dotClass = running ? 'dot-amber' : s.isWindowOpen ? 'dot-green' : '';
    const tabLabel = s.workspaceName || s.title || s.providerName;
    const logoUrl = getSessionLogoUrl(s);
    return `
      <button class="stab ${s.id === state.activeSessionId ? 'active' : ''}" data-select-session="${esc(s.id)}" title="${esc(s.title)}">
        <span class="dot ${dotClass}"></span>
        <img class="stab-logo" src="${logoUrl}" alt="" />
        <span class="stab-label">${esc(tabLabel)}</span>
        <span class="stab-ago">${esc(s.agoLabel)}</span>
      </button>
    `;
  }).join('');

  $('sidebarList').innerHTML = filtered.length === 0
    ? '<div class="empty-state" style="font-size:12px">No matching IDE sessions found.</div>'
    : filtered.map((s) => {
      const running = getRunsForSession(s.id).some((r) => r.active);
      const dotState = running ? 'running' : s.isWindowOpen ? 'open' : '';
      const logoUrl = getSessionLogoUrl(s);
      let metaPrefix = s.workspaceName || '';
      if (s.provider === 'claude-desktop') {
        metaPrefix = 'Claude App';
      } else if (s.provider === 'claude-code' && s.windowProcess === 'Code') {
        metaPrefix = s.workspaceName ? `VS Code: ${s.workspaceName}` : 'VS Code';
      } else if (s.provider === 'vscode') {
        metaPrefix = s.workspaceName ? `VS Code Copilot: ${s.workspaceName}` : 'VS Code Copilot';
      }
      const metaText = [metaPrefix, s.modelShort || s.model].filter(Boolean).join(' / ');
      return `
        <button class="contact-item ${s.id === state.activeSessionId ? 'active' : ''}" data-select-session="${esc(s.id)}" title="${esc(s.title)}">
          <div class="avatar">
            <img class="avatar-img" src="${logoUrl}" alt="${esc(s.providerName)}" />
            <span class="avatar-dot ${dotState}"></span>
          </div>
          <div class="contact-info">
            <div class="contact-top">
              <span class="contact-name">${esc(s.title)}</span>
              <span class="contact-ago">${esc(s.agoLabel)}</span>
            </div>
            ${metaText ? `<div class="contact-meta">${esc(metaText)}</div>` : ''}
            <div class="contact-preview">${esc(s.preview)}</div>
          </div>
        </button>
      `;
    }).join('');

  document.querySelectorAll('[data-select-session]').forEach((el) => {
    el.addEventListener('click', async () => {
      state.activeSessionId = el.dataset.selectSession;
      renderAll();
      await loadSessionHistory(state.activeSessionId);
      if (state.activeView === 'workspace') {
        await loadWorkspaceTree(state.activeSessionId);
      }
    });
  });

  document.querySelectorAll('#providerFilters .prov-pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.provider === state.providerFilter);
  });

  const autoBtn = $('sbAutoLoopBtn');
  autoBtn.classList.toggle('on', Boolean(state.config.guardrails.autoLoop));
  autoBtn.textContent = state.config.guardrails.autoLoop ? 'ON' : 'OFF';

  const transBtn = $('sbTransportBtn');
  transBtn.textContent = String(state.config.defaultTransport || 'auto').toUpperCase();
  transBtn.classList.toggle('on', state.config.defaultTransport === 'ui-ghost');

  const dot = $('bridgeStatusDot');
  dot.className = `dot ${state.connected ? 'dot-green' : 'dot-red'}`;
  $('bridgeStatusText').textContent = state.connected ? 'Bridge Active' : 'Disconnected';

  const activeRun = getActiveRun();
  const runBtn = $('primaryRunBtn');
  const isRunning = Boolean(activeRun && activeRun.active);
  runBtn.classList.toggle('running', isRunning);
  $('primaryRunText').textContent = isRunning ? 'Cancel Run' : 'Run Harness';

  document.querySelectorAll('#viewSwitcher .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === state.activeView);
  });
}

function renderRunCard(run) {
  const isOpen = Boolean(state.openTraces[run.runId]);
  const diffText = run.diff?.summary || 'No workspace diff';
  let verifierHtml = '';
  if (run.verifier) {
    if (run.verifier.passed) {
      verifierHtml = `<div class="diff-pass">${SVG_CHECK}<span>Local Verifier: ${run.verifier.skipped ? 'Skipped' : `Exit 0 (${run.verifier.durationMs}ms)`}</span></div>`;
    } else {
      verifierHtml = `<div class="diff-fail">${SVG_CROSS}<span>Local Verifier: Exit ${run.verifier.exitCode}</span></div>`;
    }
  } else if (run.active) {
    verifierHtml = `<div class="diff-warn"><span class="dot dot-amber"></span><span>${esc(run.statusLabel)} (Loop ${run.loopCount}/${run.maxLoops})</span></div>`;
  } else if (run.error) {
    verifierHtml = `<div class="diff-fail">${SVG_CROSS}<span>${esc(run.error)}</span></div>`;
  }

  const traceLines = [
    ...(run.trace || []),
    run.verifier?.output ? `--- Verifier Output ---\n${run.verifier.output.slice(-1500)}` : '',
    run.typedText ? `--- Bridged Prompt ---\n${run.typedText}` : ''
  ].filter(Boolean);

  return `
    <div class="hermes-card">
      <div class="hermes-card-hdr">
        <span><strong>Hermes Orchestrator</strong> - ${esc(run.sessionName)} (${esc(run.transport)})</span>
        <span style="font-family:var(--font-mono);font-size:10.5px">Loop ${run.loopCount}/${run.maxLoops}</span>
      </div>
      <div style="font-size:12.5px;white-space:pre-wrap;word-break:break-word">${esc(run.replyText || run.statusLabel)}</div>
      <div class="diff-summary">
        <div style="color:var(--ink-2)">${esc(diffText)}</div>
        ${verifierHtml}
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
        <button class="trace-toggle" data-toggle-trace="${esc(run.runId)}">
          ${isOpen ? SVG_CHEV_DOWN : SVG_CHEV_RIGHT}
          <span>${isOpen ? 'Hide Bridged Prompt and Steps' : 'View Bridged Prompt and Steps'}</span>
        </button>
        ${run.active && run.stage === 3 ? `<button class="btn-outline" style="height:24px;font-size:11px" data-manual-verify="${esc(run.runId)}">Verify Now</button>` : ''}
      </div>
      ${isOpen ? `<div class="trace-box">${traceLines.map((t) => `<div>${esc(t)}</div>`).join('')}</div>` : ''}
    </div>
  `;
}

function renderQueueCard(sessionId) {
  const items = state.queuesBySession[sessionId] || [];
  if (items.length === 0) return '';
  return `
    <div class="queue-card">
      <div class="queue-hdr">
        <div class="queue-hdr-left">
          <strong>Queued Messages</strong>
          <span class="queue-count">${items.length}</span>
          <span class="queue-sub">Sends after current run finishes</span>
        </div>
        <button type="button" class="queue-icon-btn" data-toggle-queue title="Toggle queue">
          ${state.queueCollapsed ? SVG_CHEV_RIGHT : SVG_CHEV_DOWN}
        </button>
      </div>
      ${state.queueCollapsed ? '' : `
        <div class="queue-list">
          ${items.map((item) => `
            <div class="queue-row">
              ${state.editingQueueId === item.queueId
                ? `<input type="text" class="queue-edit-input" data-queue-edit-input="${esc(item.queueId)}" value="${esc(item.goal)}" aria-label="Edit queued message" />`
                : `<span class="queue-text" title="${esc(item.goal)}">${esc(item.goal)}</span>`}
              <div class="queue-actions">
                <button type="button" class="queue-icon-btn" data-queue-send-now="${esc(item.queueId)}" title="Send now">${SVG_ARROW_RIGHT}</button>
                <button type="button" class="queue-icon-btn" data-queue-edit="${esc(item.queueId)}" title="Edit">${SVG_PENCIL}</button>
                <button type="button" class="queue-icon-btn danger" data-queue-delete="${esc(item.queueId)}" title="Remove">${SVG_TRASH}</button>
              </div>
            </div>
          `).join('')}
        </div>
      `}
    </div>
  `;
}

function renderChatboxView(s) {
  const history = state.historyBySession[s.id] || [];
  const runs = getRunsForSession(s.id);
  const canQueue = sessionSupportsQueue(s);
  const hasActiveRun = runs.some((r) => r.active);

  return `
    <div class="chat-view">
      <div class="view-subbar">
        <div class="subbar-left">
          <span class="subbar-title">${esc(s.title)}</span>
          <span class="subbar-meta">${esc(s.kind)} - ${esc(s.workspace || 'no workspace path')}</span>
          <span class="sub-badge">${esc(s.subscription)} - $0 API</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <button data-toggle-autoloop class="btn-outline" style="height:26px;font-size:11px">
            <span class="dot ${state.config.guardrails.autoLoop ? 'dot-green' : ''}"></span>
            <span>Auto-Loop: ${state.config.guardrails.autoLoop ? 'ON' : 'OFF'}</span>
          </button>
          <button data-goto-view="split" class="btn-outline" style="height:26px;font-size:11px">Open Split Mirror</button>
        </div>
      </div>

      <div id="chatStream" class="chat-stream">
        <div class="chat-col">
          ${history.length === 0 && runs.length === 0
            ? `<div class="empty-state">No recent transcript messages loaded yet for ${esc(s.providerName)}. Send a goal below to dispatch directly.</div>`
            : history.slice(-16).map((m) =>
                m.role === 'user'
                  ? `<div class="bubble-user">${esc(m.text)}</div>`
                  : `<div class="bubble-assistant">${esc(m.text)}</div>`
              ).join('')}
          ${runs.map((r) => `
            <div class="bubble-user">${esc(r.goal)}</div>
            <div class="status-divider"><span class="dot ${r.active ? 'dot-amber' : r.status === 'completed' ? 'dot-green' : 'dot-red'}"></span><span>${esc(r.statusLabel)}</span></div>
            ${renderRunCard(r)}
          `).join('')}
        </div>
      </div>

      <div class="composer-area">
        <div class="composer-inner">
          ${canQueue ? renderQueueCard(s.id) : ''}
          <div class="composer-box">
            <textarea data-composer-input rows="2" aria-label="Instruction for active IDE session">${esc(state.promptDraft)}</textarea>
            <div class="composer-footer">
              <span class="target-pill">
                <span class="dot ${s.isWindowOpen ? 'dot-green' : ''}"></span>
                <span>Target: <strong>${esc(getHostLabel(s))}</strong>${s.windowTitle ? ` - ${esc(s.windowTitle)}` : ''} (${esc(s.transport)})</span>
              </span>
              <div class="composer-btns">
                ${canQueue ? '<button type="button" data-queue-prompt class="btn-outline">Queue</button>' : ''}
                ${canQueue && hasActiveRun
                  ? '<button type="button" data-send-now-prompt class="btn-solid">Send Now</button>'
                  : '<button type="button" data-send-prompt class="btn-solid">Send to Bridge</button>'}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderSplitMirrorView(s) {
  const runs = getRunsForSession(s.id);
  const latestRun = runs[runs.length - 1] || null;
  const canQueue = sessionSupportsQueue(s);
  const hasActiveRun = runs.some((r) => r.active);

  return `
    <div class="split-view">
      <section class="split-pane split-left">
        <div class="split-hdr">
          <span>Hermes Chatbox</span>
          <select id="splitSessionSelect" style="height:26px;padding:0 8px;border:1px solid var(--border);border-radius:5px;background:var(--bg-surface);font-size:11.5px;outline:none">
            ${state.sessions.map((item) => `<option value="${esc(item.id)}" ${item.id === s.id ? 'selected' : ''}>${esc(item.providerName)} (${esc(item.agoLabel)})</option>`).join('')}
          </select>
        </div>
        <div class="split-body">
          ${runs.slice(-4).map((r) => `
            <div class="bubble-user" style="max-width:88%">${esc(r.goal)}</div>
            ${renderRunCard(r)}
          `).join('') || '<div class="empty-state">No bridged runs yet for this session.</div>'}
        </div>
        <div style="padding:10px 14px;border-top:1px solid var(--border);display:flex;flex-direction:column;gap:8px;background:var(--bg-canvas)">
          ${canQueue ? renderQueueCard(s.id) : ''}
          <div style="display:flex;gap:8px">
            <input data-composer-input type="text" value="${esc(state.promptDraft)}" aria-label="Instruct Hermes" style="flex:1;height:32px;padding:0 10px;border:1px solid var(--border-strong);border-radius:6px;background:var(--bg-elevated);outline:none;font-size:12.5px" />
            ${canQueue ? '<button type="button" data-queue-prompt class="btn-outline" style="height:32px">Queue</button>' : ''}
            ${canQueue && hasActiveRun
              ? '<button type="button" data-send-now-prompt class="btn-solid" style="height:32px">Send Now</button>'
              : '<button type="button" data-send-prompt class="btn-solid" style="height:32px">Dispatch</button>'}
          </div>
        </div>
      </section>

      <section class="split-pane split-right">
        <div class="split-hdr">
          <span style="font-family:var(--font-mono);font-size:12px">${esc(getHostLabel(s))} - Live Mirror${s.windowTitle ? ` (${esc(s.windowTitle)})` : ''}</span>
          <span style="display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:${s.isWindowOpen ? 'var(--sem-green-text)' : 'var(--ink-3)'}">
            <span class="dot ${latestRun?.active ? 'dot-amber' : s.isWindowOpen ? 'dot-green' : ''}"></span>
            <span>${s.isWindowOpen ? `PID ${s.windowPid}` : 'Window closed'}</span>
          </span>
        </div>
        <div class="split-body">
          <div class="ide-mirror-card">
            <div style="font-family:var(--font-mono);font-size:10px;color:var(--ink-3);margin-bottom:4px">LAST SESSION ACTIVITY (${esc(s.agoLabel)})</div>
            <div>${esc(s.preview)}</div>
          </div>
          <div class="ide-mirror-card">
            <div style="font-family:var(--font-mono);font-size:10px;color:var(--sem-green-text);margin-bottom:4px">LIVE OUTPUT STREAM</div>
            <div id="splitReplyCard">${esc(latestRun?.replyText || 'Waiting for next dispatch.')}</div>
          </div>
          ${latestRun?.active ? `<button class="btn-outline" data-manual-verify="${esc(latestRun.runId)}">Trigger Verify Now</button>` : ''}
        </div>
        <div id="splitMirrorInput" class="ide-mirror-input">${esc(state.ghostMirrorText || latestRun?.typedText || '')}</div>
      </section>
    </div>
  `;
}

function renderBridgeFlowView(s) {
  const run = getActiveRun();
  const st = run ? run.stage : 0;

  return `
    <div class="flow-view">
      <div class="pipeline-row">
        <div class="pipe-card ${st === 1 ? 'active-stage' : ''}">
          <div class="pipe-card-hdr"><span>01 GOAL INPUT</span><span>USER</span></div>
          <textarea data-composer-input rows="4" aria-label="Goal input" style="border:1px solid var(--border);border-radius:6px;padding:8px;font-size:12px;background:var(--bg-surface);resize:none;outline:none">${esc(state.promptDraft)}</textarea>
          <button data-send-prompt class="btn-solid" style="justify-content:center;height:30px">Dispatch Pipeline</button>
        </div>

        <div class="pipe-conn"><svg width="34" height="16"><line x1="0" y1="8" x2="34" y2="8" class="conn-line ${st === 1 || st === 2 ? 'active' : ''}"/></svg></div>

        <div class="pipe-card ${st === 1 ? 'active-stage' : ''}">
          <div class="pipe-card-hdr"><span>02 HERMES HARNESS</span><span>POLICY</span></div>
          <div style="display:flex;flex-direction:column;gap:8px">
            <label class="pipe-check"><input type="checkbox" data-guard="noHallucination" ${state.config.guardrails.noHallucination ? 'checked' : ''} /> No Hallucination</label>
            <label class="pipe-check"><input type="checkbox" data-guard="strictDiff" ${state.config.guardrails.strictDiff ? 'checked' : ''} /> Strict File Diff</label>
            <label class="pipe-check"><input type="checkbox" data-guard="scopeLock" ${state.config.guardrails.scopeLock ? 'checked' : ''} /> Scope Lock</label>
            <label class="pipe-check"><input type="checkbox" data-guard="autoLoop" ${state.config.guardrails.autoLoop ? 'checked' : ''} /> Auto-Retry Loop (max ${state.config.guardrails.maxRetries})</label>
          </div>
        </div>

        <div class="pipe-conn"><svg width="34" height="16"><line x1="0" y1="8" x2="34" y2="8" class="conn-line ${st === 2 || st === 3 ? 'active' : ''}"/></svg></div>

        <div class="pipe-card ${st === 2 || st === 3 ? 'active-stage' : ''}">
          <div class="pipe-card-hdr"><span>03 SESSION ROUTER</span><span>LATEST</span></div>
          <div style="display:flex;flex-direction:column;gap:5px;max-height:190px;overflow-y:auto">
            ${state.sessions.slice(0, 6).map((item) => `
              <button class="pipe-router-btn ${item.id === s.id ? 'selected' : ''}" data-select-session="${esc(item.id)}">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(item.providerName)}</span>
                <span style="font-family:var(--font-mono);font-size:10px;color:var(--ink-3)">${esc(item.agoLabel)}</span>
              </button>
            `).join('')}
          </div>
          <select id="flowTransportSelect" style="height:28px;padding:0 8px;border:1px solid var(--border);border-radius:5px;background:var(--bg-surface);font-size:11.5px;outline:none">
            <option value="auto" ${s.transport === 'auto' ? 'selected' : ''}>Transport: Auto</option>
            <option value="native-cli" ${s.transport === 'native-cli' ? 'selected' : ''}>Transport: Native CLI</option>
            <option value="ui-ghost" ${s.transport === 'ui-ghost' ? 'selected' : ''}>Transport: UI Ghost-Type</option>
          </select>
        </div>

        <div class="pipe-conn"><svg width="34" height="16"><line x1="0" y1="8" x2="34" y2="8" class="conn-line ${st >= 4 && st < 6 ? 'active' : ''}"/></svg></div>

        <div class="pipe-card ${st >= 4 && st < 6 ? 'active-stage' : ''}">
          <div class="pipe-card-hdr"><span>04 LOCAL VERIFIER</span><span>GATE</span></div>
          <input id="verifyCmdInput" type="text" value="${esc(s.verifyCmd || '')}" aria-label="Verifier command" style="height:30px;padding:0 9px;border:1px solid var(--border);border-radius:5px;background:var(--bg-surface);font-family:var(--font-mono);font-size:11.5px;outline:none" />
          <div id="liveVerifierOutput" style="font-family:var(--font-mono);font-size:11px;padding:8px;border-radius:6px;background:var(--bg-surface);border:1px solid var(--border);max-height:110px;overflow-y:auto;white-space:pre-wrap">
            ${run?.verifier ? esc(run.verifier.output || `Exit ${run.verifier.exitCode}`) : 'Idle'}
          </div>
          <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--ink-3)">${run ? `Loop ${run.loopCount}/${run.maxLoops} - ${esc(run.statusLabel)}` : 'Ready'}</div>
        </div>
      </div>
    </div>
  `;
}

function renderWorkspaceView(s) {
  const fv = state.fileView;
  const latestRun = getRunsForSession(s.id).slice(-1)[0] || null;

  return `
    <div class="workspace-view">
      <aside class="ws-explorer">
        <div class="ws-hdr"><span>EXPLORER</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(state.workspaceRoot.split('\\').pop() || 'root')}</span></div>
        <div class="ws-tree">
          ${state.workspaceTree.length === 0
            ? '<div style="padding:10px;font-size:11.5px;color:var(--ink-3)">No files loaded.</div>'
            : state.workspaceTree.map((f) => `
              <button class="tree-file ${f.path === state.selectedFile ? 'active' : ''}" data-open-file="${esc(f.path)}">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.path)}</span>
                ${f.status ? `<span style="color:var(--sem-green-text);font-size:10px">${esc(f.status)}</span>` : ''}
              </button>
            `).join('')}
        </div>
      </aside>

      <section class="ws-editor">
        <div class="ws-hdr">
          <span style="color:var(--ink-1)">${esc(fv?.path || 'Select a file')}</span>
          <span>${esc(fv?.language || '')}</span>
        </div>
        <div class="code-body">
          ${fv ? fv.lines.map((ln) => `
            <div class="code-line ${ln.add ? 'diff-add' : ''}">
              <span class="line-num">${ln.num}</span>
              <span class="line-text">${ln.add ? '+ ' : '  '}${esc(ln.text)}</span>
            </div>
          `).join('') : '<div class="empty-state">Select a file from Explorer.</div>'}
        </div>
      </section>

      <aside class="ws-panel">
        <div class="ws-hdr">
          <span style="color:var(--ink-1)">HERMES BRIDGE</span>
          <span style="color:var(--sem-green-text)">$0 API</span>
        </div>
        <div style="padding:10px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:5px;max-height:220px;overflow-y:auto">
          <div style="font-family:var(--font-mono);font-size:10px;color:var(--ink-3)">TARGET SESSION</div>
          ${state.sessions.slice(0, 6).map((item) => `
            <button class="pipe-router-btn ${item.id === s.id ? 'selected' : ''}" data-select-session="${esc(item.id)}">
              <span>${esc(item.providerName)}</span>
              <span style="font-family:var(--font-mono);font-size:10px;color:var(--ink-3)">${esc(item.agoLabel)}</span>
            </button>
          `).join('')}
        </div>
        <div style="flex:1;padding:12px;display:flex;flex-direction:column;gap:8px;overflow-y:auto">
          <div style="font-family:var(--font-mono);font-size:10px;color:var(--ink-3)">HARNESS STATUS</div>
          <div style="background:var(--bg-canvas);border:1px solid var(--border);border-radius:6px;padding:10px;font-size:12px;color:var(--ink-2)">
            ${latestRun ? `<strong>${esc(latestRun.statusLabel)}</strong><div style="margin-top:4px">${esc(latestRun.diff?.summary || '')}</div>` : `Ready to steer ${esc(s.providerName)}.`}
          </div>
        </div>
        <div style="padding:10px;border-top:1px solid var(--border);display:flex;gap:6px;background:var(--bg-canvas)">
          <input data-composer-input type="text" value="${esc(state.promptDraft)}" aria-label="Steer active session" style="flex:1;height:30px;padding:0 9px;border:1px solid var(--border-strong);border-radius:5px;background:var(--bg-elevated);outline:none;font-size:12px" />
          <button data-send-prompt class="btn-solid" style="height:30px">Run</button>
        </div>
      </aside>
    </div>
  `;
}

function renderMainStage() {
  const stage = $('mainStage');
  const s = getActiveSession();
  if (!s) {
    stage.innerHTML = '<div class="empty-state">No IDE sessions discovered yet. Open VS Code, Antigravity, Claude Code, Cursor, or Kiro, then click Refresh.</div>';
    return;
  }

  if (state.activeView === 'chatbox') stage.innerHTML = renderChatboxView(s);
  else if (state.activeView === 'split') stage.innerHTML = renderSplitMirrorView(s);
  else if (state.activeView === 'flow') stage.innerHTML = renderBridgeFlowView(s);
  else if (state.activeView === 'workspace') stage.innerHTML = renderWorkspaceView(s);

  bindStageEvents(stage, s);
}

function bindStageEvents(stage, s) {
  stage.querySelectorAll('[data-select-session]').forEach((el) => {
    el.addEventListener('click', async () => {
      state.activeSessionId = el.dataset.selectSession;
      renderAll();
      await loadSessionHistory(state.activeSessionId);
      if (state.activeView === 'workspace') await loadWorkspaceTree(state.activeSessionId);
    });
  });

  stage.querySelectorAll('[data-goto-view]').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeView = el.dataset.gotoView;
      renderAll();
    });
  });

  stage.querySelectorAll('[data-toggle-autoloop]').forEach((el) => {
    el.addEventListener('click', () => {
      updateConfig({ guardrails: { autoLoop: !state.config.guardrails.autoLoop } });
    });
  });

  stage.querySelectorAll('[data-toggle-trace]').forEach((el) => {
    el.addEventListener('click', () => {
      const k = el.dataset.toggleTrace;
      state.openTraces[k] = !state.openTraces[k];
      renderMainStage();
    });
  });

  stage.querySelectorAll('[data-manual-verify]').forEach((el) => {
    el.addEventListener('click', () => triggerManualVerify(el.dataset.manualVerify));
  });

  stage.querySelectorAll('[data-composer-input]').forEach((inp) => {
    inp.addEventListener('input', (e) => {
      state.promptDraft = e.target.value;
    });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        startHarnessRun(inp.value).catch((err) => alert(err.message));
      }
    });
  });

  stage.querySelectorAll('[data-send-prompt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = stage.querySelector('[data-composer-input]');
      startHarnessRun(inp ? inp.value : state.promptDraft).catch((err) => alert(err.message));
    });
  });

  stage.querySelectorAll('[data-send-now-prompt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = stage.querySelector('[data-composer-input]');
      startHarnessRun(inp ? inp.value : state.promptDraft, { sendNow: true }).catch((err) => alert(err.message));
    });
  });

  stage.querySelectorAll('[data-queue-prompt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = stage.querySelector('[data-composer-input]');
      startHarnessRun(inp ? inp.value : state.promptDraft, { forceQueue: true }).catch((err) => alert(err.message));
    });
  });

  stage.querySelectorAll('[data-toggle-queue]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.queueCollapsed = !state.queueCollapsed;
      renderMainStage();
    });
  });

  stage.querySelectorAll('[data-queue-send-now]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendQueuedItemNow(btn.dataset.queueSendNow).catch((err) => alert(err.message));
    });
  });

  stage.querySelectorAll('[data-queue-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editingQueueId = btn.dataset.queueEdit;
      renderMainStage();
      const input = stage.querySelector(`[data-queue-edit-input="${state.editingQueueId}"]`);
      if (input) input.focus();
    });
  });

  stage.querySelectorAll('[data-queue-edit-input]').forEach((inp) => {
    const qid = inp.dataset.queueEditInput;
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveQueuedItemEdit(qid, inp.value).catch((err) => alert(err.message));
      } else if (e.key === 'Escape') {
        state.editingQueueId = '';
        renderMainStage();
      }
    });
    inp.addEventListener('blur', () => {
      if (state.editingQueueId === qid) {
        saveQueuedItemEdit(qid, inp.value).catch((err) => alert(err.message));
      }
    });
  });

  stage.querySelectorAll('[data-queue-delete]').forEach((btn) => {
    btn.addEventListener('click', () => {
      deleteQueuedItem(btn.dataset.queueDelete).catch((err) => alert(err.message));
    });
  });

  stage.querySelectorAll('[data-guard]').forEach((chk) => {
    chk.addEventListener('change', (e) => {
      updateConfig({ guardrails: { [chk.dataset.guard]: e.target.checked } });
    });
  });

  stage.querySelectorAll('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', () => loadWorkspaceFile(s.id, btn.dataset.openFile));
  });

  const splitSel = $('splitSessionSelect');
  if (splitSel) {
    splitSel.addEventListener('change', async (e) => {
      state.activeSessionId = e.target.value;
      renderAll();
      await loadSessionHistory(state.activeSessionId);
    });
  }

  const flowTrans = $('flowTransportSelect');
  if (flowTrans) {
    flowTrans.addEventListener('change', (e) => {
      updateConfig({ sessionTransports: { [s.id]: e.target.value } });
    });
  }

  const verifyInp = $('verifyCmdInput');
  if (verifyInp) {
    verifyInp.addEventListener('change', (e) => {
      updateConfig({ sessionVerifyCmds: { [s.id]: e.target.value } });
    });
  }
}

async function openIntegrationsModal() {
  state.integrationNotice = '';
  $('integrationsModal').classList.remove('hidden');
  state.integrations = await apiJson('/api/integrations/status');
  renderIntegrationsModal();
}

function renderIntegrationsModal() {
  const info = state.integrations;
  if (!info) return;
  const body = $('modalBody');
  body.innerHTML = `
    <div style="font-size:12px;color:var(--ink-2)">OpenAI-compatible bridge URL: <code>${esc(info.baseUrl)}</code></div>
    ${state.integrationNotice ? `<div class="diff-summary"><div class="diff-pass">${SVG_CHECK}<span>${esc(state.integrationNotice)}</span></div></div>` : ''}
    <div class="int-row">
      <div>
        <strong>Hermes Agent</strong>
        <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--ink-3)">${esc(info.hermes.configPath)}</div>
      </div>
      <button id="wireHermesBtn" class="btn-outline">${info.hermes.wired ? 'Re-wire Hermes' : 'Wire Hermes'}</button>
    </div>
    <div class="int-row">
      <div>
        <strong>OpenClaw</strong>
        <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--ink-3)">${esc(info.openclaw.configPath)}</div>
      </div>
      <button id="wireOpenClawBtn" class="btn-outline">${info.openclaw.wired ? 'Re-wire OpenClaw' : 'Wire OpenClaw'}</button>
    </div>
    <div class="int-row">
      <div>
        <strong>VS Code Companion Relay</strong>
        <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--ink-3)">${esc(info.vscodeRelay?.targetDir || '')} (${info.vscodeRelay?.running ? 'running on 127.0.0.1:4791' : info.vscodeRelay?.installed ? 'installed, reload VS Code' : 'not installed'})</div>
      </div>
      <button id="wireVscodeRelayBtn" class="btn-outline">${info.vscodeRelay?.installed ? 'Reinstall Relay' : 'Install Relay'}</button>
    </div>
    <div>
      <div style="font-family:var(--font-mono);font-size:10.5px;color:var(--ink-3);margin-bottom:6px">MCP STDIO CONFIG</div>
      <div class="code-snippet">${esc(JSON.stringify(info.mcpSnippet, null, 2))}</div>
    </div>
  `;

  $('wireHermesBtn').addEventListener('click', async () => {
    const res = await apiJson('/api/integrations/wire', { method: 'POST', body: JSON.stringify({ target: 'hermes' }) });
    state.integrationNotice = `Wired Hermes Agent (backup: ${res.backupPath || 'new file'})`;
    state.integrations = await apiJson('/api/integrations/status');
    renderIntegrationsModal();
  });

  $('wireOpenClawBtn').addEventListener('click', async () => {
    const res = await apiJson('/api/integrations/wire', { method: 'POST', body: JSON.stringify({ target: 'openclaw' }) });
    state.integrationNotice = `Wired OpenClaw (backup: ${res.backupPath || 'new file'})`;
    state.integrations = await apiJson('/api/integrations/status');
    renderIntegrationsModal();
  });

  $('wireVscodeRelayBtn').addEventListener('click', async () => {
    const res = await apiJson('/api/integrations/wire', { method: 'POST', body: JSON.stringify({ target: 'vscode-relay' }) });
    state.integrationNotice = `Installed VS Code Companion Relay at ${res.targetDir} (reload VS Code to activate port ${res.port})`;
    state.integrations = await apiJson('/api/integrations/status');
    renderIntegrationsModal();
  });
}

function renderAll() {
  renderChrome();
  renderMainStage();
}

document.addEventListener('DOMContentLoaded', () => {
  applySidebarWidth(getSidebarWidth());
  loadInitialData();
  connectEvents();

  $('sidebarToggleBtn').addEventListener('click', () => {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    $('sidebar').classList.toggle('collapsed', state.sidebarCollapsed);
  });

  const wideBtn = $('sidebarWideBtn');
  if (wideBtn) {
    wideBtn.addEventListener('click', () => {
      const current = getSidebarWidth();
      applySidebarWidth(current >= 400 ? 310 : 460);
    });
  }

  const resizer = $('sidebarResizer');
  const sidebarEl = $('sidebar');
  if (resizer && sidebarEl) {
    resizer.addEventListener('pointerdown', (e) => {
      if (state.sidebarCollapsed) return;
      e.preventDefault();
      resizer.classList.add('dragging');
      sidebarEl.classList.add('resizing');
      const startX = e.clientX;
      const startW = sidebarEl.getBoundingClientRect().width;
      const onMove = (ev) => {
        applySidebarWidth(startW + (ev.clientX - startX));
      };
      const onUp = () => {
        resizer.classList.remove('dragging');
        sidebarEl.classList.remove('resizing');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }

  $('sessionSearch').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderChrome();
  });

  document.querySelectorAll('#providerFilters .prov-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.providerFilter = btn.dataset.provider;
      renderChrome();
    });
  });

  document.querySelectorAll('#viewSwitcher .seg-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.activeView = btn.dataset.view;
      renderAll();
      if (state.activeView === 'workspace' && state.activeSessionId) {
        await loadWorkspaceTree(state.activeSessionId);
      }
    });
  });

  $('primaryRunBtn').addEventListener('click', () => {
    const run = getActiveRun();
    if (run && run.active) {
      cancelActiveRun().catch((err) => alert(err.message));
    } else {
      startHarnessRun().catch((err) => alert(err.message));
    }
  });

  $('refreshBtn').addEventListener('click', () => refreshSessions().catch((err) => alert(err.message)));
  $('integrationsBtn').addEventListener('click', () => openIntegrationsModal().catch((err) => alert(err.message)));
  $('closeModalBtn').addEventListener('click', () => $('integrationsModal').classList.add('hidden'));
  $('integrationsModal').addEventListener('click', (e) => {
    if (e.target.id === 'integrationsModal') $('integrationsModal').classList.add('hidden');
  });

  $('sbAutoLoopBtn').addEventListener('click', () => {
    updateConfig({ guardrails: { autoLoop: !state.config.guardrails.autoLoop } });
  });

  $('sbTransportBtn').addEventListener('click', () => {
    const next = state.config.defaultTransport === 'auto'
      ? 'ui-ghost'
      : state.config.defaultTransport === 'ui-ghost'
        ? 'native-cli'
        : 'auto';
    updateConfig({ defaultTransport: next });
  });

  $('themeToggleBtn').addEventListener('click', () => {
    state.theme = state.theme === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
  });
});
