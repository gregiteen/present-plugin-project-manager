import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { summarizeRepoClaims } from './coordination-claims.mjs';
import { summarizeRepoMessages } from './coordination-messages.mjs';
import { summarizeRepoSessions } from './coordination-sessions.mjs';
import { ARCHIVED_HEADING, DOC_BUDGETS, DOC_KINDS, estimateTokens, measureDocs, parseSections } from './doc-compaction.mjs';
import { analyzeTaskGraph } from './task-graph.mjs';

const ACTION_LOG_RE = /^(?:\d+\.\s+)?Action Log\s*#*$/i;
const ENTRY_RE = /^\s*(?:\|\s*|[-*]\s+(?:\*\*)?)\d{4}-\d{2}-\d{2}/;
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'only', 'all', 'are', 'was',
  'were', 'has', 'have', 'had', 'not', 'but', 'can', 'will', 'implement', 'add', 'fix', 'update',
  'wire', 'pass', 'test', 'tests', 'phase', 'task', 'project', 'manager', 'docs', 'file', 'files',
]);

function readSafe(filePath) {
  if (!filePath) return null;
  try { return fs.readFileSync(filePath, 'utf8'); } catch { return null; }
}

function shortDigest(text) {
  return text == null ? null : createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function tokenize(text) {
  return [...new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, ' ')
      .split(/\s+/)
      .filter(tok => tok.length >= 3 && !STOP_WORDS.has(tok)),
  )];
}

/**
 * Lists all level-2 `##` sections of a project document with line numbers and byte/token sizes.
 */
export function listDocSections(markdown, kind = 'DOCUMENT', budgets = DOC_BUDGETS) {
  const source = String(markdown ?? '');
  const bytes = Buffer.byteLength(source, 'utf8');
  const budget = budgets[kind] ?? 24 * 1024;
  const { preamble, sections } = parseSections(source);
  let cursor = preamble.length;
  const rows = sections.map((sec, index) => {
    const startLine = cursor + 1;
    const endLine = cursor + sec.lines.length;
    cursor = endLine;
    const secBytes = Buffer.byteLength(sec.lines.join('\n'), 'utf8');
    return {
      index: index + 1,
      heading: sec.heading,
      startLine,
      endLine,
      bytes: secBytes,
      tokens: estimateTokens(secBytes),
    };
  });
  return {
    kind,
    bytes,
    tokens: estimateTokens(bytes),
    budget,
    overBudget: bytes > budget,
    preambleBytes: Buffer.byteLength(preamble.join('\n'), 'utf8'),
    sections: rows,
  };
}

/**
 * Reads a single `##` section from a document by exact, prefix, or substring match.
 */
export function readDocSection(markdown, sectionQuery) {
  const query = String(sectionQuery ?? '').trim().toLowerCase();
  if (!query) throw new Error('Section name is required for --read.');
  const { preamble, sections } = parseSections(String(markdown ?? ''));
  let cursor = preamble.length;
  const candidates = sections.map(sec => {
    const startLine = cursor + 1;
    const endLine = cursor + sec.lines.length;
    cursor = endLine;
    return { ...sec, startLine, endLine };
  });
  const hit = candidates.find(s => s.heading.toLowerCase() === query)
    ?? candidates.find(s => s.heading.toLowerCase().startsWith(query))
    ?? candidates.find(s => s.heading.toLowerCase().includes(query));
  if (!hit) {
    return {
      found: false,
      query: sectionQuery,
      availableSections: candidates.map(s => s.heading),
    };
  }
  const text = hit.lines.join('\n').trim();
  const bytes = Buffer.byteLength(text, 'utf8');
  return {
    found: true,
    heading: hit.heading,
    startLine: hit.startLine,
    endLine: hit.endLine,
    bytes,
    tokens: estimateTokens(bytes),
    text,
  };
}

function extractRecentLog(trackerText, limit = 3, maxLineChars = 240) {
  if (!trackerText) return [];
  const { sections } = parseSections(trackerText);
  const logSections = sections.filter(s => ACTION_LOG_RE.test(s.heading));
  const entries = [];
  for (const sec of logSections) {
    for (const line of sec.lines.slice(1)) {
      if (ENTRY_RE.test(line)) {
        const trimmed = line.trim();
        entries.push(trimmed.length > maxLineChars ? `${trimmed.slice(0, maxLineChars).trimEnd()}…` : trimmed);
      }
    }
  }
  return entries.slice(-Math.max(1, limit));
}

