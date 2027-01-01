import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  appendLogEntry,
  archiveNamedSections,
  compactPlan,
  compactProject,
  compactTracker,
  insertBeforeActionLog,
  trackerTaskIds,
} from '../doc-compaction.mjs';
import { assertPlannedWork } from '../plan-guard.mjs';
import { discoverPortfolio } from '../portfolio.mjs';

function makeSuiteFixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-doc-compact-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'demo-repo');
  const folder = path.join(repo, 'docs/projects/in-progress/DEMO');
  fs.mkdirSync(folder, { recursive: true });

  fs.writeFileSync(path.join(folder, 'DEMO_AUDIT.md'), [
    '# DEMO — Audit',
    '**Audit Status**: Complete',
    '',
    '## 1. Old Historical Baseline',
    'Long historical audit prose '.repeat(80),
    '',
    '## 2. Current Architecture Findings',
    'Active findings that stay in the live audit.',
  ].join('\n'));

  fs.writeFileSync(path.join(folder, 'DEMO_PRD.md'), '# DEMO — PRD\nDeploy: required\n\n## 1. Scope\nShip DEMO.\n');
  fs.writeFileSync(path.join(folder, 'DEMO_ARCHITECTURE.md'), '# DEMO — Architecture\n\n## 1. Design\nModular SSSS design.\n');
  fs.writeFileSync(path.join(folder, 'DEMO_DEVELOPMENT_PLAN.md'), [
    '# DEMO — Development Plan',
    '',
    '## Phase 1 — Foundation',
    '- **1.1 `DEMO-01`:** Ship base module.',
    '- **1.2 `DEMO-02`:** Add CAS storage.',
    '',
    '## Phase 2 — Active Feature',
    '- **2.1 `DEMO-03`:** Ship live feature.',
  ].join('\n'));

  const oldLogs = Array.from({ length: 8 }, (_, idx) =>
    `- 2026-12-0${idx + 1}T10:00:00Z — Agent: Intermediate note ${idx + 1} (pending follow-up)`);

  fs.writeFileSync(path.join(folder, 'DEMO_PROJECT_TRACKER.md'), [
    '# DEMO — Project Tracker',
    'Deploy: required',
    '',
    '## Phase 1 — Foundation',
    '- [x] **DEMO-01:** Ship base module',
    '- [x] **DEMO-02:** Add CAS storage',
    '',
    '## Final Verification',
    '- [x] **DEMO-VERIFY-01:** Run acceptance gates',
    '',
    '## Action Log',
    '- 2026-11-30T09:00:00Z — Codex: Initial gate passed and verified (cq-111)',
    ...oldLogs,
    '',
    '## Phase 2 — Appended After Action Log By Mistake',
    '- [ ] **DEMO-03:** Ship live feature',
    '- 2026-12-10T12:00:00Z — Antigravity: Stray log bullet appended to EOF (pending check)',
  ].join('\n'));

  const discover = () => discoverPortfolio([{ name: 'demo-repo', path: repo, enabled: true }]);
  return { root, repo, folder, discover };
}

