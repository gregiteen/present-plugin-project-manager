import fs from 'node:fs';
import path from 'node:path';
import { compactPlan, compactSpecDoc, compactTracker, DOC_BUDGETS, DOC_KINDS, estimateTokens, measureDocs, parseSections, trackerTaskIds } from './doc-compaction.mjs';
import { analyzeTaskGraph } from './task-graph.mjs';
import { detectContextBloatFindings } from './cto-learnings.mjs';

const ACTION_LOG_RE = /^(?:\d+\.\s+)?Action Log(?:\s+continued)?\s*#*$/i;
const CHECKBOX_RE = /^\s*(?:[-+*]|\d+[.)])\s+\[([ xX/])\]\s+/;
const STRAY_LOG_RE = /^\s*[-*]\s+(?:\*\*)?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;

function readSafe(filePath) {
  if (!filePath) return null;
  try { return fs.readFileSync(filePath, 'utf8'); } catch { return null; }
}

function hasBoxesOutsideFence(lines) {
  let fence;
  for (const line of lines) {
    const marker = line.match(FENCE_RE);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (!fence && CHECKBOX_RE.test(line)) return true;
  }
  return false;
}

function countStraysOutsideFence(lines) {
  let fence;
  let count = 0;
  for (const line of lines) {
    const marker = line.match(FENCE_RE);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (!fence && STRAY_LOG_RE.test(line)) count++;
  }
  return count;
}

/**
 * Audits one project's 5-document suite for budget bloat, structural corruption
 * (tasks placed after Action Log, stray log bullets, duplicate Action Logs),
 * task-graph errors (cycles, unknown `after:`, missing completed `verify:` files),
 * and closure readiness gaps.
 */
