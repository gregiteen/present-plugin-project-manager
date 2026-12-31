/* --ph-bg --ph-ink --ph-surface --ph-border --ph-accent */
const counts = Object.freeze({ ready: 'Ready', running: 'Running', blocked: 'Blocked', complete: 'Complete' });

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function pill(text, tone = 'neutral') {
  return element('span', text, `pill pill-${tone}`);
}

function shortDate(iso) {
  if (!iso) return '';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '';
  const diffMin = Math.round((Date.now() - parsed) / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  return new Date(parsed).toLocaleDateString();
}

function statusTone(status) {
  if (status === 'complete') return 'ok';
  if (status === 'archived') return 'neutral';
  if (status === 'running' || status === 'dispatching') return 'accent';
  if (status === 'ready') return 'info';
  if (status === 'lost' || status === 'failed') return 'danger';
  return 'warn';
}

function progressInfo(project) {
  const total = project.tasks?.total ?? 0;
  const done = project.tasks?.done ?? 0;
  const percent = Number.isFinite(project.tasks?.percent)
    ? project.tasks.percent
    : (total > 0 ? Math.round((done / total) * 100) : (project.status === 'complete' ? 100 : 0));
  const label = total > 0 ? `${done}/${total} tasks (${percent}%)` : (project.lane === 'completed' ? 'Completed (no checklist)' : 'No checklist tasks');
  return { total, done, percent, label };
}

class ProjectManagerHome extends HTMLElement {
  set host(value) {
    this.bridge = value;
    if (this.isConnected && this.bridge?.run) void this.refresh();
  }

  connectedCallback() {
    if (this.shadowRoot) { this.startChatWatch(); return; }
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      :host{overscroll-behavior:contain;display:block;color:var(--color-text,#f1faf8);background:var(--color-background,#0f2226);font:15px/1.5 "IBM Plex Sans",system-ui,sans-serif}
      main{padding:clamp(16px,3vw,28px);margin:auto;max-width:1080px}
      h1,h2,h3,p{margin:0} h1{font-size:30px;line-height:1.15} h2{font-size:18px}
      header,.controls,.repo-head,.card-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}
      .controls{margin:16px 0;justify-content:flex-start}
      label{display:flex;align-items:center;gap:8px}
      button,select{min-height:44px;color:inherit;background:var(--color-surface,#142d31);border:1px solid var(--color-border,#416568);border-radius:4px;padding:0 12px;font:inherit;cursor:pointer}
      button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid var(--color-accent,#95d5cb);outline-offset:3px}
      .banner{margin-top:8px;padding:10px 12px;background:var(--color-surface,#142d31);border-left:3px solid var(--color-accent,#95d5cb);border-radius:4px;font-size:13px}
      .totals{display:grid;grid-template-columns:repeat(auto-fit,minmax(108px,1fr));gap:8px;margin:16px 0}
      .totals p{padding:10px 12px;background:var(--color-surface,#142d31);border-top:2px solid var(--color-border,#416568);border-radius:4px}
      .totals strong{display:block;font-size:22px;color:var(--color-accent,#95d5cb)}
      .muted{color:var(--color-muted,#b3ccc7)}
      .repo{padding:16px;margin-bottom:14px;background:var(--color-surface,#142d31);border:1px solid var(--color-border,#416568);border-radius:8px}
      .telemetry{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:8px 0 4px;font-size:12px}
      .commit-line{font-size:12px;margin:4px 0 8px;overflow-wrap:anywhere}
      details.worktrees{font-size:12px;margin:4px 0 8px}
      details.worktrees summary{cursor:pointer;color:var(--color-accent,#95d5cb)}
      details.worktrees ul{margin:4px 0 0 14px;padding:0;list-style:disc}
      .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:10px;margin-top:12px}
      .card{padding:12px;background:var(--color-background,#0f2226);border:1px solid var(--color-border,#416568);border-radius:6px;display:flex;flex-direction:column;gap:8px}
      .card-alert{border-color:#e57373}
      .card-title{font-weight:600;font-size:15px;overflow-wrap:anywhere}
      .pill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:500;border:1px solid var(--color-border,#416568);background:#123338}
      .pill-ok{border-color:#4caf50;color:#b9f6ca;background:#10321f}
      .pill-accent{border-color:var(--color-accent,#95d5cb);color:var(--color-accent,#95d5cb)}
      .pill-info{border-color:#64b5f6;color:#bbdefb}
      .pill-warn{border-color:#ffb74d;color:#ffe0b2;background:#332510}
      .pill-danger{border-color:#e57373;color:#ffcdd2;background:#3b1518}
      .progress-wrap{display:flex;flex-direction:column;gap:4px}
      .progress-meta{display:flex;justify-content:space-between;font-size:12px;color:var(--color-muted,#b3ccc7)}
      .progress-track{height:8px;width:100%;background:#183a40;border-radius:999px;overflow:hidden;border:1px solid var(--color-border,#416568)}
      .progress-fill{height:100%;background:var(--color-accent,#95d5cb)}
      .progress-fill-ok{background:#66bb6a}
      .progress-fill-warn{background:#ffb74d}
      .switch{display:inline-flex;align-items:center;gap:6px;font-size:12px;min-height:36px;cursor:pointer;user-select:none}
      .switch input{width:18px;height:18px;accent-color:var(--color-accent,#95d5cb);cursor:pointer}
      .blocker{font-size:13px;padding:6px 8px;border-left:2px solid #ffb74d;background:#1e261e;border-radius:3px;overflow-wrap:anywhere}
      .next-task{font-size:13px;overflow-wrap:anywhere}
      code{font-size:12px;color:var(--color-accent,#95d5cb)}
      .board{margin:14px 0;padding:14px;background:var(--color-surface,#142d31);border:1px solid var(--color-border,#416568);border-radius:8px}
      .board-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-top:10px}
      .board-box{padding:10px;background:var(--color-background,#0f2226);border:1px solid var(--color-border,#416568);border-radius:6px;font-size:12px}
      .board-box h3{font-size:13px;margin-bottom:6px;color:var(--color-accent,#95d5cb)}
      .board-box-alert{border-color:#e57373;background:#2a1417}
      .board-box-alert h3{color:#ffcdd2}
      .board-box ul{margin:0;padding-left:16px}
      .board-box li{margin-bottom:6px;overflow-wrap:anywhere}
      .board-actions{display:inline-flex;flex-wrap:wrap;gap:6px;margin-left:6px;vertical-align:middle}
      .board-btn{min-height:44px;min-width:44px;padding:0 10px;font-size:12px}
      .chat-controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:8px;margin:12px 0}
      .chat-controls label{display:flex;flex-direction:column;align-items:stretch;min-width:0;font-size:12px}
      .chat-controls input{min-height:44px;min-width:0;color:inherit;background:var(--color-background,#0f2226);border:1px solid var(--color-border,#416568);border-radius:4px;padding:0 10px;font:inherit}
      .chat-controls select{width:100%;min-width:0}
      .chat-list{display:grid;gap:8px;max-height:580px;overflow:auto;overscroll-behavior:contain}
      .chat-row{background:var(--color-background,#0f2226);border:1px solid var(--color-border,#416568);border-radius:8px;padding:12px;min-width:0;overflow-wrap:anywhere}
      .chat-body{white-space:pre-wrap;margin:8px 0;font-size:14px}
      .chat-meta{font-size:12px;color:var(--color-muted,#b3ccc7);overflow-wrap:anywhere}
      .chat-status{margin:8px 0;font-size:13px}
      @media(max-width:520px){label{align-items:flex-start;flex-direction:column} select{max-width:100%}}
    </style><main>
      <header><h1>Project Manager</h1><button type="button" class="refresh-btn">Refresh</button></header>
      <p class="execution muted"></p>
      <div class="banner restrictions" hidden></div>
      <section class="board cto-runs-top" aria-label="Active CTO Runs" hidden></section>
      <div class="totals" aria-label="Project counts"></div>
      <p class="jobs muted" aria-label="Job counts"></p>
      <section class="board agent-chat" aria-label="Agent Chat">
        <header><h2>Agent Chat</h2><button type="button" class="chat-refresh">Refresh chat</button></header>
        <p class="muted">Watch explicitly posted project messages. Private conversations and external transcripts are not included.</p>
        <div class="chat-controls">
          <label>Repository<select class="chat-repo"><option value="">Choose repository</option></select></label>
          <label>Source<select class="chat-source"><option value="">Connected coordination store</option><option value="local">This host only</option></select></label>
          <label>Project<select class="chat-project"><option value="">All projects</option></select></label>
          <label>Session<select class="chat-session"><option value="">All sessions</option></select></label>
          <label>State<select class="chat-state"><option value="">All states</option><option>sent</option><option>delivered</option><option>read</option><option>acknowledged</option><option>resolved</option></select></label>
          <label>Search<input type="search" class="chat-search"></label>
        </div>
        <p class="chat-status muted" role="status" aria-live="polite">Choose a repository to start watching.</p>
        <div class="chat-list" aria-label="Workflow messages"></div>
      </section>
      <section class="board activity-board" aria-label="Repository Activity Board" hidden></section>
      <div class="controls">
        <label>Repository <select class="repo-filter"><option value="">All repositories</option></select></label>
        <label>View <select class="status-filter">
          <option value="current">Current projects</option>
          <option value="all">All projects</option>
          <option value="archived">Historical archive</option>
          <option value="active">Active (in-progress / ready / running)</option>
          <option value="blocked">Blocked &amp; alerts</option>
          <option value="needs-verification">Needs verification</option>
          <option value="complete">Complete</option>
        </select></label>
      </div>
      <p class="project-feedback muted" role="status">Loading project status…</p>
      <p role="alert"></p><div class="results"></div>
    </main>`;
    this.filter = root.querySelector('.repo-filter');
    this.statusFilter = root.querySelector('.status-filter');
    this.refreshButton = root.querySelector('.refresh-btn');
    this.feedback = root.querySelector('.project-feedback');
    this.alert = root.querySelector('[role="alert"]');
    this.controls = root.querySelector('.totals');
    this.execution = root.querySelector('.execution');
    this.restrictions = root.querySelector('.restrictions');
    this.ctoRunsTopEl = root.querySelector('.cto-runs-top');
    this.jobs = root.querySelector('.jobs');
    this.boardEl = root.querySelector('.activity-board');
    this.chatRepo = root.querySelector('.chat-repo');
    this.chatProject = root.querySelector('.chat-project');
    this.chatSource = root.querySelector('.chat-source');
    this.chatSession = root.querySelector('.chat-session');
    this.chatState = root.querySelector('.chat-state');
    this.chatSearch = root.querySelector('.chat-search');
    this.chatStatus = root.querySelector('.chat-status');
    this.chatList = root.querySelector('.chat-list');
    root.querySelector('.chat-refresh').addEventListener('click', () => void this.refreshChat());
    this.chatRepo.addEventListener('change', () => { this.populateChatProjects(); this.changeChatScope(); });
    this.chatProject.addEventListener('change', () => this.changeChatScope());
    this.chatSource.addEventListener('change', () => this.changeChatScope());
    this.chatSession.addEventListener('change', () => this.renderChat());
    this.chatState.addEventListener('change', () => this.renderChat());
    this.chatSearch.addEventListener('input', () => this.renderChat());
    this.startChatWatch();
    this.results = root.querySelector('.results');
    this.refreshButton.addEventListener('click', () => void this.refresh());
    this.filter.addEventListener('change', () => this.renderResults());
    this.statusFilter.addEventListener('change', () => this.renderResults());
    if (this.bridge?.run) void this.refresh();
  }

  async toggleAutoAdvance(repo, project, checkbox) {
    if (!this.bridge?.run) return;
    const next = checkbox.checked;
    checkbox.disabled = true;
    this.alert.textContent = '';
    try {
      const reply = await this.bridge.run('auto-advance', [
        '--repo', repo.path, '--project', project.name, next ? '--on' : '--off', '--json',
      ]);
      const output = reply?.output ?? reply;
      const result = typeof output === 'string' ? JSON.parse(output) : output;
      if (reply?.success === false || result?.ok === false) {
        throw new Error(result?.error || 'Could not update auto-advance setting.');
      }
      project.autoAdvance = Boolean(result?.autoAdvance ?? next);
      this.feedback.textContent = `Auto-advance ${project.autoAdvance ? 'enabled' : 'paused'} for ${repo.name}/${project.name}.`;
    } catch (error) {
      checkbox.checked = !next;
      this.alert.textContent = error.message;
    } finally {
      checkbox.disabled = false;
    }
  }

  async toggleRepositoryAutoAdvance(repo, checkbox) {
    if (!this.bridge?.run) return;
    const next = checkbox.checked;
    checkbox.disabled = true;
    this.alert.textContent = '';
    try {
      // Repository scope: --repo without --project sets every project in the
      // repository. An existing per-project opt-out would still win, so for
      // "on" also clear each project's explicit exemption first.
      if (next) {
        for (const project of repo.projects ?? []) {
          if (project.autoAdvance === false) {
            await this.bridge.run('auto-advance', ['--repo', repo.path, '--project', project.name, '--on', '--json']);
          }
        }
      }
      const reply = await this.bridge.run('auto-advance', ['--repo', repo.path, next ? '--on' : '--off', '--json']);
      const output = reply?.output ?? reply;
      const result = typeof output === 'string' ? JSON.parse(output) : output;
      if (reply?.success === false || result?.ok === false) {
        throw new Error(result?.error || 'Could not update repository auto-advance setting.');
      }
      repo.autoAdvance = Boolean(result?.autoAdvance ?? next);
      this.feedback.textContent = `Auto-advance ${repo.autoAdvance ? 'enabled' : 'paused'} for repository ${repo.name}.`;
      this.renderResults();
    } catch (error) {
      checkbox.checked = !next;
      this.alert.textContent = error.message;
    } finally {
      checkbox.disabled = false;
    }
  }

  async refresh() {
    if (!this.bridge?.run || this.refreshButton.disabled) return;
    this.refreshButton.disabled = true;
    this.alert.textContent = '';
    this.feedback.textContent = 'Reading project status and repo telemetry…';
    try {
      const reply = await this.bridge.run('status', ['--json', '--include-archive']);
      const output = reply?.output ?? reply;
      const result = typeof output === 'string' ? JSON.parse(output) : output;
      if (reply?.success === false || !result?.totals || !Array.isArray(result.repositories)) {
        throw new Error(result?.error || 'Project status is unavailable.');
      }
      this.report = result;
      try {
        const boardReply = await this.bridge.run('board', ['--json']);
        const boardOut = boardReply?.output ?? boardReply;
        const parsedBoard = typeof boardOut === 'string' ? JSON.parse(boardOut) : boardOut;
        this.board = parsedBoard?.ok ? parsedBoard : null;
      } catch {
        this.board = null;
      }
      const selected = this.filter.value;
      this.filter.replaceChildren(new Option('All repositories', ''),
        ...result.repositories.map(repo => new Option(repo.name, repo.path)));
      this.filter.value = result.repositories.some(repo => repo.path === selected) ? selected : '';
      this.feedback.textContent = `Updated ${new Date(result.generatedAt).toLocaleTimeString()}`;
      this.populateChatRepositories();
      this.renderResults();
    } catch (error) {
      this.report = null;
      this.controls.replaceChildren();
      this.execution.textContent = '';
      this.restrictions.hidden = true;
      this.jobs.textContent = '';
      this.results.replaceChildren();
      this.feedback.textContent = '';
      this.alert.textContent = error.message;
    } finally {
      this.refreshButton.disabled = false;
    }
  }

  startChatWatch() {
    if (this.chatTimer) return;
    this.chatTimer = setInterval(() => {
      if (this.isConnected && !document.hidden && this.chatRepo?.value) void this.refreshChat();
    }, 15000);
  }

  disconnectedCallback() {
    clearInterval(this.chatTimer);
    this.chatTimer = null;
    this.chatGeneration = (this.chatGeneration ?? 0) + 1;
    this.chatPending = null;
  }

  populateChatRepositories() {
    const selected = this.chatRepo.value;
    const repos = this.report?.repositories ?? [];
    this.chatRepo.replaceChildren(new Option('Choose repository', ''),
      ...repos.filter(r => r.name).map(r => new Option(r.name, r.name)));
    this.chatRepo.value = repos.some(r => r.name === selected) ? selected : '';
    this.populateChatProjects();
    if (selected !== this.chatRepo.value) this.changeChatScope();
    else if (selected) void this.refreshChat();
  }

  populateChatProjects() {
    const prev = this.chatProject.value;
    const repo = this.report?.repositories?.find(r => r.name === this.chatRepo.value);
    const projects = repo?.projects ?? [];
    this.chatProject.replaceChildren(new Option('All projects', ''),
      ...projects.map(p => new Option(p.name, p.name)));
    this.chatProject.value = projects.some(p => p.name === prev) ? prev : '';
  }

  changeChatScope() {
    this.chatGeneration = (this.chatGeneration ?? 0) + 1;
    this.chatPending = null;
    this.chatData = null;
    this.chatError = false;
    this.chatSession.replaceChildren(new Option('All sessions', ''));
    this.chatList.replaceChildren();
    this.chatStatus.textContent = this.chatRepo.value ? 'Loading workflow messages…' : 'Choose a repository to start watching.';
    if (this.chatRepo.value) void this.refreshChat();
  }

  async refreshChat() {
    const repo = this.chatRepo?.value;
    if (!repo || !this.bridge?.run || this.chatPending || !this.isConnected) return;
    const generation = this.chatGeneration ?? 0;
    const request = {};
    this.chatPending = request;
    const selectedProject = this.chatProject.value;
    try {
      const args = ['--chat', '--repo', repo, '--json'];
      if (selectedProject) args.push('--project', selectedProject);
      if (this.chatSource.value === 'local') args.push('--local');
      const reply = await this.bridge.run('board', args);
      const output = reply?.output ?? reply;
      const data = typeof output === 'string' ? JSON.parse(output) : output;
      if (reply?.success === false || data?.ok !== true || !data.scope ||
          !Array.isArray(data.messages) || !Array.isArray(data.sessions)) throw new Error('Agent Chat data unavailable');
      if (!this.isConnected || generation !== (this.chatGeneration ?? 0)) return;
      if (String(data.scope.repoName ?? '').toLowerCase() !== repo.toLowerCase() || (data.scope.projectName ?? '') !== selectedProject) throw new Error('Agent Chat scope mismatch');
      this.chatData = data;
      this.chatError = false;
      const ids = new Map(data.sessions.map(a => [a.sessionId, a]));
      for (const m of data.messages) {
        if (m.from?.sessionId && !ids.has(m.from.sessionId)) ids.set(m.from.sessionId, {sessionId:m.from.sessionId, harness:m.from.harness, node:m.from.node});
        if (m.to?.kind === 'session' && m.to.target && !ids.has(m.to.target)) ids.set(m.to.target, {sessionId:m.to.target});
      }
      const selected = this.chatSession.value;
      this.chatSession.replaceChildren(new Option('All sessions', ''),
        ...[...ids.values()].map(a => new Option([a.sessionId, a.harness, a.node, a.freshness].filter(Boolean).join(' · '), a.sessionId)));
      this.chatSession.value = ids.has(selected) ? selected : '';
      this.renderChat();
    } catch {
      if (!this.isConnected || generation !== (this.chatGeneration ?? 0)) return;
      this.chatError = true;
      this.renderChat();
    } finally {
      if (this.chatPending === request) this.chatPending = null;
    }
  }

  renderChat() {
    const data = this.chatData;
    if (!data) {
      this.chatList.replaceChildren();
      this.chatStatus.textContent = this.chatError ? 'Chat unavailable. No current data.' : (this.chatRepo.value ? 'Loading workflow messages…' : 'Choose a repository to start watching.');
      return;
    }
    const sync = data.sync ?? data.source?.sync;
    const mode = sync?.mode === 'cloud' && sync?.ok === true ? 'Cloud'
      : sync?.mode === 'local-fallback' || sync?.ok === false ? 'Local fallback (cloud unavailable)' : 'Local node only';
    const generated = new Date(data.generatedAt);
    const timestamp = Number.isFinite(generated.getTime()) ? generated.toLocaleTimeString() : 'unknown';
    const rows = data.messages.filter(m => {
      if (this.chatState.value && m.state !== this.chatState.value) return false;
      const sid = this.chatSession.value;
      if (sid && m.from?.sessionId !== sid && !(m.to?.kind === 'session' && m.to.target === sid)) return false;
      const query = this.chatSearch.value.trim().toLowerCase();
      return !query || [m.subject, m.body, m.threadId, m.from?.actor, m.from?.harness, m.from?.node, m.to?.target].some(x => String(x ?? '').toLowerCase().includes(query));
    });
    this.chatStatus.textContent = `${this.chatError ? 'Offline · last known ' + mode + ' snapshot' : mode} · ${data.source?.node ?? 'node unknown'} · ${timestamp} · ${rows.length}/${data.counts?.total ?? data.messages.length} messages · ${data.sessionCounts?.live ?? 0} live sessions · ${data.sessionCounts?.stale ?? 0} stale`;
    if (!rows.length) {
      this.chatList.replaceChildren(element('p', data.messages.length ? 'No messages match the filters.' : 'No retained workflow messages in this scope.', 'muted'));
      return;
    }
    this.chatList.replaceChildren(...rows.map(m => {
      const row = element('article', null, 'chat-row');
      const head = element('header');
      head.append(element('strong', m.subject || '(No subject)'), pill(m.type || 'message', m.urgency === 'high' ? 'warn' : 'info'), pill(m.state || 'unknown'));
      const from = [m.from?.actor, m.from?.harness, m.from?.node, m.from?.sessionId].filter(Boolean).join(' · ') || 'Unknown sender';
      const to = [m.to?.kind, m.to?.target].filter(Boolean).join(':') || 'Unknown recipient';
      const date = new Date(m.createdAt);
      row.append(head, element('p', `${from} → ${to}`, 'chat-meta'),
        element('p', [m.projectName, Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Unknown time', m.threadId ? `Thread ${m.threadId}` : ''].filter(Boolean).join(' · '), 'chat-meta'),
        element('p', m.body || '(No message body)', 'chat-body'));
      return row;
    }));
  }

  matchesStatusFilter(project) {
    const mode = this.statusFilter.value;
    if (mode === 'all') return true;
    if (mode === 'current') return project.status !== 'archived';
    if (mode === 'archived') return project.status === 'archived';
    if (mode === 'active') return project.lane !== 'completed' || project.status === 'running' || project.status === 'ready';
    if (mode === 'blocked') return project.state === 'blocked' && project.status !== 'needs-verification' || project.status === 'lost' || project.status === 'failed';
    if (mode === 'needs-verification') return project.status === 'needs-verification';
    if (mode === 'complete') return project.status === 'complete';
    return true;
  }

  renderTelemetry(repo) {
    const t = repo.telemetry;
    if (!t) return null;
    const frag = document.createDocumentFragment();
    const strip = element('div', null, 'telemetry');
    if (t.version) strip.append(pill(`v${t.version}`, t.versionMismatch ? 'danger' : 'accent'));
    if (t.isGit && t.statusAvailable !== true) {
      strip.append(pill('Git status unavailable', 'danger'));
    } else if (t.isGit) {
      const branchText = [
        t.branch || 'detached',
        t.ahead ? `↑${t.ahead}` : '',
        t.behind ? `↓${t.behind}` : '',
      ].filter(Boolean).join(' ');
      strip.append(pill(branchText, t.ahead || t.behind ? 'warn' : 'neutral'));
      if (t.unmerged > 0) strip.append(pill(`${t.unmerged} unmerged path(s)`, 'danger'));
      if (t.dirty) strip.append(pill(`Dirty (${t.modified}M ${t.untracked}U)`, 'warn'));
      else strip.append(pill('Clean', 'ok'));
      if (t.extraWorktrees > 0) strip.append(pill(`${t.worktrees.length} worktrees`, 'info'));
    }
    if (t.publishStatus?.label) {
      const pubTone = t.publishStatus.state === 'tagged' ? 'ok'
        : ['version-mismatch', 'status-unavailable', 'conflicted'].includes(t.publishStatus.state) ? 'danger'
        : ['dirty', 'unpushed', 'private-dirty', 'private-unpushed', 'unreleased'].includes(t.publishStatus.state) ? 'warn'
        : 'neutral';
      strip.append(pill(t.publishStatus.label, pubTone));
    }
    const p = repo.presence;
    if (p?.live > 0) strip.append(pill(`${p.live} live session${p.live === 1 ? '' : 's'}`, 'accent'));
    if (p?.stale > 0) strip.append(pill(`${p.stale} stale session${p.stale === 1 ? '' : 's'}`, 'warn'));
    if (p?.activeClaims > 0) strip.append(pill(`${p.activeClaims} claim${p.activeClaims === 1 ? '' : 's'}`, p.exclusiveGuards > 0 ? 'danger' : 'info'));
    if (t.dirty && p?.ownership && p.ownership !== 'clean') {
      strip.append(pill(`owner: ${p.ownership}`, p.ownership === 'live-peer' ? 'accent' : p.ownership === 'stale-peer' ? 'warn' : 'neutral'));
    }
    frag.append(strip);

    if (p?.sessions?.length) {
      const details = element('details', null, 'worktrees presence');
      details.append(element('summary', `Active & stale sessions (${p.sessions.length})`));
      const ul = element('ul');
      for (const s of p.sessions) {
        const li = element('li');
        li.append(
          pill(s.freshness, s.freshness === 'live' ? 'accent' : 'warn'),
          document.createTextNode(` ${s.harness}@${s.node}${s.branch ? ` [${s.branch}]` : ''}${s.objective ? ` — ${s.objective}` : ''} (${shortDate(s.lastActivityAt)})`),
        );
        ul.append(li);
      }
      details.append(ul);
      frag.append(details);
    }

    const latest = t.latestCommits?.[0];
    if (latest) {
      const commit = element('p', null, 'commit-line muted');
      commit.append(document.createTextNode('Latest commit: '), element('code', latest.sha),
        document.createTextNode(` · ${latest.subject}${latest.date ? ` (${shortDate(latest.date)})` : ''}`));
      frag.append(commit);
    }

    if (t.extraWorktrees > 0 && Array.isArray(t.worktrees)) {
      const details = element('details', null, 'worktrees');
      details.append(element('summary', `Checkouts & worktrees (${t.worktrees.length})`));
      const ul = element('ul');
      for (const wt of t.worktrees) {
        const li = element('li', `${wt.primary ? '[primary] ' : ''}${wt.path}${wt.branch ? ` (${wt.branch})` : wt.detached ? ' (detached)' : ''}`);
        ul.append(li);
      }
      details.append(ul);
      frag.append(details);
    }
    return frag;
  }

  renderResults() {
    if (!this.report) return;
    const statusCounts = this.report.statusCounts ?? Object.entries(counts)
      .map(([state, label]) => ({ label, count: this.report.totals[state] }));
    const mode = this.statusFilter.value;
    const totals = statusCounts.filter(({ status, count }) => count && (mode === 'all' || (mode === 'archived' ? status === 'archived' : status !== 'archived'))).map(({ label, count }) => {
      const tile = element('p', null, 'muted');
      tile.append(element('strong', String(count)), document.createTextNode(label));
      return tile;
    });
    this.controls.replaceChildren(...totals);
    this.execution.textContent = [
      this.report.campaign ? 'Automatic dispatch scheduled.' : 'Automatic dispatch paused.',
      this.report.execution?.reason,
    ].filter(Boolean).join(' ');
    if (this.report.restrictions?.summary) {
      this.restrictions.hidden = false;
      this.restrictions.textContent = `Orchestrator guardrails: ${this.report.restrictions.summary}`;
    } else {
      this.restrictions.hidden = true;
    }
    const jobCounts = Object.entries(this.report.jobCounts ?? {}).filter(([, count]) => count);
    this.jobs.textContent = jobCounts.map(([state, count]) => `${count} ${count === 1 ? 'job' : 'jobs'} ${state}`).join(' · ');

    this.renderCtoRunsTop();
    this.renderBoard();

    const repos = this.report.repositories
      .filter(repo => this.filter.value ? repo.path === this.filter.value : repo.error || repo.projects.length)
      .map(repo => ({ repo, projects: repo.projects.filter(project => this.matchesStatusFilter(project)) }))
      .filter(({ repo, projects }) => this.filter.value || repo.error || projects.length);

    this.results.replaceChildren(...repos.map(({ repo, projects }) => {
      const section = element('section', null, 'repo');
      const head = element('div', null, 'repo-head');
      head.append(element('h2', repo.name));
      if (repo.path) head.append(element('code', repo.path));
      section.append(head);

      const repoSwitch = element('label', null, 'switch repo-switch');
      const repoInput = document.createElement('input');
      repoInput.type = 'checkbox';
      repoInput.setAttribute('role', 'switch');
      repoInput.setAttribute('aria-label', `${repo.name} repository auto-advance`);
      repoInput.checked = Boolean(repo.autoAdvance);
      repoInput.addEventListener('change', () => void this.toggleRepositoryAutoAdvance(repo, repoInput));
      repoSwitch.append(repoInput, document.createTextNode('Auto-advance this repository when campaign runs'));
      section.append(repoSwitch);

      const telemetry = this.renderTelemetry(repo);
      if (telemetry) section.append(telemetry);

      if (repo.error || !projects.length) {
        section.append(element('p', repo.error || 'No matching project documents.', 'muted'));
      }

      if (projects.length) {
        const cards = element('div', null, 'cards');
        for (const project of projects) {
          const isAlert = project.status === 'lost' || project.status === 'failed';
          const card = element('article', null, isAlert ? 'card card-alert' : 'card');
          const cardHead = element('div', null, 'card-head');
          const titleWrap = element('div');
          titleWrap.append(element('div', project.name, 'card-title'));
          const label = project.statusLabel ?? counts[project.state] ?? project.state;
          cardHead.append(titleWrap, pill(label, statusTone(project.status)));
          card.append(cardHead);

          // Progress bar
          const prog = progressInfo(project);
          const progressWrap = element('div', null, 'progress-wrap');
          const meta = element('div', null, 'progress-meta');
          meta.append(element('span', `Lane: ${project.lane}`), element('span', prog.label));
          const track = element('div', null, 'progress-track');
          track.setAttribute('role', 'progressbar');
          track.setAttribute('aria-label', `${project.name} progress`);
          track.setAttribute('aria-valuemin', '0');
          track.setAttribute('aria-valuemax', '100');
          track.setAttribute('aria-valuenow', String(prog.percent));
          const fillClass = project.status === 'complete' ? 'progress-fill progress-fill-ok'
            : project.state === 'blocked' ? 'progress-fill progress-fill-warn'
            : 'progress-fill';
          const fill = element('div', null, fillClass);
          fill.style.width = `${Math.max(0, Math.min(100, prog.percent))}%`;
          track.append(fill);
          progressWrap.append(meta, track);
          card.append(progressWrap);

          // Document token budget & one-click lossless compaction
          if (project.budget && project.lane !== 'completed') {
            const over = Array.isArray(project.budget.over) ? project.budget.over : [];
            const budgetRow = element('div', null, 'card-head');
            const tokLabel = `Docs: ${(project.budget.bytes / 1024).toFixed(1)} KB (~${project.budget.tokens} tok)`;
            budgetRow.append(pill(over.length ? `${tokLabel} · over budget: ${over.join(', ')}` : tokLabel, over.length ? 'warn' : 'neutral'));
            if (over.length) {
              const compactBtn = element('button', 'Compact to history/', 'board-btn');
              compactBtn.type = 'button';
              compactBtn.addEventListener('click', () => void this.runBoardAction(
                'compact',
                ['--repo', repo.path, '--project', project.name, '--apply'],
                `Compacted ${repo.name}/${project.name} finished sections & older logs to history/.`,
                compactBtn,
              ));
              budgetRow.append(compactBtn);
            }
            card.append(budgetRow);
          }

          // Auto-advance toggle for non-completed projects
          if (project.lane !== 'completed') {
            const toggleLabel = element('label', null, 'switch');
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.setAttribute('role', 'switch');
            input.checked = Boolean(project.autoAdvance);
            input.addEventListener('change', () => void this.toggleAutoAdvance(repo, project, input));
            toggleLabel.append(input, document.createTextNode('Auto-advance when campaign runs'));
            card.append(toggleLabel);
          }

          // Blockers / reasons / next task
          const job = project.job;
          const blockerReason = project.statusReason || (project.reason !== job?.reason ? project.reason : null);
          if (blockerReason) card.append(element('p', blockerReason, 'blocker'));
          if (project.tasks?.next) {
            card.append(element('p', `Next: ${project.tasks.next}`, 'next-task muted'));
          }

          const closure = project.closure;
          if (closure && !closure.terminal) {
            const open = closure.checks.filter(item => !item.ok).map(item => item.label);
            card.append(element('p', `Closure ${closure.state}: ${open.length ? open.join('; ') : 'pending'}`, 'muted'));
          }
          if (job) {
            const phase = job.state === 'cancelled' ? 'canceled' : job.state;
            const detail = element('p', null, 'muted');
            detail.append(document.createTextNode(`Job ${phase} (last recorded)`));
            if (job.id) detail.append(document.createTextNode(' · '), element('code', job.id));
            const jobReason = job.reason?.replace(/; run total-recall plugin on meta-harness$/, '');
            if (jobReason && jobReason !== blockerReason) detail.append(document.createTextNode(` · ${jobReason}`));
            card.append(detail);
          }
          cards.append(card);
        }
        section.append(cards);
      }
      return section;
    }));
    if (!repos.length) this.results.append(element('p', 'No project documents found.'));
  }

  async runBoardAction(subcommand, args, successMessage, button) {
    if (!this.bridge?.run) return;
    if (button) button.disabled = true;
    this.alert.textContent = '';
    try {
      const reply = await this.bridge.run(subcommand, [...args, '--json']);
      const output = reply?.output ?? reply;
      const result = typeof output === 'string' ? JSON.parse(output) : output;
      if (reply?.success === false || result?.ok === false) {
        throw new Error(result?.error || `Action ${subcommand} failed.`);
      }
      this.feedback.textContent = successMessage;
      await this.refresh();
    } catch (error) {
      this.alert.textContent = error.message;
    } finally {
      if (button) button.disabled = false;
    }
  }

  renderCtoRunsTop() {
    if (!this.ctoRunsTopEl) return;
    const b = this.board;
    if (!b) { this.ctoRunsTopEl.hidden = true; return; }
    const selectedPath = this.filter.value;
    const selectedRepo = selectedPath
      ? this.report?.repositories?.find(r => r.path === selectedPath) ?? null
      : null;
    const selectedName = selectedRepo?.name?.toLowerCase() ?? null;
    const activeRuns = (b.runs ?? [])
      .filter(r => !['completed', 'cancelled'].includes(r.status))
      .filter(r => !selectedPath || r.checkoutPath === selectedPath || (selectedName && String(r.repo || '').toLowerCase() === selectedName));
    const hasAlert = activeRuns.some(r => r.needsHuman || r.status === 'awaiting-human' || r.status === 'failed' || r.status === 'stalled');

    this.ctoRunsTopEl.hidden = false;
    const head = element('div', null, 'repo-head');
    head.append(
      element('h2', `Active CTO Runs (${activeRuns.length})`),
      (() => {
        const superviseBtn = element('button', 'Supervise Runs', 'board-btn');
        superviseBtn.type = 'button';
        superviseBtn.addEventListener('click', () => void this.runBoardAction('runs', ['supervise'], 'Completed CTO run supervision pass.', superviseBtn));
        return superviseBtn;
      })(),
    );
    const box = element('div', null, hasAlert ? 'board-box board-box-alert' : 'board-box');
    box.style.marginTop = '10px';
    if (!activeRuns.length) {
      box.append(element('p', 'No active, stalled, or awaiting-human CTO runs.', 'muted'));
    } else {
      const ul = element('ul');
      for (const r of activeRuns.slice(0, 10)) {
        const li = element('li');
        const tone = r.needsHuman || r.status === 'awaiting-human' || r.status === 'failed'
          ? 'danger'
          : (r.status === 'running' ? 'accent' : 'warn');
        li.append(
          pill(r.status, tone),
          document.createTextNode(` ${r.repo}/${r.project || 'PROJECT'}: ${r.objective}${r.metaharnessJobId ? ` (${r.metaharnessJobId})` : ''}${r.humanReason ? ` — ${r.humanReason}` : ''}`),
        );
        ul.append(li);
      }
      box.append(ul);
    }
    this.ctoRunsTopEl.replaceChildren(head, box);
  }

  renderBoard() {
    if (!this.boardEl) return;
    const b = this.board;
    if (!b) { this.boardEl.hidden = true; return; }
    const selectedPath = this.filter.value;
    const selectedRepo = selectedPath
      ? this.report?.repositories?.find(r => r.path === selectedPath) ?? null
      : null;
    const selectedName = selectedRepo?.name?.toLowerCase() ?? null;
    const matchesRepo = item => {
      if (!selectedPath) return true;
      if (item.checkoutPath && item.checkoutPath === selectedPath) return true;
      if (selectedName && item.repoName && item.repoName.toLowerCase() === selectedName) return true;
      if (selectedName && item.upstream && item.upstream.toLowerCase() === selectedName) return true;
      if (selectedName && item.downstream && item.downstream.toLowerCase() === selectedName) return true;
      return false;
    };

    const sessions = (b.sessions?.sessions ?? []).filter(matchesRepo);
    const claims = (b.claims?.claims ?? []).filter(matchesRepo);
    const collisions = (b.collisions ?? []).filter(matchesRepo);
    const messages = (b.messages?.messages ?? []).filter(matchesRepo);
    const edges = (b.dependencies?.edges ?? []).filter(matchesRepo);
    const recentActivity = (b.recentActivity ?? []).filter(matchesRepo);
    const activeRuns = (b.runs ?? [])
      .filter(r => !['completed', 'cancelled'].includes(r.status))
      .filter(r => !selectedPath || r.checkoutPath === selectedPath || (selectedName && String(r.repo || '').toLowerCase() === selectedName));

    this.boardEl.hidden = false;
    const head = element('div', null, 'repo-head');
    const boardTitle = selectedRepo ? `Repository Activity Board — ${selectedRepo.name}` : 'Repository Activity Board';
    head.append(element('h2', boardTitle), element('span', `Updated ${shortDate(b.generatedAt)}`, 'muted'));
    const grid = element('div', null, 'board-grid');

    const makeBox = (title, items, renderItem, emptyText, alert = false) => {
      const box = element('div', null, alert ? 'board-box board-box-alert' : 'board-box');
      box.append(element('h3', `${title} (${items.length})`));
      if (!items.length) { box.append(element('p', emptyText, 'muted')); return box; }
      const ul = element('ul');
      for (const item of items.slice(0, 8)) ul.append(renderItem(item));
      box.append(ul);
      return box;
    };

    const makeActionButton = (label, onClick) => {
      const btn = element('button', label, 'board-btn');
      btn.type = 'button';
      btn.addEventListener('click', () => void onClick(btn));
      return btn;
    };

    grid.append(
      makeBox('Active CTO Runs', activeRuns, r => {
        const li = element('li');
        const tone = r.needsHuman || r.status === 'awaiting-human' || r.status === 'failed'
          ? 'danger'
          : (r.status === 'running' ? 'accent' : 'warn');
        li.append(
          pill(r.status, tone),
          document.createTextNode(` ${r.repo}/${r.project}: ${r.objective}${r.metaharnessJobId ? ` (${r.metaharnessJobId})` : ''}`),
        );
        return li;
      }, 'No active or stalled CTO runs.', activeRuns.some(r => r.needsHuman || r.status === 'awaiting-human')),
    );

    if (collisions.length) {
      grid.append(
        makeBox('Active Claim Collisions', collisions, col => {
          const li = element('li');
          const peers = (col.claims ?? []).map(c => `${c.harness ?? 'peer'}@${c.node ?? 'node'}`).join(' vs ');
          li.append(
            pill(col.hasExclusiveGuard ? 'exclusive-guard' : 'overlap', 'danger'),
            document.createTextNode(` ${col.repoName ?? 'repo'}: ${peers} (${(col.reasons ?? []).join(', ')})`),
          );
          return li;
        }, 'No collisions.', true),
      );
    }

    grid.append(
      makeBox('Active & Stale Sessions', sessions, s => {
        const li = element('li');
        li.append(
          pill(s.freshness, s.freshness === 'live' ? 'accent' : 'warn'),
          document.createTextNode(` ${s.harness}@${s.node} (${s.repoName ?? 'repo'}${s.branch ? ` [${s.branch}]` : ''})${s.objective ? `: ${s.objective}` : ''}`),
        );
        const actions = element('span', null, 'board-actions');
        actions.append(makeActionButton('End', btn => this.runBoardAction('session', ['end', '--id', s.sessionId], `Ended session ${s.sessionId}.`, btn)));
        li.append(actions);
        return li;
      }, 'No live or stale sessions.'),
      makeBox('Work Claims & Guards', claims, c => {
        const li = element('li');
        li.append(
          pill(c.mode, c.mode === 'exclusive-guard' ? 'danger' : 'info'),
          document.createTextNode(` ${c.repoName ?? 'repo'} [${c.paths?.length ? c.paths.join(', ') : c.scopeKind}]`),
        );
        const actions = element('span', null, 'board-actions');
        actions.append(makeActionButton('Release', btn => this.runBoardAction('claim', ['release', '--id', c.claimId], `Released claim ${c.claimId}.`, btn)));
        li.append(actions);
        return li;
      }, 'No active claims.'),
      makeBox('Unresolved Coordination Inbox', messages, m => {
        const li = element('li');
        li.append(
          pill(m.type, m.urgency === 'high' ? 'danger' : 'info'),
          document.createTextNode(` [${m.state}] ${m.subject} (${m.to?.kind}:${m.to?.target})`),
        );
        const actions = element('span', null, 'board-actions');
        if (m.state !== 'acknowledged' && m.state !== 'resolved') {
          actions.append(makeActionButton('Ack', btn => this.runBoardAction('msg', ['ack', '--id', m.messageId], `Acknowledged message ${m.messageId}.`, btn)));
        }
        if (m.state !== 'resolved') {
          actions.append(makeActionButton('Resolve', btn => this.runBoardAction('msg', ['resolve', '--id', m.messageId], `Resolved message ${m.messageId}.`, btn)));
        }
        li.append(actions);
        return li;
      }, 'Inbox clear.'),
      makeBox('Cross-Repo Dependencies', edges, e =>
        element('li', `${e.upstream} → ${e.downstream} (${e.relation}, ${e.source ?? 'declared'})`),
        'No dependencies.'),
      makeBox('Recent Activity', recentActivity, ev =>
        element('li', `${ev.type} · ${ev.actor} · ${ev.summary} (${shortDate(ev.at)})`),
        'No recent coordination events.'),
    );
    this.boardEl.replaceChildren(head, grid);
  }
}

if (!customElements.get('tr-project-manager-home')) customElements.define('tr-project-manager-home', ProjectManagerHome);

/* host.surface.theme() host.surface.onThemeChange() */