test('compactTracker archives finished non-verification sections, keeps verified log evidence, relocates strays, and puts Action Log last', () => {
  const tracker = [
    '# DEMO — Tracker',
    '',
    '## Phase 1',
    '- [x] **DEMO-01:** First done',
    '- [x] **DEMO-02:** Second done',
    '',
    '## Final Verification',
    '- [x] **DEMO-VER-01:** Acceptance suite',
    '',
    '## Action Log',
    '- 2026-12-01T00:00:00Z — Agent: Full gate passed and verified',
    '- 2026-12-02T00:00:00Z — Agent: Draft note 1 (pending)',
    '- 2026-12-03T00:00:00Z — Agent: Draft note 2 (pending)',
    '- 2026-12-04T00:00:00Z — Agent: Draft note 3 (pending)',
    '',
    '## Phase 2',
    '- [ ] **DEMO-03:** Open work',
    '- 2026-12-05T01:02:00Z — Agent: Stray EOF log bullet (pending)',
  ].join('\n');

  const res = compactTracker(tracker, { keep: 2, now: '2026-12-27T00:00:00Z' });
  assert.equal(res.changed, true);
  assert.deepEqual(res.moved, ['Phase 1']);
  assert.equal(res.strays, 1);
  assert.ok(res.archivedEntries >= 2);
  // Verification section is never moved out of the live tracker
  assert.match(res.next, /## Final Verification/);
  // Positive verified entry is retained even though older than keep=2!
  assert.match(res.next, /Full gate passed and verified/);
  // Archived done count marker and stub with IDs are written
  assert.match(res.next, /<!-- pm:archived-done 2 -->/);
  assert.match(res.next, /DEMO-01, DEMO-02/);
  // Action Log is strictly the final ## section
  const headings = [...res.next.matchAll(/^## (.+)$/gm)].map(m => m[1].trim());
  assert.equal(headings.at(-1), 'Action Log');
});

test('compactProject writes deduplicated history via SSSS VFS CAS, preserves portfolio progress %, and keeps plan-guard working', async t => {
  const { repo, folder, discover } = makeSuiteFixture(t);
  const beforeProject = discover()[0].projects[0];
  assert.equal(beforeProject.tasks.total, 4);
  assert.equal(beforeProject.tasks.done, 3);
  assert.equal(beforeProject.tasks.percent, 75);

  const applied = await compactProject({ repoRoot: repo, project: beforeProject, keep: 3, apply: true, now: '2026-12-27T00:00:00Z' });
  assert.equal(applied.length, 2);
  assert.ok(applied.every(r => r.changed));

  const trackerHistory = fs.readFileSync(path.join(folder, 'history/PROJECT_TRACKER.md'), 'utf8');
  const planHistory = fs.readFileSync(path.join(folder, 'history/DEVELOPMENT_PLAN.md'), 'utf8');
  assert.match(trackerHistory, /### Phase 1 — Foundation/);
  assert.match(planHistory, /### Phase 1 — Foundation/);

  // Re-running compaction is strictly idempotent (zero changes, zero duplicate sha blocks)
  const refreshed = discover()[0].projects[0];
  const second = await compactProject({ repoRoot: repo, project: refreshed, keep: 3, apply: true, now: '2026-12-27T00:05:00Z' });
  assert.ok(second.every(r => r.changed === false));
  const shaMatches = [...fs.readFileSync(path.join(folder, 'history/PROJECT_TRACKER.md'), 'utf8').matchAll(/pm:block sha=([0-9a-f]+)/g)];
  assert.equal(shaMatches.length, new Set(shaMatches.map(m => m[1])).size);

  // Portfolio progress % and verification evidence remain 100% preserved!
  assert.equal(refreshed.tasks.total, 4);
  assert.equal(refreshed.tasks.done, 3);
  assert.equal(refreshed.tasks.pending, 1);
  assert.equal(refreshed.tasks.percent, 75);
  assert.equal(refreshed.evidence, true);

  // plan-guard still recognizes archived task IDs (DEMO-01) and live task IDs (DEMO-03)
  assert.equal(assertPlannedWork({ project: refreshed, tick: 'DEMO-01', action: 'Follow-up note' }).ok, true);
  assert.equal(assertPlannedWork({ project: refreshed, tick: 'DEMO-03', action: 'Shipped live feature' }).ok, true);

  // Named section archival works on AUDIT as well
  const auditCompact = await compactProject({
    repoRoot: repo,
    project: refreshed,
    kinds: ['AUDIT'],
    sections: ['1. Old Historical Baseline'],
    apply: true,
  });
  assert.equal(auditCompact[0].changed, true);
  assert.ok(fs.existsSync(path.join(folder, 'history/AUDIT.md')));
});

test('appendLogEntry and insertBeforeActionLog maintain strict section placement', () => {
  const doc = [
    '# Tracker',
    '',
    '## Phase 1',
    '- [ ] **T-01:** Task 1',
    '',
    '## Action Log',
    '- 2026-12-01T00:00:00Z — Agent: Initial entry (verified)',
  ].join('\n');

  const withPhase2 = insertBeforeActionLog(doc, '## Phase 2\n\n- [ ] **T-02:** Task 2');
  const withLog = appendLogEntry(withPhase2, '- 2026-12-02T00:00:00Z — Agent: Second entry (verified)');

  const phase2Idx = withLog.indexOf('## Phase 2');
  const logIdx = withLog.indexOf('## Action Log');
  const secondLogIdx = withLog.indexOf('Second entry');
  assert.ok(phase2Idx > 0 && phase2Idx < logIdx, 'new phases insert above Action Log');
  assert.ok(secondLogIdx > logIdx, 'new log rows insert inside Action Log');

  // compactPlan recognizes archived IDs via trackerTaskIds
  const ids = trackerTaskIds('## Archived (see history/)\n- **Phase 1** — 1 done (T-01) → history/PROJECT_TRACKER.md\n');
  const planRes = compactPlan('# Plan\n\n## Phase 1\n- **T-01:** Done work\n\n## Phase 2\n- **T-02:** Open work\n', ids);
  assert.deepEqual(planRes.moved, ['Phase 1']);
  assert.match(planRes.next, /## Phase 2/);
});

test('PM-SLIM-02: compactTracker extracts completed tasks from mixed sections, merges Action Log continued, and compactSpecDoc brings bloated diary specs under budget', async t => {
  const { compactSpecDoc, readHistoryBlocks } = await import('../doc-compaction.mjs');
  const mixedTracker = [
    '# DEMO — Tracker',
    'Deploy: required',
    '',
    '## Wave 1 — Launch Gates',
    '- [x] **GATE-01:** Completed gate with huge inline receipt ' + 'detail '.repeat(60),
    '- [ ] **GATE-02:** Remaining open gate (after: GATE-01)',
    '',
    '## Action Log continued',
    '- 2026-12-10T00:00:00Z — Agent: Older continued log row (verified)',
    '',
    '## Final Verification',
    '- [x] **GATE-VER-01:** Acceptance suite *(Closed 2026-12-28: ' + 'verbose proof '.repeat(35) + ')*',
    '',
    '## Action Log',
    '- 2026-12-28T00:00:00Z — Agent: Recent row (verified)',
  ].join('\n');

  const res = compactTracker(mixedTracker, { keep: 5, now: '2026-12-31T00:00:00Z' });
  assert.equal(res.changed, true);
  assert.equal(res.archivedTasks, 1);
  assert.doesNotMatch(res.next, /\[x\] \*\*GATE-01:\*\*/);
  assert.match(res.next, /\[ \] \*\*GATE-02:\*\*/);
  assert.match(res.next, /<!-- pm:archived-done 1 -->/);
  assert.match(res.next, /Wave 1 — Launch Gates \(completed tasks\)[\s\S]*GATE-01/);
  assert.doesNotMatch(res.next, /Action Log continued/);
  assert.doesNotMatch(res.next, /verbose proof verbose proof/);

  // Bloated diary AUDIT spec (>24 KB) compacts cleanly under budget while preserving Audit Status: Complete and open task refs
  const diarySections = Array.from({ length: 18 }, (_, i) =>
    `## Checkpoint ${i + 1} — 2026-12-${String((i % 28) + 1).padStart(2, '0')}\n` + 'Historical audit diary text. '.repeat(75)).join('\n\n');
  const bloatedAudit = `# DEMO — Audit\n\n## Core Findings\n**Audit Status**: Complete\nReferenced open task GATE-02 stays live.\n\n${diarySections}\n`;
  assert.ok(Buffer.byteLength(bloatedAudit, 'utf8') > 24 * 1024);

  const trackerIds = trackerTaskIds(res.next);
  const specRes = compactSpecDoc(bloatedAudit, 'AUDIT', {
    budget: 24 * 1024,
    trackerIds,
    cleanDatedDiary: true,
    now: '2026-12-31T00:00:00Z',
  });
  assert.equal(specRes.changed, true);
  assert.ok(Buffer.byteLength(specRes.next, 'utf8') <= 24 * 1024);
  assert.match(specRes.next, /Audit Status\*\*: Complete/);
  assert.match(specRes.next, /GATE-02/);
  const parsedBlocks = readHistoryBlocks(specRes.blocks.map(b => b.text).join('\n\n'), { search: 'Checkpoint 1', limit: 5 });
  assert.ok(parsedBlocks.length >= 1);
});
