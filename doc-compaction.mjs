import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { appendHistory, mutateDoc } from './tracker-mutation.mjs';

// Zero-bloat living documents (PM-SLIM-01 & PM-SLIM-02).
// The five live project documents hold current truth within fixed budgets;
// execution receipts, completed tasks, superseded sections, and older Action Log
// entries live in <project>/history/<KIND>.md as SHA-256 deduplicated SSSS VFS blocks.

export const DOC_KINDS = Object.freeze(['AUDIT', 'PRD', 'ARCHITECTURE', 'DEVELOPMENT_PLAN', 'PROJECT_TRACKER']);
export const DOC_BUDGETS = Object.freeze({
  PROJECT_TRACKER: 32 * 1024,
  DEVELOPMENT_PLAN: 24 * 1024,
  AUDIT: 24 * 1024,
  PRD: 24 * 1024,
  ARCHITECTURE: 24 * 1024,
});
export const DEFAULT_KEEP = 5;
export const MAX_ARCHIVED_STUBS = 15;
export const MAX_LIVE_LOG_FIELD_CHARS = 140;
export const ARCHIVED_HEADING = 'Archived (see history/)';

export const ACTION_LOG_RE = /^(?:\d+\.\s+)?Action Log(?:\s+continued)?\s*#*$/i;
const VERIFY_RE = /verif|testing|quality gate|acceptance|readiness/i;
const TASK_ID_RE = /\b([A-Z][A-Z0-9_]{0,31}(?:-[A-Z0-9]{1,12}){1,4})\b/g;
const CHECKBOX_RE = /^(\s*)(?:[-+*]|\d+[.)])\s+\[([ xX/])\]\s+(.+?)\s*$/;
const ENTRY_RE = /^\s*(?:\|\s*|[-*]\s+(?:\*\*)?)\d{4}-\d{2}-\d{2}/;
const STRAY_LOG_RE = /^\s*[-*]\s+(?:\*\*)?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const MARKER_RE = /<!--\s*pm:archived-done\s+(\d+)\s*-->/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const AUDIT_COMPLETE_RE = /^\s*(?:>\s*)?\**audit status\**\s*:\**\s*complete(?:\s|\*|$)/im;
const DEPLOY_MARKER_RE = /^[ \t]*(?:>[ \t]*)?(?:\*\*[ \t]*)?(?:deploy|deployment)(?:[ \t]*\*\*)?[ \t]*[:=][ \t]*(?:\*\*)?[ \t]*(.+?)[ \t]*\**[ \t]*$/im;
const DATED_DIARY_RE = /\b20\d{2}-\d{2}-\d{2}\b|\b\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+20\d{2}\b|\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:[–-]\d{1,2})?(?:,\s*20\d{2}|\b)/i;
const INLINE_CLOSURE_TAIL_RE = /\s+\*\((?:Closed|Verified|Completed)\b[\s\S]*?\)\*\s*$/i;

const sha = text => createHash('sha256').update(text).digest('hex').slice(0, 16);
const isArchivedHeading = heading => heading.trim().toLowerCase() === ARCHIVED_HEADING.toLowerCase();
const uniq = values => [...new Set(values)];

export function isDatedDiaryHeading(heading) {
  return DATED_DIARY_RE.test(String(heading ?? '').trim());
}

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
  if (fields.length >= 5 && /^\d{4}-\d{2}-\d{2}/.test(fields[0]) && fields[4]) return positive(fields[3]) || positive(fields[4]);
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
    if (box) boxes.push({ done: /^x$/i.test(box[2]), text: box[3] });
  }
  return { boxes, headings };
}

const cleanTaskTextForIds = text => String(text ?? '')
  .replace(INLINE_CLOSURE_TAIL_RE, '')
  .replace(/\([^()]*(?:\b(?:after|paths|verify)\s*:[^()]*)\)\s*$/i, '')
  .replace(/\[(?:after|paths|verify)\s*:[^\]]+\]/gi, '');

const primaryTaskIdInBox = text => {
  const cleaned = cleanTaskTextForIds(text);
  const head = cleaned.split(/\s+[—–-]\s+|\s*:\s+|\.\s+/)[0] || cleaned;
  const headIds = [...head.matchAll(TASK_ID_RE)].map(m => m[1].toUpperCase());
  if (headIds.length) return headIds;
  const first = cleaned.match(TASK_ID_RE);
  return first ? [first[0].toUpperCase()] : [];
};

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

