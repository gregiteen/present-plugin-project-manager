import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const INTERNAL_NOISE_RE = /\b(code review|human review|status update|status dump|weekly scorecard|read-only audit|documentation-only)\b/i;

const PRESENT_CORE_REPOS = new Set([
  'total-recall',
  'tr-plugin-vibebrain-remote',
  'total-recall-store',
  'tr-plugin-project-manager',
]);

const PLATFORM_REVENUE_ORDER = [
  'ssss',
  'gro-crm',
  'gro-automation',
  'festech.live',
  'mgr',
  'hunter-graham-band',
  'portfolio-site',
];

function repoPriority(repoName) {
  const lower = String(repoName || '').toLowerCase();
  if (lower === 'total-recall') return { tier: 1, weight: 120, label: 'Present Core' };
  if (lower === 'tr-plugin-vibebrain-remote' || lower === 'present-home') return { tier: 1, weight: 115, label: 'Present Home' };
  if (lower === 'total-recall-store') return { tier: 1, weight: 110, label: 'Present Store' };
  if (lower === 'tr-plugin-project-manager') return { tier: 1, weight: 105, label: 'Present Project Manager' };
  if (PRESENT_CORE_REPOS.has(lower) || lower.startsWith('tr-plugin-')) return { tier: 1, weight: 95, label: 'Present Plugin' };
  const tier2Idx = PLATFORM_REVENUE_ORDER.indexOf(lower);
  if (tier2Idx >= 0) return { tier: 2, weight: 70 - tier2Idx, label: 'Platform & Revenue' };
  return { tier: 3, weight: 30, label: 'Active Project' };
}

function parseIsoOrNull(value) {
  if (!value) return null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Reads calendar events strictly from the two SSOT vaults:
 * - Jobs Calendar (/opt/jsn/vault/calendar or TR_JOBS_CALENDAR_DIR)
 * - Home Calendar (/opt/family-hub/vault or TR_HOME_CALENDAR_DIR)
 * NEVER pulls from Apple/Mac Calendar or Google Calendar projections.
 */
export function loadSsotCalendarEvents({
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
            if (startMs && endMs && endMs > startMs) {
              events.push({ source, title: String(item.title || item.summary || entry.name), startMs, endMs, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() });
            }
          }
        } catch { /* ignore malformed json */ }
      } else {
        const startMatch = raw.match(/^(?:start|start_at|start_time)\s*:\s*["']?([^\n"']+)["']?$/im);
        const endMatch = raw.match(/^(?:end|end_at|end_time)\s*:\s*["']?([^\n"']+)["']?$/im);
        const titleMatch = raw.match(/^(?:title|summary)\s*:\s*["']?([^\n"']+)["']?$/im) || raw.match(/^#\s+(.+)$/m);
        const startMs = parseIsoOrNull(startMatch?.[1]);
        const endMs = parseIsoOrNull(endMatch?.[1]);
        if (startMs && endMs && endMs > startMs) {
          events.push({ source, title: String(titleMatch?.[1] || entry.name).trim(), startMs, endMs, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() });
        }
      }
    }
  };

  readDir(jobsCalendarDir, 'jobs-calendar');
  readDir(homeCalendarDir, 'home-calendar');
  return events.sort((a, b) => a.startMs - b.startMs);
}

export function analyzeCalendarWindow(events = [], { now = Date.now() } = {}) {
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

  const activeNow = events.find(ev => ev.startMs <= nowMs && ev.endMs > nowMs) || null;
  const upcoming = events.find(ev => ev.startMs > nowMs) || null;
  const openWindowMinutes = activeNow
    ? 0
    : upcoming
      ? Math.max(0, Math.round((upcoming.startMs - nowMs) / 60000))
      : 120;

  return {
    checkedAt: new Date(nowMs).toISOString(),
    sources: ['jobs-calendar', 'home-calendar'],
    busyNow: Boolean(activeNow),
    activeEvent: activeNow ? { source: activeNow.source, title: activeNow.title, end: activeNow.end } : null,
    nextEvent: upcoming ? { source: upcoming.source, title: upcoming.title, start: upcoming.start } : null,
    openWindowMinutes,
    conflicts,
  };
}

function estimateMinutes(taskText) {
  const lower = String(taskText || '').toLowerCase();
  if (/\b(deploy|verify|gate|release|smoke)\b/.test(lower)) return 15;
  if (/\b(fix|rename|update|wire|add)\b/.test(lower)) return 25;
  return 40;
}

function extractTaskId(text) {
  const match = String(text || '').match(/\b([A-Z][A-Z0-9_]{0,31}(?:-[A-Z0-9]{1,12}){1,4})\b/);
  return match ? match[1] : null;
}

function recIdFor(repo, project, taskText) {
  const hash = createHash('sha256').update(`${repo}:${project}:${taskText}`).digest('hex').slice(0, 8);
  return `rec-${String(repo).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${hash}`;
}

/**
 * Generates Present-first, calendar-aware, intervention-only recommendations
 * across all registered repositories.
 * Excludes code reviews, status dumps, and archived/completed/blocked noise.
 */
export function buildRecommendations(portfolioReport, {
  now = Date.now(),
  limit = 6,
  jobsCalendarDir,
  homeCalendarDir,
  injectedEvents = null,
  awaitingHumanRuns = [],
} = {}) {
  const events = loadSsotCalendarEvents({ jobsCalendarDir, homeCalendarDir, injectedEvents });
  const calendarWindow = analyzeCalendarWindow(events, { now });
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

  for (const repo of portfolioReport?.repositories || []) {
    if (repo.error) continue;
    const priority = repoPriority(repo.name);
    for (const project of repo.projects || []) {
      if (project.lane !== 'in-progress' || project.state !== 'ready' || project.issue) continue;
      const nextTask = String(project.tasks?.next || '').trim();
      if (!nextTask) continue;
      if (INTERNAL_NOISE_RE.test(nextTask)) continue;

      const estimatedMinutes = estimateMinutes(nextTask);
      const fitsCurrentWindow = calendarWindow.openWindowMinutes === 0
        ? estimatedMinutes <= 15
        : estimatedMinutes <= calendarWindow.openWindowMinutes;
      const taskId = extractTaskId(nextTask);
      const score = priority.weight + (fitsCurrentWindow ? 12 : 0) + (project.tasks?.percent >= 70 ? 5 : 0);

      items.push({
        id: recIdFor(repo.name, project.name, nextTask),
        kind: 'planned-task',
        recommendedAction: 'execute',
        tier: priority.tier,
        tierLabel: priority.label,
        score,
        repo: repo.name,
        checkoutPath: repo.path,
        project: project.name,
        taskId,
        title: nextTask.replace(/\*\*/g, '').slice(0, 140),
        whyNow: `${priority.label} (${project.tasks?.percent ?? 0}% complete · ${project.tasks?.pending ?? 0} remaining)${fitsCurrentWindow ? ` · fits your ${calendarWindow.openWindowMinutes}m open window` : ''}`,
        estimatedMinutes,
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
