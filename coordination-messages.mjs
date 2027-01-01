/** SSSS-backed Persistent Typed Cross-Harness Messaging & Delivery State Machine. */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { hostCore } from './host.mjs';
import { recordActivity } from './coordination-activity.mjs';

export const JOB_MESSAGE_TYPES = Object.freeze([
  'JOB_COMPLETED', 'JOB_FAILED', 'JOB_STALLED', 'JOB_HELD', 'JOB_NEEDS_HUMAN',
]);

export const MESSAGE_TYPES = Object.freeze([
  'FYI', 'QUESTION', 'BLOCKED', 'INTENT', 'CONFLICT',
  'HANDOFF', 'READY', 'REVIEW', 'BREAKING_CHANGE', 'RELEASED',
  ...JOB_MESSAGE_TYPES,
]);
const TYPE_SET = new Set(MESSAGE_TYPES);
const URGENCY_SET = new Set(['normal', 'high']);
const TARGET_KINDS = new Set(['session', 'repo', 'project', 'worktree', 'operator', 'job']);
const STEER_MODES = new Set(['reply', 'goal', 'interrupt']);
const STATE_ORDER = Object.freeze({ sent: 0, delivered: 1, read: 2, acknowledged: 3, resolved: 4 });
const HIGH_SIGNAL_TYPES = new Set([
  'CONFLICT', 'BLOCKED', 'BREAKING_CHANGE', 'HANDOFF',
  'JOB_COMPLETED', 'JOB_FAILED', 'JOB_STALLED', 'JOB_HELD', 'JOB_NEEDS_HUMAN',
]);

export const MAX_SUBJECT_CHARS = 160;
export const MAX_BODY_BYTES = 4096;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RETAINED_HISTORICAL = 500;

export const initialMessagesState = () => ({ schemaVersion: 1, messages: {} });

export function isMessageExpired(msg, now = Date.now()) {
  if (!msg?.expiresAt) return false;
  const exp = Date.parse(msg.expiresAt);
  return Number.isFinite(exp) && exp <= now;
}

export function pruneMessagesState(state, nowMs = Date.now()) {
  if (!state?.messages || typeof state.messages !== 'object') return 0;
  const historical = [];
  let removed = 0;
  for (const [id, msg] of Object.entries(state.messages)) {
    const inactive = msg.state === 'resolved' || isMessageExpired(msg, nowMs);
    if (!inactive) continue;
    const lastHist = msg.stateHistory?.[msg.stateHistory.length - 1]?.at;
    const refMs = Date.parse(lastHist || msg.expiresAt || msg.createdAt);
    if (!Number.isFinite(refMs) || nowMs - refMs > RETENTION_MS) {
      delete state.messages[id];
      removed++;
    } else {
      historical.push({ id, refMs });
    }
  }
  if (historical.length > MAX_RETAINED_HISTORICAL) {
    historical.sort((a, b) => a.refMs - b.refMs);
    for (const item of historical.slice(0, historical.length - MAX_RETAINED_HISTORICAL)) {
      delete state.messages[item.id];
      removed++;
    }
  }
  return removed;
}

function mutateMessages(store, mutate, nowMs = Date.now()) {
  for (;;) {
    const raw = store.read(initialMessagesState());
    const state = raw && typeof raw === 'object' && raw.schemaVersion === 1 && raw.messages && typeof raw.messages === 'object'
      ? { schemaVersion: 1, messages: { ...raw.messages } }
      : initialMessagesState();
    const result = mutate(state);
    pruneMessagesState(state, nowMs);
    try {
      store.write(state);
      return result;
    } catch (error) {
      if (!String(error?.message ?? '').includes('Plugin state version conflict')) throw error;
    }
  }
}

