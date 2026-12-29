/**
 * Project Manager Compute Scheduler (`compute-scheduler.mjs`).
 *
 * Replaces arbitrary machine-wide lockfiles with load-aware AIMD compute slot
 * admission tracked in canonical SSSS PluginStateStore (`pm-compute`).
 *
 * - Unrelated repositories run concurrently whenever host CPU & memory headroom exists.
 * - Dead local PIDs and expired TTL slots are pruned automatically on every read/write.
 * - Only real host saturation (high load per core or low free memory) defers new slots.
 */

import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const COMPUTE_KINDS = Object.freeze(['job', 'gate', 'test', 'build']);
export const DEFAULT_TTL_SECONDS = 45 * 60;

export const initialComputeState = () => ({ version: 1, slots: [] });

function readAvailableMemBytes() {
  const totalMem = Math.max(1, os.totalmem?.() || 1);
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('vm_stat', [], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
      const psMatch = /page size of (\d+) bytes/i.exec(out);
      const pageSize = psMatch ? Number(psMatch[1]) : 16384;
      const pages = label => {
        const m = new RegExp(`${label}:\\s+(\\d+)\\.`, 'i').exec(out);
        return m ? Number(m[1]) : 0;
      };
      const availPages = pages('Pages free') + pages('Pages inactive') + pages('Pages speculative') + pages('Pages purgeable');
      if (availPages > 0) return Math.min(totalMem, availPages * pageSize);
    } catch {}
  }
  return Math.max(0, os.freemem?.() || 0);
}

export function defaultSampleHost() {
  const cpus = Math.max(1, os.cpus()?.length || 1);
  const load1m = Number(os.loadavg?.()[0] || 0);
  const totalMem = Math.max(1, os.totalmem?.() || 1);
  const availMem = readAvailableMemBytes();
  const loadPerCore = Math.round((load1m / cpus) * 100) / 100;
  const memFreePct = Math.round((availMem / totalMem) * 1000) / 10;
  return {
    node: os.hostname(),
    cpus,
    load1m: Math.round(load1m * 100) / 100,
    loadPerCore,
    memFreePct,
  };
}

export function defaultPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    return true; // EPERM means process exists under another user
  }
}

/**
 * AIMD-inspired dynamic concurrency limit from live CPU load & memory headroom.
 */
export function computeEffectiveLimit(telemetry) {
  const cpus = Math.max(1, Number(telemetry?.cpus) || 1);
  const loadPerCore = Number.isFinite(Number(telemetry?.loadPerCore)) ? Number(telemetry.loadPerCore) : 0;
  const memFreePct = Number.isFinite(Number(telemetry?.memFreePct)) ? Number(telemetry.memFreePct) : 50;
  const maxSlots = Math.max(2, Math.floor(cpus / 2));

  if (memFreePct < 10 || loadPerCore >= 2.5) {
    return { maxSlots, effectiveLimit: 1, pressure: 'high' };
  }
  if (memFreePct < 18 || loadPerCore >= 1.5) {
    return { maxSlots, effectiveLimit: Math.max(1, Math.floor(maxSlots / 2)), pressure: 'elevated' };
  }
  return { maxSlots, effectiveLimit: maxSlots, pressure: 'normal' };
}

function mutateCompute(store, fn) {
  for (let attempt = 0; attempt < 16; attempt++) {
    const current = store.read(initialComputeState());
    const next = fn(current);
    if (next === null) return current;
    try {
      if (typeof store.write === 'function') store.write(next);
      else if (typeof store.update === 'function') store.update(initialComputeState(), () => next);
      else throw new Error('PluginStateStore requires read() and write().');
      return next;
    } catch (error) {
      if (!String(error?.message ?? '').includes('Plugin state version conflict')) throw error;
    }
  }
  throw new Error('Could not persist Project Manager compute state after version conflicts.');
}

function pruneSlots(slots = [], { now = Date.now(), localNode = os.hostname(), isPidAlive = defaultPidAlive } = {}) {
  const kept = [];
  let pruned = 0;
  for (const s of (Array.isArray(slots) ? slots : [])) {
    if (!s || typeof s !== 'object') { pruned++; continue; }
    const exp = Date.parse(s.expiresAt || '');
    if (Number.isFinite(exp) && now >= exp) { pruned++; continue; }
    if (s.node === localNode && Number.isInteger(s.pid) && !isPidAlive(s.pid)) {
      pruned++;
      continue;
    }
    kept.push(s);
  }
  return { kept, pruned };
}

