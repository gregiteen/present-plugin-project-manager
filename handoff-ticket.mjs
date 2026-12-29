import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

export const PM_HANDOFF_FLAG = '--pm-handoff';
export const PM_HANDOFF_TTL_MS = 120_000;

export function sha256Hex(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

export function resolveHandoffDir({ handoffDir = null, globalBrainDir = null } = {}) {
  if (handoffDir) return path.resolve(handoffDir);
  if (globalBrainDir) return path.join(path.resolve(globalBrainDir), 'config', 'meta-harness', 'pm-handoffs');
  throw new Error('handoffDir or globalBrainDir is required to mint or verify a Project Manager handoff ticket.');
}

/**
 * Mints a single-use, 120s-TTL Project Manager handoff ticket (`REQ-PM-MH-01`)
 * compatible with both Project Manager and Metaharness `submission-guard.mjs`.
 */
export function mintHandoffTicket({
  pmRunId,
  repoRoot,
  title = null,
  objective = '',
  priority = 'mission',
  callerSession = null,
  handoffDir = null,
  globalBrainDir = null,
  now = Date.now(),
} = {}) {
  if (!pmRunId || typeof pmRunId !== 'string') throw new Error('mintHandoffTicket requires pmRunId.');
  if (!repoRoot || typeof repoRoot !== 'string') throw new Error('mintHandoffTicket requires repoRoot.');
  const dir = resolveHandoffDir({ handoffDir, globalBrainDir });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ticketId = randomBytes(24).toString('hex');
  const issuedAt = typeof now === 'number' ? now : Date.parse(now);
  const expiresAt = issuedAt + PM_HANDOFF_TTL_MS;
  const resolvedCwd = path.resolve(repoRoot);
  const objectiveSha256 = sha256Hex(String(objective || '').trim());

  const record = {
    schemaVersion: 1,
    ticketId,
    issuer: 'project-manager',
    pmRunId: pmRunId.trim(),
    title: typeof title === 'string' && title.trim() ? title.trim() : null,
    cwd: resolvedCwd,
    repoRoot: resolvedCwd,
    objectiveSha256,
    priority: String(priority || 'mission').trim().toLowerCase(),
    callerSession: callerSession && typeof callerSession === 'object' ? { ...callerSession } : null,
    issuedAt,
    expiresAt,
  };
  const file = path.join(dir, `${ticketId}.json`);
  fs.writeFileSync(file, JSON.stringify(record) + '\n', { mode: 0o600, flag: 'wx' });
  return { ticketId, file, record, expiresAt };
}

/**
 * Atomically verifies (and optionally consumes) a single-use PM handoff ticket.
 */
export function verifyHandoffTicket(ticketId, {
  consume = false,
  pmRunId = null,
  title = null,
  cwd = null,
  objective = null,
  handoffDir = null,
  globalBrainDir = null,
  now = Date.now(),
} = {}) {
  if (typeof ticketId !== 'string' || !/^[0-9a-f]{32,64}$/i.test(ticketId)) {
    return { ok: false, reason: 'invalid-ticket-format', record: null };
  }
  const dir = resolveHandoffDir({ handoffDir, globalBrainDir });
  const file = path.join(dir, `${ticketId}.json`);
  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { ok: false, reason: 'ticket-not-found', record: null };
  }
  const nowMs = typeof now === 'number' ? now : Date.parse(now);
  const expired = !Number.isFinite(record?.expiresAt) || nowMs > record.expiresAt;
  if (consume || expired) {
    try { fs.unlinkSync(file); } catch { /* already consumed */ }
  }
  if (expired) return { ok: false, reason: 'ticket-expired', record };
  if (record?.issuer !== 'project-manager' || record?.ticketId !== ticketId) {
    return { ok: false, reason: 'invalid-issuer', record };
  }
  if (pmRunId && record.pmRunId && record.pmRunId !== pmRunId) {
    return { ok: false, reason: 'pm-run-mismatch', record };
  }
  if (title && record.title && record.title !== title) {
    return { ok: false, reason: 'title-mismatch', record };
  }
  if (cwd && record.cwd && path.resolve(cwd) !== path.resolve(record.cwd)) {
    return { ok: false, reason: 'cwd-mismatch', record };
  }
  if (objective !== null && objective !== undefined && record.objectiveSha256) {
    const expected = sha256Hex(String(objective).trim());
    if (expected !== record.objectiveSha256) {
      return { ok: false, reason: 'objective-mismatch', record };
    }
  }
  return { ok: true, reason: null, record };
}