function sliceDocForTask(markdown, targetTask, kind, maxChars = 700) {
  if (!markdown || !targetTask) return null;
  const { sections } = parseSections(markdown);
  const taskId = targetTask.id ? targetTask.id.toUpperCase() : null;
  const keywords = tokenize(`${targetTask.cleanText || targetTask.text} ${(targetTask.paths || []).join(' ')}`);
  const minOverlap = (kind === 'AUDIT' || kind === 'ARCHITECTURE') ? 2 : 1;

  let best = null;
  for (const sec of sections) {
    if (ACTION_LOG_RE.test(sec.heading)) continue;
    if (sec.heading.trim().toLowerCase() === ARCHIVED_HEADING.toLowerCase()) continue;
    const body = sec.lines.join('\n').trim();
    const upper = body.toUpperCase();
    const hasId = Boolean(taskId && upper.includes(taskId));
    let overlap = 0;
    const lower = body.toLowerCase();
    for (const kw of keywords) {
      if (lower.includes(kw)) overlap++;
    }
    if (!hasId && overlap < minOverlap) continue;
    const score = (hasId ? 100 : 0) + overlap;
    if (score > 0 && (!best || score > best.score)) {
      best = { heading: sec.heading, body, hasId, overlap, score };
    }
  }

  if (!best) return null;
  let excerpt = best.body;
  if (excerpt.length > maxChars) {
    if (taskId) {
      const matchingLines = best.body.split('\n').filter((line, idx) =>
        idx === 0 || line.toUpperCase().includes(taskId) || keywords.some(kw => line.toLowerCase().includes(kw)));
      const compact = matchingLines.join('\n').trim();
      excerpt = compact.length >= 60 ? compact.slice(0, maxChars) : best.body.slice(0, maxChars);
    } else {
      excerpt = best.body.slice(0, maxChars);
    }
    if (excerpt.length < best.body.length) excerpt = `${excerpt.trimEnd()}…`;
  }
  return {
    section: best.heading,
    matchedBy: best.hasId ? 'task-id' : 'keywords',
    excerpt,
  };
}

/**
 * Progressive disclosure task brief: delivers the exact 5-document cross-slice, task
 * dependencies, verification target, recent Action Log, and peer coordination state
 * for one task in ~600–1,500 tokens instead of reading 100k+ tokens across 5 full files.
 */
export function buildTaskContext({
  repo,
  project,
  repositoryId = null,
  taskSelector = null,
  sessionsState = null,
  claimsState = null,
  messagesState = null,
  maxCharsPerDoc = 700,
  recentLogCount = 3,
  now = Date.now(),
}) {
  const bodies = {};
  const digests = {};
  for (const kind of DOC_KINDS) {
    const content = readSafe(project.suite?.[kind]);
    if (content != null) {
      bodies[kind] = content;
      digests[kind.toLowerCase()] = shortDigest(content);
    }
  }

  const claimSummary = claimsState
    ? summarizeRepoClaims(claimsState, { checkoutPath: repo.path, repositoryId, now })
    : { active: [], guards: [] };
  const sessionSummary = sessionsState
    ? summarizeRepoSessions(sessionsState, { checkoutPath: repo.path, repositoryId, now })
    : { live: [], stale: [] };
  const messageSummary = messagesState
    ? summarizeRepoMessages(messagesState, { checkoutPath: repo.path, repositoryId, repoName: repo.name || path.basename(repo.path), now })
    : { unreadCount: 0, highPriority: [] };

  const graph = analyzeTaskGraph(bodies.PROJECT_TRACKER ?? '', { activeClaims: claimSummary.active, now });

  let targetTask = null;
  if (taskSelector) {
    const wanted = String(taskSelector).trim();
    const upper = wanted.toUpperCase();
    const lower = wanted.toLowerCase();
    targetTask = graph.openTasks.find(t => t.id === upper)
      ?? graph.tasks.find(t => t.id === upper)
      ?? graph.openTasks.find(t => t.text.toLowerCase().includes(lower))
      ?? graph.tasks.find(t => t.text.toLowerCase().includes(lower))
      ?? null;
    if (!targetTask) {
      throw new Error(`No task matching ${JSON.stringify(taskSelector)} found in ${project.name}. Run 'total-recall project-manager ready' to see open tasks.`);
    }
  } else {
    targetTask = graph.ready[0] ?? graph.openTasks[0] ?? null;
  }

  const slices = {};
  for (const kind of ['DEVELOPMENT_PLAN', 'PRD', 'ARCHITECTURE', 'AUDIT']) {
    const hit = sliceDocForTask(bodies[kind], targetTask, kind, maxCharsPerDoc);
    if (hit) slices[kind.toLowerCase()] = hit;
  }

  const budget = measureDocs(bodies);
  const recentLog = extractRecentLog(bodies.PROJECT_TRACKER, recentLogCount);
  const maxConcurrency = graph.parallelGroups.reduce((m, g) => Math.max(m, g.length), 0);

  const payload = {
    ok: true,
    repo: repo.name,
    checkoutPath: repo.path,
    project: project.name,
    lane: project.lane,
    state: project.state,
    deployment: project.deployment ?? null,
    progress: project.tasks,
    budget: {
      bytes: budget.bytes,
      fullSuiteTokens: budget.tokens,
      overBudget: budget.over,
    },
    digests,
    queue: {
      readyCount: graph.ready.length,
      blockedCount: graph.blocked.length,
      peerGuardedCount: graph.guardedByPeers.length,
      maxConcurrency,
      waves: graph.parallelGroups.length,
      nextReady: graph.ready.slice(0, 4).map(t => ({ id: t.id, title: t.cleanText.replace(/\*\*/g, '').slice(0, 110), paths: t.paths, verify: t.verify })),
    },
    targetTask: targetTask ? {
      id: targetTask.id,
      done: Boolean(targetTask.done),
      status: targetTask.done ? 'done' : (targetTask.status ?? 'ready'),
      heading: targetTask.heading,
      line: targetTask.line,
      text: targetTask.text,
      after: targetTask.after,
      paths: targetTask.paths,
      verify: targetTask.verify,
      blockers: targetTask.blockers ?? [],
      overlappingClaims: targetTask.overlappingClaims ?? [],
    } : null,
    slices,
    recentLog,
    coordination: {
      livePeers: sessionSummary.live.map(s => ({ sessionId: s.sessionId, harness: s.harness, node: s.node, branch: s.branch, objective: s.objective })),
      activeClaims: claimSummary.active.length,
      unreadMessages: messageSummary.unreadCount,
    },
  };

  const contextTokens = estimateTokens(Buffer.byteLength(JSON.stringify(payload), 'utf8'));
  const savedPercent = budget.tokens > 0
    ? Math.max(0, Math.round(((budget.tokens - contextTokens) / budget.tokens) * 100))
    : 0;
  payload.tokenEfficiency = {
    contextTokens,
    fullSuiteTokens: budget.tokens,
    savedPercent,
  };
  return payload;
}

