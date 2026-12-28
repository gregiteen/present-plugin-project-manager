import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  redactSecrets,
  buildSessionSummary,
  retrieveSessionExcerpt,
} from '../coordination-context.mjs';
import { initialSessionsState, registerSession } from '../coordination-sessions.mjs';
import { initialClaimsState, createClaim } from '../coordination-claims.mjs';
import { initialMessagesState, sendMessage } from '../coordination-messages.mjs';
import { initialActivityState, listActivity } from '../coordination-activity.mjs';

function memoryStore(seed) {
  let value = structuredClone(seed);
  return {
    read: fallback => structuredClone(value ?? fallback),
    write: next => { value = structuredClone(next); },
  };
}

test('redactSecrets scrubs Bearer tokens, API keys, JWTs, private keys, and key=value secrets', () => {
  const raw = [
    'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'OPENAI_API_KEY=sk-1234567890abcdefghijklmnop',
    'GITHUB=ghp_1234567890abcdefghijklmnop',
    'password="super-secret-value"',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
  ].join('\n');
  const { text, redactions } = redactSecrets(raw);
  assert.ok(redactions >= 4);
  assert.doesNotMatch(text, /sk-123456/);
  assert.doesNotMatch(text, /ghp_123456/);
  assert.doesNotMatch(text, /super-secret-value/);
  assert.doesNotMatch(text, /MIIEpAIBAAKCAQEA/);
});

test('L2 buildSessionSummary aggregates session, active claims, messages, and receipts', () => {
  const sessionsStore = memoryStore(initialSessionsState());
  const claimsStore = memoryStore(initialClaimsState());
  const messagesStore = memoryStore(initialMessagesState());
  const activityStore = memoryStore(initialActivityState());

  registerSession(sessionsStore, {
    sessionId: 'sess-l2',
    harness: 'agy',
    node: 'macmini',
    checkoutPath: '/repo/pm',
    objective: 'Build coordination context',
    verificationReceipts: ['cq-123'],
  });
  createClaim(claimsStore, {
    sessionId: 'sess-l2',
    checkoutPath: '/repo/pm',
    paths: 'coordination-context.mjs',
  });
  sendMessage(messagesStore, {
    type: 'REVIEW',
    to: { kind: 'session', target: 'sess-l2' },
    subject: 'Check redaction rules',
  });

  const summary = buildSessionSummary({
    sessionId: 'sess-l2',
    sessionsStore,
    claimsStore,
    messagesStore,
    activityStore,
  });
  assert.equal(summary.ok, true);
  assert.equal(summary.level, 'L2');
  assert.equal(summary.activeClaims.length, 1);
  assert.equal(summary.recentMessages.length, 1);
  assert.deepEqual(summary.verificationReceipts, ['cq-123']);
});

test('L3 retrieveSessionExcerpt redacts, bounds output, and writes mandatory audit entry', () => {
  const activityStore = memoryStore(initialActivityState());
  const huge = Array.from({ length: 120 }, (_, i) => `line ${i}: api_key=secret_${i}`).join('\n');
  const res = retrieveSessionExcerpt({
    sessionId: 'sess-l3',
    turn: 4,
    rawText: huge,
    actor: 'codex',
    activityStore,
  });
  assert.equal(res.ok, true);
  assert.equal(res.level, 'L3');
  assert.equal(res.truncated, true);
  assert.equal(res.untrustedData, true);
  assert.ok(res.redactions > 0);
  assert.doesNotMatch(res.excerpt, /secret_0/);
  assert.ok(res.auditEventId);

  const audited = listActivity(activityStore, { sessionId: 'sess-l3', type: 'excerpt.accessed' });
  assert.equal(audited.total, 1);
  assert.equal(audited.events[0].actor, 'codex');
});

test('Phase 6: L3 redaction covers modern token formats & URL creds, and UTF-8 slicing never splits codepoints', () => {
  const sample = [
    'gh=github_pat_11ABCDEFGH0123456789_abcdef',
    'ghs=ghs_1234567890abcdefghijklmnop',
    'stripe=sk_live_1234567890abcdefghij',
    'google=AIzaSyA1234567890abcdefghijklmno',
    'tr=tr_pat_1234567890abcdefghij',
    'url=https://deploy:topsecretpass@example.com/repo.git',
  ].join('\n');
  const { text, redactions } = redactSecrets(sample);
  assert.ok(redactions >= 6);
  assert.doesNotMatch(text, /github_pat_11/);
  assert.doesNotMatch(text, /ghs_123456/);
  assert.doesNotMatch(text, /sk_live_123456/);
  assert.doesNotMatch(text, /AIzaSyA123456/);
  assert.doesNotMatch(text, /tr_pat_123456/);
  assert.doesNotMatch(text, /topsecretpass/);
  assert.match(text, /https:\/\/deploy:\[REDACTED\]@example\.com/);

  // Multibyte UTF-8 truncation (em-dash = 3 bytes, emoji = 4 bytes) must never produce U+FFFD
  const multi = 'prefix — 🚀🎉🔥 end';
  const res = retrieveSessionExcerpt({
    sessionId: 'sess-utf8',
    rawText: multi,
    maxBytes: 12,
  });
  assert.equal(res.truncated, true);
  assert.equal(res.excerpt.includes('\uFFFD'), false);
  assert.ok(Buffer.byteLength(res.excerpt, 'utf8') <= 12);
});