export function sendMessage(store, input = {}, { now = Date.now } = {}) {
  const type = String(input.type ?? 'FYI').trim().toUpperCase();
  if (!TYPE_SET.has(type)) {
    throw new Error(`Invalid message type ${JSON.stringify(type)}; expected one of ${MESSAGE_TYPES.join(', ')}.`);
  }
  const urgency = String(input.urgency ?? (HIGH_SIGNAL_TYPES.has(type) ? 'high' : 'normal')).trim().toLowerCase();
  if (!URGENCY_SET.has(urgency)) {
    throw new Error(`Invalid urgency ${JSON.stringify(urgency)}; expected normal or high.`);
  }
  const toKind = String(input.to?.kind ?? '').trim().toLowerCase();
  const toTarget = String(input.to?.target ?? '').trim();
  if (!TARGET_KINDS.has(toKind) || (toKind !== 'operator' && !toTarget)) {
    throw new Error('Message requires a valid target (--to-session, --to-repo, --to-project, --to-worktree, --to-job, or --to-operator).');
  }
  const subject = String(input.subject ?? '').trim();
  if (!subject) throw new Error('Message requires --subject.');
  if (subject.length > MAX_SUBJECT_CHARS) {
    throw new Error(`Message subject exceeds ${MAX_SUBJECT_CHARS} characters.`);
  }
  const body = String(input.body ?? '').trim();
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
    throw new Error(`Message body exceeds ${MAX_BODY_BYTES} bytes; link a file or git handoff bundle instead.`);
  }

  const nowMs = typeof now === 'function' ? now() : now;
  const iso = new Date(nowMs).toISOString();
  const messageId = String(input.messageId ?? '').trim() || randomUUID();
  const threadId = String(input.threadId ?? '').trim() || messageId;
  const actor = String(input.from?.actor ?? input.from?.harness ?? 'agent').trim();

  const record = {
    schemaVersion: 1,
    messageId,
    threadId,
    type,
    urgency,
    from: {
      sessionId: input.from?.sessionId ? String(input.from.sessionId).trim() : null,
      harness: input.from?.harness ? String(input.from.harness).trim().toLowerCase() : null,
      node: input.from?.node ? String(input.from.node).trim() : null,
      actor,
    },
    to: {
      kind: toKind,
      target: toKind === 'operator' ? (toTarget || 'operator') : toTarget,
    },
    repositoryId: input.repositoryId ? String(input.repositoryId).trim().toLowerCase() : null,
    repoName: input.repoName ? String(input.repoName).trim() : null,
    checkoutPath: input.checkoutPath ? path.resolve(String(input.checkoutPath).trim()) : null,
    projectName: input.projectName ? String(input.projectName).trim() : null,
    subject,
    body,
    refs: input.refs && typeof input.refs === 'object' ? { ...input.refs } : {},
    state: 'sent',
    stateHistory: [{ state: 'sent', at: iso, actor }],
    createdAt: iso,
    expiresAt: input.expiresAt ?? null,
    untrustedData: true,
  };

  mutateMessages(store, state => {
    state.messages[messageId] = record;
  }, nowMs);

  const escalationSuggested = toKind === 'operator' || (urgency === 'high' && (type === 'BLOCKED' || type === 'CONFLICT'));
  return { ok: true, message: record, escalationSuggested };
}

function transitionMessage(store, messageId, targetState, { actor = 'agent', note = null, now = Date.now } = {}) {
  const id = String(messageId ?? '').trim();
  if (!id) throw new Error(`msg ${targetState} requires --id <messageId>.`);
  const targetRank = STATE_ORDER[targetState];
  if (targetRank === undefined) throw new Error(`Invalid target state ${targetState}.`);
  const nowMs = typeof now === 'function' ? now() : now;
  const iso = new Date(nowMs).toISOString();

  const updated = mutateMessages(store, state => {
    const existing = state.messages[id];
    if (!existing) throw new Error(`Message ${id} not found.`);
    const currentRank = STATE_ORDER[existing.state] ?? 0;
    if (targetRank < currentRank) {
      throw new Error(`Invalid state transition for message ${id}: cannot move backwards from ${existing.state} to ${targetState}.`);
    }
    if (targetRank === currentRank) return existing;
    const history = [...(existing.stateHistory ?? [])];
    if (currentRank < STATE_ORDER.delivered && targetRank >= STATE_ORDER.read) {
      history.push({ state: 'delivered', at: iso, actor: String(actor).trim() || 'agent' });
    }
    history.push({
      state: targetState,
      at: iso,
      actor: String(actor).trim() || 'agent',
      ...(note ? { note: String(note).trim().slice(0, 240) } : {}),
    });
    const next = { ...existing, state: targetState, stateHistory: history };
    state.messages[id] = next;
    return next;
  }, nowMs);
  return { ok: true, message: updated };
}

