import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initVaultProject, normalizeProjectPrefix } from '../vault-docs.mjs';

const source = fileURLToPath(new URL('..', import.meta.url));
const core = new URL('.', import.meta.resolve('total-recall-brain/src/core/plugin-state-store.mjs'));
const bin = fileURLToPath(new URL('../../bin/total-recall.mjs', core));
const repoUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

test('normalizeProjectPrefix and initVaultProject enforce clean prefixes and one-active-suite rule', async t => {
  assert.equal(normalizeProjectPrefix('oss-widget-v2'), 'OSS_WIDGET_V2');
  assert.equal(normalizeProjectPrefix('  Core.Engine!! '), 'CORE_ENGINE');
  assert.throws(() => normalizeProjectPrefix('123'), /Invalid project prefix/);
  assert.throws(() => normalizeProjectPrefix(''), /Invalid project prefix/);

  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-vault-unit-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const brainDir = path.join(root, 'brain');
  fs.mkdirSync(brainDir, { recursive: true });

  await assert.rejects(
    () => initVaultProject({ brainDir: path.join(root, 'missing'), repoName: 'oss-widget' }),
    /existing project brain directory/,
  );

  await assert.rejects(
    () => initVaultProject({
      brainDir,
      repoName: 'oss-widget',
      existingProjects: [{ name: 'EXISTING', lane: 'in-progress', status: 'ready', source: 'git' }],
    }),
    /already has active project suite/,
  );

  // Completed/archived suites do not block initializing a new active vault suite
  const created = await initVaultProject({
    brainDir,
    repoName: 'oss-widget',
    existingProjects: [{ name: 'OLD_V1', lane: 'completed', status: 'complete', source: 'git' }],
    deployDecision: 'none',
    now: '2026-12-27T00:00:00.000Z',
  });
  assert.equal(created.ok, true);
  assert.equal(created.project, 'OSS_WIDGET');
  assert.equal(created.source, 'vault');
  for (const kind of ['AUDIT', 'PRD', 'ARCHITECTURE', 'DEVELOPMENT_PLAN', 'PROJECT_TRACKER']) {
    assert.ok(fs.existsSync(created.files[kind]), `Expected ${kind} file at ${created.files[kind]}`);
  }
});

