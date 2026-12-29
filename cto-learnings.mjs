import fs from 'node:fs';
import path from 'node:path';

export const initialLearningsState = () => ({
  schemaVersion: 1,
  updatedAt: null,
  receiptsIngested: 0,
  ingestedIds: [],
  byRepo: {},
  byArchetype: {},
});

const HIGH_RISK_RE = /\b(auth|security|secret|token|preflight|gate|plugin\.json|package\.json|deploy|release|tls)\b/i;

export function classifyTaskArchetype(text = '') {
  const lower = String(text || '').toLowerCase();
  if (/\b(auth|security|secret|token|gateway|passkey|magic-link)\b/.test(lower)) return 'security-auth';
  if (/\b(deploy|verify|gate|release|publish|propagate|smoke)\b/.test(lower)) return 'deploy-release';
  if (/\b(audit|prd|architecture|tracker|doc|compact)\b/.test(lower)) return 'docs-audit';
  if (/\b(fix|rename|update|wire|patch|clean|hygiene)\b/.test(lower)) return 'bugfix-wire';
  return 'feature-build';
}

function percentile(values = [], p = 0.5) {
  const nums = values.filter(n => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!nums.length) return null;
  const idx = Math.min(nums.length - 1, Math.max(0, Math.ceil(nums.length * p) - 1));
  return nums[idx];
}

function pushBounded(arr, val, max = 40) {
  if (!Number.isFinite(val) || val < 0) return arr;
  const next = [...(Array.isArray(arr) ? arr : []), val];
  return next.length > max ? next.slice(-max) : next;
}

function mutateLearnings(store, fn) {
  for (let i = 0; i < 16; i++) {
    const raw = store.read(initialLearningsState());
    const current = raw && typeof raw === 'object' && raw.schemaVersion === 1
      ? structuredClone(raw)
      : initialLearningsState();
    const next = fn(current);
    try {
      store.write(next);
      return next;
    } catch (err) {
      if (!String(err?.message ?? '').includes('Plugin state version conflict')) throw err;
    }
  }
  throw new Error('Could not persist pm-cto-learnings after version conflicts.');
}

export function ingestMetaharnessReceipts(store, receipts = [], { now = Date.now() } = {}) {
  const iso = new Date(typeof now === 'number' ? now : Date.parse(now)).toISOString();
  let added = 0;

  const state = mutateLearnings(store, current => {
    const seen = new Set(Array.isArray(current.ingestedIds) ? current.ingestedIds : []);
    for (const r of receipts || []) {
      if (!r || typeof r !== 'object') continue;
      const id = String(r.id || '').trim();
      if (!id || seen.has(id)) continue;
      if (r.voids) continue;
      seen.add(id);
      added += 1;

      const repo = String(r.repo || '').trim().toLowerCase() || 'unknown';
      const archetype = classifyTaskArchetype(r.task || r.objective || '');
      const durationMs = Number(r.durationMs) > 0 ? Number(r.durationMs) : null;
      const totalTokens = Number.isFinite(r.totalTokens)
        ? Number(r.totalTokens)
        : (Number.isFinite(r.inputTokens) || Number.isFinite(r.outputTokens))
          ? (Number(r.inputTokens || 0) + Number(r.outputTokens || 0))
          : (Number.isFinite(r.presentContextTokens) ? Number(r.presentContextTokens) : null);
      const duplicateTokens = Number.isFinite(r.duplicateContextTokens) ? Number(r.duplicateContextTokens) : 0;

      const repoBucket = current.byRepo[repo] || {
        runs: 0,
        passed: 0,
        failed: 0,
        durationsMs: [],
        tokensUsed: [],
        duplicateTokens: [],
        deadContextSlices: {},
        highRiskFailures: 0,
        requiresSerialCloudroom: false,
        bestModels: {},
      };
      repoBucket.runs += 1;
      if (r.success === true) repoBucket.passed += 1;
      else repoBucket.failed += 1;
      if (durationMs) repoBucket.durationsMs = pushBounded(repoBucket.durationsMs, durationMs);
      if (totalTokens) repoBucket.tokensUsed = pushBounded(repoBucket.tokensUsed, totalTokens);
      if (duplicateTokens > 0) repoBucket.duplicateTokens = pushBounded(repoBucket.duplicateTokens, duplicateTokens);
      if (Array.isArray(r.deadContextSlices)) {
        for (const slice of r.deadContextSlices) {
          const key = String(slice || '').trim();
          if (key) repoBucket.deadContextSlices[key] = (repoBucket.deadContextSlices[key] || 0) + 1;
        }
      }
      if (!r.success && HIGH_RISK_RE.test(String(r.task || ''))) repoBucket.highRiskFailures += 1;
      if (/serial|cloudroom/i.test(String(r.gate?.summary || r.error || ''))) repoBucket.requiresSerialCloudroom = true;

      if (r.harness) {
        const modelKey = `${r.harness}:${r.model || 'default'}`;
        const modelStats = repoBucket.bestModels[modelKey] || { passed: 0, total: 0 };
        modelStats.total += 1;
        if (r.success === true) modelStats.passed += 1;
        repoBucket.bestModels[modelKey] = modelStats;
      }
      current.byRepo[repo] = repoBucket;

      const archBucket = current.byArchetype[archetype] || { runs: 0, passed: 0, durationsMs: [], tokensUsed: [] };
      archBucket.runs += 1;
      if (r.success === true) archBucket.passed += 1;
      if (durationMs) archBucket.durationsMs = pushBounded(archBucket.durationsMs, durationMs);
      if (totalTokens) archBucket.tokensUsed = pushBounded(archBucket.tokensUsed, totalTokens);
      current.byArchetype[archetype] = archBucket;
    }

    current.ingestedIds = [...seen].slice(-2000);
    current.receiptsIngested = (current.receiptsIngested || 0) + added;
    current.updatedAt = iso;
    return current;
  });

  return { ok: true, added, totalIngested: state.receiptsIngested, updatedAt: state.updatedAt, state };
}
export function heuristicMinutes(taskText = '') {
  const lower = String(taskText || '').toLowerCase();
  if (/\b(deploy|verify|gate|release|smoke)\b/.test(lower)) return 15;
  if (/\b(fix|rename|update|wire|add)\b/.test(lower)) return 25;
  return 40;
}