export const deliverMessage = (store, id, opts) => transitionMessage(store, id, 'delivered', opts);
export const readMessage = (store, id, opts) => transitionMessage(store, id, 'read', opts);
export const ackMessage = (store, id, opts) => transitionMessage(store, id, 'acknowledged', opts);
export const resolveMessage = (store, id, opts) => transitionMessage(store, id, 'resolved', opts);

function matchesRepoTarget(msg, { checkoutPath, repositoryId, repoName }) {
  if (repositoryId && msg.repositoryId && msg.repositoryId.toLowerCase() === repositoryId.toLowerCase()) return true;
  if (checkoutPath && msg.checkoutPath && path.resolve(msg.checkoutPath) === path.resolve(checkoutPath)) return true;
  if (repoName && msg.repoName && msg.repoName.toLowerCase() === repoName.toLowerCase()) return true;
  if (msg.to?.kind === 'worktree' && checkoutPath && msg.to.target) {
    try {
      if (path.resolve(msg.to.target) === path.resolve(checkoutPath)) return true;
    } catch { /* ignore invalid target */ }
  }
  if (msg.to?.kind === 'repo') {
    const t = msg.to.target.toLowerCase();
    if (repositoryId && t === repositoryId.toLowerCase()) return true;
    if (repoName && t === repoName.toLowerCase()) return true;
    if (checkoutPath && (t === path.resolve(checkoutPath).toLowerCase() || t === path.basename(checkoutPath).toLowerCase())) return true;
  }
  return false;
}

export function listMessages(store, filters = {}, { now = Date.now } = {}) {
  const nowMs = typeof now === 'function' ? now() : now;
  const raw = store.read(initialMessagesState());
  const all = Object.values(raw?.messages ?? {});
  const filtered = all.filter(msg => {
    if (!filters.includeExpired && isMessageExpired(msg, nowMs)) return false;
    if (filters.threadId && msg.threadId !== filters.threadId) return false;
    if (filters.type && msg.type !== String(filters.type).trim().toUpperCase()) return false;
    if (filters.urgency && msg.urgency !== String(filters.urgency).trim().toLowerCase()) return false;
    if (filters.toSession && !(msg.to?.kind === 'session' && msg.to.target === filters.toSession)) return false;
    if (filters.toJob && !(msg.to?.kind === 'job' && msg.to.target === filters.toJob)) return false;
    if (filters.toOperator && msg.to?.kind !== 'operator') return false;
    if (filters.toProject && !(msg.to?.kind === 'project' && msg.to.target === filters.toProject) && msg.projectName !== filters.toProject) return false;
    if ((filters.checkoutPath || filters.repositoryId || filters.repoName) && !matchesRepoTarget(msg, filters)) return false;
    if (filters.unread && (STATE_ORDER[msg.state] ?? 0) >= STATE_ORDER.read) return false;
    if (filters.unresolved && msg.state === 'resolved') return false;
    return true;
  });
  filtered.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const unreadCount = filtered.filter(m => (STATE_ORDER[m.state] ?? 0) < STATE_ORDER.read).length;
  const unresolvedCount = filtered.filter(m => m.state !== 'resolved').length;
  return {
    ok: true,
    generatedAt: new Date(nowMs).toISOString(),
    counts: { total: filtered.length, unread: unreadCount, unresolved: unresolvedCount },
    messages: filtered,
  };
}

