import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { appendHistory, mutateDoc } from './tracker-mutation.mjs';

// Lean living documents (PM-SLIM-01). The five project documents hold current
// truth; finished work moves to <project>/history/<KIND>.md as hashed blocks.
// Nothing is deleted. Every function except compactProject is pure.

export const DOC_KINDS = Object.freeze(['AUDIT', 'PRD', 'ARCHITECTURE', 'DEVELOPMENT_PLAN', 'PROJECT_TRACKER']);
export const DOC_BUDGETS = Object.freeze({
  PROJECT_TRACKER: 32 * 1024, DEVELOPMENT_PLAN: 24 * 1024, AUDIT: 24 * 1024, PRD: 24 * 1024, ARCHITECTURE: 24 * 1024,
});
export const DEFAULT_KEEP = 20;
export const ARCHIVED_HEADING = 'Archived (see history/)';

const ACTION_LOG_RE = /^(?:\d+\.\s+)?Action Log\s*#*$/i;
const VERIFY_RE = /verif|testing|quality gate|acceptance|readiness/i;
const TASK_ID_RE = /\b([A-Z][A-Z0-9_]{0,31}(?:-[A-Z0-9]{1,12}){1,4})\b/g;
const CHECKBOX_RE = /^\s*(?:[-+*]|\d+[.)])\s+\[([ xX/])\]\s+(.+?)\s*$/;
const ENTRY_RE = /^\s*(?:\|\s*|[-*]\s+(?:\*\*)?)\d{4}-\d{2}-\d{2}/;
const STRAY_LOG_RE = /^\s*[-*]\s+(?:\*\*)?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const MARKER_RE = /<!--\s*pm:archived-done\s+(\d+)\s*-->/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;

const sha = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
const isArchivedHeading = heading => heading.trim().toLowerCase() === ARCHIVED_HEADING.toLowerCase();
const uniq = values => [...new Set(values)];

export function estimateTokens(bytes) { return Math.ceil(bytes / 4); }

/** Bytes, budget and over-budget kinds for a set of document bodies keyed by kind. */
export function measureDocs(bodies = {}, budgets = DOC_BUDGETS) {
  const docs = {};
  const over = [];
  let bytes = 0;
  for (const kind of DOC_KINDS) {
    if (bodies[kind] == null) continue;
    const size = Buffer.byteLength(bodies[kind], 'utf8');
    const budget = budgets[kind] ?? DOC_BUDGETS[kind];
    docs[kind] = { bytes: size, budget };
    bytes += size;
    if (size > budget) over.push(kind);
  }
  return { bytes, tokens: estimateTokens(bytes), over, docs };
}

export function archivedDoneCount(text) {
  return Number(MARKER_RE.exec(text ?? '')?.[1] ?? 0);
}

/** The single-line verified-evidence rule shared with portfolio closure. */
export function entryHasEvidence(line) {
  const positive = text => /\b(pass(?:ed|ing)?|verif(?:ied|ication)|deployed|shipped|completed)\b/i.test(text)
    && !/\b(failed|unverified|pending|not verified)\b/i.test(text);
  const fields = String(line).split(/(?<!\\)\|/).slice(1, -1).map(field => field.trim());
  if (fields.length >= 5 && /^\d{4}-\d{2}-\d{2}/.test(fields[0]) && fields[4]) return positive(fields[3]);
  if (fields.length === 4 && /^\d{4}-\d{2}-\d{2}/.test(fields[0]) && fields[3]) return positive(fields[3]);
  if (/^\s*[-*]\s+(?:\*\*)?\d{4}-\d{2}-\d{2}/.test(line)) return positive(line);
  return false;
}

/** Fence-aware split into a preamble and level-2 sections. Joining all lines with \n is lossless. */
export function parseSections(text) {
  const lines = String(text ?? '').split('\n');
  const preamble = [];
  const sections = [];
  let fence;
  for (const line of lines) {
    const marker = line.match(FENCE_RE);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
    }
    const heading = !fence && !marker ? line.match(HEADING_RE) : null;
    if (heading && heading[1].length === 2) sections.push({ heading: heading[2].trim(), lines: [line] });
    else if (sections.length) sections.at(-1).lines.push(line);
    else preamble.push(line);
  }
  return { preamble, sections };
}

