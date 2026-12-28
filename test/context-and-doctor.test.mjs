import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildTaskContext, formatTaskContextHuman, listDocSections, readDocSection } from '../context-slice.mjs';
import { auditPortfolioHealth, auditProjectHealth } from '../doctor.mjs';
import { discoverPortfolio } from '../portfolio.mjs';

function makeProject(t, { malformed = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-ctx-doc-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repoPath = path.join(root, 'sample-app');
  const folder = path.join(repoPath, 'docs/projects/in-progress/SAMPLE');
  fs.mkdirSync(folder, { recursive: true });

  fs.writeFileSync(path.join(folder, 'SAMPLE_AUDIT.md'), [
    '# SAMPLE — Audit',
    '**Audit Status**: Complete',
    '',
    '## 1. Historical Background',
    'Unrelated background text. '.repeat(400),
    '',
    '## 2. Token Budget Gap (SMP-02)',
    'SMP-02 requires progressive context slicing so agents avoid 100k token reads.',
  ].join('\n'));

  fs.writeFileSync(path.join(folder, 'SAMPLE_PRD.md'), [
    '# SAMPLE — PRD',
    ...(malformed ? [] : ['Deploy: none']),
    '',
    '## 1. Core Requirements',
    'General product requirements. '.repeat(300),
    '',
    '## 2. Slicing Requirement (SMP-02)',
    'REQ-SMP-02: Deliver a compact 5-doc task slice under 1,500 tokens.',
  ].join('\n'));

  fs.writeFileSync(path.join(folder, 'SAMPLE_ARCHITECTURE.md'), [
    '# SAMPLE — Architecture',
    '',
    '## 1. Context Slicer (SMP-02)',
    '`context-slice.mjs` extracts matching sections and recent log rows.',
  ].join('\n'));

  fs.writeFileSync(path.join(folder, 'SAMPLE_DEVELOPMENT_PLAN.md'), [
    '# SAMPLE — Development Plan',
    '',
    '## Phase 1',
    '- **1.1 `SMP-01`:** Baseline setup.',
    '- **1.2 `SMP-02`:** Context slicer implementation.',
  ].join('\n'));

  const trackerLines = [
    '# SAMPLE — Project Tracker',
    '',
    '## Phase 1',
    '- [x] **SMP-01:** Baseline setup (verify: test/missing.test.mjs)',
    '- [ ] **SMP-02:** Implement progressive context slicer (after: SMP-01 | paths: context-slice.mjs | verify: test/context-slice.test.mjs)',
    ...(malformed ? [
      '- [ ] **SMP-03:** Cyclic A (after: SMP-04)',
      '- [ ] **SMP-04:** Cyclic B (after: SMP-03)',
      '- [ ] **SMP-05:** Unknown dep (after: GHOST-99)',
    ] : []),
    '',
    '## Verification',
    '- [ ] **SMP-VER-01:** Pass full quality gate',
    '',
    '## Action Log',
    '- 2026-12-27T00:00:00Z — Antigravity: Shipped SMP-01 baseline and verified.',
    ...(malformed ? [
      '',
      '## Action Log',
      '- 2026-12-27T01:00:00Z — Antigravity: Duplicate log heading.',
      '',
      '## Phase 2 — Placed After Action Log',
      '- [ ] **SMP-06:** Misplaced task',
      '- 2026-12-27T02:00:00Z — Antigravity: Stray log row outside Action Log.',
    ] : []),
  ];
  fs.writeFileSync(path.join(folder, 'SAMPLE_PROJECT_TRACKER.md'), trackerLines.join('\n'));

  const [repo] = discoverPortfolio([{ name: 'sample-app', path: repoPath, enabled: true }]);
  return { repo, project: repo.projects[0], folder };
}

test('listDocSections, readDocSection, and buildTaskContext slice 5 docs cleanly with major token savings', t => {
  const { repo, project } = makeProject(t);
  const prdText = fs.readFileSync(project.suite.PRD, 'utf8');

  const listing = listDocSections(prdText, 'PRD');
  assert.equal(listing.sections.length, 2);
  assert.equal(listing.sections[1].heading, '2. Slicing Requirement (SMP-02)');

  const sec = readDocSection(prdText, '2. Slicing Requirement');
  assert.equal(sec.found, true);
  assert.match(sec.text, /REQ-SMP-02/);

  const ctx = buildTaskContext({ repo, project });
  assert.equal(ctx.targetTask.id, 'SMP-02');
  assert.deepEqual(ctx.targetTask.paths, ['context-slice.mjs']);
  assert.equal(ctx.slices.prd.matchedBy, 'task-id');
  assert.equal(ctx.slices.audit.matchedBy, 'task-id');
  assert.ok(ctx.tokenEfficiency.savedPercent >= 60, `expected >=60% savings, got ${ctx.tokenEfficiency.savedPercent}%`);

  const human = formatTaskContextHuman(ctx);
  assert.match(human, /Target Task \[READY\] SMP-02/);
  assert.match(human, /REQ-SMP-02/);
});

test('doctor detects structural, task-graph, verify-file, and deploy-decision issues accurately', t => {
  const { repo, project } = makeProject(t, { malformed: true });
  const health = auditProjectHealth({ repo, project });
  assert.equal(health.healthy, false);
  const codes = new Set(health.findings.map(f => f.code));
  assert.ok(codes.has('tasks-after-action-log'));
  assert.ok(codes.has('duplicate-action-log'));
  assert.ok(codes.has('stray-log-entries'));
  assert.ok(codes.has('task-cycle'));
  assert.ok(codes.has('unknown-dependency'));
  assert.ok(codes.has('missing-verify-file'), 'completed SMP-01 cites missing test/missing.test.mjs');
  assert.ok(codes.has('missing-deploy-decision'));

  const portfolio = auditPortfolioHealth([repo]);
  assert.equal(portfolio.totals.projectsChecked, 1);
  assert.equal(portfolio.totals.projectsWithErrors, 1);
});
