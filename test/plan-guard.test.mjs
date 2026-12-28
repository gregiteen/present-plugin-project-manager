import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertPlannedWork, extractPlannedTasks } from '../plan-guard.mjs';

function makeProjectDocs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-plan-guard-'));
  const tracker = path.join(dir, 'DEMO_PROJECT_TRACKER.md');
  const devPlan = path.join(dir, 'DEMO_DEVELOPMENT_PLAN.md');
  fs.writeFileSync(tracker, [
    '# DEMO — Project Tracker',
    '',
    '## Phase 1',
    '- [ ] **PM-V5-01:** Implement run supervisor with stall detection and clean-tree closure',
    '- [ ] **PM-V5-02:** Enforce plan-first gate on log and run commands',
    '',
    '## Action Log',
    '- 2026-12-26T00:00:00Z — Agent: Historical entry mentioning UNPLANNED-99',
  ].join('\n'));
  fs.writeFileSync(devPlan, [
    '# DEMO — Development Plan',
    '- **1.1 `PM-V5-01` (Run Supervisor):** Build SSSS run supervision.',
  ].join('\n'));
  return {
    dir,
    project: { name: 'DEMO', suite: { PROJECT_TRACKER: tracker, DEVELOPMENT_PLAN: devPlan } },
  };
}

test('extractPlannedTasks ignores Action Log and finds planned IDs', () => {
  const { dir, project } = makeProjectDocs();
  try {
    const { ids, entries } = extractPlannedTasks(project);
    assert.equal(ids.has('PM-V5-01'), true);
    assert.equal(ids.has('PM-V5-02'), true);
    assert.equal(ids.has('UNPLANNED-99'), false);
    assert.ok(entries.length >= 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('assertPlannedWork accepts planned task IDs or matching tokens and rejects unplanned ad-hoc work', () => {
  const { dir, project } = makeProjectDocs();
  try {
    const byId = assertPlannedWork({ project, tick: 'PM-V5-01', action: 'Added run-supervisor.mjs' });
    assert.equal(byId.ok, true);
    assert.equal(byId.matchedBy, 'task-id');

    const byTokens = assertPlannedWork({ project, objective: 'Implement run supervisor stall detection' });
    assert.equal(byTokens.ok, true);

    assert.throws(
      () => assertPlannedWork({ project, action: 'Random undocumented sidebar color tweak' }),
      /Plan-first violation/i
    );

    const bypass = assertPlannedWork({ project, action: 'Rewrote plan', allowPlanUpdate: true });
    assert.equal(bypass.ok, true);
    assert.equal(bypass.matchedBy, 'plan-update');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