export function historyBlock(kind, title, content, now = new Date().toISOString()) {
  const body = (Array.isArray(content) ? content.join('\n') : String(content ?? '')).trim();
  const hash = sha(`${kind}\n${title}\n${body}`);
  return { sha: hash, title, text: `<!-- pm:block sha=${hash} archived=${now} -->\n### ${title}\n\n${body}` };
}

export function buildLogReceiptBlock({
  timestamp,
  actor,
  action,
  outcome,
  verification,
  ticked = [],
  verifyReceipt = null,
}) {
  const ids = uniq(ticked.flatMap(t => primaryTaskIdInBox(t)));
  const title = `Receipt ${timestamp}${ids.length ? ` [${ids.join(', ')}]` : ''} — ${actor}`;
  const lines = [
    `- **Timestamp**: ${timestamp}`,
    `- **Actor**: ${actor}`,
    ...(ticked.length ? [`- **Completed Tasks (${ticked.length})**: ${ticked.join(' ; ')}`] : []),
    `- **Action**: ${action}`,
    `- **Outcome**: ${outcome}`,
    `- **Verification**: ${verification}`,
    ...(verifyReceipt?.summary ? [`- **Bound Gate Receipt**: ${verifyReceipt.summary}`] : []),
  ];
  return historyBlock('PROJECT_TRACKER', title, lines, timestamp);
}

export function buildReplacedSectionBlock(kind, heading, previousSectionText, now = new Date().toISOString()) {
  const lines = String(previousSectionText ?? '').split('\n');
  const body = lines[0]?.startsWith('## ') ? lines.slice(1) : lines;
  return historyBlock(kind, `${heading} (superseded revision)`, body, now);
}

/** Bound archived stub list so live docs remain O(1) in size while preserving every archived task ID. */
function boundArchivedStubs(stubs, kind, blocks, now) {
  const cleanStubs = stubs.filter(line => line && line.trim());
  if (cleanStubs.length <= MAX_ARCHIVED_STUBS) return cleanStubs;
  const keepCount = MAX_ARCHIVED_STUBS - 1;
  const overflow = cleanStubs.slice(0, cleanStubs.length - keepCount);
  const recent = cleanStubs.slice(cleanStubs.length - keepCount);
  blocks.push(historyBlock(kind, `Archived index rollup (${overflow.length} entries)`, overflow, now));
  const preservedIds = uniq(overflow.flatMap(line => idsIn(line)));
  const rollupLine = `- **Earlier archived items (${overflow.length} rolled up)** — archived${preservedIds.length ? ` (${preservedIds.join(', ')})` : ''} → history/${kind}.md`;
  return [rollupLine, ...recent];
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
      for (const id of primaryTaskIdInBox(box.text)) { all.add(id); if (box.done) done.add(id); }
    }
  }
  return { all, done };
}

function rebuild(preamble, sections, archivedStubs, marker, log) {
  const out = [...preamble];
  for (const section of sections) pushBlock(out, trimTrailing(section.lines));
  if (archivedStubs.length || marker) {
    pushBlock(out, [`## ${ARCHIVED_HEADING}`, '', ...(marker ? [marker, ''] : []), ...archivedStubs]);
  }
  if (log) pushBlock(out, log);
  return `${out.join('\n').replace(/\s+$/, '')}\n`;
}

function existingArchive(sections) {
  const found = sections.filter(section => isArchivedHeading(section.heading));
  if (!found.length) return { stubs: [], done: 0 };
  const stubs = found.flatMap(section =>
    trimTrailing(section.lines.slice(1)).filter(line => line.trim() && !MARKER_RE.test(line)));
  const done = found.reduce((sum, section) => sum + archivedDoneCount(section.lines.join('\n')), 0);
  return { stubs, done };
}

/**
 * Extract completed `- [x]` items from a mixed non-verification section, leaving open `- [ ]`
 * tasks and structural headings intact. Parent `- [x]` items with open child checkboxes stay.
 */
