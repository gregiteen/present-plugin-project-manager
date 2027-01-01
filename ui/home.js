/* Shared native surface, owner-specific teal accent. */
const icons={
  projects:'<path d="M3 6h7l2 2h9v12H3z"/><path d="M3 6V4h7l2 2"/>',
  chat:'<path d="M21 11a8 8 0 0 1-8 8H6l-3 2V11a9 9 0 0 1 18 0z"/><path d="M7 12h10M7 8h6"/>',
  refresh:'<path d="M20 7v5h-5M4 17v-5h5"/><path d="M5 8a8 8 0 0 1 13-3l2 3M19 16a8 8 0 0 1-13 3l-2-3"/>',
};
function icon(name){return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[name]+'</svg>';}
function el(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function label(state){return String(state||'unknown').replaceAll('-',' ').replace(/^./,c=>c.toUpperCase());}
function updated(value){const d=new Date(value);return Number.isFinite(d.getTime())?d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'Unknown time';}
function output(reply){if(reply?.success===false)throw Error('Unavailable');const v=reply?.output??reply;return typeof v==='string'?JSON.parse(v):v;}

class ProjectManagerHome extends HTMLElement {
  set host(h){this.bridge=h; if(this.isConnected)this.bind();}
  connectedCallback(){
    if(!this.shadowRoot){
      const root=this.attachShadow({mode:'open'});
      root.innerHTML=`<style>
      :host{display:block;color:var(--ph-ink,var(--color-text,#dbeae7));font:15px/1.45 "IBM Plex Sans",system-ui,sans-serif;--pm-accent:var(--ph-accent,#76c9bd);--pm-glass:color-mix(in srgb,var(--ph-surface,#28464a) 70%,transparent);--pm-border:color-mix(in srgb,currentColor 15%,transparent)}
      *{box-sizing:border-box} [hidden]{display:none!important} main{max-width:760px;padding:14px;margin:auto} header,nav,.toolbar{display:flex;align-items:center;gap:8px} header{justify-content:space-between} h1{font-size:22px;font-weight:650;letter-spacing:-.6px;margin:0} h2{font-size:16px;margin:0} button,input,select,summary{font:inherit;color:inherit}
      button,input,select{min-height:44px;background:var(--pm-glass);border:1px solid var(--pm-border);border-radius:12px;padding:8px 12px;min-width:0}
      button{cursor:pointer;transition:background .18s,transform .18s}button:active{transform:scale(.97)}button:disabled{opacity:.5;cursor:default}button[aria-pressed=true]{background:color-mix(in srgb,var(--pm-accent) 25%,var(--pm-glass));border-color:var(--pm-accent)}
      button:focus-visible,select:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid var(--pm-accent);outline-offset:2px} .icon{display:grid;place-items:center;width:46px;min-width:46px;height:46px;min-height:46px;flex:none;padding:0}
      .panel{background:var(--pm-glass);border:1px solid var(--pm-border);border-radius:18px;padding:12px;box-shadow:0 8px 24px #142c3020;backdrop-filter:blur(14px)} .view{margin-top:14px;animation:appear .18s ease-out}@keyframes appear{from{opacity:.65;transform:translateY(3px)}to{opacity:1;transform:none}} @media(prefers-reduced-motion:reduce){*,.view{animation:none!important;transition:none!important}}
      .metrics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:12px}.metric{text-align:left;min-height:78px;padding:12px}.metric strong{display:block;font-size:27px;line-height:1.15;color:var(--pm-accent)}.metric span{font-size:12px}
      .toolbar{margin:10px 0;align-items:stretch}.toolbar input{flex:1;width:40%}.toolbar select{max-width:48%} select option{background:var(--ph-surface,#223d40);color:var(--ph-ink,#e5eeec)}
      .row{margin-top:8px;padding:12px;overflow-wrap:anywhere}.row-head{display:flex;justify-content:space-between;gap:10px}.row-head strong{font-size:15px}.muted,.status{color:inherit;opacity:.75;font-size:12px}.status{margin:7px 0;min-height:18px}.status[data-tone=bad]{opacity:1;color:#eea9a0}.state{font-size:12px;display:flex;align-items:center;gap:6px;white-space:nowrap}.state:before{content:"";height:7px;width:7px;border-radius:50%;background:var(--pm-accent)}.state[data-state=failed]:before,.state[data-state=blocked]:before,.state[data-state=lost]:before{background:#e8a26c}.track{height:5px;background:var(--pm-border);border-radius:4px;overflow:hidden;margin-top:10px}.track>i{display:block;height:100%;background:var(--pm-accent);border-radius:4px}
      .more{width:100%;margin-top:10px}.chat-filters{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px}.chat-filters input,.chat-filters select{width:100%}.chat-filters details{grid-column:1/-1}.advanced{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;margin-top:8px} summary{min-height:44px;padding:11px 0;cursor:pointer;font-size:13px}
      .message{margin-top:8px;padding:12px;overflow-wrap:anywhere}.message p{margin:6px 0 0;white-space:pre-wrap}.message .muted{white-space:normal}.chat-title{font-weight:600}.chat-list{max-height:65vh;overflow:auto;overscroll-behavior:contain}.empty{padding:18px;text-align:center;font-size:13px}.source{margin-top:3px;font-size:12px;opacity:.7}
      </style><main>
      <header><h1>Projects</h1><nav><button type="button" class="icon" data-tab="projects" title="Projects" aria-label="Projects" aria-pressed="true">${icon('projects')}</button><button type="button" class="icon" data-tab="chat" title="Agent Chat" aria-label="Agent Chat" aria-pressed="false">${icon('chat')}</button><button class="icon refresh" type="button" title="Refresh" aria-label="Refresh">${icon('refresh')}</button></nav></header>
      <p class="status" role="status" aria-live="polite"></p>
      <section class="view projects"><div class="metrics"></div><div class="toolbar"><input type="search" class="search" placeholder="Find a project" aria-label="Find a project"><select class="filter" aria-label="Project status"><option value="">Current</option><option value="all">All projects</option><option value="ready">Ready</option><option value="running">Running</option><option value="blocked">Blocked</option><option value="complete">Complete</option><option value="archived">Archived</option></select></div><div class="list"></div><button type="button" class="more" hidden>More projects</button></section>
      <section class="view chat" hidden><div class="chat-filters"><select class="chat-repo" aria-label="Repository"><option value="">Repository</option></select><select class="chat-project" aria-label="Project"><option value="">All projects</option></select><input class="chat-search" type="search" aria-label="Search messages" placeholder="Find a message"><select class="chat-state" aria-label="Message state"><option value="">All states</option><option>sent</option><option>delivered</option><option>read</option><option>acknowledged</option><option>resolved</option></select><details><summary>More filters</summary><div class="advanced"><select class="chat-session" aria-label="Session"><option value="">All sessions</option></select></div></details></div><p class="source chat-status" role="status"></p><div class="chat-list"></div></section>
      </main>`;
      this.q=s=>root.querySelector(s);this.limit=12;this.tab='projects';
      for(const b of root.querySelectorAll('[data-tab]'))b.addEventListener('click',()=>this.setTab(b.dataset.tab));
      this.q('.refresh').addEventListener('click',()=>this.tab==='chat'?this.refreshChat():this.refresh());
      this.q('.search').addEventListener('input',()=>{this.limit=12;this.render();});
      this.q('.filter').addEventListener('change',()=>{this.limit=12;this.render();});
      this.q('.more').addEventListener('click',()=>{this.limit+=12;this.render();});
      this.q('.chat-repo').addEventListener('change',()=>{this.populateProjects();this.changeChat();});
      this.q('.chat-project').addEventListener('change',()=>this.changeChat());
      for(const selector of ['.chat-search','.chat-state','.chat-session'])this.q(selector).addEventListener(selector==='.chat-search'?'input':'change',()=>this.renderChat());
      this.timer=setInterval(()=>{if(this.isConnected&&!document.hidden&&this.tab==='chat'&&this.q('.chat-repo').value)this.refreshChat();},15000);
    }else if(!this.timer)this.timer=setInterval(()=>{if(this.isConnected&&!document.hidden&&this.tab==='chat')this.refreshChat();},15000);
    this.bind();
  }
  disconnectedCallback(){this.unsub?.();this.unsub=null;clearInterval(this.timer);this.timer=null;this.generation=(this.generation||0)+1;this.chatGeneration=(this.chatGeneration||0)+1;this.pending=null;this.chatPending=null;}
  bind(){
    this.unsub?.();this.unsub=null;
    if(!this.q)return;if(!this.bridge?.projectManagerSummary||!this.bridge?.projectManagerChat){this.feedback('Authenticated Project Manager service unavailable',true);return;}
    this.unsub=this.bridge.onScopeChange?.(()=>this.scopeChanged());
    this.scopeChanged();
  }
  scopeChanged(){
    this.generation=(this.generation||0)+1;this.pending=null;this.report=null;this.chatData=null;this.chatGeneration=(this.chatGeneration||0)+1;this.chatPending=null;
    this.q('.refresh').disabled=false;this.q('.list').replaceChildren();this.q('.metrics').replaceChildren();this.q('.chat-list').replaceChildren();
    this.q('.chat-repo').replaceChildren(new Option('Repository',''));this.populateProjects();this.q('.chat-status').textContent='';
    if(!this.bridge.scope||this.bridge.scope.status!=='ready'||this.bridge.scope.view?.node?.local!==true||this.bridge.scope.view?.node?.online!==true||this.bridge.scope.view?.node?.id==='local'||this.bridge.scope.view?.workspace?.id!=='global'||this.bridge.scope.view?.profile){this.feedback('Selected scope unavailable',true);return;}
    this.refresh();
  }
  feedback(s,bad=false){const n=this.q('.status');n.textContent=s;n.dataset.tone=bad?'bad':'ok';}
  setTab(tab){
    this.tab=tab;this.q('h1').textContent=tab==='chat'?'Agent Chat':'Projects';this.q('.projects').hidden=tab!=='projects';this.q('.chat').hidden=tab!=='chat';
    this.shadowRoot.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tab===tab)));
    if(tab==='chat')this.refreshChat();
  }
  async refresh(){
    if(!this.bridge?.projectManagerSummary||this.pending||!this.isConnected)return;
    const gen=this.generation,request={};this.pending=request;this.feedback('Refreshing…');this.q('.refresh').disabled=true;
    try {const data=output(await this.bridge.projectManagerSummary());
      if(!this.isConnected||gen!==this.generation)return;
      if(data?.ok!==true||data.schemaVersion!==1||data.source!=='selected-host'||!Array.isArray(data.repositories))throw Error('Unavailable');
      this.report=data;this.feedback((data.complete?'':'Partial · ')+'Selected host · '+updated(data.generatedAt),!data.complete);
      const sel=this.q('.chat-repo'),prev=sel.value;sel.replaceChildren(new Option('Repository',''),...data.repositories.filter(r=>r.available).map(r=>new Option(r.name,r.name)));sel.value=data.repositories.some(r=>r.name===prev&&r.available)?prev:'';
      this.populateProjects();this.render();if(this.tab==='chat')this.changeChat();
    }catch{if(this.isConnected&&gen===this.generation){this.report=null;this.q('.list').replaceChildren();this.q('.metrics').replaceChildren();this.feedback('No current project data',true);}}
    finally{if(this.pending===request){this.pending=null;this.q('.refresh').disabled=false;}}
  }
  render(){
    if(!this.report)return;
    const rows=this.report.repositories.flatMap(r=>(r.projects||[]).map(p=>({repo:r.name,...p})));
    const stats=[['ready','Ready'],['running','Running'],['blocked','Blocked'],['complete','Complete']];
    this.q('.metrics').replaceChildren(...stats.map(([k,name])=>{const b=el('button',undefined,'metric');b.type='button';b.setAttribute('aria-pressed',String(this.q('.filter').value===k));b.append(el('strong',String(rows.filter(r=>r.status===k).length)),el('span',name));b.onclick=()=>{this.q('.filter').value=this.q('.filter').value===k?'':k;this.limit=12;this.render();};return b;}));
    const state=this.q('.filter').value,query=this.q('.search').value.trim().toLowerCase();
    const filtered=rows.filter(r=>(state==='all'||(state?r.status===state:r.status!=='archived'))&&(!query||(r.name+' '+r.repo).toLowerCase().includes(query)));
    const priority=r=>r.status==='running'?0:['blocked','failed','lost','needs-verification'].includes(r.status)?1:r.status==='ready'?2:3;
    filtered.sort((a,b)=>priority(a)-priority(b)||a.name.localeCompare(b.name));
    this.q('.list').replaceChildren(...filtered.slice(0,this.limit).map(r=>{const a=el('article',undefined,'panel row'),head=el('div',undefined,'row-head'),title=el('div'),status=el('span',label(r.status),'state');status.dataset.state=r.status;title.append(el('strong',r.name),el('div',r.repo,'muted'));head.append(title,status);a.append(head);const total=r.tasks?.total||0,done=r.tasks?.done||0;if(r.closure?.length){const details=el('details');details.append(el('summary','Pending checks · '+r.closure.length),el('div',r.closure.map(label).join(' · '),'muted'));a.append(details);}if(total){const track=el('div',undefined,'track'),fill=el('i');track.setAttribute('role','progressbar');track.setAttribute('aria-label',r.name+' progress');track.setAttribute('aria-valuemin','0');track.setAttribute('aria-valuemax',String(total));track.setAttribute('aria-valuenow',String(Math.min(done,total)));fill.style.width=Math.min(100,100*done/total)+'%';track.append(fill);a.append(track,el('div',done+' / '+total+' tasks','muted'));}return a;}));
    if(!filtered.length)this.q('.list').append(el('p','No matching projects','empty'));
    this.q('.more').hidden=filtered.length<=this.limit;
    this.q('.more').textContent='More projects · '+Math.max(0,filtered.length-this.limit);
  }
  populateProjects(){const p=this.q('.chat-project'),old=p.value,repo=this.report?.repositories?.find(r=>r.name===this.q('.chat-repo').value);p.replaceChildren(new Option('All projects',''),...(repo?.projects||[]).map(x=>new Option(x.name,x.name)));p.value=repo?.projects?.some(x=>x.name===old)?old:'';}
  changeChat(){this.chatGeneration=(this.chatGeneration||0)+1;this.chatPending=null;this.chatData=null;this.q('.chat-list').replaceChildren();this.q('.chat-session').replaceChildren(new Option('All sessions',''));this.refreshChat();}
  async refreshChat(){
    if(!this.isConnected||this.tab!=='chat'||this.chatPending||!this.bridge?.projectManagerChat)return;
    const repo=this.q('.chat-repo').value,proj=this.q('.chat-project').value;
    if(!repo){this.q('.chat-status').textContent='Choose a repository';return;}
    const gen=this.chatGeneration||0,request={};this.chatPending=request;this.q('.chat-status').textContent='Refreshing messages…';
    try{const data=output(await this.bridge.projectManagerChat({repoName:repo,...(proj?{projectName:proj}:{})}));if(!this.isConnected||gen!==(this.chatGeneration||0))return;
      if(data?.ok!==true||data.schemaVersion!==1||data.source!=='selected-host'||data.scope?.repoName!==repo||(data.scope?.projectName||'')!==proj||!Array.isArray(data.messages)||!Array.isArray(data.sessions))throw Error('Scope unavailable');
      this.chatData=data;const sel=this.q('.chat-session'),prev=sel.value;sel.replaceChildren(new Option('All sessions',''),...data.sessions.map(s=>new Option([s.harness,s.sessionId].filter(Boolean).join(' · '),s.sessionId)));if(data.sessions.some(s=>s.sessionId===prev))sel.value=prev;this.renderChat();
    }catch{if(this.isConnected&&gen===(this.chatGeneration||0)){this.chatData=null;this.q('.chat-list').replaceChildren();this.q('.chat-status').textContent='No current messages for this scope';}}
    finally{if(this.chatPending===request)this.chatPending=null;}
  }
  renderChat(){
    const data=this.chatData;if(!data)return;const state=this.q('.chat-state').value,sid=this.q('.chat-session').value,search=this.q('.chat-search').value.toLowerCase();
    const rows=data.messages.filter(m=>(!state||m.state===state)&&(!sid||m.from?.sessionId===sid||m.to?.target===sid)&&(!search||[m.subject,m.body,m.from?.actor].some(s=>String(s||'').toLowerCase().includes(search))));
    this.q('.chat-status').textContent='Selected host · '+updated(data.generatedAt)+' · '+data.messages.length+'/'+data.total+' messages';
    this.q('.chat-list').replaceChildren(...rows.map(m=>{const a=el('article',undefined,'panel message');a.append(el('div',m.subject||'Workflow message','chat-title'),el('div',[m.type,m.from?.actor||m.from?.harness||'Unknown sender',m.to?.target?'→ '+m.to.target:'',m.state,updated(m.createdAt)].filter(Boolean).join(' · '),'muted'),el('p',m.body||'(No message body)'));return a;}));
    if(!rows.length)this.q('.chat-list').append(el('p',data.messages.length?'No matching messages':'No retained workflow messages','empty'));
  }
}
if(!customElements.get('tr-project-manager-home'))customElements.define('tr-project-manager-home',ProjectManagerHome);
/* host.surface.theme() host.surface.onThemeChange() */
