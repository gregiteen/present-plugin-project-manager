import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { classifyDirtyLines, isPinOnlyPackageJsonDiff } from './worktree-hygiene.mjs';
import { sendMessage, escalateToOperatorAlerts, forwardToPresentHomeSignal } from './coordination-messages.mjs';
import { recordActivity } from './coordination-activity.mjs';

export const RUN_STATES = Object.freeze([
  'queued',
  'running',
  'stalled',
  'steering',
  'held',
  'awaiting-human',
  'completed',
  'failed',
  'cancelled',
]);

export const SYSTEM_INTAKE_PRODUCERS = Object.freeze({
  'alert-response': { priority: 'critical', defaultProject: 'SYSTEM_ALERT_RESPONSE' },
  'gate-repair': { priority: 'high', defaultProject: 'SYSTEM_GATE_REPAIR' },
  'lesson-review': { priority: 'normal', defaultProject: 'SYSTEM_LESSON_REVIEW' },
});

export const DEFAULT_STALE_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_AUTO_STEERS = 3;

export const initialRunsState = () => ({ version: 1, runs: [] });

function mutateRuns(store, fn) {
  for (let attempt = 0; attempt < 16; attempt++) {
    const current = store.read(initialRunsState());
    const next = fn(current);
    if (next === null) return current;
    try {
      if (typeof store.write === 'function') {
        store.write(next);
      } else if (typeof store.update === 'function') {
        store.update(initialRunsState(), () => next);
      } else {
        throw new Error('PluginStateStore requires read() and write().');
      }
      return next;
    } catch (error) {
      if (!String(error?.message ?? '').includes('Plugin state version conflict')) throw error;
    }
  }
  throw new Error('Could not persist Project Manager runs after version conflicts.');
}

function isoNow(now = Date.now()) {
  return new Date(typeof now === 'number' ? now : Date.parse(now)).toISOString();
}

