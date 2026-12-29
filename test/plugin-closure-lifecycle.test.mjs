import test from 'node:test';
import assert from 'node:assert/strict';
import { closureChecklist, closureStates, compactEvidence, deployCheck, isPresentPluginRepo } from '../closure.mjs';

const readyDocsProject = {
  name: 'EXAMPLE_PLUGIN',
  revision: 'rev-after',
  deployment: { decision: 'required' },
  tasks: { done: 4, total: 4, pending: 0 },
  verificationGaps: [],
  evidence: true,
};

test('isPresentPluginRepo detects tr-plugin-* and present-plugin-* repositories', () => {
  assert.equal(isPresentPluginRepo({ name: 'tr-plugin-wifi', path: '/nonexistent/tr-plugin-wifi' }), true);
  assert.equal(isPresentPluginRepo({ name: 'present-plugin-wifi', path: '/nonexistent/present-plugin-wifi' }), true);
  assert.equal(isPresentPluginRepo({ name: 'portfolio-site', path: '/nonexistent/portfolio-site' }), false);
});

test('deployCheck and closureChecklist enforce full 5-step Present Plugin Store lifecycle and Mesh parity for plugins', () => {
  const missingStore = deployCheck(readyDocsProject, [{ ok: true }], { isPluginRepo: true });
  assert.equal(missingStore.status, 'pending');
  assert.match(missingStore.detail, /Plugin Store publish, share, audit-visibility, audit-lifecycle, and 3-node Mesh digest parity/);

  const partialStore = deployCheck(readyDocsProject, [{
    pluginStore: { auditVisibility: true, auditLifecycle: true, published: true, shared: false, meshParity: false },
  }], { isPluginRepo: true });
  assert.equal(partialStore.status, 'pending');
  assert.match(partialStore.detail, /missing: share, mesh-parity/);

  const completeEvidence = compactEvidence({
    ok: true,
    executed: true,
    gate: { passed: true, tier: 'full', summary: '3/3 passed' },
    cloudroom: { passed: true, sessionId: 'cr-123', summary: 'Cloudroom verified' },
    landing: { verified: true, commit: 'abcdef1234567890abcdef1234567890abcdef12', remote: 'origin', branch: 'main' },
    pluginStore: {
      auditVisibility: true,
      auditLifecycle: true,
      published: true,
      shared: true,
      meshParity: true,
      version: '0.5.0',
      sha256: 'e29cc4e1a9649edb9cdce1d08e9877c8a75b443df0d05a89e51358064fc4c24a',
    },
  });

  const closed = closureChecklist({
    project: readyDocsProject,
    repository: { name: 'present-plugin-project-manager', path: '/tmp/present-plugin-project-manager' },
    attempt: { documentRevision: 'rev-before', startedAt: '2026-12-29T00:00:00.000Z' },
    observed: { state: 'finished', evidence: completeEvidence },
    requireCloudroom: true,
  });
  assert.equal(closed.state, closureStates.complete);
  assert.equal(closed.terminal, true);
  assert.ok(closed.checks.every(c => c.ok));
});

test('closureChecklist enforces Cloudroom and healthVerified app deployment receipts when required', () => {
  const appProject = {
    ...readyDocsProject,
    name: 'GRO_LAUNCH',
  };
  const noCloudroom = closureChecklist({
    project: appProject,
    repository: { name: 'gro-crm', path: '/tmp/gro-crm' },
    attempt: { documentRevision: 'rev-before' },
    observed: {
      state: 'finished',
      evidence: {
        ok: true,
        executed: true,
        gate: { passed: true, tier: 'full' },
        landing: { verified: true, commit: '1234567890abcdef1234567890abcdef12345678' },
        deployment: { ok: true, url: 'https://gro.gregiteen.xyz', healthVerified: true },
      },
    },
    requireCloudroom: true,
  });
  assert.equal(noCloudroom.state, closureStates.gatePending);

  const unhealthyDeploy = closureChecklist({
    project: appProject,
    repository: { name: 'gro-crm', path: '/tmp/gro-crm' },
    attempt: { documentRevision: 'rev-before' },
    observed: {
      state: 'finished',
      evidence: {
        ok: true,
        executed: true,
        gate: { passed: true, tier: 'full' },
        cloudroom: { passed: true, sessionId: 'cr-999' },
        landing: { verified: true, commit: '1234567890abcdef1234567890abcdef12345678' },
        deployment: { ok: true, url: 'https://gro.gregiteen.xyz', healthVerified: false, error: 'HTTP 502 on /health' },
      },
    },
    requireCloudroom: true,
  });
  assert.equal(unhealthyDeploy.state, closureStates.awaitingDeploy);
});
