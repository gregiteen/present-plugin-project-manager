import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mintHandoffTicket, verifyHandoffTicket, PM_HANDOFF_TTL_MS } from '../handoff-ticket.mjs';
import { createRun, intakeSystemRun, notifyTerminalRun, listRuns } from '../run-supervisor.mjs';
import { initialMessagesState, listMessages } from '../coordination-messages.mjs';
import { initialActivityState } from '../coordination-activity.mjs';
import { projectAttention } from '../attention-provider.mjs';

function makeStore(initial = null) {
  let state = initial ? structuredClone(initial) : null;
  return {
    read(def) { return state ? structuredClone(state) : structuredClone(def); },
    write(next) { state = structuredClone(next); return state; },
  };
}

test('mintHandoffTicket and verifyHandoffTicket enforce single-use consumption, 120s TTL, and objective hash binding', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-handoff-test-'));
  try {
    const now = Date.parse('2026-12-29T06:00:00.000Z');
    const minted = mintHandoffTicket({
      pmRunId: 'pmr-12345',
      repoRoot: tmpDir,
      title: 'Project Manager test-uuid',
      objective: 'Ship PM-MH-01 unified spine',
      priority: 'mission',
      callerSession: { sessionId: 'agy-1', harness: 'agy', node: 'macmini' },
      handoffDir: tmpDir,
      now,
    });
    assert.match(minted.ticketId, /^[0-9a-f]{48}$/);

    const badObj = verifyHandoffTicket(minted.ticketId, {
      handoffDir: tmpDir,
      objective: 'Tampered objective',
      consume: false,
      now: now + 1000,
    });
    assert.equal(badObj.ok, false);
    assert.equal(badObj.reason, 'objective-mismatch');

    const okConsume = verifyHandoffTicket(minted.ticketId, {
      handoffDir: tmpDir,
      pmRunId: 'pmr-12345',
      cwd: tmpDir,
      objective: 'Ship PM-MH-01 unified spine',
      consume: true,
      now: now + 5000,
    });
    assert.equal(okConsume.ok, true);
    assert.equal(okConsume.record.callerSession.sessionId, 'agy-1');

    const replay = verifyHandoffTicket(minted.ticketId, {
      handoffDir: tmpDir,
      consume: true,
      now: now + 6000,
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.reason, 'ticket-not-found');

    const expiredTicket = mintHandoffTicket({
      pmRunId: 'pmr-expired',
      repoRoot: tmpDir,
      objective: 'Check expiry',
      handoffDir: tmpDir,
      now,
    });
    const expiredCheck = verifyHandoffTicket(expiredTicket.ticketId, {
      handoffDir: tmpDir,
      now: now + PM_HANDOFF_TTL_MS + 1,
    });
    assert.equal(expiredCheck.ok, false);
    assert.equal(expiredCheck.reason, 'ticket-expired');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('intakeSystemRun enforces allowed producers, critical priority for alert-response, and idempotency', () => {
  const runsStore = makeStore();
  assert.throws(() => intakeSystemRun(runsStore, { producer: 'unauthorized-caller' }), /Invalid system intake producer/);

  const first = intakeSystemRun(runsStore, {
    producer: 'alert-response',
    idempotencyKey: 'incident-9001',
    repo: 'present-plugin-operator-alerts',
    objective: 'Respond to critical droplet disk alert',
  });
  assert.equal(first.ok, true);
  assert.equal(first.reused, false);
  assert.equal(first.run.priority, 'critical');

  const second = intakeSystemRun(runsStore, {
    producer: 'alert-response',
    idempotencyKey: 'incident-9001',
    repo: 'present-plugin-operator-alerts',
    objective: 'Respond to critical droplet disk alert',
  });
  assert.equal(second.ok, true);
  assert.equal(second.reused, true);
  assert.equal(second.run.runId, first.run.runId);
  assert.equal(listRuns(runsStore).length, 1);
});

test('notifyTerminalRun delivers exact-once JOB_* notifications to callerSession and surfaces in attention-provider', async () => {
  const runsStore = makeStore();
  const messagesStore = makeStore(initialMessagesState());
  const activityStore = makeStore(initialActivityState());
  const now = Date.parse('2026-12-29T06:30:00.000Z');
  const checkoutPath = '/tmp/pm-notify-repo';

  const { run } = createRun(runsStore, {
    repo: 'present-plugin-project-manager',
    checkoutPath,
    project: 'PROJECT_MANAGER',
    taskId: 'PM-MH-02',
    objective: 'Deliver terminal callback',
    metaharnessJobId: 'mx-job-77',
    callerSession: { sessionId: 'sess-caller-42', harness: 'agy', node: 'macmini' },
    requireCleanTree: false,
  }, { now });

  const first = await notifyTerminalRun({
    runsStore,
    messagesStore,
    activityStore,
    metaharnessJobId: 'mx-job-77',
    status: 'completed',
    summary: 'All 3/3 gates passed and pushed',
    now: now + 5000,
  });
  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);
  assert.equal(first.messageType, 'JOB_COMPLETED');
  assert.equal(first.message.to.kind, 'session');
  assert.equal(first.message.to.target, 'sess-caller-42');

  const dup = await notifyTerminalRun({
    runsStore,
    messagesStore,
    activityStore,
    runId: run.runId,
    status: 'completed',
    summary: 'Duplicate callback',
    now: now + 6000,
  });
  assert.equal(dup.duplicate, true);
  assert.equal(listMessages(messagesStore, {}).messages.length, 1);

  const attn = projectAttention({
    projectRoot: checkoutPath,
    registrations: [{ path: checkoutPath, enabled: true, project_id: '11111111-2222-3333-4444-555555555555' }],
    snapshot: null,
    messagesState: messagesStore.read(initialMessagesState()),
    now: now + 7000,
  });
  assert.ok(attn.facts.some(f => f.includes('Project Manager run outcome(s): JOB_COMPLETED')));
});