export function estimateTaskEnvelope(learningsState, { repo = '', taskText = '' } = {}) {
  const repoKey = String(repo || '').trim().toLowerCase();
  const archetype = classifyTaskArchetype(taskText);
  const state = learningsState && typeof learningsState === 'object' ? learningsState : initialLearningsState();
  const repoBucket = state.byRepo?.[repoKey] || null;
  const archBucket = state.byArchetype?.[archetype] || null;

  const durations = repoBucket?.durationsMs?.length >= 2
    ? repoBucket.durationsMs
    : (archBucket?.durationsMs?.length >= 2 ? archBucket.durationsMs : []);
  const tokens = repoBucket?.tokensUsed?.length >= 2
    ? repoBucket.tokensUsed
    : (archBucket?.tokensUsed?.length >= 2 ? archBucket.tokensUsed : []);

  const p50DurationMs = percentile(durations, 0.5);
  const p90Tokens = percentile(tokens, 0.9);
  const estimatedMinutes = p50DurationMs
    ? Math.max(5, Math.min(180, Math.round(p50DurationMs / 60000)))
    : heuristicMinutes(taskText);
  const recommendedMaxTokens = p90Tokens
    ? Math.max(12000, Math.ceil((p90Tokens * 1.2) / 1000) * 1000)
    : null;

  let preferredRoute = null;
  if (repoBucket?.bestModels) {
    const ranked = Object.entries(repoBucket.bestModels)
      .filter(([, s]) => s.total >= 2 && s.passed > 0)
      .sort((a, b) => (b[1].passed / b[1].total) - (a[1].passed / a[1].total) || b[1].total - a[1].total);
    if (ranked.length) preferredRoute = ranked[0][0];
  }

  const avgDup = repoBucket?.duplicateTokens?.length
    ? Math.round(repoBucket.duplicateTokens.reduce((a, b) => a + b, 0) / repoBucket.duplicateTokens.length)
    : 0;
  const topDeadSlices = repoBucket?.deadContextSlices
    ? Object.entries(repoBucket.deadContextSlices).filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).map(([k]) => k).slice(0, 3)
    : [];

  return {
    archetype,
    confidence: p50DurationMs || p90Tokens ? 'empirical' : 'heuristic',
    estimatedMinutes,
    recommendedMaxTokens,
    preferredRoute,
    requiresSerialCloudroom: Boolean(repoBucket?.requiresSerialCloudroom),
    compactionSuggested: avgDup >= 1500 || topDeadSlices.length > 0,
    duplicateTokensAvg: avgDup,
    deadContextSlices: topDeadSlices,
  };
}

export function detectContextBloatFindings(learningsState, repoName = '') {
  const env = estimateTaskEnvelope(learningsState, { repo: repoName });
  const findings = [];
  if (env.duplicateTokensAvg >= 1500) {
    findings.push({
      severity: 'warn',
      code: 'duplicate-context-waste',
      fixable: true,
      message: `Metaharness runs on ${repoName} average ~${env.duplicateTokensAvg} duplicate context tokens; run 'project-manager compact --apply'.`,
    });
  }
  if (env.deadContextSlices.length) {
    findings.push({
      severity: 'info',
      code: 'dead-context-slices',
      fixable: false,
      message: `Repeated unused context slices observed on ${repoName}: ${env.deadContextSlices.join(', ')}.`,
    });
  }
  return findings;
}

export function readRawMetaharnessReceiptsFile(globalBrainDir, PluginStateStore) {
  if (!globalBrainDir || !PluginStateStore) return [];
  const candidates = [
    path.join(globalBrainDir, 'config', 'meta-harness', 'receipts.json'),
    path.join(globalBrainDir, 'config', 'meta-harness', 'receipts'),
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const store = new PluginStateStore(file, 'meta-harness');
      const rows = store.read([]);
      if (Array.isArray(rows) && rows.length) return rows;
    } catch { /* ignore unreadable store */ }
  }
  return [];
}