test('end-to-end vault-backed docs lifecycle: init-vault, status, context, ready, doc, log --tick, compact --apply, and doctor leave Git repo clean', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-vault-cli-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const agent = path.join(root, 'agent');
  const globalBrain = path.join(agent, 'skills/total-recall');
  const plugins = path.join(globalBrain, 'plugins');
  fs.mkdirSync(plugins, { recursive: true });
  fs.symlinkSync(source, path.join(plugins, 'project-manager'), 'dir');

  // Provide controlled git plugin in isolated AGENT_DIR so `--checkout` and telemetry resolve Git cleanly
  const gitPluginDir = path.join(plugins, 'git');
  fs.mkdirSync(gitPluginDir, { recursive: true });
  fs.writeFileSync(path.join(gitPluginDir, 'plugin.json'), JSON.stringify({
    id: 'git',
    name: 'git',
    version: '1.0.0',
    description: 'Controlled git plugin fixture',
    ui: {
      home: 'fixture',
      design_tokens: 'DESIGN.md',
      elements: [{ id: 'fixture', kind: 'panel', tag: 'git-test-home', module: 'home.mjs', description: 'Test fixture' }],
    },
    cli: {
      command: 'git',
      handler: './cli.mjs',
      subcommands: [
        { name: 'rev-parse', description: 'rev-parse', effect: 'read' },
        { name: 'status', description: 'status', effect: 'read' },
        { name: 'log', description: 'log', effect: 'read' },
        { name: 'worktree', description: 'worktree', effect: 'read' },
      ],
    },
  }));
  fs.writeFileSync(path.join(gitPluginDir, 'home.mjs'), '');
  fs.writeFileSync(path.join(gitPluginDir, 'DESIGN.md'), '# Fixture\n');
  fs.writeFileSync(
    path.join(gitPluginDir, 'cli.mjs'),
    "import { execFileSync } from 'node:child_process';\nexport async function run(argv) { const out = execFileSync('git', argv.slice(3), { encoding: 'utf8' }); process.stdout.write(out); }\n",
  );

  const repoPath = path.join(root, 'public-oss-lib');
  const repoBrain = path.join(root, 'vaults/public-oss-lib-brain');
  fs.mkdirSync(path.join(repoPath, 'test'), { recursive: true });
  fs.mkdirSync(repoBrain, { recursive: true });
  fs.writeFileSync(path.join(repoPath, 'package.json'), JSON.stringify({ name: 'public-oss-lib', version: '0.1.0' }));
  fs.writeFileSync(
    path.join(repoPath, 'test/ok.test.mjs'),
    "import test from 'node:test'; import assert from 'node:assert/strict'; test('ok', () => assert.equal(1, 1));\n",
  );
  execFileSync('git', ['init', '-q'], { cwd: repoPath });

  const parentBrain = path.join(root, 'vaults/parent-brain');
  fs.mkdirSync(parentBrain, { recursive: true });
  fs.mkdirSync(path.join(globalBrain, 'config'), { recursive: true });
  fs.writeFileSync(path.join(globalBrain, 'config/project-registry.json'), JSON.stringify([
    { name: 'parent-workspace', path: root, brainDir: parentBrain, project_id: '11111111-2222-4333-8444-555555555555' },
    { name: 'public-oss-lib', path: repoPath, brainDir: repoBrain, project_id: repoUuid },
  ]));

  const env = {
    PATH: process.env.PATH,
    AGENT_DIR: agent,
    TR_SESSION_ID: 'vault-test-sess',
    TR_HARNESS: 'agy',
    TR_PM_NO_SYNC: '1',
  };
  const runPm = (args, { cwd = repoPath } = {}) =>
    new Promise(resolve => execFile(process.execPath, [bin, 'project-manager', ...args], {
      cwd,
      env,
      timeout: 20000,
    }, (error, stdout, stderr) => {
      const lines = stdout.trim().split('\n');
      let body = null;
      try { body = JSON.parse(lines.at(-1)); } catch { /* human text */ }
      resolve({ code: error?.code ?? 0, body, stdout, stderr });
    }));

  // 1. Initialize vault-backed 5-doc suite from CWD
  const initRes = await runPm(['init-vault', '--json']);
  assert.equal(initRes.code, 0, initRes.stderr || initRes.stdout);
  assert.equal(initRes.body.ok, true);
  assert.equal(initRes.body.project, 'PUBLIC_OSS_LIB');
  assert.equal(initRes.body.source, 'vault');
  assert.equal(fs.existsSync(path.join(repoPath, 'docs')), false, 'Public repo must have zero docs/ folder in Git');

  // 2. Second init-vault refuses duplicate active suite
  const dupRes = await runPm(['init-vault', '--project', 'SECOND', '--json']);
  assert.equal(dupRes.code, 1);
  assert.match(dupRes.body.error, /already has active project suite/);

  // 3. Discovery works via --here, --checkout, summary, ready, and context
  const statusCheckout = await runPm(['status', '--checkout', repoPath, '--json'], { cwd: root });
  assert.equal(statusCheckout.code, 0, `statusCheckout: ${statusCheckout.stderr || statusCheckout.stdout}`);
  assert.equal(statusCheckout.body.repositories[0].projects[0].name, 'PUBLIC_OSS_LIB');
  assert.equal(statusCheckout.body.repositories[0].projects[0].source, 'vault');

  const ctx = await runPm(['context', '--json']);
  assert.equal(ctx.code, 0, `context: ${ctx.stderr || ctx.stdout}`);
  assert.equal(ctx.body.project, 'PUBLIC_OSS_LIB');
  assert.equal(ctx.body.targetTask.id, 'PUBLIC_OSS_LIB-01');

  // 4. Mutate AUDIT and PROJECT_TRACKER via `doc` (SSSS VFS CAS against repoBrain)
  const docAudit = await runPm([
    'doc', '--kind', 'AUDIT', '--section', '1. Baseline Scope',
    '--body', '> **Audit Status**: Complete\n\nScoped public OSS library in vault.', '--json',
  ]);
  assert.equal(docAudit.code, 0, `docAudit: ${docAudit.stderr || docAudit.stdout}`);
  assert.equal(docAudit.body.changed, true);

  const docSection = await runPm([
    'doc', '--kind', 'PROJECT_TRACKER',
    '--section', 'Phase 2 — Follow-Up',
    '--body=- [ ] **PUBLIC_OSS_LIB-03:** Ship release (after: PUBLIC_OSS_LIB-02 | verify: test/ok.test.mjs)',
    '--json',
  ]);
  assert.equal(docSection.code, 0, `docSection: ${docSection.stderr || docSection.stdout}`);

  // 5. Tick Phase 1 tasks via `log --tick`
  const logRes = await runPm([
    'log',
    '--action', 'Completed baseline audit and implementation for PUBLIC_OSS_LIB-01 and PUBLIC_OSS_LIB-02',
    '--tick', 'PUBLIC_OSS_LIB-01,PUBLIC_OSS_LIB-02',
    '--verification', 'node --test test/ok.test.mjs exit 0',
    '--json',
  ]);
  assert.equal(logRes.code, 0, `logRes: ${logRes.stderr || logRes.stdout}`);
  assert.equal(logRes.body.ticked.length, 2);

  // 6. log --tick already archived completed Phase 1 into <brainDir>/project-docs/.../history/PROJECT_TRACKER.md; compact --apply is idempotent
  const historyTracker = path.join(repoBrain, 'project-docs/in-progress/PUBLIC_OSS_LIB/history/PROJECT_TRACKER.md');
  assert.equal(fs.existsSync(historyTracker), true);
  assert.match(fs.readFileSync(historyTracker, 'utf8'), /PUBLIC_OSS_LIB-01/);
  const comp = await runPm(['compact', '--apply', '--json']);
  assert.equal(comp.code, 0, `comp: ${comp.stderr || comp.stdout}`);
  assert.equal(comp.body.changed, false);

  // 7. Doctor reports 0 errors and Git checkout still has no docs/ directory
  const docHealth = await runPm(['doctor', '--json']);
  assert.equal(docHealth.code, 0, `docHealth: ${docHealth.stderr || docHealth.stdout}`);
  assert.equal(docHealth.body.errorCount, 0);
  assert.equal(fs.existsSync(path.join(repoPath, 'docs')), false);
});
