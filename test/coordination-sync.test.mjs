import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  formatRemoteCoordinationHuman,
  isLoopbackUrl,
  resolveCoordinationEndpoint,
  syncCoordinationCommand,
} from '../coordination-sync.mjs';

const source = fileURLToPath(new URL('..', import.meta.url));
const core = new URL('.', import.meta.resolve('total-recall-brain/src/core/plugin-state-store.mjs'));
const bin = fileURLToPath(new URL('../../bin/total-recall.mjs', core));
const repoUuid = '12121212-3434-4567-89ab-cdef01234567';

test('resolveCoordinationEndpoint and syncCoordinationCommand handle loop guards, auth tokens, rolling upgrades, and offline fallbacks', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-coord-sync-unit-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  assert.equal(isLoopbackUrl('http://127.0.0.1:3900'), true);
  assert.equal(isLoopbackUrl('http://localhost:3900'), true);
  assert.equal(isLoopbackUrl('https://coord.example.test:3900'), false);

  // 1. Local-only / loop-prevention env guards
  assert.deepEqual(
    await resolveCoordinationEndpoint({ globalBrainDir: root, localOnly: true, env: {} }),
    { enabled: false, mode: 'local', reason: 'local-only' },
  );
  assert.deepEqual(
    await resolveCoordinationEndpoint({ globalBrainDir: root, env: { TR_PM_SYNC_HOP: '1', TR_BRAIN: 'https://coord.example.test' } }),
    { enabled: false, mode: 'local', reason: 'local-only' },
  );

  // 2. No remote configured
  assert.deepEqual(
    await resolveCoordinationEndpoint({ globalBrainDir: root, env: {} }),
    { enabled: false, mode: 'local', reason: 'no-remote-configured' },
  );

  // 3. Loopback skipped unless TR_PM_ALLOW_LOOPBACK_SYNC=1
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config/brain.json'), JSON.stringify({ url: 'http://127.0.0.1:3900' }));
  assert.deepEqual(
    await resolveCoordinationEndpoint({ globalBrainDir: root, env: {} }),
    { enabled: false, mode: 'local', reason: 'loopback-server' },
  );

  // 4. Missing auth token degrades honestly without throwing
  fs.writeFileSync(path.join(root, 'config/brain.json'), JSON.stringify({ url: 'https://coord.example.test' }));
  assert.deepEqual(
    await resolveCoordinationEndpoint({ globalBrainDir: root, env: {}, resolveToken: async () => null }),
    { enabled: false, mode: 'local-fallback', reason: 'missing-auth-token' },
  );

  // 5. Successful remote forwarding appends --local and --json once and strips secrets from payload
  let capturedReq = null;
  const secretToken = 'tr_pat_super_secret_do_not_leak';
  const okSync = await syncCoordinationCommand({
    subcommand: 'board',
    args: ['--repo', 'alpha', '--json'],
    globalBrainDir: root,
    env: { TR_PAT: secretToken },
    fetchImpl: async (url, init) => {
      capturedReq = { url, headers: init.headers, body: JSON.parse(init.body) };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          exitCode: 0,
          output: JSON.stringify({
            ok: true,
            sessions: { counts: { live: 2 } },
            claims: { counts: { active: 1 } },
            messages: { counts: { unread: 0, unresolved: 0 } },
            dependencies: { count: 3 },
          }),
        }),
      };
    },
  });
  assert.equal(okSync.forwarded, true);
  assert.equal(capturedReq.url, 'https://coord.example.test/api/plugins/project-manager/run');
  assert.equal(capturedReq.headers.authorization, `Bearer ${secretToken}`);
  assert.equal(capturedReq.headers['x-tr-pm-sync-hop'], '1');
  assert.deepEqual(capturedReq.body, { subcommand: 'board', args: ['--repo', 'alpha', '--local', '--json'] });
  assert.deepEqual(okSync.payload.sync, { mode: 'cloud', ok: true });
  assert.match(formatRemoteCoordinationHuman('board', 'list', okSync.payload), /Board \[cloud\]: 2 live session\(s\), 1 active claim\(s\)/);

  // 6. Rolling upgrade fallback when remote server hasn't upgraded to accept --local yet
  const upgradeFallback = await syncCoordinationCommand({
    subcommand: 'session',
    args: ['list'],
    globalBrainDir: root,
    env: { TR_PAT: secretToken },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: false, exitCode: 1, output: "Project Manager: Unknown option '--local'" }),
    }),
  });
  assert.equal(upgradeFallback.forwarded, false);
  assert.equal(upgradeFallback.sync.reason, 'remote-plugin-upgrade-needed');
  assert.equal(JSON.stringify(upgradeFallback).includes(secretToken), false);

  // 7. HTTP 503 and network failure fallback without leaking token
  const httpFallback = await syncCoordinationCommand({
    subcommand: 'session',
    args: ['list'],
    globalBrainDir: root,
    env: { TR_PAT: secretToken },
    fetchImpl: async () => ({ ok: false, status: 503 }),
  });
  assert.deepEqual(httpFallback, { forwarded: false, sync: { mode: 'local-fallback', ok: false, reason: 'http-503' } });

  const netFallback = await syncCoordinationCommand({
    subcommand: 'session',
    args: ['list'],
    globalBrainDir: root,
    env: { TR_PAT: secretToken },
    fetchImpl: async () => { throw new Error(`connect ECONNREFUSED (${secretToken})`); },
  });
  assert.deepEqual(netFallback, { forwarded: false, sync: { mode: 'local-fallback', ok: false, reason: 'network-unreachable' } });
  assert.equal(JSON.stringify(netFallback).includes(secretToken), false);
});

