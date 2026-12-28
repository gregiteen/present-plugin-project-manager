// Structured CLI help and subcommand reference for tr-plugin-project-manager.

export const COMMAND_ALIASES = Object.freeze({
  show: 'context',
  'compact-log': 'compact',
  health: 'doctor',
});

const SUBCOMMAND_HELP = Object.freeze({
  context: [
    'Usage: total-recall project-manager context [--task <ID|text>] [--repo <name>|--checkout <path>] [--project <name>] [--max-chars <N>] [--json]',
    'Alias: show',
    '',
    'Delivers a token-lean (~600-1,500 tok) 5-document cross-slice for one task instead of reading full 100k+ token files.',
    'Auto-detects the current repository from CWD and defaults --task to the first unblocked ready task.',
    '',
    'Examples:',
    '  total-recall project-manager context',
    '  total-recall project-manager context --task PM-OPS-01 --json',
    '  total-recall project-manager show --repo total-recall --task PR-LAUNCH-01',
  ].join('\n'),

  ready: [
    'Usage: total-recall project-manager ready [--parallel] [--all] [--repo <name>|--checkout <path>] [--project <name>] [--json]',
    '',
    'Dependency-aware task queue (inspired by Beads `bd ready`). Parses inline (after: ID | paths: globs | verify: test) tags,',
    'skips blocked tasks and peer exclusive-guard claims, and optionally groups disjoint-path tasks into concurrent lanes.',
    '',
    'Examples:',
    '  total-recall project-manager ready',
    '  total-recall project-manager ready --parallel',
    '  total-recall project-manager ready --all --json',
  ].join('\n'),

  summary: [
    'Usage: total-recall project-manager summary [--repo <name>|--checkout <path>] [--project <name>] [--fresh] [--json]',
    '',
    'One-screen project brief: state, progress, document digests, byte/token budget status, and first ready task.',
    'Auto-detects the current repository when run inside a registered checkout.',
    '',
    'Examples:',
    '  total-recall project-manager summary',
    '  total-recall project-manager summary --repo tr-plugin-project-manager --json',
  ].join('\n'),

  doc: [
    'Usage:',
    '  total-recall project-manager doc --kind <KIND> --sections [--json]',
    '  total-recall project-manager doc --kind <KIND> --section "<heading>" --read [--json]',
    '  total-recall project-manager doc --kind <KIND> --section "<heading>" --body "<markdown>" [--json]',
    '  total-recall project-manager doc --kind <KIND> --append "<markdown>" [--json]',
    '',
    'KIND: AUDIT | PRD | ARCHITECTURE | DEVELOPMENT_PLAN (or DEV-PLAN) | PROJECT_TRACKER (or TRACKER).',
    'Reads or CAS-updates canonical living documents via SSSS VFS. Appends to PROJECT_TRACKER insert above ## Action Log.',
    'Prefer --section + --body to update specifications in place rather than endlessly appending new phases.',
    '',
    'Examples:',
    '  total-recall project-manager doc --kind PRD --sections',
    '  total-recall project-manager doc --kind PRD --section "3.12 Lean Living Documents" --read',
    '  total-recall project-manager doc --kind DEVELOPMENT_PLAN --section "Phase 2" --body "- **2.1 FEAT-01:** ..."',
  ].join('\n'),

  log: [
    'Usage: total-recall project-manager log --action "<change>" [--outcome "<result>"] [--verification "<evidence>"] [--tick "<ID1,ID2>"] [--run-verify|--skip-verify] [--allow-plan-update] [--no-compact] [--json]',
    '',
    'Appends a timestamped row inside ## Action Log via SSSS VFS CAS, enforces plan-first matching, optionally runs bound',
    '`verify:` tests before checking off `--tick` tasks, and auto-compacts the tracker into history/ when >32 KB.',
    '',
    'Examples:',
    '  total-recall project-manager log --action "Implemented task-graph.mjs" --verification "18/18 unit tests pass" --tick PM-OPS-01',
    '  total-recall project-manager log --action "Verified ops CLI" --tick PM-OPS-06 --run-verify',
  ].join('\n'),

  compact: [
    'Usage: total-recall project-manager compact [--apply] [--keep <N>] [--kind <KIND>] [--section "<heading>"] [--all] [--repo <name>] [--project <name>] [--json]',
    'Alias: compact-log',
    '',
    'Keeps the 5 live documents lean within token budgets (tracker <=32 KB, others <=24 KB) by moving completed non-verification',
    'sections and older Action Log entries (beyond --keep, default 20) into <project>/history/<KIND>.md as SHA-256 deduplicated blocks.',
    'Dry-run preview by default; pass --apply to write via SSSS VFS CAS. Zero data is ever deleted.',
    '',
    'Examples:',
    '  total-recall project-manager compact',
    '  total-recall project-manager compact --apply',
    '  total-recall project-manager compact --kind AUDIT --section "2. Portfolio & Suite Hygiene Audit" --apply',
    '  total-recall project-manager compact --all',
  ].join('\n'),

  doctor: [
    'Usage: total-recall project-manager doctor [--all] [--fix] [--repo <name>|--checkout <path>] [--project <name>] [--json]',
    'Alias: health',
    '',
    'Audits project suites for over-budget docs, tasks placed after ## Action Log, stray log bullets, duplicate Action Logs,',
    'dependency cycles, unknown `after:` task IDs, missing completed `verify:` files, and missing Deploy declarations.',
    'Pass --fix to automatically repair structural and budget issues via non-destructive CAS compaction.',
    '',
    'Examples:',
    '  total-recall project-manager doctor',
    '  total-recall project-manager doctor --fix',
    '  total-recall project-manager doctor --all --json',
  ].join('\n'),

  'init-vault': [
    'Usage: total-recall project-manager init-vault [--project <PREFIX>] [--deploy none|required] [--repo <name>|--here] [--json]',
    '',
    'Creates a canonical 5-document Project Manager suite inside the repository brain vault (<brainDir>/project-docs/in-progress/<PREFIX>/)',
    'so public OSS repositories use full Project Manager workflows without committing internal docs/projects/ to public GitHub.',
  ].join('\n'),

  status: [
    'Usage: total-recall project-manager status [--compact] [--here|--repo <name>|--checkout <path>] [--project <name>] [--no-telemetry] [--include-archive] [--json]',
    '',
    'Inspects project progress, verification gaps, budgets, presence, and runs across registered repositories.',
    'Prefer `--here` inside a checkout or `--compact --json` across the portfolio (~95% fewer tokens than full telemetry JSON).',
    '',
    'Examples:',
    '  total-recall project-manager status --here',
    '  total-recall project-manager status --compact --json',
    '  total-recall project-manager status --repo total-recall --json',
  ].join('\n'),

  plan: [
    'Usage: total-recall project-manager plan [--compact] [--here|--repo <name>|--checkout <path>] [--project <name>] [--json]',
    '',
    'Previews eligible ready projects, unblocked next tasks, and blockers without starting execution.',
  ].join('\n'),

  verify: [
    'Usage: total-recall project-manager verify [--repo <name>] [--project <name>] --node <mesh-node> [--release-receipt <cq-id>] [--json]',
    '',
    'Runs focused Code Quality gates on the sanctioned Mesh node, or verifies a recorded committed Cloudroom receipt.',
  ].join('\n'),

  session: [
    'Usage:',
    '  total-recall project-manager session touch [--objective "<goal>"] [--task <ID>] [--scope "<globs>"] [--json]',
    '  total-recall project-manager session register --harness <name> [--objective "<goal>"] [--scope "<globs>"] [--json]',
    '  total-recall project-manager session heartbeat --id <sessionId> [--objective "<goal>"] [--status active|idle|blocked]',
    '  total-recall project-manager session list [--here|--repo <name>] [--all] [--json]',
    '  total-recall project-manager session summary --id <sessionId> [--json]',
    '  total-recall project-manager session excerpt --id <sessionId> (--source <file>|--text "<text>") [--json]',
    '  total-recall project-manager session end --id <sessionId> [--keep-claims] [--json]',
  ].join('\n'),

  claim: [
    'Usage:',
    '  total-recall project-manager claim create --paths "<globs>" [--mode advisory|exclusive-guard] [--objective "<goal>"] [--session <id>] [--json]',
    '  total-recall project-manager claim check --paths "<globs>" [--branch <name>] [--json]',
    '  total-recall project-manager claim list [--here|--repo <name>] [--all] [--json]',
    '  total-recall project-manager claim renew --id <claimId> [--ttl <seconds>] [--json]',
    '  total-recall project-manager claim release --id <claimId> [--json]',
  ].join('\n'),

  msg: [
    'Usage:',
    '  total-recall project-manager msg send (--to-repo <repo>|--to-session <id>|--to-operator|--to-job <jobId>) --type <TYPE> --subject "<subj>" --body "<body>" [--escalate] [--json]',
    '  total-recall project-manager msg steer --id <jobId> --mode reply|goal|interrupt --text "<guidance>" [--json]',
    '  total-recall project-manager msg list [--here|--repo <name>] [--unread|--unresolved] [--json]',
    '  total-recall project-manager msg read --id <msgId> [--json]',
    '  total-recall project-manager msg ack --id <msgId> [--note "<text>"] [--json]',
    '  total-recall project-manager msg resolve --id <msgId> [--note "<text>"] [--json]',
  ].join('\n'),

  board: [
    'Usage: total-recall project-manager board [--here|--repo <name>|--checkout <path>] [--json]',
    '',
    'Repository Activity Board snapshot: live/stale sessions, claims, active collisions, unresolved inbox, dependencies, and recent activity.',
  ].join('\n'),

  recommendations: [
    'Usage: total-recall project-manager recommendations [--limit <N>] [--here|--repo <name>] [--json]',
    '',
    'Present-first, conflict-free Jobs + Home calendar-aware next steps and runs awaiting human guidance.',
  ].join('\n'),

  execute: [
    'Usage: total-recall project-manager execute (--id <recId> | --repo <name> --project <name> --objective "<planned task>") [--task <ID>] [--priority <level>] [--json]',
    '',
    'Queues and supervises a planned task or recommendation under Project Manager run ownership.',
  ].join('\n'),

  runs: [
    'Usage: total-recall project-manager runs [list|supervise|needs-human|update] [--id <runId>] [--status <state>] [--note "<text>"] [--here|--repo <name>] [--json]',
    '',
    'Inspects and supervises Project Manager owned runs (`pm-runs`), auto-steering stalled runs and checking clean-tree closure.',
  ].join('\n'),

  run: [
    'Usage: total-recall project-manager run --execute [--repo <name>] [--project <name>] [--objective "<goal>"] [--max-tokens <N>] [--once|--background] [--retry-blocked] [--json]',
    '',
    'Submits one bounded single-repository orchestration brief when MetaHarness is enabled, or reconciles tracked receipts.',
  ].join('\n'),
});

