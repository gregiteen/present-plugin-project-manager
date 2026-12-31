import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { estimateTaskEnvelope } from './cto-learnings.mjs';

const INTERNAL_NOISE_RE = /\b(code review|human review|status update|status dump|weekly scorecard|read-only audit|documentation-only)\b/i;

const PRESENT_CORE_REPOS = new Set([
  'total-recall',
  'tr-plugin-vibebrain-remote',
  'present-home',
  'total-recall-store',
  'tr-plugin-project-manager',
]);

const DEFAULT_CORE_TOOLCHAIN_ORDER = ['ssss'];

export function loadHoldcoPriorities(filePath = process.env.TR_HOLDCO_PRIORITIES_FILE || path.join(os.homedir(), '.present', 'holdco-priorities.json')) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 131072) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function repoPriority(repoName, holdcoPriorities = null) {
  const lower = String(repoName || '').toLowerCase();
  const customWeight = holdcoPriorities?.weights?.[lower];
  if (Number.isFinite(customWeight)) {
    const customTier = Number.isInteger(holdcoPriorities?.tiers?.[lower]) ? holdcoPriorities.tiers[lower] : 1;
    const customLabel = holdcoPriorities?.labels?.[lower] || 'HoldCo Strategic Priority';
    return { tier: customTier, weight: Number(customWeight), label: String(customLabel) };
  }
  if (lower === 'total-recall' || lower === 'present') return { tier: 1, weight: 120, label: 'Present Core' };
  if (lower === 'tr-plugin-vibebrain-remote' || lower === 'present-home') return { tier: 1, weight: 115, label: 'Present Home' };
  if (lower === 'total-recall-store' || lower === 'present-store') return { tier: 1, weight: 110, label: 'Present Store' };
  if (lower === 'tr-plugin-project-manager' || lower === 'present-plugin-project-manager') return { tier: 1, weight: 105, label: 'Present Project Manager' };
  const configuredOrder = Array.isArray(holdcoPriorities?.revenueOrder)
    ? holdcoPriorities.revenueOrder.map(s => String(s).toLowerCase())
    : DEFAULT_CORE_TOOLCHAIN_ORDER;
  const tier2Idx = configuredOrder.indexOf(lower);
  if (tier2Idx >= 0) return { tier: 1, weight: 102 - tier2Idx * 2, label: 'Revenue & Platform' };
  if (PRESENT_CORE_REPOS.has(lower) || lower.startsWith('tr-plugin-') || lower.startsWith('present-plugin-')) {
    return { tier: 2, weight: 85, label: 'Present Plugin' };
  }
  return { tier: 3, weight: 30, label: 'Active Project' };
}

function parseIsoOrNull(value) {
  if (!value) return null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

function parseFrontmatterField(raw, field) {
  const re = new RegExp(`^${field}\\s*:\\s*["']?([^\\n"']+?)["']?\\s*$`, 'im');
  const m = raw.match(re);
  return m ? m[1].trim() : null;
}

export function resolveDefaultCalendarVaultDir(globalBrainDir = null) {
  if (process.env.TR_CALENDAR_VAULT_DIR) return process.env.TR_CALENDAR_VAULT_DIR;
  const candidates = [
    globalBrainDir ? path.join(globalBrainDir, 'plugin-state', 'calendar', 'vault') : null,
    path.join(os.homedir(), '.agent', 'skills', 'total-recall', 'plugin-state', 'calendar', 'vault'),
  ].filter(Boolean);
  return candidates.find(dir => fs.existsSync(dir)) || null;
}

export function loadCalendarBoundaries({
  calendarVaultDir = undefined,
  globalBrainDir = null,
  injectedBoundaries = null,
} = {}) {
  if (Array.isArray(injectedBoundaries)) return injectedBoundaries;
  const vaultDir = calendarVaultDir === undefined ? resolveDefaultCalendarVaultDir(globalBrainDir) : calendarVaultDir;
  if (!vaultDir) return [];
  const boundariesDir = path.join(vaultDir, 'boundaries');
  if (!fs.existsSync(boundariesDir)) return [];
  const out = [];
  let entries = [];
  try { entries = fs.readdirSync(boundariesDir, { withFileTypes: true }); } catch { return []; }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    let raw;
    try { raw = fs.readFileSync(path.join(boundariesDir, entry.name), 'utf8'); } catch { continue; }
    const enforcedRaw = parseFrontmatterField(raw, 'enforced');
    if (enforcedRaw && enforcedRaw.toLowerCase() === 'false') continue;
    const boundaryId = parseFrontmatterField(raw, 'boundary_id') || parseFrontmatterField(raw, 'name') || entry.name.replace(/\.md$/, '');
    const title = parseFrontmatterField(raw, 'title') || boundaryId;
    const daysOfWeek = (parseFrontmatterField(raw, 'days_of_week') || '')
      .split(',')
      .map(s => s.trim().toLowerCase().slice(0, 3))
      .filter(Boolean);
    const startLocal = parseFrontmatterField(raw, 'start_local') || '00:00';
    const endLocal = parseFrontmatterField(raw, 'end_local') || '23:59';
    const timezone = parseFrontmatterField(raw, 'timezone') || 'America/Denver';
    const reason = parseFrontmatterField(raw, 'reason') || title;
    out.push({ boundaryId, title, daysOfWeek, startLocal, endLocal, timezone, enforced: true, reason });
  }
  return out;
}