function scanSection(lines) {
  // Checkboxes and every heading inside one section, skipping fenced code.
  const boxes = [];
  const headings = [];
  let fence;
  for (const line of lines) {
    const marker = line.match(FENCE_RE);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = line.match(HEADING_RE);
    if (heading) { headings.push(heading[2]); continue; }
    const box = line.match(CHECKBOX_RE);
    if (box) boxes.push({ done: /^x$/i.test(box[1]), text: box[2] });
  }
  return { boxes, headings };
}

const idsIn = text => uniq([...String(text).matchAll(TASK_ID_RE)].map(match => match[1].toUpperCase()));

function trimTrailing(lines) {
  const out = [...lines];
  while (out.length && (!out.at(-1).trim() || /^\s*-{3,}\s*$/.test(out.at(-1)))) out.pop();
  return out;
}

function pushBlock(out, block) {
  while (out.length && !out.at(-1).trim()) out.pop();
  if (out.length) out.push('');
  out.push(...block);
}

function splitEntries(bodyLines) {
  const head = [];
  const entries = [];
  for (const line of bodyLines) {
    if (ENTRY_RE.test(line)) entries.push({ lines: [line] });
    else if (entries.length) entries.at(-1).lines.push(line);
    else head.push(line);
  }
  for (const entry of entries) entry.lines = trimTrailing(entry.lines);
  return { head, entries };
}

function historyBlock(kind, title, content, now) {
  const body = content.join('\n').trim();
  const hash = sha(`${kind}\n${body}`);
  return { sha: hash, title, text: `<!-- pm:block sha=${hash} archived=${now} -->\n### ${title}\n\n${body}` };
}

/** Task IDs in a tracker: every planned ID, and the IDs whose tasks are done or archived. */
export function trackerTaskIds(text) {
  const all = new Set();
  const done = new Set();
  for (const section of parseSections(text).sections) {
    if (ACTION_LOG_RE.test(section.heading)) continue;
    if (isArchivedHeading(section.heading)) {
      for (const id of idsIn(section.lines.slice(1).join('\n'))) { all.add(id); done.add(id); }
      continue;
    }
    for (const box of scanSection(section.lines).boxes) {
      const stripped = box.text
        .replace(/\([^()]*(?:\b(?:after|paths|verify)\s*:[^()]*)\)\s*$/i, '')
        .replace(/\[(?:after|paths|verify)\s*:[^\]]+\]/gi, '');
      for (const id of idsIn(stripped)) { all.add(id); if (box.done) done.add(id); }
    }
  }
  return { all, done };
}

function rebuild(preamble, sections, archivedStubs, marker, log) {
  const out = [...preamble];
  for (const section of sections) pushBlock(out, trimTrailing(section.lines));
  if (archivedStubs.length) {
    pushBlock(out, [`## ${ARCHIVED_HEADING}`, '', ...(marker ? [marker, ''] : []), ...archivedStubs]);
  }
  if (log) pushBlock(out, log);
  return `${out.join('\n').replace(/\s+$/, '')}\n`;
}

function existingArchive(sections) {
  const found = sections.find(section => isArchivedHeading(section.heading));
  if (!found) return { stubs: [], done: 0 };
  const stubs = trimTrailing(found.lines.slice(1)).filter(line => line.trim() && !MARKER_RE.test(line));
  return { stubs, done: archivedDoneCount(found.lines.join('\n')) };
}

/**
 * Compact a PROJECT_TRACKER: keep the newest `keep` Action Log entries (plus the newest
 * verified one), move fully checked non-verification sections to history, relocate stray
 * log bullets into the Action Log, and put the Action Log last.
 */