export function auditProjectHealth({ repo, project, budgets = DOC_BUDGETS, learningsState = null }) {
  const bodies = {};
  for (const kind of DOC_KINDS) {
    const text = readSafe(project.suite?.[kind]);
    if (text != null) bodies[kind] = text;
  }
  const budget = measureDocs(bodies, budgets);
  const findings = [];

  if (project.missing?.length) {
    findings.push({
      severity: 'error',
      code: 'missing-documents',
      fixable: false,
      message: `Missing canonical document(s): ${project.missing.join(', ')}`,
    });
  }

  for (const kind of budget.over) {
    const info = budget.docs[kind];
    findings.push({
      severity: 'warn',
      code: 'over-budget',
      kind,
      fixable: true,
      message: `${kind} is ${(info.bytes / 1024).toFixed(1)} KB (budget ${(info.budget / 1024).toFixed(0)} KB · ~${estimateTokens(info.bytes)} tok)`,
    });
  }

  for (const [kind, text] of Object.entries(bodies)) {
    const { sections } = parseSections(text);
    const seenHeadings = new Map();
    for (const sec of sections) {
      const norm = sec.heading.trim().toLowerCase();
      if (!norm || ACTION_LOG_RE.test(sec.heading)) continue;
      seenHeadings.set(norm, (seenHeadings.get(norm) ?? 0) + 1);
    }
    for (const [norm, count] of seenHeadings.entries()) {
      if (count > 1) {
        findings.push({
          severity: 'warn',
          code: 'duplicate-section-heading',
          kind,
          fixable: false,
          message: `${kind} contains ${count} duplicate '## ${norm}' sections.`,
        });
      }
    }
  }

  const trackerText = bodies.PROJECT_TRACKER ?? '';
  let compactableBytes = 0;
  if (trackerText) {
    const { sections } = parseSections(trackerText);
    const logIndices = sections
      .map((s, idx) => (ACTION_LOG_RE.test(s.heading) ? idx : -1))
      .filter(idx => idx >= 0);

    if (logIndices.length > 1) {
      findings.push({
        severity: 'warn',
        code: 'duplicate-action-log',
        fixable: true,
        message: `PROJECT_TRACKER has ${logIndices.length} '## Action Log' sections; compact merges them cleanly.`,
      });
    }

    if (logIndices.length >= 1) {
      const firstLog = logIndices[0];
      const postLogTaskSections = sections
        .slice(firstLog + 1)
        .filter(s => !ACTION_LOG_RE.test(s.heading) && hasBoxesOutsideFence(s.lines));
      if (postLogTaskSections.length) {
        findings.push({
          severity: 'error',
          code: 'tasks-after-action-log',
          fixable: true,
          message: `${postLogTaskSections.length} task section(s) appear AFTER '## Action Log' (${postLogTaskSections.map(s => s.heading).join(', ')}); Action Log must be last.`,
        });
      }
    }

    let strays = 0;
    for (const sec of sections) {
      if (!ACTION_LOG_RE.test(sec.heading)) strays += countStraysOutsideFence(sec.lines);
    }
    if (strays > 0) {
      findings.push({
        severity: 'warn',
        code: 'stray-log-entries',
        fixable: true,
        message: `${strays} timestamped Action Log bullet(s) sit outside '## Action Log'.`,
      });
    }

    const dryTracker = compactTracker(trackerText);
    if (dryTracker.changed) {
      const saved = Math.max(0, Buffer.byteLength(trackerText, 'utf8') - Buffer.byteLength(dryTracker.next, 'utf8'));
      compactableBytes += saved;
      if (saved > 512) {
        findings.push({
          severity: 'info',
          code: 'compactable-tracker',
          fixable: true,
          message: `Tracker can archive ${dryTracker.moved.length} completed section(s) and ${dryTracker.archivedEntries} old log row(s) (~${estimateTokens(saved)} tok saved).`,
        });
      }
    }

    const tIds = trackerTaskIds(trackerText);
    if (bodies.DEVELOPMENT_PLAN) {
      const planBudget = budgets.DEVELOPMENT_PLAN ?? DOC_BUDGETS.DEVELOPMENT_PLAN;
      const dryPlan = Buffer.byteLength(bodies.DEVELOPMENT_PLAN, 'utf8') > planBudget
        ? compactSpecDoc(bodies.DEVELOPMENT_PLAN, 'DEVELOPMENT_PLAN', { budget: planBudget, trackerIds: tIds })
        : compactPlan(bodies.DEVELOPMENT_PLAN, tIds);
      if (dryPlan.changed) {
        const saved = Math.max(0, Buffer.byteLength(bodies.DEVELOPMENT_PLAN, 'utf8') - Buffer.byteLength(dryPlan.next, 'utf8'));
        compactableBytes += saved;
        if (saved > 256) {
          findings.push({
            severity: 'info',
            code: 'compactable-plan',
            fixable: true,
            message: `DEVELOPMENT_PLAN can archive ${dryPlan.moved.length} completed/superseded section(s) (~${estimateTokens(saved)} tok saved).`,
          });
        }
      }
    }
    for (const specKind of ['AUDIT', 'PRD', 'ARCHITECTURE']) {
      const specBody = bodies[specKind];
      const specBudget = budgets[specKind] ?? DOC_BUDGETS[specKind];
      if (!specBody || Buffer.byteLength(specBody, 'utf8') <= specBudget) continue;
      const drySpec = compactSpecDoc(specBody, specKind, { budget: specBudget, trackerIds: tIds });
      if (drySpec.changed) {
        const saved = Math.max(0, Buffer.byteLength(specBody, 'utf8') - Buffer.byteLength(drySpec.next, 'utf8'));
        compactableBytes += saved;
      }
    }

    const graph = analyzeTaskGraph(trackerText);
    for (const cycle of graph.cycles) {
      findings.push({
        severity: 'error',
        code: 'task-cycle',
        fixable: false,
        message: `Task dependency cycle detected: ${cycle.join(' -> ')}`,
      });
    }
    for (const unk of graph.unknownDeps) {
      findings.push({
        severity: 'warn',
        code: 'unknown-dependency',
        fixable: false,
        message: `Task ${unk.taskId} (line ${unk.line}) depends on unknown task ID '${unk.missingDep}'.`,
      });
    }
    if (repo?.path) {
      for (const task of graph.tasks) {
        if (!task.done || !task.verify?.length) continue;
        for (const target of task.verify) {
          if (/^npm\s+/i.test(target) || target.includes('*')) continue;
          const candidate = path.resolve(repo.path, target);
          if (!fs.existsSync(candidate)) {
            findings.push({
              severity: 'warn',
              code: 'missing-verify-file',
              fixable: false,
              message: `Completed task ${task.id ?? `line-${task.line}`} cites missing verify file '${target}'.`,
            });
          }
        }
      }
    }
  }

  if (project.lane === 'in-progress') {
    if (!project.deployment?.decision) {
      findings.push({
        severity: 'warn',
        code: 'missing-deploy-decision',
        fixable: false,
        message: `No 'Deploy: required | none | authorized hold — <reason>' declaration found in project docs.`,
      });
    }
    if ((project.tasks?.total ?? 0) > 0 && project.tasks?.pending === 0 && (project.verificationGaps?.length ?? 0) === 0) {
      findings.push({
        severity: 'info',
        code: 'ready-to-complete',
        fixable: false,
        message: `All ${project.tasks.total} tasks are checked and verified; project is ready to move to docs/projects/completed/.`,
      });
    }
  }

  if (learningsState && repo?.name) {
    findings.push(...detectContextBloatFindings(learningsState, repo.name));
  }

  // Plugin skill & Home UI parity check when the repository is a Present plugin.
  if (repo?.path) {
    const manifestPath = path.join(repo.path, 'plugin.json');
    if (fs.existsSync(manifestPath)) {
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const skills = Array.isArray(manifest?.skills) ? manifest.skills : [];
        if (!skills.length) {
          findings.push({
            severity: 'warn',
            code: 'plugin-skill-missing',
            fixable: false,
            message: `Plugin manifest declares no skills[] entries; every plugin must ship and maintain its own SKILL.md.`,
          });
        } else {
          let corpus = '';
          let missingSkill = false;
          for (const s of skills) {
            const rel = typeof s?.path === 'string' ? s.path.trim() : '';
            const full = rel ? path.resolve(repo.path, rel) : null;
            if (!full || !fs.existsSync(full)) {
              missingSkill = true;
              continue;
            }
            const content = fs.readFileSync(full, 'utf8');
            corpus += content + '\n';
            const refDir = path.join(path.dirname(full), 'references');
            if (fs.existsSync(refDir) && fs.statSync(refDir).isDirectory()) {
              for (const rf of fs.readdirSync(refDir).filter(f => f.endsWith('.md'))) {
                corpus += fs.readFileSync(path.join(refDir, rf), 'utf8') + '\n';
              }
            }
          }
          if (missingSkill) {
            findings.push({
              severity: 'warn',
              code: 'plugin-skill-missing',
              fixable: false,
              message: `One or more declared manifest.skills files are missing on disk.`,
            });
          } else {
            const subs = Array.isArray(manifest?.cli?.subcommands) ? manifest.cli.subcommands : [];
            const undoc = subs
              .filter(sub => typeof sub?.name === 'string' && sub.name.trim() && sub.hidden !== true)
              .map(sub => sub.name.trim())
              .filter(name => !new RegExp(`(?:^|[^a-zA-Z0-9_-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-zA-Z0-9_-])`).test(corpus));
            if (undoc.length) {
              findings.push({
                severity: 'warn',
                code: 'plugin-skill-drift',
                fixable: false,
                message: `Plugin SKILL.md omits declared CLI subcommand(s): ${undoc.join(', ')}. Update the plugin skill when plugin code changes.`,
              });
            }
          }
        }
        const isBrick = Boolean(manifest?.brick === true || manifest?.kind === 'brick' || manifest?.type === 'brick' || manifest?.ui === false);
        const isWorkflowHome = Boolean(manifest?.archetype === 'workflow-home' || (manifest?.workflowHome && typeof manifest.workflowHome === 'object'));
        if (!isBrick && !isWorkflowHome) {
          const homeId = typeof manifest?.ui?.home === 'string' ? manifest.ui.home.trim() : '';
          const homeEl = homeId && Array.isArray(manifest?.ui?.elements) ? manifest.ui.elements.find(el => el?.id === homeId) : null;
          const homeMod = typeof homeEl?.module === 'string' ? path.resolve(repo.path, homeEl.module.trim()) : null;
          if (!homeId || !homeMod || !fs.existsSync(homeMod)) {
            findings.push({
              severity: 'warn',
              code: 'plugin-home-missing',
              fixable: false,
              message: `Non-brick plugin is missing a valid declared ui.home module; update the plugin's native Home UI alongside plugin code.`,
            });
          }
        }
      } catch { /* malformed plugin.json handled by code-quality plugin-check */ }
    }
  }

  const errorCount = findings.filter(f => f.severity === 'error').length;
  const warnCount = findings.filter(f => f.severity === 'warn').length;
  return {
    repo: repo?.name ?? null,
    checkoutPath: repo?.path ?? null,
    project: project.name,
    lane: project.lane,
    healthy: errorCount === 0 && warnCount === 0,
    errorCount,
    warnCount,
    fixableCount: findings.filter(f => f.fixable).length,
    bytes: budget.bytes,
    tokens: budget.tokens,
    overBudget: budget.over,
    compactableBytes,
    compactableTokens: estimateTokens(compactableBytes),
    findings,
  };
}