// Bounded untrusted-evidence summary for attention-provider.mjs (never returns raw message bodies).
export function summarizeRepoMessages(messagesState, { checkoutPath, repositoryId = null, repoName = null, now = Date.now() } = {}) {
  const all = Object.values(messagesState?.messages ?? {});
  const matched = all.filter(msg =>
    msg.state !== 'resolved' &&
    !isMessageExpired(msg, now) &&
    (STATE_ORDER[msg.state] ?? 0) < STATE_ORDER.read &&
    matchesRepoTarget(msg, { checkoutPath, repositoryId, repoName })
  );
  const highPriority = matched
    .filter(msg => msg.urgency === 'high' || HIGH_SIGNAL_TYPES.has(msg.type))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return {
    unreadCount: matched.length,
    highPriority: highPriority.slice(0, 3).map(m => ({
      messageId: m.messageId,
      type: m.type,
      urgency: m.urgency,
      subject: m.subject,
      from: m.from?.harness ? `${m.from.harness}@${m.from.node ?? 'node'}` : (m.from?.actor ?? 'peer'),
    })),
  };
}

async function defaultAlertsRunner(args, cwd) {
  const [{ getPlugin }, { runPluginCommand }, { pluginExecutionEnabled }] = await Promise.all([
    hostCore('plugin-loader'),
    hostCore('plugin-runner'),
    hostCore('plugin-state'),
  ]);
  const plugin = getPlugin('operator-alerts', cwd);
  if (!plugin?.valid) throw new Error('Operator Alerts plugin is not installed or invalid.');
  if (!pluginExecutionEnabled(plugin, { projectRoot: cwd })) {
    throw new Error('Operator Alerts execution is disabled on this node.');
  }
  const reply = await runPluginCommand(plugin, { subcommand: 'send', args, cwd, projectRoot: cwd });
  if (!reply.ok) throw new Error(reply.stderr || reply.output || 'Operator Alerts send failed.');
  return { ok: true, output: reply.stdout ?? reply.output ?? '' };
}

export async function escalateToOperatorAlerts({
  message,
  cwd = process.cwd(),
  runner = defaultAlertsRunner,
} = {}) {
  if (!message) return { attempted: false, delivered: false, reason: 'missing-message' };
  const title = `[PM ${message.type}] ${message.subject}`.slice(0, 140);
  const details = [
    `Message: ${message.messageId}`,
    `From: ${message.from?.harness || message.from?.actor || 'agent'}@${message.from?.node || 'node'}`,
    `Target: ${message.to?.kind}:${message.to?.target}`,
    message.body ? message.body.slice(0, 500) : '',
  ].filter(Boolean).join('\n');
  try {
    const receipt = await runner(['--title', title, '--message', details], cwd);
    return { attempted: true, delivered: true, receipt };
  } catch (error) {
    return { attempted: true, delivered: false, error: String(error?.message ?? error).slice(0, 300) };
  }
}

export function classifyPresentHomeSignal(message) {
  if (!message || typeof message !== 'object') return null;
  const rawType = String(message.type || '').trim().toUpperCase();
  const toOperator = message.to?.kind === 'operator';
  const high = message.urgency === 'high';

  if (['JOB_NEEDS_HUMAN', 'JOB_FAILED', 'JOB_STALLED'].includes(rawType)) {
    return { kind: 'consult', urgency: 'critical', persistency: 'persistent' };
  }
  if (rawType === 'JOB_COMPLETED') {
    return { kind: 'milestone', urgency: 'normal', persistency: 'standard' };
  }
  if (rawType === 'BREAKING_CHANGE') {
    return { kind: 'breaking', urgency: 'high', persistency: 'sustained' };
  }
  if (rawType === 'RELEASED') {
    return { kind: 'release', urgency: high ? 'high' : 'normal', persistency: 'standard' };
  }
  if (toOperator) {
    if (['QUESTION', 'BLOCKED', 'CONFLICT'].includes(rawType)) {
      return { kind: 'consult', urgency: 'critical', persistency: 'persistent' };
    }
    if (['READY', 'HANDOFF', 'REVIEW'].includes(rawType)) {
      return { kind: 'milestone', urgency: high ? 'high' : 'normal', persistency: 'standard' };
    }
    return { kind: 'note', urgency: high ? 'normal' : 'ephemeral', persistency: 'fleeting' };
  }
  if (rawType === 'READY' && high) {
    return { kind: 'milestone', urgency: 'high', persistency: 'standard' };
  }
  // Keep routine peer-to-peer coordination chatter off Present Home's primary stage.
  return null;
}