export function compactTracker(text, { keep = DEFAULT_KEEP, archiveSections = true, now = new Date().toISOString() } = {}) {
  const source = String(text ?? '');
  const { preamble, sections } = parseSections(source);
  const prior = existingArchive(sections);
  const kept = [];
  const moved = [];
  let logHeading = null;
  let logHead = null;
  let strays = 0;
  let logSections = 0;
  const entries = [];
  sections.forEach((section, index) => {
    if (isArchivedHeading(section.heading)) return;
    if (ACTION_LOG_RE.test(section.heading)) {
      logSections++;
      const split = splitEntries(section.lines.slice(1));
      if (logHeading === null) { logHeading = section.lines[0]; logHead = trimTrailing(split.head); }
      else if (split.head.some(line => line.trim() && !/^\s*\|/.test(line) && !/^\s*-{3,}\s*$/.test(line))) {
        entries.push({ lines: trimTrailing(split.head) });
      }
      entries.push(...split.entries);
      if (index !== sections.length - 1) logSections++;
      return;
    }
    const remaining = [];
    let fence;
    for (const line of section.lines) {
      const marker = line.match(FENCE_RE);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      }
      if (!fence && !marker && STRAY_LOG_RE.test(line)) { entries.push({ lines: [line] }); strays++; }
      else remaining.push(line);
    }
    const { boxes, headings } = scanSection(remaining);
    const finished = archiveSections && boxes.length > 0 && boxes.every(box => box.done)
      && ![section.heading, ...headings].some(heading => VERIFY_RE.test(heading));
    if (finished) moved.push({ heading: section.heading, lines: trimTrailing(remaining), done: boxes.length, ids: uniq(boxes.flatMap(box => idsIn(box.text))) });
    else kept.push({ heading: section.heading, lines: remaining });
  });

  let archivedEntries = [];
  let keptEntries = entries;
  if (entries.length > keep) {
    archivedEntries = entries.slice(0, entries.length - keep);
    keptEntries = entries.slice(entries.length - keep);
    if (!keptEntries.some(entry => entryHasEvidence(entry.lines[0]))) {
      const index = archivedEntries.findLastIndex(entry => entryHasEvidence(entry.lines[0]));
      if (index >= 0) keptEntries = [archivedEntries.splice(index, 1)[0], ...keptEntries];
    }
  }

  const unchanged = !moved.length && !archivedEntries.length && !strays && logSections <= 1;
  if (unchanged) return { next: source, changed: false, blocks: [], moved: [], archivedEntries: 0, strays: 0 };

  const blocks = moved.map(section => historyBlock('PROJECT_TRACKER', section.heading, section.lines.slice(1), now));
  const tableHead = (logHead ?? []).filter(line => /^\s*\|/.test(line));
  if (archivedEntries.length) {
    const first = archivedEntries[0].lines[0].match(/\d{4}-\d{2}-\d{2}[T\d:.Z-]*/)?.[0] ?? '';
    const last = archivedEntries.at(-1).lines[0].match(/\d{4}-\d{2}-\d{2}[T\d:.Z-]*/)?.[0] ?? '';
    const table = archivedEntries.some(entry => /^\s*\|/.test(entry.lines[0])) ? tableHead : [];
    blocks.push(historyBlock('PROJECT_TRACKER', `Action Log ${first} → ${last} (${archivedEntries.length} entries)`,
      [...table, ...archivedEntries.flatMap(entry => entry.lines)], now));
  }
  const stubs = [...prior.stubs, ...moved.map(section =>
    `- **${section.heading}** — ${section.done} done${section.ids.length ? ` (${section.ids.join(', ')})` : ''} → history/PROJECT_TRACKER.md`)];
  const doneTotal = prior.done + moved.reduce((sum, section) => sum + section.done, 0);
  const pointer = '> Older entries: [history/PROJECT_TRACKER.md](history/PROJECT_TRACKER.md)';
  let log = null;
  if (logHeading !== null || keptEntries.length) {
    const head = (logHead ?? []).filter(line => !line.includes('history/PROJECT_TRACKER.md'));
    const needsPointer = archivedEntries.length || (logHead ?? []).some(line => line.includes('history/PROJECT_TRACKER.md'));
    const body = [];
    let previous = null;
    for (const entry of keptEntries) {
      const table = /^\s*\|/.test(entry.lines[0]);
      if (previous !== null && previous !== table) body.push('');
      body.push(...entry.lines);
      previous = table;
    }
    log = [logHeading ?? '## Action Log', '', ...(needsPointer ? [pointer, ''] : []), ...trimTrailing(head), ...body];
    log = log.filter((line, index, all) => !(index > 0 && !line.trim() && !all[index - 1].trim()));
  }
  const next = rebuild(preamble, kept, stubs, doneTotal ? `<!-- pm:archived-done ${doneTotal} -->` : null, log);
  return { next, changed: next !== source, blocks, moved: moved.map(section => section.heading), archivedEntries: archivedEntries.length, strays };
}

