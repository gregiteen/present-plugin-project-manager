import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('..', import.meta.url));
const core = new URL('.', import.meta.resolve('total-recall-brain/src/core/plugin-state-store.mjs'));
const bin = fileURLToPath(new URL('../../bin/total-recall.mjs', core));
const repoUuidA = '3fd11210-6cd0-4e14-babe-5edcb21c2460';
const repoUuidB = '7aa22110-1cd0-4e14-babe-5edcb21c2461';

function setupCliFixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-coord-cli-')));
  const agent = path.join(root, 'agent');
  const brain = path.join(agent, 'skills/total-recall');
  const plugins = path.join(brain, 'plugins');
  const repoA = path.join(root, 'repo-upstream');
  const repoB = path.join(root, 'repo-downstream');

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.mkdirSync(plugins, { recursive: true });
  fs.symlinkSync(source, path.join(plugins, 'project-manager'), 'dir');

  fs.mkdirSync(repoA, { recursive: true });
  fs.mkdirSync(repoB, { recursive: true });
  fs.writeFileSync(path.join(repoA, 'package.json'), JSON.stringify({ name: '@demo/upstream', version: '1.0.0' }));
  fs.writeFileSync(path.join(repoB, 'package.json'), JSON.stringify({
    name: '@demo/downstream',
    version: '1.0.0',
    dependencies: { '@demo/upstream': '^1.0.0' },
  }));

  const brainDirA = path.join(repoA, '.agent/skills/total-recall');
  const brainDirB = path.join(repoB, '.agent/skills/total-recall');
  fs.mkdirSync(brainDirA, { recursive: true });
  fs.mkdirSync(brainDirB, { recursive: true });
  fs.mkdirSync(path.join(brain, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brain, 'config/project-registry.json'), JSON.stringify([
    { name: 'repo-upstream', path: repoA, brainDir: brainDirA, project_id: repoUuidA },
    { name: 'repo-downstream', path: repoB, brainDir: brainDirB, project_id: repoUuidB },
  ]));

  const env = { PATH: process.env.PATH, AGENT_DIR: agent };
  function runPm(args, { cwd = root } = {}) {
    return new Promise(resolve => execFile(process.execPath, [bin, 'project-manager', ...args], {
      cwd,
      env,
      timeout: 20000,
    }, (error, stdout, stderr) => {
      const lines = stdout.trim().split('\n');
      let body = null;
      try { body = JSON.parse(lines.at(-1)); } catch { /* human output */ }
      resolve({ code: error?.code ?? 0, body, stdout, stderr });
    }));
  }

  return { root, repoA, repoB, runPm };
}