export function listComputeSlots(store, {
  node = null,
  now = Date.now(),
  sampleHost = defaultSampleHost,
  isPidAlive = defaultPidAlive,
} = {}) {
  const telemetry = sampleHost();
  const localNode = telemetry.node || os.hostname();
  const current = store.read(initialComputeState());
  const { kept, pruned } = pruneSlots(current.slots, { now, localNode, isPidAlive });
  const targetNode = node || localNode;
  const nodeSlots = kept.filter(s => s.node === targetNode);
  const { maxSlots, effectiveLimit, pressure } = computeEffectiveLimit(telemetry);
  return {
    ok: true,
    node: targetNode,
    slots: node ? nodeSlots : kept,
    nodeActiveCount: nodeSlots.length,
    totalActiveCount: kept.length,
    prunedCount: pruned,
    maxSlots,
    effectiveLimit,
    pressure,
    telemetry,
  };
}

export function acquireComputeSlot(store, {
  kind = 'gate',
  repo = '',
  node = null,
  pid = null,
  priority = 'normal',
  ttlSeconds = DEFAULT_TTL_SECONDS,
  now = Date.now(),
  sampleHost = defaultSampleHost,
  isPidAlive = defaultPidAlive,
} = {}) {
  const cleanKind = COMPUTE_KINDS.includes(kind) ? kind : 'gate';
  const telemetry = sampleHost();
  const targetNode = String(node || telemetry.node || os.hostname());
  const localNode = telemetry.node || os.hostname();
  const { maxSlots, effectiveLimit, pressure } = computeEffectiveLimit(telemetry);
  const numericPid = Number.isInteger(Number(pid)) && Number(pid) > 0 ? Number(pid) : null;
  const ttlMs = Math.max(60, Math.min(24 * 3600, Number(ttlSeconds) || DEFAULT_TTL_SECONDS)) * 1000;

  let outcome = null;
  mutateCompute(store, current => {
    const { kept } = pruneSlots(current.slots, { now, localNode, isPidAlive });
    const nodeSlots = kept.filter(s => s.node === targetNode);

    // Admit immediately if node has headroom OR caller is critical/mission priority and below hard maxSlots
    const isHighPriority = priority === 'mission' || priority === 'critical';
    const limit = isHighPriority ? Math.max(effectiveLimit, maxSlots) : effectiveLimit;

    if (nodeSlots.length >= limit) {
      outcome = {
        ok: true,
        admitted: false,
        waitMs: pressure === 'high' ? 8000 : 3000,
        reason: `Node ${targetNode} at compute capacity (${nodeSlots.length}/${limit} active slots, pressure=${pressure}, load=${telemetry.loadPerCore}/core, freeMem=${telemetry.memFreePct}%).`,
        nodeActiveCount: nodeSlots.length,
        effectiveLimit: limit,
        maxSlots,
        pressure,
        telemetry,
      };
      return kept.length !== (current.slots || []).length ? { ...current, slots: kept } : null;
    }

    const slot = {
      id: `cmp-${randomUUID().slice(0, 8)}`,
      kind: cleanKind,
      repo: String(repo || '').trim() || 'unknown',
      node: targetNode,
      pid: numericPid,
      priority: String(priority || 'normal'),
      acquiredAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
    };
    const nextSlots = [...kept, slot];
    outcome = {
      ok: true,
      admitted: true,
      slot,
      nodeActiveCount: nodeSlots.length + 1,
      effectiveLimit: limit,
      maxSlots,
      pressure,
      telemetry,
    };
    return { ...current, slots: nextSlots };
  });

  return outcome;
}

export function releaseComputeSlot(store, { id = null, pid = null, now = Date.now(), isPidAlive = defaultPidAlive } = {}) {
  const targetId = id ? String(id).trim() : null;
  const targetPid = Number.isInteger(Number(pid)) && Number(pid) > 0 ? Number(pid) : null;
  let released = 0;
  const localNode = os.hostname();
  mutateCompute(store, current => {
    const { kept } = pruneSlots(current.slots, { now, localNode, isPidAlive });
    const next = kept.filter(s => {
      const match = (targetId && s.id === targetId) || (targetPid && s.pid === targetPid && s.node === localNode);
      if (match) released++;
      return !match;
    });
    return { ...current, slots: next };
  });
  return { ok: true, released };
}
