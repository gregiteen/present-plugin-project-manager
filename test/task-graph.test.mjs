import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { analyzeTaskGraph, parseTaskMetadata, runTaskVerification, selectNextTask } from '../task-graph.mjs';

test('parseTaskMetadata supports parenthesized and bracketed tags without false-positive BLOCKED matches', () => {
  const paren = parseTaskMetadata('**PM-OPS-01:** Build task graph (after: PM-SLIM-01, PM-BASE-01 | paths: task-graph.mjs, cli.mjs | verify: test/task-graph.test.mjs)');
  assert.equal(paren.id, 'PM-OPS-01');
  assert.deepEqual(paren.after, ['PM-SLIM-01', 'PM-BASE-01']);
  assert.deepEqual(paren.paths, ['task-graph.mjs', 'cli.mjs']);
  assert.deepEqual(paren.verify, ['test/task-graph.test.mjs']);
  assert.equal(paren.explicitBlocked, false);

  const bracket = parseTaskMetadata('`FEAT-09` Wire retry-blocked flag for blocked workspaces [after: FEAT-01] [paths: src/retry.mjs] [verify: test/retry.test.mjs]');
  assert.equal(bracket.id, 'FEAT-09');
  assert.deepEqual(bracket.after, ['FEAT-01']);
  assert.deepEqual(bracket.paths, ['src/retry.mjs']);
  assert.deepEqual(bracket.verify, ['test/retry.test.mjs']);
  // Lowercase "retry-blocked" and "blocked workspaces" must NOT trigger explicitBlocked!
  assert.equal(bracket.explicitBlocked, false);

  const explicit = parseTaskMetadata('`M-02` — **BLOCKED** (external dependency). Wait for upstream.');
  assert.equal(explicit.id, 'M-02');
  assert.equal(explicit.explicitBlocked, true);
});

test('analyzeTaskGraph resolves dependencies, archived IDs, cycles, peer claims, parallel waves, and selectNextTask', () => {
  const tracker = [
    '# Tracker',
    '',
    '## Active Work',
    '- [ ] `M-01` — **BLOCKED** awaiting vendor',
    '- [ ] **T-02:** Build UI card (after: ARCH-01 | paths: ui/home.js | verify: test/ui.test.mjs)',
    '- [ ] **T-03:** Build doctor CLI (after: ARCH-01 | paths: doctor.mjs | verify: test/doctor.test.mjs)',
    '- [ ] **T-04:** Wire CLI integration (after: T-02, T-03 | paths: cli.mjs)',
    '- [ ] **T-05:** Guarded by peer (paths: secret/locked.mjs)',
    '- [ ] **CYC-01:** Cycle A (after: CYC-02)',
    '- [ ] **CYC-02:** Cycle B (after: CYC-01)',
    '- [ ] **UNK-01:** Missing dep (after: NOPE-99)',
    '',
    '## Archived (see history/)',
    '<!-- pm:archived-done 1 -->',
    '- **Phase 0** — 1 done (ARCH-01) → history/PROJECT_TRACKER.md',
  ].join('\n');

  const futureIso = new Date(Date.now() + 600_000).toISOString();
  const activeClaims = [
    { claimId: 'c-guard', mode: 'exclusive-guard', scopeKind: 'paths', paths: ['secret/**'], harness: 'codex', node: 'mini', expiresAt: futureIso },
    { claimId: 'c-adv', mode: 'advisory', scopeKind: 'paths', paths: ['ui/**'], harness: 'claude', node: 'cloud', expiresAt: futureIso },
  ];

  const graph = analyzeTaskGraph(tracker, { activeClaims });
  assert.deepEqual(graph.ready.map(t => t.id), ['T-02', 'T-03']);
  assert.equal(graph.ready[0].claimedByPeer, true, 'advisory claim is flagged without blocking');
  assert.deepEqual(graph.guardedByPeers.map(t => t.id), ['T-05']);
  assert.equal(graph.cycles.length, 1);
  assert.equal(graph.unknownDeps.length, 1);
  assert.equal(graph.unknownDeps[0].missingDep, 'NOPE-99');

  // T-02 (ui/home.js) and T-03 (doctor.mjs) have disjoint paths -> 1 wave of 2 concurrent tasks!
  assert.equal(graph.parallelGroups.length, 1);
  assert.equal(graph.parallelGroups[0].length, 2);

  // selectNextTask skips M-01 (BLOCKED) and picks T-02!
  assert.match(selectNextTask(tracker), /\*\*T-02:\*\*/);
});

test('runTaskVerification runs passing tests, catches failing tests, and blocks path traversal', t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-verify-bind-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'test/ok.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('ok', () => assert.equal(1 + 1, 2));\n");
  fs.writeFileSync(path.join(dir, 'test/fail.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('fail', () => assert.equal(1, 2));\n");

  const passRes = runTaskVerification(dir, ['test/ok.test.mjs']);
  assert.equal(passRes.ok, true);
  assert.match(passRes.summary, /test\/ok\.test\.mjs/);

  const failRes = runTaskVerification(dir, ['test/fail.test.mjs']);
  assert.equal(failRes.ok, false);
  assert.match(failRes.summary, /Verify failed/);

  assert.throws(() => runTaskVerification(dir, ['../outside.test.mjs']), /outside repository checkout/);
});