const TOP_LEVEL_HELP = [
  'Usage: total-recall project-manager <command> [options] [--json]',
  '',
  'Token-Lean Daily Workflow (auto-detects current repo inside a checkout):',
  '  context        5-doc task slice (~800 tok), dependencies, verify target & peer claims (alias: show)',
  '  ready          Dependency-aware unblocked task queue & --parallel lanes (after:, paths:, verify:)',
  '  summary        One-screen project brief with 5-doc digests, progress & token budgets',
  '  doc            List/read sections (--sections, --read) or CAS-edit a doc in place (--section, --append)',
  '  log            Append inside ## Action Log, tick tasks (--tick, --run-verify) & auto-compact >32 KB',
  '  compact        Archive finished phases & old log rows into <project>/history/<KIND>.md (--apply)',
  '  doctor         Audit suite/portfolio budgets, misplaced sections, cycles & closure gaps (--fix)',
  '  init-vault     Scaffold vault-backed 5-doc suite (<brainDir>/project-docs/) for public repos',
  '  verify         Run focused Code Quality gates on a sanctioned node or check a Cloudroom receipt',
  '',
  'Portfolio, Supervision & Awareness:',
  '  status         Portfolio status (`--here` for current repo; `--compact --json` cuts tokens by ~95%)',
  '  plan           Preview eligible ready projects, next tasks & blockers (`--here`, `--compact`)',
  '  recommendations Present-first, Jobs+Home calendar-aware next steps across repositories',
  '  execute        Queue a planned task or recommendation under Project Manager supervision',
  '  runs           List, supervise, or update Project Manager runs (`list|supervise|needs-human|update`)',
  '  auto-advance   Toggle background campaign advancement (`--repo <name> [--project <name>] --on|--off`)',
  '  observe        Capture/read local or Mesh fleet observations (`observe|observation|changes|fleet-observe|fleet-observation`)',
  '  run / stop     Submit bounded MetaHarness brief (`run --execute`), `reconcile`, `stop`, `workspace-hold`, `workspace-exclude`, `archive-legacy`',
  '',
  'Cross-Harness Coordination (works with MetaHarness paused):',
  '  session        Presence registry (`touch|register|heartbeat|list|summary|excerpt|end`)',
  '  claim          Advisory & exclusive-guard path/task claims (`create|check|list|renew|release`)',
  '  msg            Typed inbox & MetaHarness job steering (`send|steer|list|read|ack|resolve`)',
  '  board          Repository Activity Board (`sessions, claims, collisions, inbox, deps, activity`)',
  '  deps / activity Cross-repo dependency impact (`deps list|add|remove|notify`) & activity feed (`activity list|changes`)',
  '',
  'Run `total-recall project-manager <command> --help` for detailed flags and examples.',
].join('\n');

export function formatHelp(subcommand = null, positionals = []) {
  const raw = subcommand === 'help' ? positionals[0] : subcommand;
  const target = raw && raw !== '--help' && raw !== 'help'
    ? (COMMAND_ALIASES[raw] ?? raw)
    : null;
  if (target && SUBCOMMAND_HELP[target]) return SUBCOMMAND_HELP[target];
  return TOP_LEVEL_HELP;
}

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i]);
  for (let j = 1; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

export function suggestCommand(input, validCommands) {
  const needle = String(input || '').trim().toLowerCase();
  if (!needle) return null;
  const candidates = [...new Set([...validCommands, ...Object.keys(COMMAND_ALIASES)])];
  let best = null;
  for (const cand of candidates) {
    if (cand.startsWith(needle) || needle.startsWith(cand)) {
      return COMMAND_ALIASES[cand] ? `${cand} (-> ${COMMAND_ALIASES[cand]})` : cand;
    }
    const dist = editDistance(needle, cand);
    if (dist <= 3 && (!best || dist < best.dist)) best = { cand, dist };
  }
  return best ? best.cand : null;
}
