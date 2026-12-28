import fs from 'node:fs';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getRuntimePaths, loadConfig } from '../config.mjs';
import { dispatchToSession } from '../bridge/index.mjs';
import { buildHarnessPrompt } from './prompt-builder.mjs';
import { captureWorkspaceSnapshot, computeWorkspaceDiff, runLocalVerifier } from './verifier.mjs';

export function supportsSessionQueue(provider) {
  return provider !== 'claude-code' && provider !== 'claude-desktop';
}

export class HermesOrchestrator extends EventEmitter {
  constructor(registry, options = {}) {
    super();
    this.registry = registry;
    this.dispatchFn = options.dispatchFn || dispatchToSession;
    this.verifierFn = options.verifierFn || runLocalVerifier;
    this.persist = options.persist !== false;
    this.runs = new Map();
    this.controllers = new Map();
    this.manualVerifyFlags = new Set();
    this.queues = new Map();
    this.activeSessionRun = new Map();
    if (this.persist) this._loadRuns();
  }

  _loadRuns() {
    const { runsFile } = getRuntimePaths();
    try {
      if (!fs.existsSync(runsFile)) return;
      const list = JSON.parse(fs.readFileSync(runsFile, 'utf8'));
      if (Array.isArray(list)) {
        for (const r of list.slice(-50)) {
          if (r && r.runId) this.runs.set(r.runId, r);
        }
      }
    } catch {}
  }

