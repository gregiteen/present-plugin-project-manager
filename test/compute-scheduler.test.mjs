import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acquireComputeSlot,
  computeEffectiveLimit,
  initialComputeState,
  listComputeSlots,
  releaseComputeSlot,
} from '../compute-scheduler.mjs';

function memStore() {
  let data = initialComputeState();
  return {
    read: () => structuredClone(data),
    write: next => { data = structuredClone(next); },
  };
}

test('PM compute scheduler admits concurrent unrelated repos when host has headroom (no global 1-at-a-time lock)', () => {
  const store = memStore();
  const healthyHost = () => ({ node: 'macmini', cpus: 10, load1m: 2.0, loadPerCore: 0.2, memFreePct: 52 });

  const first = acquireComputeSlot(store, {
    kind: 'gate', repo: 'total-recall', pid: 1001, sampleHost: healthyHost, isPidAlive: () => true,
  });
  const second = acquireComputeSlot(store, {
    kind: 'gate', repo: 'tr-plugin-vibebrain-remote', pid: 1002, sampleHost: healthyHost, isPidAlive: () => true,
  });

  assert.equal(first.admitted, true);
  assert.equal(second.admitted, true);
  assert.equal(second.nodeActiveCount, 2);
  assert.equal(second.effectiveLimit, 5);
  assert.equal(second.pressure, 'normal');

  const released = releaseComputeSlot(store, { id: first.slot.id, isPidAlive: () => true });
  assert.equal(released.released, 1);
  const listed = listComputeSlots(store, { sampleHost: healthyHost, isPidAlive: () => true });
  assert.equal(listed.nodeActiveCount, 1);
});

test('PM compute scheduler throttles under real CPU/RAM pressure and prunes dead PIDs automatically', () => {
  const store = memStore();
  const saturatedHost = () => ({ node: 'macmini', cpus: 10, load1m: 28.0, loadPerCore: 2.8, memFreePct: 8.5 });
  const lim = computeEffectiveLimit(saturatedHost());
  assert.equal(lim.pressure, 'high');
  assert.equal(lim.effectiveLimit, 1);

  let alive = new Set([2001, 2002]);
  const a = acquireComputeSlot(store, {
    kind: 'test', repo: 'repo-a', pid: 2001, sampleHost: saturatedHost, isPidAlive: p => alive.has(p),
  });
  assert.equal(a.admitted, true);

  const b = acquireComputeSlot(store, {
    kind: 'test', repo: 'repo-b', pid: 2002, sampleHost: saturatedHost, isPidAlive: p => alive.has(p),
  });
  assert.equal(b.admitted, false);
  assert.ok(b.waitMs > 0);
  assert.match(b.reason, /pressure=high/);

  // Once PID 2001 exits, pruning automatically frees the slot
  alive.delete(2001);
  const bRetry = acquireComputeSlot(store, {
    kind: 'test', repo: 'repo-b', pid: 2002, sampleHost: saturatedHost, isPidAlive: p => alive.has(p),
  });
  assert.equal(bRetry.admitted, true);
});
