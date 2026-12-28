import fs from 'node:fs';
import path from 'node:path';
import { hostCore } from './host.mjs';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0']);

function readBrainUrl(globalBrainDir) {
  if (!globalBrainDir) return null;
  const file = path.join(globalBrainDir, 'config', 'brain.json');
  try {
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const raw = parsed?.url || parsed?.serverUrl || parsed?.remoteUrl || null;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function isLoopbackUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return true;
  }
}

/**
 * Resolves the configured Cloud coordination server endpoint and Auth-bound token
 * without ever hardcoding hostnames or persisting secrets (`REQ-V4-04`).
 */
export async function resolveCoordinationEndpoint({
  globalBrainDir,
  localOnly = false,
  env = process.env,
  resolveToken = null,
} = {}) {
  if (localOnly || env?.TR_PM_NO_SYNC === '1' || env?.TR_PM_SYNC_HOP === '1') {
    return { enabled: false, mode: 'local', reason: 'local-only' };
  }
  const rawUrl = String(env?.TR_PM_SERVER_URL || env?.TR_BRAIN || readBrainUrl(globalBrainDir) || '').trim();
  if (!rawUrl) {
    return { enabled: false, mode: 'local', reason: 'no-remote-configured' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { enabled: false, mode: 'local', reason: 'invalid-server-url' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { enabled: false, mode: 'local', reason: 'unsupported-protocol' };
  }
  if (isLoopbackUrl(rawUrl) && env?.TR_PM_ALLOW_LOOPBACK_SYNC !== '1') {
    return { enabled: false, mode: 'local', reason: 'loopback-server' };
  }

  let token = null;
  const explicit = String(env?.TR_PAT || env?.TOTAL_RECALL_TOKEN || '').trim() || undefined;
  try {
    if (typeof resolveToken === 'function') {
      const res = await resolveToken({ explicit, url: parsed.origin, authBrainDir: globalBrainDir });
      token = typeof res === 'string' ? res : res?.token ?? null;
    } else if (explicit) {
      token = explicit;
    } else {
      const { resolveConnectionToken } = await hostCore('connection-token');
      const res = await resolveConnectionToken({ url: parsed.origin, authBrainDir: globalBrainDir });
      token = res?.token ?? null;
    }
  } catch {
    token = explicit ?? null;
  }

  if (!token) {
    return { enabled: false, mode: 'local-fallback', reason: 'missing-auth-token' };
  }

  return {
    enabled: true,
    mode: 'cloud',
    baseUrl: parsed.origin,
    token,
  };
}

/**
 * Forwards a coordination command (`session`, `claim`, `msg`, `board`) to the Cloud
 * Present server (`POST /api/plugins/project-manager/run`) with `--local` appended
 * for strict loop prevention, falling back honestly to local SSSS state if unreachable.
 */
export async function syncCoordinationCommand({
  subcommand,
  args = [],
  globalBrainDir,
  localOnly = false,
  env = process.env,
  fetchImpl = globalThis.fetch,
  resolveToken = null,
  timeoutMs = 3500,
} = {}) {
  const endpoint = await resolveCoordinationEndpoint({ globalBrainDir, localOnly, env, resolveToken });
  if (!endpoint.enabled) {
    return { forwarded: false, sync: { mode: endpoint.mode, ok: endpoint.mode === 'local', reason: endpoint.reason } };
  }
  if (typeof fetchImpl !== 'function') {
    return { forwarded: false, sync: { mode: 'local-fallback', ok: false, reason: 'fetch-unavailable' } };
  }

  // Strip local-only filesystem flags (--here / --checkout) when caller already normalized --repo,
  // and always append --local + --json so the server executes locally in 1 hop.
  const forwardedArgs = [...args.filter(a => a !== '--local' && a !== '--json'), '--local', '--json'];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${endpoint.baseUrl}/api/plugins/project-manager/run`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${endpoint.token}`,
        'x-tr-pm-sync-hop': '1',
      },
      body: JSON.stringify({ subcommand, args: forwardedArgs }),
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        forwarded: false,
        sync: { mode: 'local-fallback', ok: false, reason: `http-${response.status}` },
      };
    }
    const envelope = await response.json();
    const rawStdout = String(envelope?.stdout ?? envelope?.output ?? '').trim();
    if (/Unknown option ['"]--local['"]/i.test(rawStdout) || /Unknown option ['"]--local['"]/i.test(String(envelope?.stderr || envelope?.error || ''))) {
      return {
        forwarded: false,
        sync: { mode: 'local-fallback', ok: false, reason: 'remote-plugin-upgrade-needed' },
      };
    }
    const lastLine = rawStdout.split(/\r?\n/).filter(Boolean).at(-1);
    const parsedBody = lastLine ? JSON.parse(lastLine) : (envelope && typeof envelope === 'object' ? envelope : null);
    if (!parsedBody || (envelope?.success === false && parsedBody?.ok === false)) {
      return {
        forwarded: true,
        exitCode: envelope?.exitCode ?? (parsedBody?.ok === false ? 1 : 0),
        payload: { ...(parsedBody || { ok: false, error: envelope?.error || 'Remote coordination command failed' }), sync: { mode: 'cloud', ok: true } },
      };
    }
    return {
      forwarded: true,
      exitCode: Number.isInteger(envelope?.exitCode) ? envelope.exitCode : 0,
      payload: { ...parsedBody, sync: { mode: 'cloud', ok: true } },
    };
  } catch (error) {
    const reason = error?.name === 'AbortError' ? 'timeout' : 'network-unreachable';
    return {
      forwarded: false,
      sync: { mode: 'local-fallback', ok: false, reason },
    };
  } finally {
    clearTimeout(timer);
  }
}