function extractDoneTasksFromMixedSection(lines) {
  const keptLines = [lines[0]];
  const removedLines = [];
  const removedIds = [];
  let removedDone = 0;
  let fence;
  let i = 1;
  while (i < lines.length) {
    const line = lines[i];
    const marker = line.match(FENCE_RE);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      keptLines.push(line);
      i++;
      continue;
    }
    if (fence) {
      keptLines.push(line);
      i++;
      continue;
    }
    const box = line.match(CHECKBOX_RE);
    if (!box || !/^x$/i.test(box[2])) {
      keptLines.push(line);
      i++;
      continue;
    }

    const baseIndent = box[1].length;
    let end = i + 1;
    let hasOpenChild = false;
    let childDoneBoxes = 0;
    while (end < lines.length) {
      const nextLine = lines[end];
      if (!nextLine.trim()) {
        // Look ahead past blank line only if indented continuation follows
        const afterBlank = lines[end + 1];
        if (afterBlank && afterBlank.trim() && (afterBlank.match(/^\s*/)?.[0].length ?? 0) > baseIndent && !HEADING_RE.test(afterBlank)) {
          end++;
          continue;
        }
        break;
      }
      if (HEADING_RE.test(nextLine) || FENCE_RE.test(nextLine)) break;
      const nextIndent = nextLine.match(/^\s*/)?.[0].length ?? 0;
      if (nextIndent <= baseIndent) break;
      const childBox = nextLine.match(CHECKBOX_RE);
      if (childBox) {
        if (!/^x$/i.test(childBox[2])) hasOpenChild = true;
        else childDoneBoxes++;
      }
      end++;
    }

    if (hasOpenChild) {
      keptLines.push(line);
      i++;
      continue;
    }

    const chunk = lines.slice(i, end);
    removedLines.push(...chunk);
    removedDone += 1 + childDoneBoxes;
    for (const chunkLine of chunk) {
      const cb = chunkLine.match(CHECKBOX_RE);
      if (cb && /^x$/i.test(cb[2])) {
        removedIds.push(...primaryTaskIdInBox(cb[3]));
      }
    }
    i = end;
  }
  return { keptLines, removedLines, removedDone, removedIds: uniq(removedIds) };
}

/** Trim bloated inline *(Closed ...)* narratives off live verification checkboxes while archiving full text. */
function slimVerificationCheckboxes(lines) {
  const nextLines = [];
  const fullArchived = [];
  let fence;
  for (const line of lines) {
    const marker = line.match(FENCE_RE);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      nextLines.push(line);
      continue;
    }
    if (!fence && line.length > 220 && CHECKBOX_RE.test(line) && INLINE_CLOSURE_TAIL_RE.test(line)) {
      fullArchived.push(line);
      nextLines.push(line.replace(INLINE_CLOSURE_TAIL_RE, ''));
      continue;
    }
    nextLines.push(line);
  }
  return { nextLines, fullArchived };
}

function slimOverlongLogLine(line) {
  if (line.length <= 340) return { line, trimmed: false };
  const hadEvidence = entryHasEvidence(line);
  const suffix = `${hadEvidence ? ' (verified' : ' ('} → history/PROJECT_TRACKER.md)`;
  if (/^\s*\|/.test(line)) {
    const cells = line.split(/(?<!\\)\|/).slice(1, -1).map(c => c.trim());
    if (cells.length >= 4) {
      const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
      const compactCells = cells.length >= 5
        ? [cells[0], clip(cells[1], 24), clip(cells[2], 95), clip(cells[3], 95), `${clip(cells[4], 70)}${hadEvidence && !entryHasEvidence(`| ${cells[0]} | a | b | ${clip(cells[3], 95)} | ${clip(cells[4], 70)} |`) ? ' · verified' : ''} → history/PROJECT_TRACKER.md`]
        : [cells[0], clip(cells[1], 24), clip(cells[2], 100), `${clip(cells[3], 90)}${hadEvidence ? ' · verified' : ''} → history/PROJECT_TRACKER.md`];
      return { line: `| ${compactCells.join(' | ')} |`, trimmed: true };
    }
  }
  const clipped = `${line.slice(0, 220).trimEnd()}…${suffix}`;
  return { line: clipped, trimmed: true };
}

/**
 * Compact a PROJECT_TRACKER:
 * - Move finished non-verification sections to history/PROJECT_TRACKER.md.
 * - Extract completed `- [x]` tasks from mixed sections into history/PROJECT_TRACKER.md + Archived stubs.
 * - Trim bloated inline closure paragraphs from verification checkboxes and overlong kept Action Log rows.
 * - Merge duplicate Action Logs (including `## Action Log continued`), keep newest `keep` (default 5) rows
 *   plus at least one verified row, relocate stray log bullets, bound archived stubs, and put Action Log last.
 */
