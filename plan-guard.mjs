import fs from 'node:fs';

const TASK_ID_RE = /\b([A-Z][A-Z0-9_]{0,31}(?:-[A-Z0-9]{1,12}){1,4})\b/g;
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'only',
  'all', 'are', 'was', 'were', 'has', 'have', 'had', 'not', 'but', 'can', 'will',
  'project', 'manager', 'update', 'updated', 'phase', 'task', 'docs', 'file', 'files',
]);

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, ' ')
    .split(/\s+/)
    .filter(token => token.length >= 3 && !STOP_WORDS.has(token));
}

function readSafe(filePath) {
  if (!filePath) return '';
  try { return fs.readFileSync(filePath, 'utf8'); } catch { return ''; }
}

/**
 * Extracts all planned task IDs and checkbox / heading items from a project's
 * PROJECT_TRACKER.md and DEVELOPMENT_PLAN.md (outside the Action Log).
 */
export function extractPlannedTasks(project) {
  const trackerText = readSafe(project?.suite?.PROJECT_TRACKER);
  const devPlanText = readSafe(project?.suite?.DEVELOPMENT_PLAN);
  const ids = new Set();
  const entries = [];

  const scan = (markdown, source) => {
    let fence;
    let inActionLog = false;
    for (const line of String(markdown || '').split(/\r?\n/)) {
      const marker = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
        continue;
      }
      if (fence) continue;
      const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
      if (heading) {
        if (heading[1].length <= 2) {
          inActionLog = /^(?:\d+\.\s+)?Action Log\s*#*$/i.test(heading[2].trim());
        }
        continue;
      }
      if (inActionLog) continue;

      const checkbox = line.match(/^\s*(?:[-+*]|\d+[.)])\s+\[([ xX/])\]\s+(.+?)\s*$/);
      const bullet = !checkbox ? line.match(/^\s*(?:[-+*]|\d+[.)])\s+\*\*([^*]+)\*\*[:\s-]*(.*)$/) : null;
      const text = checkbox ? checkbox[2] : bullet ? `${bullet[1]} ${bullet[2]}`.trim() : null;
      if (!text) continue;

      const matchedIds = [...text.matchAll(TASK_ID_RE)].map(m => m[1].toUpperCase());
      for (const id of matchedIds) ids.add(id);
      entries.push({
        source,
        text,
        done: checkbox ? /^x$/i.test(checkbox[1]) : false,
        ids: matchedIds,
        tokens: new Set(tokenize(text)),
      });
    }
  };

  scan(trackerText, 'PROJECT_TRACKER');
  scan(devPlanText, 'DEVELOPMENT_PLAN');
  return { ids, entries };
}

/**
 * Enforces Project Manager plan-first discipline:
 * Every code action or run must map to an existing planned task in
 * DEVELOPMENT_PLAN.md or PROJECT_TRACKER.md BEFORE editing or logging.
 */
export function assertPlannedWork({
  project,
  taskId = null,
  tick = null,
  objective = null,
  action = null,
  allowPlanUpdate = false,
} = {}) {
  if (allowPlanUpdate) {
    return { ok: true, matchedBy: 'plan-update', matchedTask: null };
  }

  const { ids, entries } = extractPlannedTasks(project);
  if (!entries.length) {
    throw new Error(
      `Plan-first violation for ${project?.name || 'project'}: no planned tasks found in DEVELOPMENT_PLAN.md or PROJECT_TRACKER.md. Write the plan first before coding or logging.`
    );
  }

  const needles = [taskId, ...(Array.isArray(tick) ? tick : String(tick || '').split(','))]
    .map(v => String(v || '').trim())
    .filter(Boolean);

  for (const needle of needles) {
    const upper = needle.toUpperCase();
    if (ids.has(upper)) {
      const hit = entries.find(e => e.ids.includes(upper));
      return { ok: true, matchedBy: 'task-id', matchedTask: hit?.text || upper };
    }
    const lower = needle.toLowerCase();
    const substringHit = entries.find(e => e.text.toLowerCase().includes(lower));
    if (substringHit) {
      return { ok: true, matchedBy: 'tick-text', matchedTask: substringHit.text };
    }
  }

  const candidateText = [objective, action].filter(Boolean).join(' ');
  const candidateIds = [...candidateText.matchAll(TASK_ID_RE)].map(m => m[1].toUpperCase());
  for (const id of candidateIds) {
    if (ids.has(id)) {
      const hit = entries.find(e => e.ids.includes(id));
      return { ok: true, matchedBy: 'inline-task-id', matchedTask: hit?.text || id };
    }
  }

  const candidateTokens = tokenize(candidateText);
  if (candidateTokens.length >= 2) {
    let best = null;
    for (const entry of entries) {
      let overlap = 0;
      for (const tok of candidateTokens) {
        if (entry.tokens.has(tok)) overlap += 1;
      }
      if (overlap >= 2 && (!best || overlap > best.overlap)) {
        best = { overlap, entry };
      }
    }
    if (best) {
      return { ok: true, matchedBy: 'plan-match', matchedTask: best.entry.text };
    }
  }

  throw new Error(
    `Plan-first violation for ${project?.name || 'project'}: action/objective does not match any planned task in DEVELOPMENT_PLAN.md or PROJECT_TRACKER.md. Update the plan and tracker first (or pass --allow-plan-update when logging a plan rewrite).`
  );
}
