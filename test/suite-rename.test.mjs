import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { discoverPortfolio } from '../portfolio.mjs';
import { renameProjectSuite } from '../suite-rename.mjs';

test('PM-SUITE-RENAME-01: renameProjectSuite atomically migrates 5-doc suite prefix, titles, links, history, and legacy backups via SSSS VFS', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-suite-rename-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const repo = path.join(root, 'core-repo');
  const oldFolder = path.join(repo, 'docs/projects/in-progress/LEGACY_LAUNCH_PLAN');
  fs.mkdirSync(path.join(oldFolder, 'history'), { recursive: true });
  fs.mkdirSync(path.join(oldFolder, 'evidence'), { recursive: true });

  fs.writeFileSync(path.join(oldFolder, 'LEGACY_LAUNCH_PLAN_AUDIT.md'), [
    '# Legacy Product Launch Plan — Evidence and discrepancies',
    '> **Project Prefix**: `LEGACY_LAUNCH_PLAN`',
    '**Audit Status**: Complete',
    '',
    'See [Tracker](LEGACY_LAUNCH_PLAN_PROJECT_TRACKER.md) and [PRD](LEGACY_LAUNCH_PLAN_PRD.md).',
    '',
    '## 1. Findings',
    'Verified findings.',
  ].join('\n'));
  fs.writeFileSync(path.join(oldFolder, 'LEGACY_LAUNCH_PLAN_PRD.md'), '# Legacy Product Launch Plan — PRD\n> **Project Prefix**: `LEGACY_LAUNCH_PLAN`\nDeploy: required\n\n## 1. Scope\nShip Present.\n');
  fs.writeFileSync(path.join(oldFolder, 'LEGACY_LAUNCH_PLAN_ARCHITECTURE.md'), '# Legacy Product Launch Plan — Architecture\n> **Project Prefix**: `LEGACY_LAUNCH_PLAN`\n\n## 1. Design\nModular SSSS.\n');
  fs.writeFileSync(path.join(oldFolder, 'LEGACY_LAUNCH_PLAN_DEVELOPMENT_PLAN.md'), '# Legacy Product Launch Plan — Order of work\n> **Project Prefix**: `LEGACY_LAUNCH_PLAN`\n\n## Phase 1\n- **PF-CORE-01:** Fix preflight.\n');
  fs.writeFileSync(path.join(oldFolder, 'LEGACY_LAUNCH_PLAN_PROJECT_TRACKER.md'), [
    '# Legacy Product Launch Plan — Current work',
    '> **Project Prefix**: `LEGACY_LAUNCH_PLAN`',
    'Deploy: required',
    '',
    '[Audit](LEGACY_LAUNCH_PLAN_AUDIT.md) · [Plan](LEGACY_LAUNCH_PLAN_DEVELOPMENT_PLAN.md)',
    '',
    '## Phase 1',
    '- [ ] **PF-CORE-01:** Fix preflight',
    '',
    '## Verification',
    '- [ ] **PF-VER-01:** Run gates',
    '',
    '## Action Log',
    '- 2026-12-30T00:00:00Z — Agent: Initial verification passed.',
  ].join('\n'));

  fs.writeFileSync(path.join(oldFolder, 'history/PROJECT_TRACKER.md'), '# LEGACY_LAUNCH_PLAN — PROJECT_TRACKER history\n');
  fs.writeFileSync(path.join(oldFolder, 'evidence/proof.md'), 'Proof evidence\n');
  fs.writeFileSync(path.join(oldFolder, 'before-20261212-project-tracker.md'), 'Old snapshot\n');

  const discoveredBefore = discoverPortfolio([{ name: 'core-repo', path: repo, enabled: true }])[0].projects[0];
  assert.equal(discoveredBefore.name, 'LEGACY_LAUNCH_PLAN');

  const renamed = await renameProjectSuite({
    repoRoot: repo,
    project: discoveredBefore,
    toPrefix: 'PRESENT_LAUNCH_PLAN',
    title: 'Present Launch Plan',
    now: '2026-12-31T23:30:00Z',
  });

  assert.equal(renamed.ok, true);
  assert.equal(renamed.project, 'PRESENT_LAUNCH_PLAN');
  assert.equal(fs.existsSync(oldFolder), false);
  assert.equal(renamed.relocatedBackups.length, 1);
  assert.equal(fs.existsSync(path.join(renamed.folder, 'history/legacy/before-20261212-project-tracker.md')), true);
  assert.equal(fs.existsSync(path.join(renamed.folder, 'evidence/proof.md')), true);

  const newAudit = fs.readFileSync(renamed.files.AUDIT, 'utf8');
  assert.match(newAudit, /^# Present Launch Plan — Evidence and discrepancies/m);
  assert.match(newAudit, /\*\*Project Prefix\*\*: `PRESENT_LAUNCH_PLAN`/);
  assert.match(newAudit, /PRESENT_LAUNCH_PLAN_PROJECT_TRACKER\.md/);
  assert.doesNotMatch(newAudit, /LEGACY_LAUNCH_PLAN/);

  const discoveredAfter = discoverPortfolio([{ name: 'core-repo', path: repo, enabled: true }])[0].projects;
  assert.equal(discoveredAfter.length, 1);
  assert.equal(discoveredAfter[0].name, 'PRESENT_LAUNCH_PLAN');
  assert.equal(discoveredAfter[0].state, 'ready');
});
