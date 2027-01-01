import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isClaimActive, normalizeRelPath, pathsOverlap } from './coordination-claims.mjs';
import { ARCHIVED_HEADING, parseSections } from './doc-compaction.mjs';

const ACTION_LOG_RE = /^(?:\d+\.\s+)?Action Log(?:\s+continued)?\s*#*$/i;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const CHECKBOX_RE = /^\s*(?:[-+*]|\d+[.)])\s+\[([ xX/])\]\s+(.+?)\s*$/;
const TASK_ID_RE = /\b([A-Z][A-Z0-9_]{0,31}(?:-[A-Z0-9]{1,12}){1,4})\b/g;
const EXPLICIT_BLOCKED_RE = /(?:^|[\s—–([*])(?:BLOCKED|ON[- ]HOLD)(?:[\s:—–)\]*]|$)/;
const PAREN_META_RE = /\(([^()]*(?:\b(?:after|paths|verify)\s*:[^()]*))\)\s*$/i;
const BRACKET_META_RE = /\[((?:after|paths|verify)\s*:[^\]]+)\]/gi;

function splitList(raw) {
  return String(raw || '')
    .split(',')
    .map(item => item.trim().replace(/^`+|`+$/g, '').trim())
    .filter(Boolean);
}

function applyMetaSegment(segment, meta) {
  const match = String(segment).trim().match(/^(after|paths|verify)\s*:\s*(.+)$/i);
  if (!match) return false;
  const key = match[1].toLowerCase();
  const items = splitList(match[2]);
  if (key === 'after') {
    for (const item of items) {
      for (const idMatch of item.matchAll(TASK_ID_RE)) meta.after.push(idMatch[1].toUpperCase());
    }
  } else if (key === 'paths') {
    for (const item of items) {
      const norm = normalizeRelPath(item);
      if (norm) meta.paths.push(norm);
    }
  } else if (key === 'verify') {
    for (const item of items) {
      if (item) meta.verify.push(item);
    }
  }
  return true;
}

/**
 * Parses a tracker checkbox body into its task ID, clean title, explicit BLOCKED marker,
 * and structured inline metadata (`after:`, `paths:`, `verify:`).
 */
export function parseTaskMetadata(rawText) {
  const text = String(rawText ?? '').trim();
  const meta = { after: [], paths: [], verify: [] };
  let stripped = text;

  const paren = stripped.match(PAREN_META_RE);
  if (paren) {
    const segments = paren[1].split('|');
    if (segments.some(seg => /^(?:\s*)(?:after|paths|verify)\s*:/i.test(seg))) {
      for (const seg of segments) applyMetaSegment(seg, meta);
      stripped = stripped.slice(0, paren.index).trim();
    }
  }

  stripped = stripped.replace(BRACKET_META_RE, (_full, inner) => {
    applyMetaSegment(inner, meta);
    return '';
  }).replace(/\s{2,}/g, ' ').trim();

  const idMatch = stripped.match(/\b([A-Z][A-Z0-9_]{0,31}(?:-[A-Z0-9]{1,12}){1,4})\b/);
  const id = idMatch ? idMatch[1].toUpperCase() : null;
  const explicitBlocked = EXPLICIT_BLOCKED_RE.test(stripped);

  return {
    id,
    text,
    cleanText: stripped,
    after: [...new Set(meta.after)].filter(dep => dep !== id),
    paths: [...new Set(meta.paths)],
    verify: [...new Set(meta.verify)],
    explicitBlocked,
  };
}

function detectCycles(adj) {
  const color = new Map(); // 0=unvisited, 1=visiting, 2=done
  const stack = [];
  const cycles = [];
  const seenSignatures = new Set();

  function dfs(node) {
    color.set(node, 1);
    stack.push(node);
    for (const dep of adj.get(node) ?? []) {
      if (!adj.has(dep)) continue;
      const state = color.get(dep) ?? 0;
      if (state === 1) {
        const idx = stack.indexOf(dep);
        if (idx >= 0) {
          const cycle = [...stack.slice(idx), dep];
          const sig = [...stack.slice(idx)].sort().join('->');
          if (!seenSignatures.has(sig)) {
            seenSignatures.add(sig);
            cycles.push(cycle);
          }
        }
      } else if (state === 0) {
        dfs(dep);
      }
    }
    stack.pop();
    color.set(node, 2);
  }

  for (const node of adj.keys()) {
    if ((color.get(node) ?? 0) === 0) dfs(node);
  }
  return cycles;
}