test('end-to-end CLI Cloud coordination forwarding, client node/harness preservation, --local loop guard, and offline fallback', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pm-coord-sync-e2e-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const makeAgentEnv = name => {
    const agentDir = path.join(root, name);
    const brainDir = path.join(agentDir, 'skills/total-recall');
    fs.mkdirSync(path.join(brainDir, 'plugins'), { recursive: true });
    fs.mkdirSync(path.join(brainDir, 'config'), { recursive: true });
    fs.symlinkSync(source, path.join(brainDir, 'plugins/project-manager'), 'dir');
    return { agentDir, brainDir };
  };

  const client = makeAgentEnv('client-agent');
  const cloud = makeAgentEnv('cloud-agent');

  const repoPath = path.join(root, 'repo-sync');
  const repoBrain = path.join(repoPath, '.agent/skills/total-recall');
  fs.mkdirSync(repoBrain, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repoPath });

  const registryJson = JSON.stringify([
    { name: 'repo-sync', path: repoPath, brainDir: repoBrain, project_id: repoUuid },
  ]);
  fs.writeFileSync(path.join(client.brainDir, 'config/project-registry.json'), registryJson);
  // Real Cloud server does NOT have thin-client local checkouts registered in its local project-registry.json
  fs.writeFileSync(path.join(cloud.brainDir, 'config/project-registry.json'), '[]');

  // Spin up mock Cloud server executing real `total-recall project-manager` against cloud.agentDir
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/api/plugins/project-manager/run') {
        res.writeHead(404).end();
        return;
      }
      if (req.headers.authorization !== 'Bearer cloud-test-token') {
        res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const parsed = JSON.parse(raw);
      requests.push({ headers: req.headers, body: parsed });
      execFile(
        process.execPath,
        [bin, 'project-manager', parsed.subcommand, ...(parsed.args || [])],
        {
          cwd: root,
          env: {
            PATH: process.env.PATH,
            AGENT_DIR: cloud.agentDir,
            TR_PM_SYNC_HOP: '1',
          },
          timeout: 15000,
        },
        (err, stdout, stderr) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            success: !err,
            ok: !err,
            exitCode: err?.code ?? 0,
            stdout,
            stderr,
            output: stdout,
          }));
        },
      );
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => server.close());

  fs.writeFileSync(path.join(client.brainDir, 'config/brain.json'), JSON.stringify({ url: `http://127.0.0.1:${port}` }));

  const clientEnv = {
    PATH: process.env.PATH,
    AGENT_DIR: client.agentDir,
    TR_PAT: 'cloud-test-token',
    TR_PM_ALLOW_LOOPBACK_SYNC: '1',
    TR_HARNESS: 'codex',
    TR_SESSION_ID: 'thin-client-thread-9',
  };

  const runClient = (args, { cwd = repoPath } = {}) =>
    new Promise(resolve => execFile(process.execPath, [bin, 'project-manager', ...args], {
      cwd,
      env: clientEnv,
      timeout: 20000,
    }, (error, stdout, stderr) => {
      const lines = stdout.trim().split('\n');
      let body = null;
      try { body = JSON.parse(lines.at(-1)); } catch { /* human output */ }
      resolve({ code: error?.code ?? 0, body, stdout, stderr });
    }));

  // 1. Thin client runs `session touch`: forwarded to Cloud with client's harness, node, and deterministic sessionId
  const touchRes = await runClient(['session', 'touch', '--objective', 'Cloud sync e2e', '--json']);
  assert.equal(touchRes.code, 0, touchRes.stderr || touchRes.stdout);
  assert.equal(requests.length, 1);
  assert.ok(requests[0].body.args.includes('--local'), 'Cloud request must carry --local loop guard');
  assert.ok(requests[0].body.args.includes('--repo') && requests[0].body.args.includes('repo-sync'));
  assert.deepEqual(touchRes.body.sync, { mode: 'cloud', ok: true });
  assert.equal(touchRes.body.session.harness, 'codex');
  assert.match(touchRes.body.session.sessionId, /^auto-codex-/);

  // 2. Thin client runs `claim create`, `msg send --to-repo`, `session list --repo`, and `board` against Cloud (where repo-sync is NOT locally cloned)
  const claimRes = await runClient(['claim', 'create', '--paths', 'src/*.mjs', '--objective', 'Cloud claim e2e', '--json']);
  assert.equal(claimRes.code, 0, claimRes.stderr || claimRes.stdout);
  assert.equal(claimRes.body.ok, true);
  assert.equal(claimRes.body.claim.repoName, 'repo-sync');

  const msgRes = await runClient(['msg', 'send', '--to-repo', 'repo-sync', '--type', 'FYI', '--subject', 'Cross-node note', '--body', 'Hello peer', '--json']);
  assert.equal(msgRes.code, 0, msgRes.stderr || msgRes.stdout);
  assert.equal(msgRes.body.ok, true);
  assert.equal(msgRes.body.message.repoName, 'repo-sync');

  const listByRepo = await runClient(['session', 'list', '--repo', 'repo-sync', '--json']);
  assert.equal(listByRepo.code, 0, listByRepo.stderr || listByRepo.stdout);
  assert.equal(listByRepo.body.counts.live, 1);

  const boardJson = await runClient(['board', '--here', '--json']);
  assert.equal(boardJson.code, 0, boardJson.stderr);
  assert.equal(boardJson.body.sessions.counts.live, 1);
  assert.equal(boardJson.body.claims.counts.active, 1);
  assert.equal(boardJson.body.messages.counts.unread, 1);
  assert.deepEqual(boardJson.body.sync, { mode: 'cloud', ok: true });

  const boardHuman = await runClient(['board', '--here']);
  assert.equal(boardHuman.code, 0, boardHuman.stderr);
  assert.match(boardHuman.stdout, /Board \[cloud\]: 1 live session\(s\)/);

  // 3. Passing `--local` bypasses Cloud completely (client local store has 0 sessions)
  const reqCountBeforeLocal = requests.length;
  const localList = await runClient(['session', 'list', '--local', '--json']);
  assert.equal(localList.code, 0, localList.stderr);
  assert.equal(requests.length, reqCountBeforeLocal, '--local must not hit remote server');
  assert.equal(localList.body.sessions.length, 0);

  // 4. Close Cloud server -> thin client falls back honestly to local SSSS store without crashing
  await new Promise(resolve => server.close(resolve));
  const offlineTouch = await runClient(['session', 'touch', '--objective', 'Offline local fallback', '--json']);
  assert.equal(offlineTouch.code, 0, offlineTouch.stderr || offlineTouch.stdout);
  assert.equal(offlineTouch.body.ok, true);
  assert.equal(offlineTouch.body.session.objective, 'Offline local fallback');
});