async function defaultPresentHomeSignalRunner(args, cwd) {
  if (process.env.NODE_TEST_CONTEXT && process.env.PM_ALLOW_TEST_HOME_SIGNAL !== '1') {
    return { skipped: true, reason: 'node-test-context' };
  }
  const [{ getPlugin }, { runPluginCommand }, { pluginExecutionEnabled }] = await Promise.all([
    hostCore('plugin-loader'),
    hostCore('plugin-runner'),
    hostCore('plugin-state'),
  ]);
  const plugin = getPlugin('present-home', cwd) || getPlugin('vibebrain-remote', cwd);
  if (!plugin?.valid) return { skipped: true, reason: 'plugin-unavailable' };
  if (!pluginExecutionEnabled(plugin, { projectRoot: cwd })) {
    return { skipped: true, reason: 'plugin-disabled' };
  }
  const reply = await runPluginCommand(plugin, { subcommand: 'signal', args: [...args, '--json'], cwd, projectRoot: cwd });
  if (!reply.ok) throw new Error(reply.stderr || reply.output || 'Present Home signal dispatch failed.');
  return { ok: true, output: reply.stdout ?? reply.output ?? '' };
}

export async function forwardToPresentHomeSignal({
  message,
  cwd = process.cwd(),
  runner = defaultPresentHomeSignalRunner,
} = {}) {
  const spec = classifyPresentHomeSignal(message);
  if (!spec) return { attempted: false, delivered: false, reason: 'not-surface-eligible' };
  const signalId = `pm-${message.messageId}`;
  const args = [
    '--id', signalId,
    '--kind', spec.kind,
    '--urgency', spec.urgency,
    '--persistency', spec.persistency,
    '--title', String(message.subject || '').slice(0, 160),
    '--actor', String(message.from?.actor || message.from?.harness || 'agent').slice(0, 64),
  ];
  if (message.from?.harness) args.push('--harness', String(message.from.harness).slice(0, 40));
  if (message.body) args.push('--body', String(message.body).slice(0, 1600));
  const repo = message.repoName || (message.to?.kind === 'repo' ? message.to.target : '');
  const project = message.projectName || (message.to?.kind === 'project' ? message.to.target : '');
  if (repo) args.push('--repo', String(repo).slice(0, 80));
  if (project) args.push('--project', String(project).slice(0, 80));
  try {
    const receipt = await runner(args, cwd);
    if (receipt?.skipped) return { attempted: false, delivered: false, reason: receipt.reason || 'skipped' };
    return { attempted: true, delivered: true, signalId, kind: spec.kind, receipt };
  } catch (error) {
    return { attempted: true, delivered: false, signalId, kind: spec.kind, error: String(error?.message ?? error).slice(0, 300) };
  }
}

export async function syncPresentHomeSignalResolution({
  messageId,
  action = 'resolve',
  note = null,
  cwd = process.cwd(),
  runner = defaultPresentHomeSignalRunner,
} = {}) {
  const cleanId = String(messageId || '').trim();
  if (!cleanId) return { attempted: false, delivered: false, reason: 'missing-id' };
  const signalId = cleanId.startsWith('pm-') ? cleanId : `pm-${cleanId}`;
  const flag = action === 'ack' ? '--ack' : '--resolve';
  const args = [flag, signalId];
  if (note) args.push('--decision', String(note).trim().slice(0, 80));
  try {
    const receipt = await runner(args, cwd);
    if (receipt?.skipped) return { attempted: false, delivered: false, reason: receipt.reason || 'skipped' };
    return { attempted: true, delivered: true, signalId, receipt };
  } catch (error) {
    return { attempted: true, delivered: false, signalId, error: String(error?.message ?? error).slice(0, 300) };
  }
}