export function formatTaskContextHuman(ctx) {
  const lines = [
    `${ctx.repo} / ${ctx.project} · ${ctx.state} · ${ctx.progress?.done ?? 0}/${ctx.progress?.total ?? 0} tasks (${ctx.progress?.percent ?? 0}%) · deploy: ${ctx.deployment?.decision ?? 'unset'}`,
    `Context: ~${ctx.tokenEfficiency.contextTokens} tok (full 5-doc suite: ~${ctx.tokenEfficiency.fullSuiteTokens} tok, ${ctx.tokenEfficiency.savedPercent}% saved)${ctx.budget.overBudget.length ? ` · OVER BUDGET: ${ctx.budget.overBudget.join(', ')} (run 'project-manager compact --apply')` : ''}`,
    `Queue: ${ctx.queue.readyCount} ready · ${ctx.queue.blockedCount} blocked · max concurrency ${ctx.queue.maxConcurrency} (${ctx.queue.waves} wave(s))${ctx.coordination.livePeers.length ? ` · ${ctx.coordination.livePeers.length} live peer(s)` : ''}${ctx.coordination.unreadMessages ? ` · ${ctx.coordination.unreadMessages} unread msg(s)` : ''}`,
  ];
  if (ctx.targetTask) {
    const t = ctx.targetTask;
    lines.push('', `Target Task [${t.status.toUpperCase()}]${t.id ? ` ${t.id}` : ''} (${t.heading || 'Tracker'}:${t.line}):`);
    lines.push(`  ${t.text}`);
    if (t.after?.length) lines.push(`  after:  ${t.after.join(', ')}`);
    if (t.paths?.length) lines.push(`  paths:  ${t.paths.join(', ')}`);
    if (t.verify?.length) lines.push(`  verify: ${t.verify.join(', ')}`);
    if (t.blockers?.length) lines.push(`  blockers: ${t.blockers.join(', ')}`);
    if (t.overlappingClaims?.length) {
      lines.push(`  peer claims: ${t.overlappingClaims.map(c => `${c.mode} by ${c.harness}@${c.node}`).join('; ')}`);
    }
  } else {
    lines.push('', 'Target Task: none (all checklist items complete or none defined).');
  }
  const sliceEntries = Object.entries(ctx.slices || {});
  if (sliceEntries.length) {
    lines.push('', 'Spec Slices:');
    for (const [kind, slice] of sliceEntries) {
      lines.push(`  [${kind.toUpperCase()} · ## ${slice.section}]`);
      for (const row of slice.excerpt.split('\n').slice(0, 8)) {
        lines.push(`    ${row}`);
      }
    }
  }
  if (ctx.recentLog?.length) {
    lines.push('', `Recent Action Log (last ${ctx.recentLog.length}):`);
    for (const entry of ctx.recentLog) lines.push(`  ${entry}`);
  }
  return lines.join('\n');
}