function buildParallelGroups(readyTasks) {
  const groups = [];
  for (const task of readyTasks) {
    if (!task.paths.length) {
      // Tasks without declared file paths could touch anything; isolate in their own lane.
      groups.push([task]);
      continue;
    }
    let placed = false;
    for (const group of groups) {
      if (group.every(member => member.paths.length > 0 && !pathsOverlap(member.paths, task.paths))) {
        group.push(task);
        placed = true;
        break;
      }
    }
    if (!placed) groups.push([task]);
  }
  return groups;
}

/**
 * Analyzes all tasks in a PROJECT_TRACKER.md (including archived task IDs) into a
 * dependency-aware DAG with peer-claim collision awareness and parallel execution lanes.
 */
export function analyzeTaskGraph(trackerMarkdown, { activeClaims = [], now = Date.now() } = {}) {
  const source = String(trackerMarkdown ?? '');
  const { preamble, sections } = parseSections(source);
  const tasks = [];
  let lineCursor = preamble.length;

  const scanLines = (lines, initialHeading) => {
    let fence;
    let currentHeading = initialHeading;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineNo = lineCursor + i + 1;
      const marker = line.match(FENCE_RE);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
        continue;
      }
      if (fence) continue;
      const h = line.match(HEADING_RE);
      if (h) {
        currentHeading = h[2].trim();
        continue;
      }
      const box = line.match(CHECKBOX_RE);
      if (!box) continue;
      const parsed = parseTaskMetadata(box[2]);
      tasks.push({
        index: tasks.length,
        line: lineNo,
        heading: currentHeading,
        done: /^x$/i.test(box[1]),
        inProgress: box[1] === '/',
        ...parsed,
      });
    }
    lineCursor += lines.length;
  };

  if (preamble.length) {
    lineCursor = 0;
    scanLines(preamble, '');
  }
  for (const section of sections) {
    if (ACTION_LOG_RE.test(section.heading) || section.heading.trim().toLowerCase() === ARCHIVED_HEADING.toLowerCase()) {
      lineCursor += section.lines.length;
      continue;
    }
    scanLines(section.lines, section.heading);
  }

  const archivedIds = new Set();
  for (const section of sections) {
    if (section.heading.trim().toLowerCase() === ARCHIVED_HEADING.toLowerCase()) {
      for (const m of section.lines.slice(1).join('\n').matchAll(TASK_ID_RE)) {
        archivedIds.add(m[1].toUpperCase());
      }
    }
  }
  const knownIds = new Set(archivedIds);
  const doneIds = new Set(archivedIds);
  const openIds = new Set();
  for (const task of tasks) {
    if (!task.id) continue;
    knownIds.add(task.id);
    if (task.done) doneIds.add(task.id);
    else openIds.add(task.id);
  }
  // If an ID appears on multiple checkboxes, only treat it as done when none remain open.
  for (const openId of openIds) doneIds.delete(openId);

  const adj = new Map();
  for (const task of tasks) {
    if (!task.done && task.id) adj.set(task.id, task.after);
  }
  const cycles = detectCycles(adj);
  const cycleNodeSet = new Set(cycles.flat());

  const liveClaims = (activeClaims || []).filter(c => c && (c.active === true || isClaimActive(c, now)));

  const openTasks = [];
  const ready = [];
  const blocked = [];
  const guardedByPeers = [];
  const unknownDeps = [];

  for (const task of tasks) {
    if (task.done) continue;
    const blockers = [];
    if (task.explicitBlocked) blockers.push('explicit-blocked');
    if (task.id && cycleNodeSet.has(task.id)) blockers.push(`cycle:${task.id}`);
    for (const dep of task.after) {
      if (!knownIds.has(dep)) {
        blockers.push(`unknown-dep:${dep}`);
        unknownDeps.push({ taskId: task.id ?? `line-${task.line}`, missingDep: dep, line: task.line });
      } else if (!doneIds.has(dep)) {
        blockers.push(`after:${dep}`);
      }
    }

    const overlappingClaims = liveClaims.filter(claim => {
      if (task.id && claim.taskId && String(claim.taskId).toUpperCase() === task.id) return true;
      if (claim.scopeKind === 'repo') return true;
      if (task.paths.length && Array.isArray(claim.paths) && claim.paths.length) {
        return pathsOverlap(task.paths, claim.paths);
      }
      return false;
    }).map(c => ({
      claimId: c.claimId,
      mode: c.mode,
      harness: c.harness ?? null,
      node: c.node ?? null,
      sessionId: c.sessionId ?? null,
      paths: c.paths ?? [],
    }));

    const hasExclusiveGuard = overlappingClaims.some(c => c.mode === 'exclusive-guard');
    const enriched = {
      ...task,
      blockers,
      overlappingClaims,
      claimedByPeer: overlappingClaims.length > 0,
      status: blockers.length ? 'blocked' : hasExclusiveGuard ? 'peer-guarded' : 'ready',
    };
    openTasks.push(enriched);

    if (blockers.length) blocked.push(enriched);
    else if (hasExclusiveGuard) guardedByPeers.push(enriched);
    else ready.push(enriched);
  }

  return {
    tasks,
    openTasks,
    ready,
    blocked,
    guardedByPeers,
    cycles,
    unknownDeps,
    parallelGroups: buildParallelGroups(ready),
  };
}