export function compactTracker(text, {
  keep = DEFAULT_KEEP,
  budget = DOC_BUDGETS.PROJECT_TRACKER,
  archiveSections = true,
  archiveDoneItems = true,
  cleanDatedDiary = false,
  now = new Date().toISOString(),
} = {}) {
  const source = String(text ?? '');
  const sourceOverBudget = Buffer.byteLength(source, 'utf8') > budget;
  const { preamble, sections } = parseSections(source);
  const prior = existingArchive(sections);
  const kept = [];
  const moved = [];
  const mixedBlocks = [];
  const mixedStubs = [];
  let mixedDoneCount = 0;
  let slimmedVerifyCount = 0;
  let logHeading = null;
  let logHead = null;
  let strays = 0;
  let logSections = 0;
  const archiveSectionCount = sections.filter(s => isArchivedHeading(s.heading)).length;
  const entries = [];

  sections.forEach((section, index) => {
    if (isArchivedHeading(section.heading)) return;
    if (ACTION_LOG_RE.test(section.heading)) {
      logSections++;
      const split = splitEntries(section.lines.slice(1));
      if (logHeading === null) {
        logHeading = '## Action Log';
        logHead = trimTrailing(split.head);
      } else if (split.head.some(line => line.trim() && !/^\s*\|/.test(line) && !/^\s*-{3,}\s*$/.test(line))) {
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

    const { boxes } = scanSection(remaining);
    const isVerify = VERIFY_RE.test(section.heading);
    const finished = archiveSections && boxes.length > 0 && boxes.every(box => box.done) && !isVerify;
    if (finished) {
      moved.push({
        heading: section.heading,
        lines: trimTrailing(remaining),
        done: boxes.length,
        ids: uniq(boxes.flatMap(box => primaryTaskIdInBox(box.text))),
      });
      return;
    }

    const checklessHistorical = archiveSections
      && boxes.length === 0
      && !isVerify
      && (sourceOverBudget || cleanDatedDiary)
      && (isDatedDiaryHeading(section.heading) || /\b(superseded|historical|prior)\b/i.test(section.heading));
    if (checklessHistorical) {
      moved.push({
        heading: section.heading,
        lines: trimTrailing(remaining),
        done: 0,
        ids: [],
      });
      return;
    }

    if (!isVerify && archiveDoneItems && boxes.some(box => box.done) && boxes.some(box => !box.done)) {
      const extracted = extractDoneTasksFromMixedSection(remaining);
      if (extracted.removedDone > 0) {
        mixedDoneCount += extracted.removedDone;
        mixedBlocks.push(historyBlock('PROJECT_TRACKER', `${section.heading} (completed tasks)`, extracted.removedLines, now));
        mixedStubs.push(`- **${section.heading} (completed tasks)** — ${extracted.removedDone} done${extracted.removedIds.length ? ` (${extracted.removedIds.join(', ')})` : ''} → history/PROJECT_TRACKER.md`);
        kept.push({ heading: section.heading, lines: extracted.keptLines });
        return;
      }
    }

    if (isVerify) {
      const slimmed = slimVerificationCheckboxes(remaining);
      if (slimmed.fullArchived.length) {
        slimmedVerifyCount += slimmed.fullArchived.length;
        mixedBlocks.push(historyBlock('PROJECT_TRACKER', `${section.heading} (verification details)`, slimmed.fullArchived, now));
        kept.push({ heading: section.heading, lines: slimmed.nextLines });
        return;
      }
    }

    kept.push({ heading: section.heading, lines: remaining });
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

  const fullOverlongLogs = [];
  keptEntries = keptEntries.map(entry => {
    if (entry.lines.length === 1) {
      const slim = slimOverlongLogLine(entry.lines[0]);
      if (slim.trimmed) {
        fullOverlongLogs.push(entry.lines[0]);
        return { lines: [slim.line] };
      }
    }
    return entry;
  });

  const blocks = [
    ...moved.map(section => historyBlock('PROJECT_TRACKER', section.heading, section.lines.slice(1), now)),
    ...mixedBlocks,
  ];
  if (fullOverlongLogs.length) {
    blocks.push(historyBlock('PROJECT_TRACKER', `Action Log full receipts (${fullOverlongLogs.length})`, fullOverlongLogs, now));
  }

  const tableHead = (logHead ?? []).filter(line => /^\s*\|/.test(line));
  if (archivedEntries.length) {
    const first = archivedEntries[0].lines[0].match(/\d{4}-\d{2}-\d{2}[T\d:.Z-]*/)?.[0] ?? '';
    const last = archivedEntries.at(-1).lines[0].match(/\d{4}-\d{2}-\d{2}[T\d:.Z-]*/)?.[0] ?? '';
    const table = archivedEntries.some(entry => /^\s*\|/.test(entry.lines[0])) ? tableHead : [];
    blocks.push(historyBlock('PROJECT_TRACKER', `Action Log ${first} → ${last} (${archivedEntries.length} entries)`,
      [...table, ...archivedEntries.flatMap(entry => entry.lines)], now));
  }

  const rawStubs = [
    ...prior.stubs,
    ...moved.map(section => `- **${section.heading}** — ${section.done > 0 ? `${section.done} done` : 'archived'}${section.ids.length ? ` (${section.ids.join(', ')})` : ''} → history/PROJECT_TRACKER.md`),
    ...mixedStubs,
  ];
  const stubs = boundArchivedStubs(rawStubs, 'PROJECT_TRACKER', blocks, now);

  const unchanged = !moved.length
    && !mixedDoneCount
    && !slimmedVerifyCount
    && !fullOverlongLogs.length
    && !archivedEntries.length
    && !strays
    && logSections <= 1
    && archiveSectionCount <= 1
    && stubs.length === prior.stubs.length;

  if (unchanged) {
    return { next: source, changed: false, blocks: [], moved: [], archivedTasks: 0, archivedEntries: 0, strays: 0 };
  }

  const doneTotal = prior.done + moved.reduce((sum, section) => sum + section.done, 0) + mixedDoneCount;
  const pointer = '> Full receipts & history: [history/PROJECT_TRACKER.md](history/PROJECT_TRACKER.md)';
  let log = null;
  if (logHeading !== null || keptEntries.length) {
    const head = (logHead ?? []).filter(line => !line.includes('history/PROJECT_TRACKER.md'));
    const needsPointer = archivedEntries.length || fullOverlongLogs.length || (logHead ?? []).some(line => line.includes('history/PROJECT_TRACKER.md'));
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
  return {
    next,
    changed: next !== source,
    blocks,
    moved: moved.map(section => section.heading),
    archivedTasks: mixedDoneCount,
    archivedEntries: archivedEntries.length,
    strays,
  };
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
    const { boxes } = scanSection(section.lines);
    const ids = idsIn(section.lines.join('\n')).filter(id => trackerIds.all.has(id));
    const finished = ids.length > 0 && ids.every(id => trackerIds.done.has(id)) && !boxes.some(box => !box.done)
      && !VERIFY_RE.test(section.heading);
    if (finished) moved.push({ heading: section.heading, lines: trimTrailing(section.lines), ids });
    else kept.push(section);
  }
  const blocks = moved.map(section => historyBlock('DEVELOPMENT_PLAN', section.heading, section.lines.slice(1), now));
  const rawStubs = [...prior.stubs, ...moved.map(section => `- **${section.heading}** — done (${section.ids.join(', ')}) → history/DEVELOPMENT_PLAN.md`)];
  const stubs = boundArchivedStubs(rawStubs, 'DEVELOPMENT_PLAN', blocks, now);
  if (!moved.length && stubs.length === prior.stubs.length) return { next: source, changed: false, blocks: [], moved: [] };
  const next = rebuild(preamble, kept, stubs, null, null);
  return { next, changed: next !== source, blocks, moved: moved.map(section => section.heading) };
}

/**
 * Compact an over-budget or diary-bloated living spec document (AUDIT, PRD, ARCHITECTURE, DEVELOPMENT_PLAN)
 * into history/<KIND>.md while preserving open-task references, Audit Status: Complete, and Deploy markers.
 */
export function compactSpecDoc(text, kind, {
  budget = DOC_BUDGETS[kind] ?? 24 * 1024,
  trackerIds = { all: new Set(), done: new Set() },
  targetRatio = 0.72,
  cleanDatedDiary = false,
  now = new Date().toISOString(),
} = {}) {
  let working = String(text ?? '');
  const preBlocks = [];
  const preMoved = [];

  if (kind === 'DEVELOPMENT_PLAN') {
    const planRes = compactPlan(working, trackerIds, { now });
    if (planRes.changed) {
      working = planRes.next;
      preBlocks.push(...planRes.blocks);
      preMoved.push(...planRes.moved);
    }
  }

  const currentBytes = Buffer.byteLength(working, 'utf8');
  const openIds = new Set([...trackerIds.all].filter(id => !trackerIds.done.has(id)));
  const { preamble, sections } = parseSections(working);
  const nonArchiveSections = sections.filter(s => !isArchivedHeading(s.heading));
  const hasDatedDiary = cleanDatedDiary && nonArchiveSections.some(s => isDatedDiaryHeading(s.heading));

  if (currentBytes <= budget && !hasDatedDiary) {
    return { next: working, changed: working !== String(text ?? ''), blocks: preBlocks, moved: preMoved };
  }

  const prior = existingArchive(sections);
  const targetBytes = Math.min(budget, Math.floor(budget * targetRatio));

  // Protect sections referencing open tracker task IDs, plus keep at least 3 core undated/newest sections.
  const scored = nonArchiveSections.map((section, idx) => {
    const joined = section.lines.join('\n');
    const refsOpen = [...openIds].some(id => joined.includes(id));
    const dated = isDatedDiaryHeading(section.heading);
    const bytes = Buffer.byteLength(joined, 'utf8');
    return { section, idx, refsOpen, dated, bytes };
  });

  // Protected set: sections referencing open tasks + last 2 undated (or newest 2) active sections.
  const protectedIndices = new Set(scored.filter(s => s.refsOpen).map(s => s.idx));
  const undated = scored.filter(s => !s.dated);
  const anchorPool = undated.length >= 2 ? undated.slice(0, 3) : scored.slice(-2);
  for (const item of anchorPool) protectedIndices.add(item.idx);

  // Archive candidates: dated diary sections first, then older unprotected sections until within targetBytes.
  const archiveIndices = new Set();
  let projectedBytes = currentBytes;

  for (const item of scored) {
    if (protectedIndices.has(item.idx)) continue;
    if (item.dated && (cleanDatedDiary || projectedBytes > targetBytes)) {
      archiveIndices.add(item.idx);
      projectedBytes -= Math.max(0, item.bytes - 110);
    }
  }
  if (projectedBytes > targetBytes) {
    // Archive remaining unprotected sections (largest/historical first) until under targetBytes, keeping >=2 sections live.
    const remainingPool = scored
      .filter(s => !protectedIndices.has(s.idx) && !archiveIndices.has(s.idx))
      .sort((a, b) => a.idx - b.idx);
    for (const item of remainingPool) {
      if (nonArchiveSections.length - archiveIndices.size <= 2) break;
      if (projectedBytes <= targetBytes) break;
      archiveIndices.add(item.idx);
      projectedBytes -= Math.max(0, item.bytes - 110);
    }
  }
  // If still over budget because anchorPool held oversized sections, release non-open-task anchors except 1.
  if (projectedBytes > budget) {
    for (const item of scored) {
      if (archiveIndices.has(item.idx) || item.refsOpen) continue;
      if (nonArchiveSections.length - archiveIndices.size <= 1) break;
      if (projectedBytes <= targetBytes) break;
      archiveIndices.add(item.idx);
      projectedBytes -= Math.max(0, item.bytes - 110);
    }
  }

  const kept = [];
  const moved = [];
  scored.forEach(item => {
    if (archiveIndices.has(item.idx)) moved.push({ heading: item.section.heading, lines: trimTrailing(item.section.lines) });
    else kept.push({ heading: item.section.heading, lines: [...item.section.lines] });
  });

  // Preserve Audit Status: Complete and Deploy markers in preamble if only moved sections carried them.
  const nextPreamble = [...preamble];
  const keptAndPreambleText = [...nextPreamble, ...kept.flatMap(s => s.lines)].join('\n');
  if (kind === 'AUDIT' && !AUDIT_COMPLETE_RE.test(keptAndPreambleText) && AUDIT_COMPLETE_RE.test(working)) {
    nextPreamble.push('> **Audit Status**: Complete');
  }
  if (!DEPLOY_MARKER_RE.test(keptAndPreambleText)) {
    const deployHit = DEPLOY_MARKER_RE.exec(working);
    if (deployHit) nextPreamble.push(`> **Deploy**: ${deployHit[1].trim()}`);
  }

  const blocks = [...preBlocks, ...moved.map(s => historyBlock(kind, s.heading, s.lines.slice(1), now))];
  const rawStubs = [
    ...prior.stubs,
    ...moved.map(s => {
      const ids = uniq(idsIn(s.lines.join('\n')).filter(id => trackerIds.all.has(id)));
      return `- **${s.heading}** — archived${ids.length ? ` (${ids.join(', ')})` : ''} → history/${kind}.md`;
    }),
  ];
  const stubs = boundArchivedStubs(rawStubs, kind, blocks, now);
  let next = rebuild(nextPreamble, kept, stubs, null, null);

  // Monolithic section guard: if any kept section(s) alone push the document past budget,
  // archive their full bodies into history/<KIND>.md and retain a concise summary + pointer.
  if (Buffer.byteLength(next, 'utf8') > budget) {
    const bySize = kept
      .map((sec, idx) => ({ sec, idx, bytes: Buffer.byteLength(sec.lines.join('\n'), 'utf8') }))
      .filter(item => item.bytes > 2048)
      .sort((a, b) => b.bytes - a.bytes);
    for (const item of bySize) {
      if (Buffer.byteLength(next, 'utf8') <= budget) break;
      const fullBodyLines = trimTrailing(item.sec.lines.slice(1));
      if (!fullBodyLines.length) continue;
      const blk = historyBlock(kind, `${item.sec.heading} (full archive)`, fullBodyLines, now);
      blocks.push(blk);
      const excerpt = [];
      let excerptBytes = 0;
      for (const line of fullBodyLines) {
        if (!line.trim() || /^\s*\|[-:\s|]+\|\s*$/.test(line)) continue;
        const clipped = line.length > 180 ? `${line.slice(0, 179).trimEnd()}…` : line;
        if (excerpt.length >= 6 || excerptBytes + Buffer.byteLength(clipped, 'utf8') > 900) break;
        excerpt.push(clipped);
        excerptBytes += Buffer.byteLength(clipped, 'utf8');
      }
      const openRefIds = [...openIds].filter(id => fullBodyLines.some(l => l.includes(id)));
      if (openRefIds.length) {
        excerpt.push(`- Referenced open tracker tasks: ${openRefIds.join(', ')}`);
      }
      excerpt.push(`> Full section archived in [history/${kind}.md](history/${kind}.md) (\`sha=${blk.sha}\`).`);
      kept[item.idx] = { heading: item.sec.heading, lines: [item.sec.lines[0], '', ...excerpt] };
      if (!preMoved.includes(item.sec.heading) && !moved.some(m => m.heading === item.sec.heading)) {
        moved.push({ heading: `${item.sec.heading} (excerpted)`, lines: [] });
      }
      next = rebuild(nextPreamble, kept, stubs, null, null);
    }
  }

  return {
    next,
    changed: next !== String(text ?? ''),
    blocks,
    moved: [...preMoved, ...moved.map(s => s.heading)],
  };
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
  const blocks = moved.map(section => historyBlock(kind, section.heading, section.lines.slice(1), now));
  const rawStubs = [...prior.stubs, ...moved.map(section => {
    const boxes = scanSection(section.lines).boxes;
    if (kind === 'PROJECT_TRACKER') marker += boxes.filter(box => box.done).length;
    const ids = uniq(boxes.flatMap(box => primaryTaskIdInBox(box.text)));
    return `- **${section.heading}** — archived${ids.length ? ` (${ids.join(', ')})` : ''} → history/${kind}.md`;
  })];
  const stubs = boundArchivedStubs(rawStubs, kind, blocks, now);
  const next = rebuild(preamble, kept, stubs, kind === 'PROJECT_TRACKER' && marker ? `<!-- pm:archived-done ${marker} -->` : null, log);
  return { next, changed: next !== source, blocks, moved: moved.map(section => section.heading), missing };
}

/** Column count of the Action Log table (0 for a bullet log or no log). */
export function actionLogColumns(text) {
  const section = parseSections(text).sections.find(item => ACTION_LOG_RE.test(item.heading));
  const header = section?.lines.find(line => /^\|\s*(?:UTC|Timestamp|Date)\s*\|/i.test(line));
  return header ? header.split('|').slice(1, -1).length : 0;
}

function clipLiveField(value, maxChars = MAX_LIVE_LOG_FIELD_CHARS) {
  const clean = String(value ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return { text: clean, clipped: false };
  return { text: `${clean.slice(0, maxChars - 1).trimEnd()}…`, clipped: true };
}

export function formatLogEntry(text, { timestamp, actor, action, outcome, verification }) {
  const esc = value => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
  const hadPositiveEvidence = entryHasEvidence(`- ${timestamp} — ${actor}: ${action} (${outcome}; ${verification})`);
  const actClip = clipLiveField(action, 110);
  const outClip = clipLiveField(outcome, 110);
  const verClip = clipLiveField(verification, 100);
  const anyClipped = actClip.clipped || outClip.clipped || verClip.clipped;
  let verText = verClip.text;
  if (anyClipped) {
    if (hadPositiveEvidence && !/\b(pass(?:ed|ing)?|verif(?:ied|ication)|deployed|shipped|completed)\b/i.test(`${outClip.text} ${verText}`)) {
      verText = `${verText} · verified`;
    }
    verText = `${verText} → history/PROJECT_TRACKER.md`;
  }
  const columns = actionLogColumns(text);
  if (columns >= 5) return `| ${timestamp} | ${esc(actor)} | ${actClip.text} | ${outClip.text} | ${verText} |`;
  if (columns === 4) return `| ${timestamp} | ${esc(actor)} | ${actClip.text} | ${verText} |`;
  return `- ${timestamp} — ${esc(actor)}: ${actClip.text} (${verText})`;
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

/** Parse hashed blocks from <project>/history/<KIND>.md for fast CLI inspection. */
export function readHistoryBlocks(historyMarkdown, { search = '', task = '', limit = 20 } = {}) {
  const text = String(historyMarkdown ?? '');
  if (!text.trim()) return [];
  const rawBlocks = text.split(/(?=<!--\s*pm:block\s+)/g).filter(chunk => chunk.trim().startsWith('<!--'));
  const taskUpper = String(task || '').trim().toUpperCase();
  const searchLower = String(search || '').trim().toLowerCase();
  const parsed = [];
  for (const chunk of rawBlocks) {
    const meta = chunk.match(/^<!--\s*pm:block\s+sha=([^\s]+)\s+archived=([^\s]+)\s*-->\s*\n###\s+(.+?)\n([\s\S]*)$/);
    if (!meta) continue;
    const [, blockSha, archivedAt, title, body] = meta;
    const cleanBody = body.trim();
    if (taskUpper && !idsIn(`${title}\n${cleanBody}`).includes(taskUpper)) continue;
    if (searchLower && !`${title}\n${cleanBody}`.toLowerCase().includes(searchLower)) continue;
    parsed.push({ sha: blockSha, archivedAt, title: title.trim(), body: cleanBody });
  }
  const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Number(limit) : 20;
  return parsed.slice(-cap).reverse();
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
  const { kind, file, changed, moved = [], archivedTasks = 0, archivedEntries = 0, strays = 0, missing, beforeBytes, afterBytes, blocks = [] } = result;
  return {
    kind,
    file,
    changed,
    moved,
    archivedTasks,
    archivedEntries,
    strays,
    ...(missing?.length ? { missing } : {}),
    beforeBytes,
    afterBytes,
    savedTokens: estimateTokens(Math.max(0, beforeBytes - afterBytes)),
    historyBlocks: blocks.length,
  };
}

/**
 * Preview or apply compaction for one discovered project.
 * Supports all 5 document kinds when `kinds = DOC_KINDS` (or `--all-kinds` / `doctor --fix`),
 * moving completed sections, mixed-section finished tasks, and over-budget dated diary prose into history/<KIND>.md.
 */
export async function compactProject({
  repoRoot,
  storageRoot = null,
  project,
  kinds = ['PROJECT_TRACKER', 'DEVELOPMENT_PLAN'],
  keep = DEFAULT_KEEP,
  sections = [],
  cleanDatedDiary = false,
  apply = false,
  now = new Date().toISOString(),
}) {
  const effectiveRoot = storageRoot || project?.storageRoot || repoRoot;
  const results = [];
  const order = DOC_KINDS.filter(kind => kinds.includes(kind)).sort((a, b) => (a === 'PROJECT_TRACKER' ? -1 : b === 'PROJECT_TRACKER' ? 1 : 0));
  for (const kind of order) {
    const compute = text => {
      if (sections.length) return archiveNamedSections(text, kind, sections, { now });
      if (kind === 'PROJECT_TRACKER') return compactTracker(text, { keep, cleanDatedDiary, now });
      const trackerIds = trackerTaskIds(readText(project.suite?.PROJECT_TRACKER) ?? '');
      if (kind === 'DEVELOPMENT_PLAN' && !cleanDatedDiary && Buffer.byteLength(text, 'utf8') <= DOC_BUDGETS.DEVELOPMENT_PLAN) {
        return compactPlan(text, trackerIds, { now });
      }
      return compactSpecDoc(text, kind, {
        budget: DOC_BUDGETS[kind] ?? 24 * 1024,
        trackerIds,
        cleanDatedDiary,
        now,
      });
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