/** Compact a DEVELOPMENT_PLAN: move sections whose tracker task IDs are all done. */
export function compactPlan(text, trackerIds, { now = new Date().toISOString() } = {}) {
  const source = String(text ?? '');
  const { preamble, sections } = parseSections(source);
  const prior = existingArchive(sections);
  const kept = [];
  const moved = [];
  for (const section of sections) {
    if (isArchivedHeading(section.heading)) continue;
    const { boxes, headings } = scanSection(section.lines);
    const ids = idsIn(section.lines.join('\n')).filter(id => trackerIds.all.has(id));
    const finished = ids.length > 0 && ids.every(id => trackerIds.done.has(id)) && !boxes.some(box => !box.done)
      && ![section.heading, ...headings].some(heading => VERIFY_RE.test(heading));
    if (finished) moved.push({ heading: section.heading, lines: trimTrailing(section.lines), ids });
    else kept.push(section);
  }
  if (!moved.length) return { next: source, changed: false, blocks: [], moved: [] };
  const blocks = moved.map(section => historyBlock('DEVELOPMENT_PLAN', section.heading, section.lines.slice(1), now));
  const stubs = [...prior.stubs, ...moved.map(section => `- **${section.heading}** — done (${section.ids.join(', ')}) → history/DEVELOPMENT_PLAN.md`)];
  const next = rebuild(preamble, kept, stubs, null, null);
  return { next, changed: next !== source, blocks, moved: moved.map(section => section.heading) };
}

/** Move named level-2 sections of any document to history, leaving one stub line each. */
export function archiveNamedSections(text, kind, names, { now = new Date().toISOString() } = {}) {
  const source = String(text ?? '');
  const wanted = names.map(name => String(name).trim().toLowerCase()).filter(Boolean);
  const { preamble, sections } = parseSections(source);
  const prior = existingArchive(sections);
  const kept = [];
  const moved = [];
  let log = null;
  for (const section of sections) {
    if (isArchivedHeading(section.heading)) continue;
    const heading = section.heading.toLowerCase();
    const hit = !ACTION_LOG_RE.test(section.heading) && wanted.some(name => heading === name || heading.startsWith(name));
    if (hit) moved.push({ heading: section.heading, lines: trimTrailing(section.lines) });
    else if (kind === 'PROJECT_TRACKER' && ACTION_LOG_RE.test(section.heading)) log = trimTrailing(section.lines);
    else kept.push(section);
  }
  const missing = wanted.filter(name => !moved.some(section => section.heading.toLowerCase().startsWith(name)));
  if (!moved.length) return { next: source, changed: false, blocks: [], moved: [], missing };
  let marker = prior.done;
  const stubs = [...prior.stubs, ...moved.map(section => {
    const boxes = scanSection(section.lines).boxes;
    if (kind === 'PROJECT_TRACKER') marker += boxes.filter(box => box.done).length;
    const ids = uniq(boxes.flatMap(box => idsIn(box.text)));
    return `- **${section.heading}** — archived${ids.length ? ` (${ids.join(', ')})` : ''} → history/${kind}.md`;
  })];
  const blocks = moved.map(section => historyBlock(kind, section.heading, section.lines.slice(1), now));
  const next = rebuild(preamble, kept, stubs, kind === 'PROJECT_TRACKER' && marker ? `<!-- pm:archived-done ${marker} -->` : null, log);
  return { next, changed: next !== source, blocks, moved: moved.map(section => section.heading), missing };
}

/** Column count of the Action Log table (0 for a bullet log or no log). */
export function actionLogColumns(text) {
  const section = parseSections(text).sections.find(item => ACTION_LOG_RE.test(item.heading));
  const header = section?.lines.find(line => /^\|\s*(?:UTC|Timestamp|Date)\s*\|/i.test(line));
  return header ? header.split('|').slice(1, -1).length : 0;
}

export function formatLogEntry(text, { timestamp, actor, action, outcome, verification }) {
  const esc = value => String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const columns = actionLogColumns(text);
  if (columns >= 5) return `| ${timestamp} | ${esc(actor)} | ${esc(action)} | ${esc(outcome)} | ${esc(verification)} |`;
  if (columns === 4) return `| ${timestamp} | ${esc(actor)} | ${esc(action)} | ${esc(verification)} |`;
  return `- ${timestamp} — ${actor}: ${action} (${verification})`;
}

/** Insert one entry at the end of the (first) Action Log section, or create the section at EOF. */
export function appendLogEntry(text, entry) {
  const source = String(text ?? '');
  const { preamble, sections } = parseSections(source);
  const index = sections.findIndex(section => ACTION_LOG_RE.test(section.heading));
  if (index < 0) return `${source.replace(/\s+$/, '')}\n\n## Action Log\n\n${entry}\n`;
  const section = sections[index];
  const content = trimTrailing(section.lines);
  const tail = section.lines.slice(content.length);
  const table = /^\s*\|/.test(entry);
  const last = content.at(-1) ?? '';
  const gap = content.length === 1 || (table !== /^\s*\|/.test(last)) ? [''] : [];
  section.lines = [...content, ...gap, entry, ...(index === sections.length - 1 ? [] : tail.length ? tail : [''])];
  const out = [...preamble, ...sections.flatMap(item => item.lines)].join('\n');
  return index === sections.length - 1 ? `${out.replace(/\s+$/, '')}\n` : out;
}