async function defaultMetaharnessRunner(subcommand, args, cwd) {
  const [{ getPlugin }, { runPluginCommand }, { pluginExecutionEnabled }] = await Promise.all([
    hostCore('plugin-loader'),
    hostCore('plugin-runner'),
    hostCore('plugin-state'),
  ]);
  const plugin = getPlugin('meta-harness', cwd);
  if (!plugin?.valid) throw new Error('Metaharness plugin is not installed or invalid.');
  if (!pluginExecutionEnabled(plugin, { projectRoot: cwd })) {
    throw new Error('Metaharness execution is disabled on this node.');
  }
  const reply = await runPluginCommand(plugin, { subcommand, args: [...args, '--json'], cwd, projectRoot: cwd });
  let parsed = null;
  for (const line of String(reply.stdout ?? reply.output ?? '').trim().split('\n').reverse()) {
    try { parsed = JSON.parse(line); break; } catch { /* skip log lines */ }
  }
  if (!reply.ok || parsed?.ok === false) {
    throw new Error(parsed?.error || reply.stderr || `Metaharness ${subcommand} failed.`);
  }
  return parsed ?? { ok: true };
}

// Persist a typed message targeting a MetaHarness job and deliver live steering (reply, goal, or interrupt).
// Never silently drops the message if MetaHarness is unavailable or delivery fails.
export async function steerMetaharnessJob({
  messagesStore,
  activityStore = null,
  jobId,
  mode = 'reply',
  subject = null,
  body = '',
  type = 'INTENT',
  urgency = 'high',
  from = {},
  localDelivery = false,
  cwd = process.cwd(),
  runner = defaultMetaharnessRunner,
  now = Date.now,
} = {}) {
  const id = String(jobId ?? '').trim();
  if (!id) throw new Error('MetaHarness job steering requires a job ID (--to-job or --id).');
  const steerMode = String(mode ?? 'reply').trim().toLowerCase();
  if (!STEER_MODES.has(steerMode)) {
    throw new Error(`Invalid steer mode ${JSON.stringify(steerMode)}; expected reply, goal, or interrupt.`);
  }
  const text = String(body || subject || '').trim();
  if (steerMode !== 'interrupt' && !text) {
    throw new Error(`MetaHarness job ${steerMode} requires message text (--body or --subject).`);
  }
  const finalSubject = String(subject || `[steer:${steerMode}] ${text || 'interrupt turn'}`).trim().slice(0, MAX_SUBJECT_CHARS);
  const sent = sendMessage(messagesStore, {
    type,
    urgency,
    from,
    to: { kind: 'job', target: id },
    subject: finalSubject,
    body: text,
    refs: { metaharnessJob: id, steerMode },
  }, { now });

  const args = steerMode === 'interrupt' ? [id] : [id, text];
  if (localDelivery) args.push('--local-delivery');

  let delivered = false;
  let deliveryError = null;
  let deliveryReceipt = null;
  try {
    deliveryReceipt = await runner(steerMode, args, cwd);
    delivered = true;
    deliverMessage(messagesStore, sent.message.messageId, { actor: 'meta-harness', now });
  } catch (error) {
    deliveryError = String(error?.message ?? error).slice(0, 300);
  }

  if (activityStore) {
    recordActivity(activityStore, {
      type: delivered ? 'job.steered' : 'job.steer-failed',
      sessionId: from.sessionId ?? null,
      actor: from.actor ?? from.harness ?? 'agent',
      summary: `${steerMode} on MetaHarness job ${id}: ${delivered ? 'delivered' : deliveryError}`,
      meta: { jobId: id, steerMode, messageId: sent.message.messageId, delivered, ...(deliveryError ? { deliveryError } : {}) },
    }, { now });
  }

  const latest = messagesStore.read(initialMessagesState()).messages?.[sent.message.messageId] ?? sent.message;
  return {
    ok: delivered,
    delivered,
    steerMode,
    jobId: id,
    message: latest,
    ...(deliveryReceipt ? { deliveryReceipt } : {}),
    ...(deliveryError ? { deliveryError } : {}),
  };
}