test('CLI end-to-end: session/claim --objective, collision detection, cascade release, messaging, deps, and board', async t => {
  const { repoA, runPm } = setupCliFixture(t);

  // 1. session register with --objective works (regression for P0 PM-COORD-BUG-01) and auto-detects repo from CWD
  const reg1 = await runPm([
    'session', 'register',
    '--id', 'sess-agy',
    '--harness', 'agy',
    '--node', 'test-node',
    '--objective', 'Harden coordination CLI',
    '--scope', 'src/**/*.mjs',
    '--json',
  ], { cwd: repoA });
  assert.equal(reg1.code, 0, reg1.stderr || reg1.stdout);
  assert.equal(reg1.body.ok, true);
  assert.equal(reg1.body.session.repoName, 'repo-upstream');
  assert.equal(reg1.body.session.objective, 'Harden coordination CLI');
  assert.equal(reg1.body.collisions.length, 0);

  // 2. session heartbeat with --objective succeeds
  const hb = await runPm([
    'session', 'heartbeat',
    '--id', 'sess-agy',
    '--objective', 'Updated objective via heartbeat',
    '--json',
  ]);
  assert.equal(hb.code, 0, hb.stderr || hb.stdout);
  assert.equal(hb.body.session.objective, 'Updated objective via heartbeat');

  // 3. claim create with --objective succeeds (no "Pass --execute" crash)
  const c1 = await runPm([
    'claim', 'create',
    '--id', 'claim-1',
    '--session', 'sess-agy',
    '--repo', 'repo-upstream',
    '--harness', 'agy',
    '--paths', 'src/**/*.mjs',
    '--objective', 'Editing src files',
    '--json',
  ]);
  assert.equal(c1.code, 0, c1.stderr || c1.stdout);
  assert.equal(c1.body.ok, true);
  assert.equal(c1.body.claim.objective, 'Editing src files');

  // 4. Second peer session registering overlapping scope immediately receives REQ-COORD-05 collision + activePeers
  const reg2 = await runPm([
    'session', 'register',
    '--id', 'sess-codex',
    '--repo', 'repo-upstream',
    '--harness', 'codex',
    '--node', 'test-cloud',
    '--objective', 'Peer work in src',
    '--scope', 'src/core/file.mjs',
    '--json',
  ]);
  assert.equal(reg2.code, 0, reg2.stderr || reg2.stdout);
  assert.equal(reg2.body.collisions.length, 1);
  assert.equal(reg2.body.collisions[0].claimId, 'claim-1');
  assert.equal(reg2.body.activePeers.length, 1);
  assert.equal(reg2.body.activePeers[0].sessionId, 'sess-agy');

  // 5. Second overlapping claim creates an active collision visible on board
  const c2 = await runPm([
    'claim', 'create',
    '--id', 'claim-2',
    '--session', 'sess-codex',
    '--repo', 'repo-upstream',
    '--harness', 'codex',
    '--paths', 'src/core/file.mjs',
    '--objective', 'Concurrent edit',
    '--json',
  ]);
  assert.equal(c2.code, 0, c2.stderr || c2.stdout);
  assert.equal(c2.body.collisions.length, 1);

  // 6. claim list --repo <name> matches claims with UUID repositoryId (regression for PM-COORD-BUG-03)
  const listedClaims = await runPm(['claim', 'list', '--repo', 'repo-upstream', '--json']);
  assert.equal(listedClaims.code, 0);
  assert.equal(listedClaims.body.counts.active, 2);

  // 7. Send message, verify human msg read has untrusted banner, list --unresolved, ack & resolve
  const sent = await runPm([
    'msg', 'send',
    '--to-repo', 'repo-upstream',
    '--from-session', 'sess-codex',
    '--harness', 'codex',
    '--type', 'CONFLICT',
    '--subject', 'Overlap on src/core/file.mjs',
    '--body', 'Let us split files.',
    '--json',
  ]);
  assert.equal(sent.code, 0, sent.stderr || sent.stdout);
  const msgId = sent.body.message.messageId;

  const humanRead = await runPm(['msg', 'read', '--id', msgId]);
  assert.equal(humanRead.code, 0);
  assert.match(humanRead.stdout, /UNTRUSTED PEER DATA/);

  const unresolved = await runPm(['msg', 'list', '--repo', 'repo-upstream', '--unresolved', '--json']);
  assert.equal(unresolved.code, 0);
  assert.equal(unresolved.body.counts.unresolved, 1);
  assert.equal(unresolved.body.counts.unread, 0);

  // 8. Board includes manifest-discovered dependencies, active collisions, unresolved messages, and recent activity
  const board = await runPm(['board', '--repo', 'repo-upstream', '--json']);
  assert.equal(board.code, 0, board.stderr || board.stdout);
  assert.equal(board.body.sessions.counts.live, 2);
  assert.equal(board.body.claims.counts.active, 2);
  assert.equal(board.body.collisions.length, 1);
  assert.equal(board.body.messages.counts.unresolved, 1);
  assert.equal(board.body.dependencies.count, 1);
  assert.equal(board.body.dependencies.edges[0].downstream, 'repo-downstream');

  // 9. Ack and resolve message
  assert.equal((await runPm(['msg', 'ack', '--id', msgId, '--json'])).code, 0);
  assert.equal((await runPm(['msg', 'resolve', '--id', msgId, '--json'])).code, 0);

  // 10. Ending sess-agy auto-releases claim-1
  const ended = await runPm(['session', 'end', '--id', 'sess-agy', '--json']);
  assert.equal(ended.code, 0, ended.stderr || ended.stdout);
  assert.deepEqual(ended.body.releasedClaimIds, ['claim-1']);

  const afterEndClaims = await runPm(['claim', 'list', '--repo', 'repo-upstream', '--json']);
  assert.equal(afterEndClaims.body.counts.active, 1);

  // 11. Activity log captured the full coordination lifecycle
  const act = await runPm(['activity', 'list', '--repo', 'repo-upstream', '--json']);
  assert.equal(act.code, 0);
  const types = new Set(act.body.events.map(e => e.type));
  for (const expected of ['session.registered', 'claim.created', 'collision.detected', 'message.sent', 'message.acknowledged', 'message.resolved', 'claim.released', 'session.ended']) {
    assert.ok(types.has(expected), `Expected activity event ${expected}, got ${[...types].join(', ')}`);
  }
});