/** Insert a block above the Action Log (tracker appends belong to the plan, not the log). */
export function insertBeforeActionLog(text, block) {
  const source = String(text ?? '');
  const { preamble, sections } = parseSections(source);
  const index = sections.findIndex(section => ACTION_LOG_RE.test(section.heading));
  if (index < 0) return `${source.replace(/\s+$/, '')}\n\n${block}\n`;
  const before = [...preamble, ...sections.slice(0, index).flatMap(section => section.lines)];
  while (before.length && !before.at(-1).trim()) before.pop();
  const after = sections.slice(index).flatMap(section => section.lines);
  return [...before, '', block, '', ...after].join('\n');
}

const readText = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

class RetryCompaction extends Error {}

async function applyKind({ repoRoot, project, kind, compute, now }) {
  const file = project.suite?.[kind];
  for (let attempt = 0; attempt < 8; attempt++) {
    const before = readText(file);
    if (before == null) return null;
    const planned = compute(before);
    if (!planned.changed) return { kind, file, ...planned, beforeBytes: Buffer.byteLength(before), afterBytes: Buffer.byteLength(before) };
    await appendHistory(repoRoot, project.folder, kind, planned.blocks, { now });
    const written = new Set(planned.blocks.map(block => block.sha));
    try {
      const result = await mutateDoc(repoRoot, file, current => {
        const fresh = compute(current);
        if (fresh.blocks.some(block => !written.has(block.sha))) throw new RetryCompaction();
        return { next: fresh.next, result: { ...fresh, beforeBytes: Buffer.byteLength(current), afterBytes: Buffer.byteLength(fresh.next) } };
      });
      return { kind, file, ...result };
    } catch (error) {
      if (!(error instanceof RetryCompaction)) throw error;
    }
  }
  throw new Error(`${kind} kept changing during compaction; nothing lost, retry later.`);
}

function summarize(result) {
  if (!result) return null;
  const { kind, file, changed, moved = [], archivedEntries = 0, strays = 0, missing, beforeBytes, afterBytes, blocks = [] } = result;
  return { kind, file, changed, moved, archivedEntries, strays, ...(missing?.length ? { missing } : {}),
    beforeBytes, afterBytes, savedTokens: estimateTokens(Math.max(0, beforeBytes - afterBytes)), historyBlocks: blocks.length };
}

/**
 * Preview or apply compaction for one discovered project. `kinds` defaults to the
 * tracker and plan. `sections` with a single kind moves those named sections instead.
 */
export async function compactProject({ repoRoot, storageRoot = null, project, kinds = ['PROJECT_TRACKER', 'DEVELOPMENT_PLAN'], keep = DEFAULT_KEEP, sections = [], apply = false, now = new Date().toISOString() }) {
  const effectiveRoot = storageRoot || project?.storageRoot || repoRoot;
  const results = [];
  const order = DOC_KINDS.filter(kind => kinds.includes(kind)).sort((a, b) => (a === 'PROJECT_TRACKER' ? -1 : b === 'PROJECT_TRACKER' ? 1 : 0));
  for (const kind of order) {
    const compute = text => {
      if (sections.length) return archiveNamedSections(text, kind, sections, { now });
      if (kind === 'PROJECT_TRACKER') return compactTracker(text, { keep, now });
      if (kind === 'DEVELOPMENT_PLAN') return compactPlan(text, trackerTaskIds(readText(project.suite?.PROJECT_TRACKER) ?? ''), { now });
      return { next: text, changed: false, blocks: [], moved: [] };
    };
    if (apply) results.push(summarize(await applyKind({ repoRoot: effectiveRoot, project, kind, compute, now })));
    else {
      const before = readText(project.suite?.[kind]);
      if (before == null) continue;
      const planned = compute(before);
      results.push(summarize({ kind, file: project.suite[kind], ...planned, beforeBytes: Buffer.byteLength(before), afterBytes: Buffer.byteLength(planned.next) }));
    }
  }
  return results.filter(Boolean);
}
