import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRecommendations } from '../recommendations.mjs';
import { classifyDirtyLines, isPinOnlyPackageJsonDiff, inspectRepoHygiene } from '../worktree-hygiene.mjs';
import { createRun, superviseRuns } from '../run-supervisor.mjs';
import { ingestMetaharnessReceipts, estimateTaskEnvelope, detectContextBloatFindings, initialLearningsState } from '../cto-learnings.mjs';

function makeStore(initial = null) {
  let state = initial ? structuredClone(initial) : null;
  return {
    read(def) { return state ? structuredClone(state) : structuredClone(def); },
    write(next) { state = structuredClone(next); return state; },
  };
}

test('buildRecommendations enforces America/Denver protected calendar boundaries and HoldCo priority weights', () => {
  const portfolio = {
    repositories: [
      {
        name: 'side-widget',
        path: '/tmp/side-widget',
        projects: [{ lane: 'in-progress', state: 'ready', name: 'WIDGET', tasks: { next: 'W-01 Build widget', percent: 20, pending: 4 } }],
      },
      {
        name: 'gro-crm',
        path: '/tmp/gro-crm',
        projects: [{ lane: 'in-progress', state: 'ready', name: 'GRO_LAUNCH', tasks: { next: 'GRO-09 Ship billing webhook', percent: 80, pending: 1 } }],
      },
    ],
  };

  // Tuesday 2026-12-29 at 20:30 America/Denver (03:30Z Dec 30) -> inside 19:00-23:59 weekday cutoff
  const eveningDenverMs = Date.parse('2026-12-30T03:30:00.000Z');
  const boundaries = [{
    boundaryId: 'workday-evening-cutoff',
    title: 'Weekday 7pm Cutoff',
    daysOfWeek: ['mon', 'tue', 'wed', 'thu'],
    startLocal: '19:00',
    endLocal: '23:59',
    timezone: 'America/Denver',
    enforced: true,
    reason: 'Personal evening boundary',
  }];

  const protectedOut = buildRecommendations(portfolio, {
    now: eveningDenverMs,
    injectedEvents: [],
    injectedBoundaries: boundaries,
    holdcoPriorities: { weights: { 'gro-crm': 150 }, tiers: { 'gro-crm': 1 }, labels: { 'gro-crm': 'HoldCo Revenue #1' } },
  });
  assert.equal(protectedOut.calendarWindow.protectedNow, true);
  assert.equal(protectedOut.recommendations[0].repo, 'gro-crm');
  assert.equal(protectedOut.recommendations[0].recommendedAction, 'defer-for-boundary');
  assert.equal(protectedOut.recommendations[0].fitsCurrentWindow, false);

  const overrideOut = buildRecommendations(portfolio, {
    now: eveningDenverMs,
    injectedEvents: [],
    injectedBoundaries: boundaries,
    ignoreBoundaries: true,
    holdcoPriorities: { weights: { 'gro-crm': 150 } },
  });
  assert.equal(overrideOut.calendarWindow.protectedNow, false);
  assert.equal(overrideOut.recommendations[0].recommendedAction, 'execute');
});

test('worktree-hygiene classifies propagation-only pin bumps and superviseRuns auto-closes stalled runs on Git re-probe', () => {
  const dirty = classifyDirtyLines(' M package.json\n M pnpm-lock.yaml\n M pnpm-workspace.yaml');
  assert.equal(dirty.pinOnlyCandidates, true);
  assert.equal(isPinOnlyPackageJsonDiff('- "total-recall-brain": "3.52.45"\n+ "total-recall-brain": "3.52.46"'), true);
  assert.equal(isPinOnlyPackageJsonDiff('- "name": "old"\n+ "name": "new"'), false);

  const runsStore = makeStore();
  const now = Date.parse('2026-12-29T06:00:00.000Z');
  const { run } = createRun(runsStore, {
    runId: 'pmr-bc1cf4e8-ce3',
    repo: 'tr-plugin-vibebrain-remote',
    checkoutPath: '/tmp/present-home',
    project: 'PRESENT_HOME',
    objective: 'PH-CTRL-06: Deploy present-home to Cloud',
  }, { now });
  // Simulate stalled state caused by earlier dirty tree
  const state = runsStore.read();
  state.runs[0].status = 'stalled';
  state.runs[0].history.push({ at: new Date(now).toISOString(), status: 'stalled', note: 'Completion blocked: checkout has 3 dirty file(s) and 0 unpushed commit(s).' });
  runsStore.write(state);

  const supervised = superviseRuns(runsStore, {
    now: now + 60_000,
    inspectGit: () => ({ checked: true, clean: false, effectivelyClean: true, pinOnlyDirty: true, dirtyCount: 3, unpushedCount: 0 }),
  });
  assert.equal(supervised.actions.length, 1);
  assert.equal(supervised.actions[0].runId, run.runId);
  assert.equal(supervised.actions[0].action, 'completed-on-git-reprobe');
  assert.equal(runsStore.read().runs[0].status, 'completed');
});

test('cto-learnings ingests Metaharness receipts deduplicated and derives empirical duration, token budget, and bloat findings', () => {
  const store = makeStore(initialLearningsState());
  const receipts = [
    {
      id: 'run-1',
      repo: 'present-home',
      task: 'Implement UI voice orb',
      harness: 'agy',
      model: 'gemini-carbon-medium',
      success: true,
      durationMs: 18 * 60 * 1000,
      totalTokens: 42000,
      duplicateContextTokens: 2200,
      deadContextSlices: ['AUDIT:old-phase-1'],
    },
    {
      id: 'run-2',
      repo: 'present-home',
      task: 'Build spatial stage animation',
      harness: 'agy',
      model: 'gemini-carbon-medium',
      success: true,
      durationMs: 22 * 60 * 1000,
      totalTokens: 50000,
      duplicateContextTokens: 1800,
      deadContextSlices: ['AUDIT:old-phase-1'],
    },
  ];
  const first = ingestMetaharnessReceipts(store, receipts);
  assert.equal(first.added, 2);
  const dup = ingestMetaharnessReceipts(store, receipts);
  assert.equal(dup.added, 0);

  const env = estimateTaskEnvelope(store.read(), { repo: 'present-home', taskText: 'Build voice bridge' });
  assert.equal(env.confidence, 'empirical');
  assert.equal(env.estimatedMinutes, 18);
  assert.equal(env.recommendedMaxTokens, 60000);
  assert.equal(env.preferredRoute, 'agy:gemini-carbon-medium');
  assert.equal(env.compactionSuggested, true);

  const findings = detectContextBloatFindings(store.read(), 'present-home');
  assert.ok(findings.some(f => f.code === 'duplicate-context-waste'));
  assert.ok(findings.some(f => f.code === 'dead-context-slices'));
});