function parseHhMm(str) {
  const m = String(str || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function evaluateActiveBoundaries(boundaries = [], nowMs = Date.now()) {
  const active = [];
  for (const b of boundaries || []) {
    if (!b || b.enforced === false) continue;
    const tz = b.timezone || 'America/Denver';
    let weekday = '';
    let minutesOfDay = null;
    try {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(new Date(nowMs));
      const wk = parts.find(p => p.type === 'weekday')?.value?.toLowerCase()?.slice(0, 3) || '';
      let hr = Number(parts.find(p => p.type === 'hour')?.value ?? '0');
      if (hr === 24) hr = 0;
      const mn = Number(parts.find(p => p.type === 'minute')?.value ?? '0');
      weekday = wk;
      minutesOfDay = hr * 60 + mn;
    } catch {
      continue;
    }
    if (Array.isArray(b.daysOfWeek) && b.daysOfWeek.length && !b.daysOfWeek.includes(weekday)) continue;
    const startMin = parseHhMm(b.startLocal);
    const endMin = parseHhMm(b.endLocal);
    if (startMin === null || endMin === null || minutesOfDay === null) continue;
    const inside = startMin <= endMin
      ? (minutesOfDay >= startMin && minutesOfDay <= endMin)
      : (minutesOfDay >= startMin || minutesOfDay <= endMin);
    if (inside) {
      active.push({
        boundaryId: b.boundaryId || b.boundary_id || 'boundary',
        title: b.title || 'Protected boundary',
        reason: b.reason || b.title || 'Protected personal boundary active.',
        timezone: tz,
        startLocal: b.startLocal,
        endLocal: b.endLocal,
      });
    }
  }
  return active;
}
/**
 * Reads calendar events strictly from canonical SSOT vaults:
 * - Present Calendar SSSS vault (`events/*.md`, excluding `google` / Apple projections)
 * - Jobs Calendar (/opt/jsn/vault/calendar or TR_JOBS_CALENDAR_DIR)
 * - Home Calendar (/opt/family-hub/vault or TR_HOME_CALENDAR_DIR)
 */
export function loadSsotCalendarEvents({
  calendarVaultDir = undefined,
  globalBrainDir = null,
  jobsCalendarDir = process.env.TR_JOBS_CALENDAR_DIR || '/opt/jsn/vault/calendar',
  homeCalendarDir = process.env.TR_HOME_CALENDAR_DIR || '/opt/family-hub/vault',
  injectedEvents = null,
} = {}) {
  if (Array.isArray(injectedEvents)) {
    return injectedEvents.map(ev => ({
      source: ev.source === 'home-calendar' ? 'home-calendar' : 'jobs-calendar',
      title: String(ev.title || 'Scheduled block'),
      startMs: parseIsoOrNull(ev.start),
      endMs: parseIsoOrNull(ev.end),
      start: ev.start,
      end: ev.end,
    })).filter(ev => ev.startMs !== null && ev.endMs !== null && ev.endMs > ev.startMs);
  }

  const events = [];
  const seenKeys = new Set();
  const pushEvent = (source, title, startMs, endMs) => {
    if (!startMs || !endMs || endMs <= startMs) return;
    const key = `${source}:${title}:${startMs}:${endMs}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    events.push({
      source,
      title,
      startMs,
      endMs,
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
    });
  };

  const vaultDir = calendarVaultDir === undefined ? resolveDefaultCalendarVaultDir(globalBrainDir) : calendarVaultDir;
  if (vaultDir && fs.existsSync(path.join(vaultDir, 'events'))) {
    let entries = [];
    try { entries = fs.readdirSync(path.join(vaultDir, 'events'), { withFileTypes: true }); } catch { entries = []; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      let raw;
      try { raw = fs.readFileSync(path.join(vaultDir, 'events', entry.name), 'utf8'); } catch { continue; }
      const calId = (parseFrontmatterField(raw, 'calendar_id') || '').toLowerCase();
      if (calId === 'google' || calId === 'apple' || calId === 'icloud') continue;
      const status = (parseFrontmatterField(raw, 'status') || 'confirmed').toLowerCase();
      if (status === 'cancelled') continue;
      const startMs = parseIsoOrNull(parseFrontmatterField(raw, 'starts_at') || parseFrontmatterField(raw, 'start'));
      const endMs = parseIsoOrNull(parseFrontmatterField(raw, 'ends_at') || parseFrontmatterField(raw, 'end'));
      const title = parseFrontmatterField(raw, 'title') || entry.name.replace(/\.md$/, '');
      const source = calId === 'home' || calId === 'family-hub' ? 'home-calendar' : 'jobs-calendar';
      pushEvent(source, title, startMs, endMs);
    }
  }

  const readDir = (dir, source) => {
    if (!dir || !fs.existsSync(dir)) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'calendar' || entry.name === 'events' || entry.name === 'schedule') {
          readDir(full, source);
        }
        continue;
      }
      if (!entry.isFile() || !/\.(md|json)$/i.test(entry.name)) continue;
      let raw;
      try { raw = fs.readFileSync(full, 'utf8'); } catch { continue; }
      if (entry.name.endsWith('.json')) {
        try {
          const parsed = JSON.parse(raw);
          const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.events) ? parsed.events : [parsed];
          for (const item of list) {
            const startMs = parseIsoOrNull(item?.start || item?.start_at || item?.startTime);
            const endMs = parseIsoOrNull(item?.end || item?.end_at || item?.endTime);
            pushEvent(source, String(item?.title || item?.summary || entry.name), startMs, endMs);
          }
        } catch { /* ignore malformed json */ }
      } else {
        const startMs = parseIsoOrNull(parseFrontmatterField(raw, 'starts_at') || parseFrontmatterField(raw, 'start') || parseFrontmatterField(raw, 'start_at') || parseFrontmatterField(raw, 'start_time'));
        const endMs = parseIsoOrNull(parseFrontmatterField(raw, 'ends_at') || parseFrontmatterField(raw, 'end') || parseFrontmatterField(raw, 'end_at') || parseFrontmatterField(raw, 'end_time'));
        const title = parseFrontmatterField(raw, 'title') || parseFrontmatterField(raw, 'summary') || (raw.match(/^#\s+(.+)$/m)?.[1] ?? entry.name).trim();
        pushEvent(source, title, startMs, endMs);
      }
    }
  };

  readDir(jobsCalendarDir, 'jobs-calendar');
  readDir(homeCalendarDir, 'home-calendar');
  return events.sort((a, b) => a.startMs - b.startMs);
}

export function analyzeCalendarWindow(events = [], {
  now = Date.now(),
  boundaries = [],
  ignoreBoundaries = false,
} = {}) {
  const nowMs = typeof now === 'number' ? now : Date.parse(now);
  const conflicts = [];
  for (let i = 0; i < events.length; i++) {
    for (let j = i + 1; j < events.length; j++) {
      const a = events[i];
      const b = events[j];
      if (a.source !== b.source && a.startMs < b.endMs && b.startMs < a.endMs) {
        conflicts.push({
          jobsEvent: a.source === 'jobs-calendar' ? a.title : b.title,
          homeEvent: a.source === 'home-calendar' ? a.title : b.title,
          overlapStart: new Date(Math.max(a.startMs, b.startMs)).toISOString(),
          overlapEnd: new Date(Math.min(a.endMs, b.endMs)).toISOString(),
        });
      }
    }
  }

  const activeBoundaries = evaluateActiveBoundaries(boundaries, nowMs);
  const protectedNow = !ignoreBoundaries && activeBoundaries.length > 0;
  const activeNow = events.find(ev => ev.startMs <= nowMs && ev.endMs > nowMs) || null;
  const upcoming = events.find(ev => ev.startMs > nowMs) || null;
  const openWindowMinutes = (protectedNow || activeNow)
    ? 0
    : upcoming
      ? Math.max(0, Math.round((upcoming.startMs - nowMs) / 60000))
      : 120;

  return {
    checkedAt: new Date(nowMs).toISOString(),
    sources: ['jobs-calendar', 'home-calendar'],
    busyNow: Boolean(activeNow) || protectedNow,
    ...(boundaries.length ? {
      protectedNow,
      activeBoundaries,
      protectionReason: protectedNow ? activeBoundaries.map(b => `${b.title}: ${b.reason}`).join(' ') : null,
    } : {}),
    activeEvent: activeNow ? { source: activeNow.source, title: activeNow.title, end: activeNow.end } : null,
    nextEvent: upcoming ? { source: upcoming.source, title: upcoming.title, start: upcoming.start } : null,
    openWindowMinutes,
    conflicts,
  };
}

function extractTaskId(text) {
  const match = String(text || '').match(/\b([A-Z][A-Z0-9_]{0,31}(?:-[A-Z0-9]{1,12}){1,4})\b/);
  return match ? match[1] : null;
}

function recIdFor(repo, project, taskText) {
  const hash = createHash('sha256').update(`${repo}:${project}:${taskText}`).digest('hex').slice(0, 8);
  return `rec-${String(repo).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${hash}`;
}

export function buildRecommendations(portfolioReport, {
  now = Date.now(),
  limit = 6,
  calendarVaultDir = undefined,
  globalBrainDir = null,
  jobsCalendarDir,
  homeCalendarDir,
  injectedEvents = null,
  injectedBoundaries = null,
  ignoreBoundaries = false,
  holdcoPriorities = undefined,
  learningsState = null,
  awaitingHumanRuns = [],
} = {}) {
  const events = loadSsotCalendarEvents({ calendarVaultDir, globalBrainDir, jobsCalendarDir, homeCalendarDir, injectedEvents });
  const boundaries = Array.isArray(injectedEvents) && injectedBoundaries === null && calendarVaultDir === undefined
    ? []
    : loadCalendarBoundaries({ calendarVaultDir, globalBrainDir, injectedBoundaries });
  const calendarWindow = analyzeCalendarWindow(events, { now, boundaries, ignoreBoundaries });
  const priorities = holdcoPriorities === undefined
    ? (Array.isArray(injectedEvents) ? null : loadHoldcoPriorities())
    : holdcoPriorities;

  const items = [];

  for (const run of awaitingHumanRuns || []) {
    items.push({
      id: `human-${run.runId}`,
      kind: 'human-intervention',
      recommendedAction: 'review',
      tier: 0,
      score: 200,
      repo: run.repo,
      project: run.project,
      taskId: run.taskId || null,
      title: `Needs your guidance: ${run.objective}`,
      whyNow: run.humanReason || 'Project Manager paused this run for human guidance or permission.',
      estimatedMinutes: 5,
      fitsCurrentWindow: true,
      runId: run.runId,
    });
  }

  const protectedCutoff = Boolean(calendarWindow.protectedNow);

  for (const repo of portfolioReport?.repositories || []) {
    if (repo.error) continue;
    const priority = repoPriority(repo.name, priorities);
    for (const project of repo.projects || []) {
      if (project.lane !== 'in-progress' || project.state !== 'ready' || project.issue) continue;
      const nextTask = String(project.tasks?.next || '').trim();
      if (!nextTask) continue;
      if (INTERNAL_NOISE_RE.test(nextTask)) continue;

      const envelope = estimateTaskEnvelope(learningsState, { repo: repo.name, taskText: nextTask });
      const estimatedMinutes = envelope.estimatedMinutes;
      const fitsCurrentWindow = protectedCutoff
        ? false
        : calendarWindow.openWindowMinutes === 0
          ? estimatedMinutes <= 15
          : estimatedMinutes <= calendarWindow.openWindowMinutes;
      const taskId = extractTaskId(nextTask);
      const score = priority.weight + (fitsCurrentWindow ? 12 : 0) + (project.tasks?.percent >= 70 ? 5 : 0);
      const windowNote = protectedCutoff
        ? ` · deferred (${calendarWindow.activeBoundaries[0]?.title || 'protected boundary active'})`
        : fitsCurrentWindow
          ? ` · fits your ${calendarWindow.openWindowMinutes}m open window`
          : '';

      items.push({
        id: recIdFor(repo.name, project.name, nextTask),
        kind: 'planned-task',
        recommendedAction: protectedCutoff ? 'defer-for-boundary' : 'execute',
        tier: priority.tier,
        tierLabel: priority.label,
        score,
        repo: repo.name,
        checkoutPath: repo.path,
        project: project.name,
        taskId,
        title: nextTask.replace(/\*\*/g, '').slice(0, 140),
        whyNow: `${priority.label} (${project.tasks?.percent ?? 0}% complete · ${project.tasks?.pending ?? 0} remaining)${windowNote}`,
        estimatedMinutes,
        ...(envelope.recommendedMaxTokens ? { recommendedMaxTokens: envelope.recommendedMaxTokens } : {}),
        ...(envelope.preferredRoute ? { preferredRoute: envelope.preferredRoute } : {}),
        estimationConfidence: envelope.confidence,
        fitsCurrentWindow,
      });
    }
  }

  items.sort((a, b) => b.score - a.score || a.repo.localeCompare(b.repo));

  return {
    ok: true,
    generatedAt: new Date(typeof now === 'number' ? now : Date.parse(now)).toISOString(),
    calendarWindow,
    calendarConflicts: calendarWindow.conflicts,
    topThree: items.slice(0, 3),
    recommendations: items.slice(0, Math.max(1, Number(limit) || 6)),
  };
}