/**
 * Selects the best next task for `tasks.next`: prefers the first unblocked `ready` task,
 * falling back to the first open task so projects with only blocked items still surface their blocker.
 */
export function selectNextTask(trackerMarkdown) {
  const graph = analyzeTaskGraph(trackerMarkdown);
  return graph.ready[0]?.text ?? graph.openTasks[0]?.text ?? null;
}

/**
 * Executes bound `verify:` acceptance checks safely inside `repoRoot` (no shell evaluation).
 * Supports relative test files (`.mjs`, `.js`, `.cjs` via `node --test`) and `npm test`.
 */
export function runTaskVerification(repoRoot, verifyTargets = [], { timeoutMs = 120000 } = {}) {
  const targets = (Array.isArray(verifyTargets) ? verifyTargets : [verifyTargets])
    .map(t => String(t || '').trim())
    .filter(Boolean);
  if (!targets.length) {
    return { ok: true, skipped: true, results: [], summary: 'No verify targets declared' };
  }
  const realRoot = fs.realpathSync(repoRoot);
  const results = [];
  for (const target of targets) {
    const started = Date.now();
    let cmd;
    let cmdArgs;
    if (/^npm\s+(?:run\s+)?test$/i.test(target)) {
      cmd = process.execPath;
      const pkgPath = path.join(realRoot, 'package.json');
      const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')) : {};
      const testScript = String(pkg?.scripts?.test || '');
      const nodeTestMatch = testScript.match(/^node\s+--test\s+(.+)$/);
      if (nodeTestMatch && !/[;&|`$<>]/.test(nodeTestMatch[1])) {
        const pattern = nodeTestMatch[1].trim();
        if (pattern.includes('*')) {
          const dir = path.join(realRoot, path.dirname(pattern));
          const suffix = path.basename(pattern).replace(/^\*/, '');
          const files = fs.existsSync(dir)
            ? fs.readdirSync(dir).filter(f => f.endsWith(suffix)).sort().map(f => path.join(dir, f))
            : [];
          cmdArgs = ['--test', ...files];
        } else {
          cmdArgs = ['--test', path.resolve(realRoot, pattern)];
        }
      } else {
        cmd = 'npm';
        cmdArgs = ['test'];
      }
    } else {
      const candidate = path.resolve(realRoot, target);
      if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${path.sep}`)) {
        throw new Error(`Refusing verify target outside repository checkout: ${target}`);
      }
      if (!fs.existsSync(candidate)) {
        return {
          ok: false,
          skipped: false,
          results: [...results, { target, ok: false, durationMs: 0, error: `Verify target not found: ${target}` }],
          summary: `Verify failed: ${target} does not exist`,
        };
      }
      const realTarget = fs.realpathSync(candidate);
      if (!realTarget.startsWith(`${realRoot}${path.sep}`)) {
        throw new Error(`Refusing symlinked verify target outside repository checkout: ${target}`);
      }
      cmd = process.execPath;
      cmdArgs = ['--test', realTarget];
    }

    try {
      const cleanEnv = { ...process.env };
      for (const key of Object.keys(cleanEnv)) {
        if (key.startsWith('NODE_TEST')) delete cleanEnv[key];
      }
      const stdout = execFileSync(cmd, cmdArgs, {
        cwd: realRoot,
        env: cleanEnv,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: timeoutMs,
      });
      const durationMs = Date.now() - started;
      const passMatch = stdout.match(/ℹ pass (\d+)/);
      const countLabel = passMatch ? `${passMatch[1]} passed` : 'exit 0';
      results.push({ target, ok: true, durationMs, summary: `${target} (${countLabel}, ${durationMs}ms)` });
    } catch (error) {
      const durationMs = Date.now() - started;
      const detail = String(error.stderr || error.stdout || error.message || 'failed').trim().split(/\r?\n/).slice(-6).join(' | ').slice(0, 280);
      results.push({ target, ok: false, durationMs, error: detail });
      return {
        ok: false,
        skipped: false,
        results,
        summary: `Verify failed on ${target}: ${detail}`,
      };
    }
  }
  return {
    ok: true,
    skipped: false,
    results,
    summary: `Verified: ${results.map(r => r.summary).join('; ')}`,
  };
}
