import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { createRun, updateRun, listRuns, superviseRuns, needsHumanRuns } from '../run-supervisor.mjs';

function makeStore() {
  let state = null;
  return {
    read(def) { return state ? structuredClone(state) : structuredClone(def); },
    write(next) { state = structuredClone(next); return state; },
  };
}

test('createRun registers mission-priority supervised run and lists it', () => {
  const store = makeStore();
  const out = createRun(store, {
    repo: 'tr-plugin-project-manager',
    project: 'PROJECT_MANAGER',
    taskId: 'PM-V5-01',
    objective: 'Implement run supervisor',
  });
  assert.equal(out.ok, true);
  assert.equal(out.run.status, 'queued');
  assert.equal(out.run.priority, 'mission');
  assert.equal(listRuns(store, { repo: 'tr-plugin-project-manager' }).length, 1);
});

test('updateRun blocks completion when checkout has dirty files or unpushed commits', () => {
  const store = makeStore();
  const { run } = createRun(store, {
    repo: 'tr-plugin-project-manager',
    checkoutPath: '/tmp/fake-repo',
    project: 'PROJECT_MANAGER',
    objective: 'Implement run supervisor',
  });
  const blocked = updateRun(store, run.runId, {
    status: 'completed',
    gitCheck: { checked: true, clean: false, dirtyCount: 2, unpushedCount: 1 },
  });
  assert.equal(blocked.run.status, 'stalled');
  assert.match(blocked.run.history.at(-1).note, /2 dirty file/);

  const finished = updateRun(store, run.runId, {
    status: 'completed',
    gitCheck: { checked: true, clean: true, dirtyCount: 0, unpushedCount: 0 },
  });
  assert.equal(finished.run.status, 'completed');
  assert.equal(finished.run.closure.gitClean, true);
  assert.equal(finished.run.closure.pushed, true);
});

test('superviseRuns auto-steers stalled runs and escalates to awaiting-human after maxAutoSteers', () => {
  const store = makeStore();
  const start = Date.parse('2026-12-26T12:00:00.000Z');
  const { run } = createRun(store, {
    repo: 'tr-plugin-vibebrain-remote',
    project: 'PRESENT_HOME',
    objective: 'Deploy Present Home',
    maxAutoSteers: 2,
    staleThresholdMs: 5 * 60 * 1000,
  }, { now: start });

  updateRun(store, run.runId, { status: 'running' }, { now: start });

  const pass1 = superviseRuns(store, { now: start + 10 * 60 * 1000 });
  assert.equal(pass1.actions.length, 1);
  assert.equal(pass1.actions[0].action, 'steered');
  assert.equal(pass1.awaitingHuman.length, 0);

  updateRun(store, run.runId, { status: 'failed', note: 'Test failed' }, { now: start + 11 * 60 * 1000 });
  const pass2 = superviseRuns(store, { now: start + 12 * 60 * 1000 });
  assert.equal(pass2.actions[0].action, 'steered');
  assert.equal(pass2.awaitingHuman.length, 0);

  updateRun(store, run.runId, { status: 'stalled', note: 'Still stuck' }, { now: start + 13 * 60 * 1000 });
  const pass3 = superviseRuns(store, { now: start + 14 * 60 * 1000 });
  assert.equal(pass3.actions[0].action, 'escalated');
  assert.equal(pass3.awaitingHuman.length, 1);
  assert.equal(needsHumanRuns(store).length, 1);
});