  _saveRuns() {
    if (!this.persist) return;
    const { stateDir, runsFile } = getRuntimePaths();
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      const list = [...this.runs.values()].slice(-50);
      fs.writeFileSync(runsFile, JSON.stringify(list, null, 2), 'utf8');
    } catch {}
  }

  listRuns(sessionId = '') {
    const all = [...this.runs.values()].sort((a, b) => b.createdAt - a.createdAt);
    return sessionId ? all.filter((r) => r.sessionId === sessionId) : all;
  }

  getRun(runId) {
    return this.runs.get(runId) || null;
  }

  getQueue(sessionId = '') {
    if (sessionId) return [...(this.queues.get(sessionId) || [])];
    const all = [];
    for (const list of this.queues.values()) {
      all.push(...list);
    }
    all.sort((a, b) => a.createdAt - b.createdAt);
    return all;
  }

  enqueueItem({ sessionId, goal, transport, verifyCmd, guardrails }) {
    const cleanGoal = String(goal || '').trim();
    if (!cleanGoal) throw new Error('Goal cannot be empty.');
    const item = {
      queueId: `q_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      sessionId,
      goal: cleanGoal,
      transport,
      verifyCmd,
      guardrails,
      createdAt: Date.now()
    };
    if (!this.queues.has(sessionId)) this.queues.set(sessionId, []);
    const list = this.queues.get(sessionId);
    list.push(item);
    this.emit('queue_updated', { sessionId, queue: [...list] });
    return item;
  }

  updateQueuedItem(queueId, goal) {
    const cleanGoal = String(goal || '').trim();
    if (!cleanGoal) throw new Error('Goal cannot be empty.');
    for (const [sessionId, list] of this.queues.entries()) {
      const target = list.find((item) => item.queueId === queueId);
      if (target) {
        target.goal = cleanGoal;
        this.emit('queue_updated', { sessionId, queue: [...list] });
        return target;
      }
    }
    return null;
  }

  removeQueuedItem(queueId) {
    for (const [sessionId, list] of this.queues.entries()) {
      const idx = list.findIndex((item) => item.queueId === queueId);
      if (idx >= 0) {
        list.splice(idx, 1);
        this.emit('queue_updated', { sessionId, queue: [...list] });
        return true;
      }
    }
    return false;
  }

  async sendQueuedNow(queueId) {
    let found = null;
    for (const [sessionId, list] of this.queues.entries()) {
      const idx = list.findIndex((item) => item.queueId === queueId);
      if (idx >= 0) {
        [found] = list.splice(idx, 1);
        this.emit('queue_updated', { sessionId, queue: [...list] });
        break;
      }
    }
    if (!found) return null;
    return this._launchRun(found, { bypassSessionLock: true });
  }

  _finishSessionRun(run) {
    if (this.activeSessionRun.get(run.sessionId) === run.runId) {
      this.activeSessionRun.delete(run.sessionId);
      this._drainSessionQueue(run.sessionId);
    }
  }

  _drainSessionQueue(sessionId) {
    if (this.activeSessionRun.has(sessionId)) return;
    const list = this.queues.get(sessionId);
    if (!list || list.length === 0) return;
    const nextItem = list.shift();
    this.emit('queue_updated', { sessionId, queue: [...list] });
    this._launchRun(nextItem, { bypassSessionLock: false }).catch(() => {});
  }

  cancelRun(runId) {
    const ctrl = this.controllers.get(runId);
    const run = this.runs.get(runId);
    if (!run) return false;
    if (ctrl) {
      ctrl.abort();
      this.controllers.delete(runId);
    }
    if (run.active) {
      run.active = false;
      run.status = 'cancelled';
      run.stage = 6;
      run.statusLabel = 'Cancelled';
      run.finishedAt = Date.now();
      this._emitAndSave('run_finished', run);
      this._finishSessionRun(run);
    }
    return true;
  }

  triggerManualVerify(runId) {
    const run = this.runs.get(runId);
    if (!run || !run.active) return false;
    this.manualVerifyFlags.add(runId);
    return true;
  }

  _emitAndSave(eventName, run, extra = {}) {
    this._saveRuns();
    this.emit(eventName, { ...run, ...extra });
  }

  async startRun(params) {
    const { sessionId, goal, transport, verifyCmd, guardrails, forceQueue, sendNow } = params;
    const session = this.registry.getSession(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    const cleanGoal = String(goal || '').trim();
    if (!cleanGoal) throw new Error('Goal cannot be empty.');

    if (!supportsSessionQueue(session.provider)) {
      return this._launchRun({ sessionId: session.id, goal: cleanGoal, transport, verifyCmd, guardrails }, { bypassSessionLock: true });
    }

    if (sendNow === true) {
      return this._launchRun({ sessionId: session.id, goal: cleanGoal, transport, verifyCmd, guardrails }, { bypassSessionLock: true });
    }

    if (forceQueue === true || this.activeSessionRun.has(session.id)) {
      const queueItem = this.enqueueItem({ sessionId: session.id, goal: cleanGoal, transport, verifyCmd, guardrails });
      return { queued: true, queueItem, queue: this.getQueue(session.id) };
    }

    return this._launchRun({ sessionId: session.id, goal: cleanGoal, transport, verifyCmd, guardrails }, { bypassSessionLock: false });
  }

  async _launchRun({ sessionId, goal, transport, verifyCmd, guardrails }, { bypassSessionLock = false } = {}) {
    const session = this.registry.getSession(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    const cleanGoal = String(goal || '').trim();
    if (!cleanGoal) throw new Error('Goal cannot be empty.');

    const cfg = loadConfig();
    const effectiveGuardrails = {
      ...cfg.guardrails,
      ...(guardrails && typeof guardrails === 'object' ? guardrails : {})
    };
    const effectiveVerifyCmd = verifyCmd !== undefined ? String(verifyCmd).trim() : (session.verifyCmd || '');
    const effectiveTransport = transport || session.transport || cfg.defaultTransport || 'auto';
    const maxRetries = effectiveGuardrails.autoLoop ? Math.max(1, Number(effectiveGuardrails.maxRetries) || 3) : 1;

    const runId = `run_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const controller = new AbortController();
    this.controllers.set(runId, controller);
    if (!bypassSessionLock || !this.activeSessionRun.has(session.id)) {
      this.activeSessionRun.set(session.id, runId);
    }

    const run = {
      runId,
      sessionId: session.id,
      sessionName: session.providerName,
      workspace: session.workspace,
      goal: cleanGoal,
      transport: effectiveTransport,
      verifyCmd: effectiveVerifyCmd,
      guardrails: effectiveGuardrails,
      active: true,
      status: 'running',
      stage: 1,
      stageName: 'harness',
      statusLabel: 'Wrapping prompt with harness',
      loopCount: 1,
      maxLoops: maxRetries,
      typedText: '',
      replyText: '',
      diff: { isGit: false, changedFiles: [], totalAdded: 0, totalRemoved: 0, summary: 'Pending' },
      verifier: null,
      trace: [],
      error: '',
      createdAt: Date.now(),
      finishedAt: null
    };

    this.runs.set(runId, run);
    this._emitAndSave('run_created', run);

    this._executeLoop(run, session, controller).catch((err) => {
      if (run.status === 'cancelled') return;
      run.active = false;
      run.status = 'failed';
      run.stage = 6;
      run.stageName = 'failed';
      run.statusLabel = 'Failed';
      run.error = err?.message || String(err);
      run.trace.push(`Error: ${run.error}`);
      run.finishedAt = Date.now();
      this.controllers.delete(runId);
      this.manualVerifyFlags.delete(runId);
      this._emitAndSave('run_finished', run);
      this._finishSessionRun(run);
    });

    return run;
  }

  async _executeLoop(run, session, controller) {
    let previousFailure = null;

    for (let loop = 1; loop <= run.maxLoops; loop += 1) {
      if (controller.signal.aborted) break;

      run.loopCount = loop;
      run.stage = 1;
      run.stageName = 'harness';
      run.statusLabel = loop === 1 ? 'Wrapping prompt with harness' : `Preparing retry loop ${loop}/${run.maxLoops}`;

      const snapshot = await captureWorkspaceSnapshot(session.workspace);
      const wrappedPrompt = buildHarnessPrompt({
        goal: run.goal,
        session,
        guardrails: run.guardrails,
        verifyCmd: run.verifyCmd,
        loopNumber: loop,
        previousFailure
      });

      run.typedText = wrappedPrompt;
      run.trace.push(`Loop ${loop}: built harness prompt (${wrappedPrompt.length} chars)`);
      this.emit('run_stage', { ...run });

      run.stage = 2;
      run.stageName = 'dispatching';
      run.statusLabel = `Dispatching to ${session.providerName} (${run.transport})`;
      this.emit('run_stage', { ...run });

      let streamed = '';
      const dispatchRes = await this.dispatchFn({
        session,
        prompt: wrappedPrompt,
        transport: run.transport,
        options: {
          shouldStopWaiting: () => this.manualVerifyFlags.has(run.runId)
        },
        signal: controller.signal,
        onEvent: (ev) => {
          if (ev.type === 'ghost_typing') {
            this.emit('ghost_typing', { runId: run.runId, sessionId: run.sessionId, ...ev });
          } else if (ev.type === 'stream' && ev.chunk) {
            streamed += ev.chunk;
            run.replyText = streamed;
            this.emit('dispatch_stream', { runId: run.runId, sessionId: run.sessionId, chunk: ev.chunk, text: streamed });
          }
        }
      });

      this.manualVerifyFlags.delete(run.runId);
      run.stage = 3;
      run.stageName = 'awaiting_reply';
      run.statusLabel = `Captured response via ${dispatchRes.transport || run.transport}`;
      run.replyText = dispatchRes.reply || streamed;
      run.trace.push(`Loop ${loop}: dispatched via ${dispatchRes.transport || run.transport}`);
      this.emit('run_stage', { ...run });

      const diff = await computeWorkspaceDiff(session.workspace, snapshot);
      run.diff = diff;
      run.trace.push(`Loop ${loop}: diff -> ${diff.summary}`);

      run.stage = 4;
      run.stageName = 'verifying';
      run.statusLabel = run.verifyCmd ? `Running verifier: ${run.verifyCmd}` : 'No verifier configured';
      this.emit('run_stage', { ...run });

      const verifier = await this.verifierFn({
        workspacePath: session.workspace,
        command: run.verifyCmd,
        signal: controller.signal,
        onOutput: (chunk) => {
          this.emit('verifier_output', { runId: run.runId, sessionId: run.sessionId, chunk });
        }
      });

      run.verifier = verifier;
      run.trace.push(
        verifier.skipped
          ? `Loop ${loop}: verifier skipped (${verifier.output})`
          : `Loop ${loop}: verifier exit ${verifier.exitCode} (${verifier.passed ? 'PASS' : 'FAIL'}) in ${verifier.durationMs}ms`
      );

      if (verifier.passed) {
        run.active = false;
        run.status = 'completed';
        run.stage = 6;
        run.stageName = 'completed';
        run.statusLabel = verifier.skipped ? 'Completed (no verifier)' : 'Verified & Passed';
        run.finishedAt = Date.now();
        this.controllers.delete(run.runId);
        this._emitAndSave('run_finished', run);
        this._finishSessionRun(run);
        return;
      }

      if (loop < run.maxLoops && run.guardrails.autoLoop && !controller.signal.aborted) {
        run.stage = 5;
        run.stageName = 'retrying';
        run.statusLabel = `Loop ${loop} failed (exit ${verifier.exitCode}) - retrying`;
        previousFailure = {
          exitCode: verifier.exitCode,
          output: verifier.output,
          diffSummary: diff.summary
        };
        this.emit('run_stage', { ...run });
        continue;
      }

      run.active = false;
      run.status = 'failed';
      run.stage = 6;
      run.stageName = 'failed';
      run.statusLabel = `Verifier failed (exit ${verifier.exitCode})`;
      run.error = `Verifier command failed with exit code ${verifier.exitCode}.`;
      run.finishedAt = Date.now();
      this.controllers.delete(run.runId);
      this._emitAndSave('run_finished', run);
      this._finishSessionRun(run);
      return;
    }
  }
}