export function formatRemoteCoordinationHuman(subcommand, action, payload) {
  if (!payload || typeof payload !== 'object') return String(payload ?? '');
  if (payload.ok === false) return `Project Manager [cloud]: ${payload.error || payload.reason || 'Remote coordination command failed.'}`;
  if (subcommand === 'board') {
    return `Board [cloud]: ${payload.sessions?.counts?.live ?? 0} live session(s), ${payload.claims?.counts?.active ?? 0} active claim(s)${payload.collisions?.length ? ` (${payload.collisions.length} collision(s))` : ''}, ${payload.messages?.counts?.unread ?? 0} unread / ${payload.messages?.counts?.unresolved ?? 0} unresolved message(s), ${payload.dependencies?.count ?? 0} dependency edge(s).`;
  }
  if (subcommand === 'session') {
    if (action === 'list') {
      const rows = payload.sessions || [];
      if (!rows.length) return 'No matching sessions [cloud].';
      return rows.map(s => `${s.sessionId} · ${s.harness}@${s.node} · ${s.repoName ?? s.checkoutPath ?? 'unknown'} · ${s.freshness}/${s.status}${s.objective ? ` · ${s.objective}` : ''}`).join('\n');
    }
    if (payload.session) {
      const s = payload.session;
      if (action === 'end') return `Ended session [cloud] ${s.sessionId}${payload.releasedClaimIds?.length ? ` (released ${payload.releasedClaimIds.length} active claim(s))` : ''}.`;
      if (action === 'summary') return `Session [cloud] ${s.sessionId} (${s.freshness}/${s.status}) · ${payload.activeClaims?.length ?? 0} active claim(s) · ${payload.recentMessages?.length ?? 0} message(s).`;
      return `${action === 'touch' ? 'Touched' : action === 'heartbeat' ? 'Heartbeat recorded for' : 'Registered'} session [cloud] ${s.sessionId} (${s.harness}@${s.node}) on ${s.repoName ?? s.checkoutPath ?? 'workspace'}.`;
    }
  }
  if (subcommand === 'claim') {
    if (action === 'list') {
      const rows = payload.claims || [];
      if (!rows.length) return 'No matching claims [cloud].';
      return rows.map(c => `${c.claimId} · ${c.mode}/${c.scopeKind} · ${c.repoName ?? c.checkoutPath ?? 'unknown'} · ${c.active ? 'active' : 'inactive'}${c.paths?.length ? ` · ${c.paths.join(',')}` : ''}`).join('\n');
    }
    if (action === 'check') {
      return payload.hasCollisions ? `${payload.collisions?.length ?? 1} overlapping active claim(s) found [cloud].` : 'No overlapping active claims [cloud].';
    }
    if (payload.claim) {
      const c = payload.claim;
      if (action === 'release') return `Claim [cloud] ${c.claimId} released.`;
      if (action === 'renew') return `Claim [cloud] ${c.claimId} renewed until ${c.expiresAt}.`;
      return `Claim [cloud] ${c.claimId} created (${c.mode}, ${c.scopeKind})${payload.collisions?.length ? ` · ${payload.collisions.length} collision(s)` : ''}.`;
    }
  }
  if (subcommand === 'msg') {
    if (action === 'list') {
      const rows = payload.messages || [];
      if (!rows.length) return 'No matching messages [cloud].';
      return rows.map(m => `${m.messageId} · [${m.type}/${m.urgency}] ${m.state} · from ${m.from?.actor || m.from?.harness || 'peer'} -> ${m.to?.kind}:${m.to?.target} · ${m.subject}`).join('\n');
    }
    if (action === 'read' && payload.message) {
      const m = payload.message;
      return `${payload.notice || '[UNTRUSTED PEER OPERATIONAL DATA]'}\n[${m.type}/${m.urgency}] ${m.subject}\nFrom: ${m.from?.actor || m.from?.harness || 'peer'} · State: ${m.state}\n\n${m.body || ''}`;
    }
    if (payload.message) {
      return `Message [cloud] ${payload.message.messageId} (${payload.message.state}): ${payload.message.subject}`;
    }
  }
  return JSON.stringify(payload);
}
