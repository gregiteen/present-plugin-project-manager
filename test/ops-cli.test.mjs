import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatHelp } from '../cli-help.mjs';

const source = fileURLToPath(new URL('..', import.meta.url));
const core = new URL('.', import.meta.resolve('total-recall-brain/src/core/plugin-state-store.mjs'));
const bin = fileURLToPath(new URL('../../bin/total-recall.mjs', core));
const repoIdA = '11111111-2222-4333-8444-555555555555';
const repoIdB = '66666666-7777-4888-9999-aaaaaaaaaaaa';

function setupOpsFixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-ops-cli-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const agent = path.join(root, 'agent');
  const brain = path.join(agent, 'skills/total-recall');
  const plugins = path.join(brain, 'plugins');
  fs.mkdirSync(plugins, { recursive: true });
  fs.symlinkSync(source, path.join(plugins, 'project-manager'), 'dir');

  const makeRepo = (name, projectName, trackerBody) => {
    const repoPath = path.join(root, name);
    const folder = path.join(repoPath, 'docs/projects/in-progress', projectName);
    const brainDir = path.join(repoPath, '.agent/skills/total-recall');
    fs.mkdirSync(folder, { recursive: true });
    fs.mkdirSync(brainDir, { recursive: true });
    fs.mkdirSync(path.join(repoPath, 'test'), { recursive: true });
    fs.writeFileSync(path.join(repoPath, 'package.json'), JSON.stringify({ name, version: '1.0.0', private: true }));
    fs.writeFileSync(path.join(repoPath, 'test/pass.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('ok', () => assert.equal(2, 2));\n");
    fs.writeFileSync(path.join(repoPath, 'test/fail.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('bad', () => assert.equal(1, 2));\n");
    fs.writeFileSync(path.join(folder, `${projectName}_AUDIT.md`), `# ${projectName} — Audit\n**Audit Status**: Complete\n\n## 1. Findings\nOPS-02 slice target.\n`);
    fs.writeFileSync(path.join(folder, `${projectName}_PRD.md`), `# ${projectName} — PRD\nDeploy: none\n\n## 1. Goals\nDeliver OPS-02.\n`);
    fs.writeFileSync(path.join(folder, `${projectName}_ARCHITECTURE.md`), `# ${projectName} — Architecture\n\n## 1. Modules\nModular OPS-02 design.\n`);
    fs.writeFileSync(path.join(folder, `${projectName}_DEVELOPMENT_PLAN.md`), `# ${projectName} — Development Plan\n\n## Phase 1\n- **OPS-01:** Done phase.\n\n## Phase 2\n- **OPS-02:** Ready work.\n- **OPS-03:** Failing gate work.\n`);
    fs.writeFileSync(path.join(folder, `${projectName}_PROJECT_TRACKER.md`), trackerBody);
    return { repoPath, folder, brainDir };
  };

  const alpha = makeRepo('repo-alpha', 'ALPHA', [
    '# ALPHA — Project Tracker',
    'Deploy: none',
    '',
    '## Phase 1 — Completed',
    '- [x] **OPS-01:** Finished foundation',
    '',
    '## Phase 2 — Active',
    '- [ ] **OPS-02:** Implement feature (after: OPS-01 | paths: src/a.mjs | verify: test/pass.test.mjs)',
    '- [ ] **OPS-03:** Broken feature (after: OPS-02 | paths: src/b.mjs | verify: test/fail.test.mjs)',
    '',
    '## Verification',
    '- [ ] **OPS-VER-01:** Full gate',
    '',
    '## Action Log',
    '- 2026-12-20T00:00:00Z — Codex: Shipped OPS-01 and verified.',
  ].join('\n'));

  const beta = makeRepo('repo-beta', 'BETA', [
    '# BETA — Project Tracker',
    'Deploy: none',
    '',
    '## Phase 1',
    '- [ ] **BETA-01:** Beta task',
    '',
    '## Action Log',
    '- 2026-12-20T00:00:00Z — Codex: Initialized BETA and verified.',
  ].join('\n'));

  fs.mkdirSync(path.join(brain, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brain, 'config/project-registry.json'), JSON.stringify([
    { name: 'repo-alpha', path: alpha.repoPath, brainDir: alpha.brainDir, project_id: repoIdA },
    { name: 'repo-beta', path: beta.repoPath, brainDir: beta.brainDir, project_id: repoIdB },
  ]));

  const env = { PATH: process.env.PATH, AGENT_DIR: agent, TR_SESSION_ID: 'test-sess-42', TR_HARNESS: 'agy' };
  function runPm(args, { cwd = root } = {}) {
    return new Promise(resolve => execFile(process.execPath, [bin, 'project-manager', ...args], {
      cwd,
      env,
      timeout: 20000,
    }, (error, stdout, stderr) => {
      const lines = stdout.trim().split('\n');
      let body = null;
      try { body = JSON.parse(lines.at(-1)); } catch { /* text output */ }
      resolve({ code: error?.code ?? 0, body, stdout, stderr });
    }));
  }

  return { root, alpha, beta, runPm };
}

test('CLI usability & operational workflow: CWD auto-detection, subcommand help, auto-advance fix, ready, context, doc read/sections, log --run-verify, compact, doctor, and status --compact', async t => {
  const { alpha, runPm } = setupOpsFixture(t);

  // 1. Subcommand --help (manifest), help <subcommand>, formatHelp, and typo suggestions work
  const manifestHelp = await runPm(['context', '--help']);
  assert.equal(manifestHelp.code, 0);
  assert.match(manifestHelp.stdout, /--task/);
  assert.match(manifestHelp.stdout, /Alias: show/);
  assert.match(formatHelp('context'), /Alias: show/);

  const helpCtx = await runPm(['help', 'context']);
  assert.equal(helpCtx.code, 0);
  assert.match(helpCtx.stdout, /Alias: show/);

  const badCmd = await runPm(['compct', '--json']);
  assert.equal(badCmd.code, 1);
  assert.match(badCmd.body.error, /Did you mean "compact"/);

  // 2. Regression: auto-advance --project works without ReferenceError crash
  const autoOn = await runPm(['auto-advance', '--repo', 'repo-alpha', '--project', 'ALPHA', '--on', '--json']);
  assert.equal(autoOn.code, 0, autoOn.stderr || autoOn.stdout);
  assert.equal(autoOn.body.autoAdvance, true);

  // 3. Inside alpha.repoPath (with 2 repos registered!), summary, ready, context/show, doc --sections/--read auto-detect CWD!
  const sum = await runPm(['summary', '--json'], { cwd: alpha.repoPath });
  assert.equal(sum.code, 0, sum.stderr || sum.stdout);
  assert.equal(sum.body.repo, 'repo-alpha');
  assert.ok(sum.body.budget.bytes > 0);

  const rdy = await runPm(['ready', '--parallel', '--json'], { cwd: alpha.repoPath });
  assert.equal(rdy.code, 0);
  assert.equal(rdy.body.readyCount, 2);
  assert.equal(rdy.body.ready[0].id, 'OPS-02');
  assert.equal(rdy.body.blockedCount, 1);

  const ctx = await runPm(['show', '--json'], { cwd: alpha.repoPath });
  assert.equal(ctx.code, 0);
  assert.equal(ctx.body.targetTask.id, 'OPS-02');
  assert.ok(ctx.body.slices.prd);

  const secs = await runPm(['doc', '--kind', 'PRD', '--sections', '--json'], { cwd: alpha.repoPath });
  assert.equal(secs.code, 0);
  assert.equal(secs.body.sections[0].heading, '1. Goals');

  const secRead = await runPm(['doc', '--kind', 'PRD', '--section', '1. Goals', '--read'], { cwd: alpha.repoPath });
  assert.equal(secRead.code, 0);
  assert.match(secRead.stdout, /Deliver OPS-02/);

  // 4. doc --kind PROJECT_TRACKER --append is rejected; new --section inserts ABOVE ## Action Log!
  const rejectedAppend = await runPm(['doc', '--kind', 'PROJECT_TRACKER', '--append', '## Bad', '--json'], { cwd: alpha.repoPath });
  assert.notEqual(rejectedAppend.code, 0);
  const rejectedBypass = await runPm(['log', '--action', 'Unplanned action', '--allow-plan-update', '--json'], { cwd: alpha.repoPath });
  assert.notEqual(rejectedBypass.code, 0);
  const addedSection = await runPm(['doc', '--kind', 'PROJECT_TRACKER', '--section', 'Phase 3', '--body=- [ ] **OPS-04:** Extra item', '--json'], { cwd: alpha.repoPath });
  assert.equal(addedSection.code, 0);
  const trackerAfterSection = fs.readFileSync(path.join(alpha.folder, 'ALPHA_PROJECT_TRACKER.md'), 'utf8');
  assert.ok(trackerAfterSection.indexOf('## Phase 3') < trackerAfterSection.indexOf('## Action Log'));

  // 5. log --tick OPS-02 --run-verify executes test/pass.test.mjs, writes receipt directly to history/,
  // immediately archives completed tasks (OPS-01 section + mixed-section OPS-02), and touches presence!
  const logged = await runPm(['log', '--action', 'Shipped OPS-02', '--tick', 'OPS-02', '--run-verify', '--json'], { cwd: alpha.repoPath });
  assert.equal(logged.code, 0, logged.stderr || logged.stdout);
  assert.equal(logged.body.ticked.length, 1);
  assert.equal(logged.body.verifyReceipt.ok, true);
  assert.match(logged.body.verification, /test\/pass\.test\.mjs/);
  assert.ok(fs.existsSync(path.join(alpha.folder, 'history/PROJECT_TRACKER.md')), 'log writes receipt and completed tasks directly to history/');
  const liveTrackerAfterLog = fs.readFileSync(path.join(alpha.folder, 'ALPHA_PROJECT_TRACKER.md'), 'utf8');
  assert.doesNotMatch(liveTrackerAfterLog, /\[x\] \*\*OPS-02:\*\*/, 'completed task in mixed section archived immediately on log');
  assert.match(liveTrackerAfterLog, /OPS-02/, 'archived stub retains OPS-02 ID so after: OPS-02 unblocks OPS-03');

  // history subcommand retrieves the structured execution receipt for OPS-02
  const histQuery = await runPm(['history', '--task', 'OPS-02', '--json'], { cwd: alpha.repoPath });
  assert.equal(histQuery.code, 0, histQuery.stderr || histQuery.stdout);
  assert.ok(histQuery.body.count >= 1);

  // doc rejects dated diary headings on living specs and enforces fail-closed budgets
  const rejectedDiary = await runPm(['doc', '--kind', 'PRD', '--section', 'Sprint Notes — 2026-12-31', '--body', 'Dated diary append', '--json'], { cwd: alpha.repoPath });
  assert.equal(rejectedDiary.code, 1);
  assert.match(rejectedDiary.body.error, /dated diary heading/i);
  const rejectedOverBudget = await runPm(['doc', '--kind', 'PRD', '--section', '1. Goals', '--body', 'x'.repeat(26 * 1024), '--json'], { cwd: alpha.repoPath });
  assert.equal(rejectedOverBudget.code, 1);
  assert.match(rejectedOverBudget.body.error, /exceeds 24 KB budget/i);

  // Verify auto-presence registered deterministic session on repo-alpha!
  const sess = await runPm(['session', 'list', '--here', '--json'], { cwd: alpha.repoPath });
  assert.equal(sess.code, 0);
  assert.equal(sess.body.counts.live, 1);
  assert.match(sess.body.sessions[0].sessionId, /^auto-agy-/);

  // 6. log --tick OPS-03 --run-verify FAILS and refuses to tick OPS-03 because test/fail.test.mjs fails!
  const failedVerify = await runPm(['log', '--action', 'Attempted OPS-03', '--tick', 'OPS-03', '--run-verify', '--json'], { cwd: alpha.repoPath });
  assert.equal(failedVerify.code, 1);
  assert.match(failedVerify.body.error, /Refusing to tick/);
  assert.doesNotMatch(fs.readFileSync(path.join(alpha.folder, 'ALPHA_PROJECT_TRACKER.md'), 'utf8'), /\[x\] \*\*OPS-03:\*\*/);

  // 7. compact --apply after log is already lean and idempotent (changed: false), and doctor confirms healthy!
  const comp = await runPm(['compact', '--apply', '--json'], { cwd: alpha.repoPath });
  assert.equal(comp.code, 0);
  assert.equal(comp.body.changed, false);

  const docHealth = await runPm(['doctor', '--json'], { cwd: alpha.repoPath });
  assert.equal(docHealth.code, 0);
  assert.equal(docHealth.body.errorCount, 0);

  // 8. status --compact --json returns lean portfolio summary
  const compactStatus = await runPm(['status', '--compact', '--json']);
  assert.equal(compactStatus.code, 0);
  assert.equal(compactStatus.body.compact, true);
  assert.equal(compactStatus.body.repositories.length, 2);
});