function toMs(value, fallback = Date.now()) {
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function defaultInspectGit(checkoutPath) {
  if (!checkoutPath) return { checked: false, clean: true, effectivelyClean: true, pinOnlyDirty: false, dirtyCount: 0, unpushedCount: 0 };
  try {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[key];
    const status = execFileSync('total-recall', ['git', '-C', checkoutPath, 'status', '--porcelain'], {
      cwd: checkoutPath,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    });
    const dirtyInfo = classifyDirtyLines(status);
    let pinOnlyDirty = false;
    if (!dirtyInfo.clean && dirtyInfo.pinOnlyCandidates) {
      if (dirtyInfo.files.includes('package.json')) {
        const diff = execFileSync('total-recall', ['git', '-C', checkoutPath, 'diff', '--', 'package.json'], {
          cwd: checkoutPath,
          env,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 5000,
        });
        pinOnlyDirty = isPinOnlyPackageJsonDiff(diff);
      } else {
        pinOnlyDirty = true;
      }
    }
    let unpushedCount = 0;
    try {
      const ahead = execFileSync('total-recall', ['git', '-C', checkoutPath, 'rev-list', '--count', '@{u}..HEAD'], {
        cwd: checkoutPath,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
      }).trim();
      unpushedCount = Number.parseInt(ahead, 10) || 0;
    } catch {
      unpushedCount = 0;
    }
    const clean = dirtyInfo.clean && unpushedCount === 0;
    const effectivelyClean = (dirtyInfo.clean || pinOnlyDirty) && unpushedCount === 0;
    return {
      checked: true,
      clean,
      effectivelyClean,
      pinOnlyDirty,
      dirtyCount: dirtyInfo.dirtyCount,
      dirtyFiles: dirtyInfo.files,
      unpushedCount,
    };
  } catch (error) {
    return { checked: false, clean: false, effectivelyClean: false, pinOnlyDirty: false, dirtyCount: null, unpushedCount: null, error: error.message };
  }
}

export function normalizeCallerSession(caller = null) {
  if (!caller || typeof caller !== 'object') return null;
  const sessionId = caller.sessionId ? String(caller.sessionId).trim() : null;
  const harness = caller.harness ? String(caller.harness).trim().toLowerCase() : null;
  const node = caller.node ? String(caller.node).trim() : null;
  const branch = caller.branch ? String(caller.branch).trim() : null;
  const conversationId = caller.conversationId ? String(caller.conversationId).trim() : null;
  if (!sessionId && !harness && !node && !conversationId) return null;
  return { sessionId, harness, node, branch, conversationId };
}

export function createRun(store, input = {}, { now = Date.now() } = {}) {
  const repo = String(input.repo || '').trim();
  const project = String(input.project || '').trim();
  const objective = String(input.objective || '').trim();
  if (!repo || !project || !objective) {
    throw new Error('Project Manager run requires repo, project, and objective.');
  }
  const timestamp = isoNow(now);
  const runId = String(input.runId || `pmr-${randomUUID().slice(0, 12)}`);
  const priority = String(input.priority || 'mission').trim().toLowerCase();
  const staleThresholdMs = Number(input.staleThresholdMs) > 0 ? Number(input.staleThresholdMs) : DEFAULT_STALE_MS;
  const maxAutoSteers = Number.isInteger(input.maxAutoSteers) && input.maxAutoSteers >= 0
    ? input.maxAutoSteers
    : DEFAULT_MAX_AUTO_STEERS;

  const record = {
    runId,
    repo,
    checkoutPath: input.checkoutPath ? String(input.checkoutPath) : null,
    project,
    taskId: input.taskId ? String(input.taskId).trim() : null,
    recommendationId: input.recommendationId ? String(input.recommendationId).trim() : null,
    objective,
    priority,
    producer: input.producer ? String(input.producer).trim() : 'operator',
    idempotencyKey: input.idempotencyKey ? String(input.idempotencyKey).trim() : null,
    callerSession: normalizeCallerSession(input.callerSession),
    handoffTicketId: input.handoffTicketId ? String(input.handoffTicketId) : null,
    status: input.status && RUN_STATES.includes(input.status) ? input.status : 'queued',
    attempts: 0,
    maxAutoSteers,
    staleThresholdMs,
    startedAt: timestamp,
    lastProgressAt: timestamp,
    completedAt: null,
    needsHuman: false,
    humanReason: null,
    metaharnessJobId: input.metaharnessJobId ? String(input.metaharnessJobId) : null,
    notifiedTransitions: {},
    closure: {
      gitClean: false,
      pushed: false,
      deployed: input.deployRequired === false,
      requireCleanTree: input.requireCleanTree !== false,
    },
    history: [{ at: timestamp, status: 'queued', note: 'Run registered under Project Manager supervision' }],
  };

  mutateRuns(store, current => {
    const runs = Array.isArray(current.runs) ? [...current.runs] : [];
    const existingIndex = runs.findIndex(r => r.runId === runId);
    if (existingIndex >= 0) runs[existingIndex] = record;
    else runs.push(record);
    return { version: 1, runs: runs.slice(-250) };
  });

  return { ok: true, run: record };
}
export function intakeSystemRun(store, input = {}, { now = Date.now() } = {}) {
  const producer = String(input.producer || '').trim().toLowerCase();
  const spec = SYSTEM_INTAKE_PRODUCERS[producer];
  if (!spec) {
    throw new Error(`Invalid system intake producer ${JSON.stringify(producer)}; expected one of ${Object.keys(SYSTEM_INTAKE_PRODUCERS).join(', ')}.`);
  }
  const idempotencyKey = input.idempotencyKey ? String(input.idempotencyKey).trim() : null;
  if (idempotencyKey) {
    const existing = listRuns(store).find(r => r.producer === producer && r.idempotencyKey === idempotencyKey && !['cancelled', 'failed'].includes(r.status));
    if (existing) {
      return { ok: true, reused: true, run: existing };
    }
  }
  const repo = String(input.repo || 'system').trim();
  const project = String(input.project || spec.defaultProject).trim();
  const objective = String(input.objective || `${producer} job`).trim();
  const created = createRun(store, {
    ...input,
    repo,
    project,
    objective,
    producer,
    idempotencyKey,
    priority: producer === 'alert-response' ? 'critical' : (input.priority || spec.priority),
    requireCleanTree: input.requireCleanTree ?? false,
    deployRequired: input.deployRequired ?? false,
  }, { now });
  return { ok: true, reused: false, run: created.run };
}

export function updateRun(store, runId, patch = {}, { now = Date.now(), inspectGit = defaultInspectGit } = {}) {
  const id = String(runId || '').trim();
  if (!id) throw new Error('runId is required.');
  const timestamp = isoNow(now);
  let updated = null;

  mutateRuns(store, current => {
    const runs = Array.isArray(current.runs)
      ? current.runs.map(r => ({
          ...r,
          history: [...(r.history || [])],
          closure: { ...(r.closure || {}) },
          notifiedTransitions: { ...(r.notifiedTransitions || {}) },
        }))
      : [];
    const idx = runs.findIndex(r => r.runId === id || (r.metaharnessJobId && r.metaharnessJobId === id));
    if (idx < 0) throw new Error(`Unknown Project Manager run ${id}`);
    const run = runs[idx];

    if (patch.metaharnessJobId !== undefined) run.metaharnessJobId = patch.metaharnessJobId;
    if (patch.handoffTicketId !== undefined) run.handoffTicketId = patch.handoffTicketId;
    if (patch.callerSession !== undefined) run.callerSession = normalizeCallerSession(patch.callerSession);
    if (patch.closure && typeof patch.closure === 'object') {
      run.closure = { ...run.closure, ...patch.closure };
    }

    let nextStatus = patch.status ?? run.status;
    if (!RUN_STATES.includes(nextStatus)) {
      throw new Error(`Invalid Project Manager run status: ${nextStatus}`);
    }

    let note = patch.note ? String(patch.note).trim() : null;

    if (nextStatus === 'completed' && run.closure?.requireCleanTree !== false) {
      const gitCheck = patch.gitCheck ?? inspectGit(run.checkoutPath);
      const treeOk = gitCheck?.effectivelyClean !== undefined ? Boolean(gitCheck.effectivelyClean) : Boolean(gitCheck?.clean);
      run.closure.gitClean = Boolean(gitCheck?.clean) || Boolean(gitCheck?.pinOnlyDirty);
      run.closure.pinOnlyDirty = Boolean(gitCheck?.pinOnlyDirty);
      run.closure.pushed = gitCheck?.checked ? gitCheck.unpushedCount === 0 : Boolean(run.closure.pushed);
      if (gitCheck?.checked && !treeOk) {
        nextStatus = 'stalled';
        note = `Completion blocked: checkout has ${gitCheck.dirtyCount} dirty file(s) and ${gitCheck.unpushedCount} unpushed commit(s).`;
      }
    }

    run.status = nextStatus;
    run.lastProgressAt = timestamp;
    if (nextStatus === 'completed') {
      run.completedAt = timestamp;
      run.needsHuman = false;
      run.humanReason = null;
    } else if (nextStatus === 'awaiting-human') {
      run.needsHuman = true;
      run.humanReason = String(patch.humanReason || note || 'Human guidance or permission required.').trim();
    } else if (patch.needsHuman !== undefined) {
      run.needsHuman = Boolean(patch.needsHuman);
      run.humanReason = run.needsHuman ? String(patch.humanReason || run.humanReason || 'Human guidance required.').trim() : null;
    }

    run.history.push({ at: timestamp, status: nextStatus, note: note || `Transitioned to ${nextStatus}` });
    if (run.history.length > 50) run.history = run.history.slice(-50);

    runs[idx] = run;
    updated = run;
    return { version: 1, runs };
  });

  return { ok: true, run: updated };
}

function messageTypeForStatus(status, needsHuman = false) {
  if (needsHuman || status === 'awaiting-human') return 'JOB_NEEDS_HUMAN';
  if (status === 'completed') return 'JOB_COMPLETED';
  if (status === 'stalled') return 'JOB_STALLED';
  if (status === 'held') return 'JOB_HELD';
  return 'JOB_FAILED';
}

export async function notifyTerminalRun({
  runsStore,
  messagesStore = null,
  activityStore = null,
  runId = null,
  metaharnessJobId = null,
  status = 'completed',
  summary = '',
  humanReason = null,
  needsHuman = false,
  gitCheck = undefined,
  inspectGit = defaultInspectGit,
  escalateFn = escalateToOperatorAlerts,
  signalFn = forwardToPresentHomeSignal,
  cwd = process.cwd(),
  now = Date.now(),
} = {}) {
  const lookup = String(runId || metaharnessJobId || '').trim();
  if (!lookup) throw new Error('notifyTerminalRun requires runId or metaharnessJobId.');
  const updated = updateRun(runsStore, lookup, {
    ...(metaharnessJobId ? { metaharnessJobId } : {}),
    status,
    note: summary || `Terminal transition: ${status}`,
    ...(needsHuman ? { needsHuman: true, humanReason: humanReason || summary } : {}),
    ...(gitCheck !== undefined ? { gitCheck } : {}),
  }, { now, inspectGit });

  const run = updated.run;
  const msgType = messageTypeForStatus(run.status, run.needsHuman);
  const transitionKey = `${msgType}:${run.status}`;
  if (run.notifiedTransitions?.[transitionKey]) {
    return { ok: true, duplicate: true, run, messageType: msgType, message: null, escalated: false };
  }

  let deliveredMsg = null;
  if (messagesStore) {
    const targetSession = run.callerSession?.sessionId || null;
    const to = targetSession
      ? { kind: 'session', target: targetSession }
      : { kind: 'repo', target: run.repo };
    const subject = `[${msgType}] ${run.repo}/${run.project}: ${run.objective}`.slice(0, 160);
    const body = [
      `Run ID: ${run.runId}`,
      run.metaharnessJobId ? `Metaharness Job: ${run.metaharnessJobId}` : null,
      `Status: ${run.status}`,
      summary ? `Summary: ${summary}` : null,
      run.humanReason ? `Needs Human: ${run.humanReason}` : null,
    ].filter(Boolean).join('\n');

    const sent = sendMessage(messagesStore, {
      type: msgType,
      urgency: msgType === 'JOB_COMPLETED' ? 'normal' : 'high',
      from: { actor: 'project-manager', harness: 'project-manager', node: 'cloud' },
      to,
      repoName: run.repo,
      checkoutPath: run.checkoutPath || null,
      projectName: run.project,
      subject,
      body,
      refs: { pmRunId: run.runId, metaharnessJobId: run.metaharnessJobId, taskId: run.taskId },
    }, { now });
    deliveredMsg = sent.message;
  }

  if (activityStore) {
    recordActivity(activityStore, {
      type: `run.${run.status}`,
      repoName: run.repo,
      checkoutPath: run.checkoutPath || null,
      sessionId: run.callerSession?.sessionId || null,
      actor: 'project-manager',
      summary: `${msgType} on ${run.runId} (${run.repo}/${run.project})`,
      meta: { runId: run.runId, metaharnessJobId: run.metaharnessJobId, status: run.status, messageId: deliveredMsg?.messageId || null },
    }, { now });
  }

  let escalation = null;
  if ((run.needsHuman || run.status === 'awaiting-human') && typeof escalateFn === 'function' && deliveredMsg) {
    escalation = await escalateFn({ message: deliveredMsg, cwd: run.checkoutPath || cwd });
  }
  let surfaceSignal = null;
  if (typeof signalFn === 'function' && deliveredMsg) {
    surfaceSignal = await signalFn({ message: deliveredMsg, cwd: run.checkoutPath || cwd });
  }

  const ts = isoNow(now);
  mutateRuns(runsStore, current => {
    const runs = Array.isArray(current.runs) ? current.runs.map(r => ({ ...r, notifiedTransitions: { ...(r.notifiedTransitions || {}) } })) : [];
    const idx = runs.findIndex(r => r.runId === run.runId);
    if (idx < 0) return null;
    runs[idx].notifiedTransitions[transitionKey] = { at: ts, messageId: deliveredMsg?.messageId || null };
    return { version: 1, runs };
  });

  return {
    ok: true,
    duplicate: false,
    run: listRuns(runsStore).find(r => r.runId === run.runId) || run,
    messageType: msgType,
    message: deliveredMsg,
    escalated: Boolean(escalation?.delivered),
    ...(escalation ? { escalation } : {}),
    ...(surfaceSignal?.attempted ? { surfaceSignal } : {}),
  };
}

export function listRuns(store, filters = {}) {
  const state = store.read(initialRunsState());
  let runs = Array.isArray(state.runs) ? state.runs : [];
  if (filters.repo) {
    const needle = String(filters.repo).toLowerCase();
    runs = runs.filter(r => String(r.repo || '').toLowerCase() === needle);
  }
  if (filters.project) {
    const needle = String(filters.project).toLowerCase();
    runs = runs.filter(r => String(r.project || '').toLowerCase() === needle);
  }
  if (filters.status) {
    const needle = String(filters.status).toLowerCase();
    runs = runs.filter(r => String(r.status || '').toLowerCase() === needle);
  }
  if (filters.needsHuman) {
    runs = runs.filter(r => Boolean(r.needsHuman) || r.status === 'awaiting-human');
  }
  return runs;
}

export function needsHumanRuns(store) {
  return listRuns(store, { needsHuman: true });
}

export function superviseRuns(store, { now = Date.now(), steerFn = null, inspectGit = null } = {}) {
  const nowMs = toMs(now);
  const timestamp = isoNow(nowMs);
  const snapshot = store.read(initialRunsState());
  const existingRuns = Array.isArray(snapshot.runs) ? snapshot.runs : [];
  const hasActiveOrRecoverable = existingRuns.some(r => !['completed', 'cancelled', 'held', 'awaiting-human'].includes(r.status));
  if (!hasActiveOrRecoverable) {
    return {
      ok: true,
      idle: true,
      checkedAt: timestamp,
      actions: [],
      awaitingHuman: existingRuns.filter(r => Boolean(r.needsHuman) || r.status === 'awaiting-human'),
    };
  }

  const actions = [];
  const gitInspector = typeof inspectGit === 'function' ? inspectGit : defaultInspectGit;

  mutateRuns(store, current => {
    const runs = Array.isArray(current.runs)
      ? current.runs.map(r => ({ ...r, history: [...(r.history || [])], closure: { ...(r.closure || {}) } }))
      : [];
    let mutated = false;

    for (const run of runs) {
      if (['completed', 'cancelled', 'held', 'awaiting-human'].includes(run.status)) continue;

      const lastNote = String(run.history?.at(-1)?.note || '');
      if (run.status === 'stalled' && run.checkoutPath && /^Completion blocked: checkout has /i.test(lastNote)) {
        const gitCheck = gitInspector(run.checkoutPath);
        const treeOk = gitCheck?.effectivelyClean !== undefined ? Boolean(gitCheck.effectivelyClean) : Boolean(gitCheck?.clean);
        if (gitCheck?.checked && treeOk) {
          run.status = 'completed';
          run.completedAt = timestamp;
          run.lastProgressAt = timestamp;
          run.needsHuman = false;
          run.humanReason = null;
          run.closure.gitClean = true;
          run.closure.pinOnlyDirty = Boolean(gitCheck.pinOnlyDirty);
          run.closure.pushed = gitCheck.unpushedCount === 0;
          const note = gitCheck.pinOnlyDirty
            ? 'Auto-closed after Git re-probe confirmed only Present pin-alignment metadata differed.'
            : 'Auto-closed after Git re-probe confirmed clean pushed working tree.';
          run.history.push({ at: timestamp, status: 'completed', note });
          actions.push({ runId: run.runId, action: 'completed-on-git-reprobe', note });
          mutated = true;
          continue;
        }
      }

      const lastMs = toMs(run.lastProgressAt || run.startedAt, nowMs);
      const staleThreshold = Number(run.staleThresholdMs) > 0 ? Number(run.staleThresholdMs) : DEFAULT_STALE_MS;
      const isStale = run.status === 'running' && (nowMs - lastMs) > staleThreshold;
      const needsRecovery = isStale || run.status === 'stalled' || run.status === 'failed';

      if (!needsRecovery) continue;
      mutated = true;

      const triggerReason = isStale
        ? `No progress for ${Math.round((nowMs - lastMs) / 60000)}m (threshold ${Math.round(staleThreshold / 60000)}m)`
        : run.status === 'failed'
          ? 'Run failed and requires immediate Project Manager follow-up'
          : 'Run stalled and requires immediate Project Manager steering';

      if (run.attempts < (run.maxAutoSteers ?? DEFAULT_MAX_AUTO_STEERS)) {
        run.attempts += 1;
        let steerResult = { ok: true, note: `Auto-steer attempt ${run.attempts}/${run.maxAutoSteers}: investigating and resuming to clean-tree completion` };
        if (typeof steerFn === 'function') {
          try {
            const custom = steerFn(run, { triggerReason, attempt: run.attempts });
            if (custom && typeof custom === 'object') steerResult = { ...steerResult, ...custom };
          } catch (error) {
            steerResult = { ok: false, needsHuman: true, humanReason: `Auto-steer error: ${error.message}` };
          }
        }

        if (steerResult.needsHuman) {
          run.status = 'awaiting-human';
          run.needsHuman = true;
          run.humanReason = String(steerResult.humanReason || triggerReason);
          run.lastProgressAt = timestamp;
          run.history.push({ at: timestamp, status: 'awaiting-human', note: run.humanReason });
          actions.push({ runId: run.runId, action: 'escalated', reason: run.humanReason });
        } else {
          run.status = 'steering';
          run.needsHuman = false;
          run.humanReason = null;
          run.lastProgressAt = timestamp;
          run.history.push({ at: timestamp, status: 'steering', note: `${triggerReason} -> ${steerResult.note}` });
          actions.push({ runId: run.runId, action: 'steered', attempt: run.attempts, reason: triggerReason });
        }
      } else {
        run.status = 'awaiting-human';
        run.needsHuman = true;
        run.humanReason = `Exhausted ${run.maxAutoSteers} automatic recovery attempts (${triggerReason}). Human guidance required.`;
        run.lastProgressAt = timestamp;
        run.history.push({ at: timestamp, status: 'awaiting-human', note: run.humanReason });
        actions.push({ runId: run.runId, action: 'escalated', reason: run.humanReason });
      }
    }

    return mutated ? { version: 1, runs } : null;
  });

  return {
    ok: true,
    idle: actions.length === 0,
    checkedAt: timestamp,
    actions,
    awaitingHuman: needsHumanRuns(store),
  };
}
