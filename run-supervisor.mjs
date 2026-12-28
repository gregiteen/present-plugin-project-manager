import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const RUN_STATES = Object.freeze([
  'queued',
  'running',
  'stalled',
  'steering',
  'awaiting-human',
  'completed',
  'failed',
]);

export const DEFAULT_STALE_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_AUTO_STEERS = 3;

export const initialRunsState = () => ({ version: 1, runs: [] });

function mutateRuns(store, fn) {
  for (let attempt = 0; attempt < 16; attempt++) {
    const current = store.read(initialRunsState());
    const next = fn(current);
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
  if (!checkoutPath) return { checked: false, clean: true, dirtyCount: 0, unpushedCount: 0 };
  try {
    const env = { ...process.env };
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[key];
    const status = execFileSync('total-recall', ['git', '-C', checkoutPath, 'status', '--porcelain'], {
      cwd: checkoutPath,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    });
    const dirtyLines = status.split(/\r?\n/).filter(Boolean);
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
    return {
      checked: true,
      clean: dirtyLines.length === 0 && unpushedCount === 0,
      dirtyCount: dirtyLines.length,
      unpushedCount,
    };
  } catch (error) {
    return { checked: false, clean: false, dirtyCount: null, unpushedCount: null, error: error.message };
  }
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
    status: 'queued',
    attempts: 0,
    maxAutoSteers,
    staleThresholdMs,
    startedAt: timestamp,
    lastProgressAt: timestamp,
    completedAt: null,
    needsHuman: false,
    humanReason: null,
    metaharnessJobId: input.metaharnessJobId ? String(input.metaharnessJobId) : null,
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

export function updateRun(store, runId, patch = {}, { now = Date.now(), inspectGit = defaultInspectGit } = {}) {
  const id = String(runId || '').trim();
  if (!id) throw new Error('runId is required.');
  const timestamp = isoNow(now);
  let updated = null;

  mutateRuns(store, current => {
    const runs = Array.isArray(current.runs) ? current.runs.map(r => ({ ...r, history: [...(r.history || [])], closure: { ...(r.closure || {}) } })) : [];
    const idx = runs.findIndex(r => r.runId === id);
    if (idx < 0) throw new Error(`Unknown Project Manager run ${id}`);
    const run = runs[idx];

    if (patch.metaharnessJobId !== undefined) run.metaharnessJobId = patch.metaharnessJobId;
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
      run.closure.gitClean = Boolean(gitCheck?.clean);
      run.closure.pushed = gitCheck?.checked ? gitCheck.unpushedCount === 0 : Boolean(run.closure.pushed);
      if (gitCheck?.checked && !gitCheck.clean) {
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

/**
 * Supervises all active, stalled, or failed runs:
 * - Detects stale running runs (> staleThresholdMs without progress)
 * - Automatically investigates and steers stalled/failed runs up to maxAutoSteers
 * - Escalates to awaiting-human (needsHuman: true) ONLY when auto-steering is exhausted or human input is required
 */
export function superviseRuns(store, { now = Date.now(), steerFn = null } = {}) {
  const nowMs = toMs(now);
  const timestamp = isoNow(nowMs);
  const actions = [];

  mutateRuns(store, current => {
    const runs = Array.isArray(current.runs)
      ? current.runs.map(r => ({ ...r, history: [...(r.history || [])], closure: { ...(r.closure || {}) } }))
      : [];

    for (const run of runs) {
      if (run.status === 'completed' || run.status === 'awaiting-human') continue;

      const lastMs = toMs(run.lastProgressAt || run.startedAt, nowMs);
      const staleThreshold = Number(run.staleThresholdMs) > 0 ? Number(run.staleThresholdMs) : DEFAULT_STALE_MS;
      const isStale = run.status === 'running' && (nowMs - lastMs) > staleThreshold;
      const needsRecovery = isStale || run.status === 'stalled' || run.status === 'failed';

      if (!needsRecovery) continue;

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

    return { version: 1, runs };
  });

  return {
    ok: true,
    checkedAt: timestamp,
    actions,
    awaitingHuman: needsHumanRuns(store),
  };
}