export function auditPortfolioHealth(repositories = [], { budgets = DOC_BUDGETS, includeCompleted = false, learningsState = null } = {}) {
  const projects = [];
  for (const repo of repositories) {
    if (repo.error) continue;
    for (const project of repo.projects || []) {
      if (!includeCompleted && project.lane === 'completed') continue;
      if (project.status === 'archived') continue;
      projects.push(auditProjectHealth({ repo, project, budgets, learningsState }));
    }
  }
  const totals = {
    projectsChecked: projects.length,
    healthyProjects: projects.filter(p => p.healthy).length,
    projectsWithErrors: projects.filter(p => p.errorCount > 0).length,
    projectsWithWarnings: projects.filter(p => p.warnCount > 0).length,
    overBudgetDocs: projects.reduce((sum, p) => sum + p.overBudget.length, 0),
    fixableProjects: projects.filter(p => p.fixableCount > 0).length,
    totalActiveBytes: projects.reduce((sum, p) => sum + p.bytes, 0),
    totalActiveTokens: projects.reduce((sum, p) => sum + p.tokens, 0),
    totalCompactableBytes: projects.reduce((sum, p) => sum + p.compactableBytes, 0),
    totalCompactableTokens: projects.reduce((sum, p) => sum + p.compactableTokens, 0),
  };
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    totals,
    projects: projects.sort((a, b) => (b.errorCount - a.errorCount) || (b.warnCount - a.warnCount) || (b.bytes - a.bytes)),
  };
}