test('Agent Chat watches scoped SSSS messages without mutating read or ack state', async t => {
  const { runPm } = setupCliFixture(t);
  const session = await runPm(['session','register','--id','chat-watch-test','--repo','repo-upstream','--harness','terminal','--node','fixture','--project','TEST','--json']);
  assert.equal(session.code, 0, session.stderr || session.stdout);
  const first = await runPm(['msg','send','--repo','repo-upstream','--to-session','chat-watch-test','--from-session','chat-watch-test','--project','TEST','--subject','Fixture message','--body','Literal <img> and token=synthetic-placeholder','--json']);
  assert.equal(first.code,0,first.stderr || first.stdout);
  const other = await runPm(['msg','send','--to-repo','repo-downstream','--subject','Other repository','--body','Do not project','--json']);
  assert.equal(other.code,0,other.stderr || other.stdout);
  const chat = await runPm(['board','--chat','--repo','repo-upstream','--project','TEST','--local','--json']);
  assert.equal(chat.code,0,chat.stderr || chat.stdout);
  assert.equal(chat.body.messages.length,1);
  assert.equal(chat.body.messages[0].state,'sent');
  assert.equal(chat.body.messages[0].body,'Literal <img> and token=[REDACTED]');
  assert.equal(chat.body.sessions[0].sessionId,'chat-watch-test');
  assert.equal(chat.body.source.sync.mode,'local');
  assert.equal(chat.body.messages[0].checkoutPath,undefined);
  const rawAfter = await runPm(['msg','list','--repo','repo-upstream','--unread','--json']);
  assert.equal(rawAfter.body.counts.unread,1);
  await runPm(['msg','ack','--id',first.body.message.messageId,'--json']);
  await runPm(['msg','resolve','--id',first.body.message.messageId,'--json']);
  const resolved = await runPm(['board','--chat','--repo','repo-upstream','--json']);
  assert.equal(resolved.body.messages[0].state,'resolved');
  assert.equal(resolved.body.messages.length,1);
  const unrelated = await runPm(['board','--chat','--repo','repo-upstream','--project','OTHER','--json']);
  assert.equal(unrelated.body.messages.length,0);
  assert.equal((await runPm(['board','--chat','--json'])).code,1);
});

test('Native Home commands deny path selectors and preserve retained message state',async t=>{
  const {runPm,repoA}=setupCliFixture(t);
  const msg=await runPm(['msg','send','--to-repo','repo-upstream','--subject','Home fixture','--body','token=fixture-only /private/path','--json']);
  assert.equal(msg.code,0,msg.stderr||msg.stdout);
  const summary=await runPm(['home-summary','--json']);
  assert.equal(summary.code,0,summary.stderr||summary.stdout);
  assert.equal(summary.body.source,'selected-host');
  assert.equal(summary.body.repositories.length,2);
  assert.equal(summary.body.repositories[0].path,undefined);
  const chat=await runPm(['home-chat','--repo-name','repo-upstream','--json']);
  assert.equal(chat.code,0,chat.stderr||chat.stdout);assert.equal(chat.body.messages.length,1);
  assert.equal(chat.body.messages[0].body,'token=[REDACTED] [local path]');
  assert.equal(chat.body.messages[0].state,'sent');
  for(const args of [['home-summary','/private/path'],['home-summary','--checkout','/private/path'],['home-chat','--repo-name','/private/path'],['home-chat','--repo-name','repo-downstream','--project-name','MISSING'],['home-chat','--repo-name','repo-downstream','--local']]){
    assert.notEqual((await runPm([...args,'--json'])).code,0);
  }
  assert.notEqual((await runPm(['home-chat','--repo-name','repo-downstream','--json'],{cwd:repoA})).code,0);
  const scopedSummary=await runPm(['home-summary','--json'],{cwd:repoA});
  assert.deepEqual(scopedSummary.body.repositories.map(r=>r.name),['repo-upstream']);
  const unchanged=await runPm(['msg','list','--repo','repo-upstream','--unread','--json']);
  assert.equal(unchanged.body.counts.unread,1);
});
