import path from 'node:path';
import { FileSystemVfs, VfsConflictError } from '@gregiteen/ssss-cli/vfs';

const ALLOWED_TRACKER_RE = /^(?:docs\/projects|project-docs)\/in-progress\/.+(?:^|[\/_])(?:PROJECT_)?TRACKER\.md$/i;
const ALLOWED_DOC_RE = /^(?:docs\/projects|project-docs)\/in-progress\/.+(?:^|[\/_])(?:AUDIT|PRD|ARCHITECTURE|DEVELOPMENT_PLAN|DEV_PLAN|PROJECT_)?(?:TRACKER\.md|(?:AUDIT|PRD|ARCHITECTURE|DEVELOPMENT_PLAN)\.md)$/i;
const ALLOWED_HISTORY_FOLDER_RE = /^(?:docs\/projects|project-docs)\/in-progress\/[^/]+$/;

// All Project Manager writers share the SSSS VFS lock and compare the content
// version before replacing a tracker. A losing writer re-applies its mutation
// to the newest bytes instead of overwriting a successful concurrent entry.
export async function mutateTracker(storageRoot, target, transform, { maxAttempts = 32 } = {}) {
  const vfs = new FileSystemVfs(storageRoot, { createRoot: false });
  const relative = path.relative(vfs.root, target).split(path.sep).join('/');
  if (!ALLOWED_TRACKER_RE.test(relative)) {
    throw new Error('Tracker mutation requires a canonical active project tracker.');
  }
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const current = await vfs.read(relative);
    if (!current) throw new Error('Project tracker disappeared during mutation.');
    const { next, result } = transform(current.bytes.toString('utf8'));
    try {
      await vfs.writeAtomic(relative, next, { version: current.version });
      return result;
    } catch (error) {
      if (!(error instanceof VfsConflictError)) throw error;
      if (attempt + 1 === maxAttempts) throw new Error('Project tracker is changing concurrently; no update committed.', { cause: error });
    }
  }
}

const HISTORY_KINDS = new Set(['AUDIT', 'PRD', 'ARCHITECTURE', 'DEVELOPMENT_PLAN', 'PROJECT_TRACKER']);

/**
 * Append hashed blocks to <project>/history/<KIND>.md (append-only, CAS). A block whose
 * `sha=` marker already exists is skipped, so a repeated or retried compaction never
 * duplicates history. Returns the counts written and skipped.
 */
export async function appendHistory(storageRoot, folder, kind, blocks, { maxAttempts = 32 } = {}) {
  if (!blocks?.length) return { written: 0, skipped: 0 };
  if (!HISTORY_KINDS.has(kind)) throw new Error(`Unknown project document kind ${kind}.`);
  const vfs = new FileSystemVfs(storageRoot, { createRoot: false });
  const folderRel = path.relative(vfs.root, folder).split(path.sep).join('/');
  if (!ALLOWED_HISTORY_FOLDER_RE.test(folderRel)) {
    throw new Error('History writes require a canonical active project folder under docs/projects/in-progress/ or project-docs/in-progress/.');
  }
  const relative = `${folderRel}/history/${kind}.md`;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const current = await vfs.read(relative);
    let text = current ? current.bytes.toString('utf8')
      : `# ${path.basename(folderRel)} — ${kind} history\n\nAppend-only. Project Manager moves finished sections and old Action Log entries here. Live work stays in the project document.\n`;
    let written = 0;
    let skipped = 0;
    for (const block of blocks) {
      if (text.includes(`sha=${block.sha}`)) { skipped++; continue; }
      text = `${text.replace(/\s+$/, '')}\n\n${block.text}\n`;
      written++;
    }
    if (!written) return { written, skipped, file: relative };
    try {
      await vfs.writeAtomic(relative, text, current ? { version: current.version } : { ifAbsent: true });
      return { written, skipped, file: relative };
    } catch (error) {
      if (!(error instanceof VfsConflictError)) throw error;
      if (attempt + 1 === maxAttempts) throw new Error('Project history is changing concurrently; no update committed.', { cause: error });
    }
  }
}

/** The same CAS write for any of the five project documents (never a rival copy). */
export async function mutateDoc(storageRoot, target, transform, { maxAttempts = 32 } = {}) {
  const vfs = new FileSystemVfs(storageRoot, { createRoot: false });
  const relative = path.relative(vfs.root, target).split(path.sep).join('/');
  if (!ALLOWED_DOC_RE.test(relative)) {
    throw new Error('Project document mutation requires a canonical active project document under docs/projects/in-progress/ or project-docs/in-progress/.');
  }
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const current = await vfs.read(relative);
    if (!current) throw new Error('Project document disappeared during mutation.');
    const { next, result } = transform(current.bytes.toString('utf8'));
    try {
      await vfs.writeAtomic(relative, next, { version: current.version });
      return result;
    } catch (error) {
      if (!(error instanceof VfsConflictError)) throw error;
      if (attempt + 1 === maxAttempts) throw new Error('Project document is changing concurrently; no update committed.', { cause: error });
    }
  }
}
