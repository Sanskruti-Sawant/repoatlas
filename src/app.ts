import { shortestPath } from './routes.mjs';
import { evidence, clarification, draftCases, exportTest } from './mentor.mjs';
import { icons } from './icons';

type Summary = { text: string; mode: string; citations: {path: string; line: number}[]; unavailable?: boolean };
type Node = { plan?: { binding?: string; issue?: string; framework: string; format: string; nearby?: string }; documentation?: string; parameters?: string[]; id: string; name: string; kind: string; path?: string; group?: string; language?: string; role: string; roles?: string[]; evidence?: Record<string, string>; highImpact?: boolean; impact?: { files: number; groups: number; typeOnly: number }; members?: string[]; summary?: Summary; exports?: string[]; label?: string; line?: number };
type Edge = {source: string; target: string; kind: string; status: string; line: number; label: string; sourceFile?: string; targetFile?: string; path?: string; targetLine?: number; caller?: string};
type Step = { id: string; reason: string; from?: string; relation?: string; line: number; targetLine?: number };
type Graph = {
  repo: {name: string; owner: string; ref: string; sha: string; url?: string; demo?: boolean};
  nodes: Node[]; groups: Node[]; edges: Edge[]; flowSteps: Node[]; functions: Node[];
  details: Record<string, { calls: Edge[]; flows: Edge[]; gaps: {path: string; line: number; label: string; reason: string; kind: string}[] }>;
  coverage: Record<string, number>; languages?: Record<string, number>; limitations: string[]; ai: boolean; version: string; onboarding: Step[];
};

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
const icon = (name: string) => icons[name] || '';
const attr = escapeHtml;
const roles: Record<string, { label: string; icon: string }> = {
  entry: { label: 'Entry point', icon: 'zap' },
  logic: { label: 'Business logic', icon: 'boxes' },
  integration: { label: 'Integration', icon: 'plug' },
  utility: { label: 'Utility', icon: 'code-xml' },
  other: { label: 'Other', icon: 'file-code-2' },
};
const edgeLabels: Record<string, string> = { import: 'Runtime import', type: 'Type only', call: 'Function call', flow: 'Data flow', test: 'Test reference' };
const exampleUrl = '/workspace?analysis=demo';
let graph: Graph;
let nodeMap = new Map<string, Node>();
let graphId = '';
let view = 'graph';
let scope = 'files';
let edgeMode = 'deps';
let role = 'all';
let focus = '';
let selected = '';
let detailTab = 'overview';
let query = '';
let depth = 1;
let group = '';
let pathGroup = '';
let pathSteps: Step[] | null = null;
let openFilters = false;
let notice = '';
let progress = '';
let submitting = false;
let repoValue = '';
let pan = { x: 0, y: 0, zoom: 0 };
let world = { w: 700, h: 455 };
let fit = 1;
let drag: { x: number; y: number; startX: number; startY: number; id: number } | null = null;
let observer: ResizeObserver | undefined;
let lastSearch = 0;
let pathRequest = 0;
const summaries = new Map<string, Summary>();
const pendingSummary = new Set<string>();

function action(label: string, key: string, glyph: string, classes = '', extra = '') {
  return `<button type="button" class="${classes}" data-action="${key}" ${extra}>${icon(glyph)}<span>${label}</span></button>`;
}

function localLink(path: string, line: number, label: string, classes = '') {
  if (graph.repo.demo) return `<button type="button" class="${classes}" data-source="${attr(path)}" data-line="${line}">${label}</button>`;
  const url = graph.repo.url + '/blob/' + graph.repo.sha + '/' + path.split('/').map(encodeURIComponent).join('/') + '#L' + line;
  return `<a class="${classes}" href="${attr(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

function badge(role: string) {
  return `<span class="role-chip ${role}"><i></i>${roles[role]?.label || 'Other'}</span>`;
}

function repositoryLabel() {
  return escapeHtml(graph.repo.name);
}

let pendingClick = 0;
let explorer = false;
let trace: Edge[] = [];
let pins = new Set<string>();
let readFiles = new Set<string>();
const collapsed = new Set<string>();
const visited: ReturnType<typeof snapshot>[] = [];
function snapshot() {
  return {view, scope, edgeMode, role, focus, group, selected, activeFunction, depth, detailTab,
    query, pan: {...pan}, trace, scroll: window.scrollY};
}
function remember() {
  visited.push(snapshot());
  if (visited.length > 40) visited.shift();
}
function previous() {
  const last = visited.pop();
  if (!last) return;
  ({ view, scope, edgeMode, role, focus, group, selected, activeFunction, depth, detailTab, query, pan, trace } = last);
  openFilters = false;
  syncViewLink();
  render();
  window.scrollTo(0,last.scroll);
}
function saved(key: string) {
  try { return localStorage.getItem('atlas:' + key) || ''; } catch { return ''; }
}
function save(key: string, value: string) {
  try { localStorage.setItem('atlas:' + key, value); } catch { /* Session state remains usable. */ }
}
function storedSet(key: string) {
  try { return new Set<string>(JSON.parse(saved(graphId + key) || '[]')); } catch { return new Set<string>(); }
}
function resizeHandle(side: string) {
  return `<button class="splitter" data-resize="${side}" aria-label="Resize ${side} with arrow keys"></button>`;
}
function attachHandles() {
  document.querySelectorAll<HTMLElement>('[data-resize]').forEach(handle => {
    const side = handle.dataset.resize!;
    const direction = side === 'explorer' ? 1 : -1;
    const width = () => handle.parentElement!.offsetWidth;
    function resize(px: number) {
      const size = Math.round(Math.max(side === 'explorer' ? 180 : 280, Math.min(px, innerWidth * .36)));
      document.documentElement.style.setProperty('--'+side, size+'px');
      save(side+'Size',String(size));
    }
    handle.onpointerdown = e => {
      const start = e.clientX, initial = width();
      handle.setPointerCapture(e.pointerId);
      handle.onpointermove = move => resize(initial + direction * (move.clientX - start));
      handle.onlostpointercapture = () => { handle.onpointermove = null; };
    };
    handle.onkeydown = e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      resize(width() + direction * (e.key === 'ArrowRight' ? 20 : -20));
    };
  });
}
function fileTree() {
  const dirs = new Map<string,Node[]>();
  for (const file of graph.nodes) {
    const dir = file.id.slice(0,file.id.lastIndexOf('/') + 1) || '/';
    if (!dirs.has(dir)) dirs.set(dir,[]);
    dirs.get(dir)!.push(file);
  }
  return `<aside class="explorer"><header>Explorer ${action('', 'explorer', 'x', 'icon-button','aria-label="Close explorer"')}</header>
    <div class="file-tree">${Array.from(dirs).sort(([a],[b])=>a.localeCompare(b)).map(([dir, files]) =>
      `<details data-dir="${attr(dir)}" ${collapsed.has(dir) ? '' : 'open'}><summary>${escapeHtml(dir)}</summary>
      ${files.map(file => `<button data-tree="${attr(file.id)}" title="${attr(file.id)}" aria-pressed="${file.id === selected}">${icon('file-code-2')}${escapeHtml(file.name)}</button>`).join('')}</details>`).join('')}</div>
    ${resizeHandle('explorer')}</aside>`;
}
function trailBar() {
  const ids = trace.length ? [trace[0].source,...trace.map(e=>e.target)] : [...pins];
  if (!ids.length) return '';
  return `<div class="trail">${trace.length ? action('Exit trace','exit-trace','x','button') : 'Pinned'}
    ${ids.map((id,i)=>`<button data-jump="${attr(id)}" title="${attr(id)}">${escapeHtml(nodeMap.get(id)?.name)}</button>` +
      (trace.length ? (i < ids.length-1 ? icon('arrow-right') : '') :
        `<button data-unpin="${attr(id)}" aria-label="Unpin ${attr(id)}">${icon('x')}</button>`)).join('')}</div>`;
}
function traceEvidence() {
  if (!trace.length) return '';
  return `<section class="trace-evidence"><h3>${edgeMode === 'call' ? 'Call sites' : 'Import sites'} · Static analysis</h3>
    <ol>${trace.map(edge=>{
      const file = edge.sourceFile || edge.source;
      const from = nodeMap.get(edge.source)?.name;
      const to = nodeMap.get(edge.target)?.name;
      return `<li><span>${escapeHtml(from)} → ${escapeHtml(to)}</span>
        ${localLink(file,edge.line, escapeHtml(file)+':'+edge.line,'inline-link')}</li>`;
    }).join('')}</ol>
  </section>`;
}

function traceDialog() {
  showDialog('Trace a path','Find the shortest directed path in this snapshot.',
    `<form class="route-form"><label>Relationship<select id="relation"><option value="call">Function calls</option><option value="import">File imports</option></select></label>
    <label>From<select id="origin"></select></label><label>To<select id="destination"></select></label>
    <button class="button primary">Trace path</button><p role="status"></p></form>`);
  const kind = $<HTMLSelectElement>('#relation');
  const from = $<HTMLSelectElement>('#origin'), to = $<HTMLSelectElement>('#destination');
  let edges:Edge[] = [];
  function populate() {
    const functions = kind.value === 'call';
    edges = graph.edges.filter(e=>e.kind===kind.value && e.status === 'internal');
    const items = functions ? graph.functions : graph.nodes;
    const start = items.find(n=> n.id === (functions ? activeFunction : selected)) ||
      items.find(n=>n.role === 'entry' && edges.some(e=>e.source===n.id)) || items.find(n=>edges.some(e=>e.source===n.id));
    const options = [...items].sort((a,b)=>a.name.localeCompare(b.name)).map(n=>
      `<option value="${attr(n.id)}">${escapeHtml(functions ? n.name+' · '+n.path+':'+n.line : n.path)}</option>`).join('');
    from.innerHTML = to.innerHTML = options;
    if (start) from.value = start.id;
    const target = edges.find(e=>e.source===from.value && items.some(n=>n.id===e.target));
    if (target) to.value = target.target;
    $('.route-form [role=status]').textContent = edges.length ? 'Static relationships only. Actual execution may vary.' : 'No resolved relationships for this mode.';
  }
  if (!graph.functions.length) kind.value='import';
  kind.onchange = populate;
  populate();
  $('.route-form').onsubmit = event => {
    event.preventDefault();
    const route = shortestPath(edges,from.value,to.value);
    if (!route.length) {
      $('.route-form [role=status]').textContent = from.value===to.value ? 'Choose two different endpoints.' : 'No directed path found in the analyzed files. Try reversing the endpoints.';
      return;
    }
    remember();
    clearFocus();
    selected = activeFunction = '';
    role = 'all';
    scope = 'files';
    edgeMode = kind.value;
    trace = route;
    pan.zoom = innerWidth < 760 ? 0 : 1;
    $<HTMLDialogElement>('#dialog').close();
    render();
  };
}
function togglePin(id:string) {
  if (pins.has(id)) pins.delete(id); else pins.add(id);
  save(graphId+':pins',JSON.stringify([...pins]));
  render();
}
function jumpTo(id:string) {
  const node = nodeMap.get(id);
  if (!node) return;
  remember();
  if (!trace.length) {
    clearFocus();
    role='all';
    scope=node.kind==='group'?'modules':'files';
    edgeMode=node.kind==='function'?'call':'deps';
  }
  explorer = explorer && innerWidth > 900;
  chooseNode(id,false);
}
function progressText(steps:Step[]) {
  return steps.filter(step=>readFiles.has(step.id)).length+' of '+steps.length+' files read';
}

function workspaceNav() {
  const tabs = [
    ['graph', 'network', 'Architecture', 'Graph'],
    ['path', 'route', 'Onboarding path', 'Path'],
    ['files', 'files', 'Repository files', 'Files'],
    ['functions', 'code-xml', 'Functions & tests', 'Functions & tests'],
  ];
  return `<nav class="workspace-nav" aria-label="Workspace">
    ${tabs.map(([id, glyph, label, short]) => `<button data-nav="${id}" aria-label="${label}" ${view === id ? 'aria-current="page"' : ''}>
      ${icon(glyph)}<span class="long-label">${label}</span><span class="short-label">${short}</span>
    </button>`).join('')}
  </nav>`;
}

function statusMessage() {
  return `<div id="status-message" aria-live="polite">${progress ? `<div class="message pending">${icon('loader-circle')}${escapeHtml(progress)}</div>` : notice ? `<div class="message error">${icon('circle-help')}${escapeHtml(notice)}</div>` : ''}</div>`;
}

function workspaceStart() {
  return `<main class="workspace-start">
    <header class="site-head">
      <a class="site-brand" href="/"><img src="/repoatlas-mark.png" alt="" width="48" height="48">RepoAtlas</a>
      <nav><a href="${exampleUrl}">Explore the demo</a></nav>
    </header>
    <section class="setup">
      <h1>Analyze a repository</h1>
      <p>Paste a public GitHub URL to map the default branch. RepoAtlas reads the source without running it.</p>
      <form id="repo-form" class="repo-form">
        <label class="repo-input">${icon('github')}<input id="repo-input" aria-label="Public GitHub repository URL" type="url" required autocapitalize="none" spellcheck="false" value="${attr(repoValue)}" placeholder="https://github.com/owner/repository" ${submitting ? 'readonly' : ''}></label>
        <button class="button primary" ${submitting ? 'disabled' : ''}>${submitting ? 'Analyzing…' : 'Analyze repository'}${icon(submitting ? 'loader-circle' : 'arrow-right')}</button>
      </form>
      ${statusMessage()}
      <p class="small">JavaScript, TypeScript, Python, Java and Go. Function tracing and test drafts support JavaScript and TypeScript.</p>
      <h2>Try Northstar Orders</h2>
      <nav class="tour" aria-label="Example repository">
        <a href="${exampleUrl}">Explore the architecture<small>Trace an order from the API to payment and storage.</small></a>
        <a href="${exampleUrl}#onboarding">Read the code in order<small>Start with the server and follow the suggested files.</small></a>
        <a href="${exampleUrl}#functions">Test a change<small>Find a function and draft a test using its callers and existing tests.</small></a>
      </nav>
    </section>
  </main>`;
}

function header() {
  const repo = graph.repo;
  return `<header class="repo-header">
      <a href="/" class="site-brand" aria-label="RepoAtlas home"><img src="/repoatlas-mark.png" width="36" height="36" alt=""><span>RepoAtlas</span></a>
      <span class="separator">/</span>
      <h1 title="${attr(repo.name)}">${repo.demo ? '' : `<span>${escapeHtml(repo.owner)}/</span>`}${repositoryLabel()}</h1>
      <span class="branch">${icon('git-branch')}${escapeHtml(repo.ref || 'main')}</span>
      ${repo.demo ? '<span class="repo-meta">Example</span>' : repo.sha ? `<a class="repo-meta" href="${attr(repo.url + '/commit/' + repo.sha)}" target="_blank" rel="noopener noreferrer">${escapeHtml(repo.sha.slice(0, 7))}${icon('arrow-up-right')}</a>` : ''}
      <button class="coverage-link" data-action="coverage" aria-label="Analysis coverage" title="Analysis coverage">${icon('circle-help')}<span>Analysis coverage</span></button>
      <a href="/workspace" class="button soft">New analysis</a>

      <button class="icon-button" data-action="settings" title="Workspace settings" aria-label="Workspace settings">${icon('list-filter')}</button>
      <button class="icon-button share" data-action="share" aria-label="Share snapshot" title="Share snapshot">${icon('arrow-up-right')}</button>
    </header>
    ${workspaceNav()}
    <div class="page-content">
      ${statusMessage()}
      <div id="main-view">${view === 'graph' ? graphPanel() : view === 'path' ? pathPanel() : view === 'functions' ? functionsPanel() : filesPanel()}</div>
    </div>`;
}

function render() {
  clearTimeout(pendingClick);
  const previousScroll = $('.file-tree')?.scrollTop || 0;
  observer?.disconnect();
  $('#app').innerHTML = graph ? '<main class="main">' + header() + '</main>' : workspaceStart();
  if (graph && view === 'graph') {
    setupCanvas();
    attachHandles();
    if (detailTab === 'source') void loadInlineSource();
    if ($('.file-tree')) $('.file-tree').scrollTop = previousScroll;
    document.querySelectorAll<HTMLDetailsElement>('[data-dir]').forEach(el=>{
      el.ontoggle=()=>{ if(el.open) collapsed.delete(el.dataset.dir!); else collapsed.add(el.dataset.dir!); };
    });
  }
}

function searchBox(hint = 'Find a file or feature…') {
  return `<label class="search-box">${icon('search')}<span class="sr-only">Search files, symbols or features</span><input id="graph-search" autocomplete="off" placeholder="${hint}" value="${attr(query)}"><kbd>/</kbd></label><div class="search-popover" id="search-results" hidden></div>`;
}

function graphPanel() {
  return `<section class="workspace" aria-label="Architecture graph">
    <div class="graph-heading" aria-label="Architecture graph controls">
      <div class="toolbar">
        <button class="icon-button" data-action="back" title="Previous view" aria-label="Previous view" ${visited.length ? '' : 'disabled'}>${icon('arrow-left')}</button>
        <button class="icon-button" data-action="explorer" aria-label="File explorer" title="File explorer" aria-pressed="${explorer}">${icon('panel-left-close')}</button>
        ${action('Trace path','route','route','button trace-action')}
        <div class="segmented" aria-label="Graph level">
          <button data-scope="modules" class="${scope === 'modules' ? 'active' : ''}">${icon('layers')}<span>Modules</span></button>
          <button data-scope="files" class="${scope === 'files' ? 'active' : ''}">${icon('file-code-2')}<span>Files</span></button>
        </div>
        <div class="search-wrap">${searchBox()}</div>
        <div class="filter-wrap">${action('Filters', 'filters', 'list-filter', 'button filter-button' + (role !== 'all' || edgeMode !== 'deps' ? ' checked' : ''), 'aria-expanded="' + openFilters + '"')}
          ${openFilters ? `<div class="filter-menu"><label>Relationship<select id="filter-edges">${[['deps','Dependencies'],['import','Runtime imports'],['type','Type-only imports'],['call','Function calls'],['flow','Data flow']].map(([v, l]) => `<option value="${v}" ${v === edgeMode ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label>File role<select id="filter-role"><option value="all">All roles</option>${Object.entries(roles).map(([v,r]) => `<option value="${v}" ${v === role ? 'selected' : ''}>${r.label}</option>`).join('')}<option value="impact" ${role === 'impact' ? 'selected' : ''}>High impact</option></select></label>${action('Reset filters','reset-filters','x','filter-reset')}</div>` : ''}
        </div>
      </div>
        <div class="graph-subbar"><div class="legend">
          ${['entry', 'logic', 'integration', 'utility'].map(key => `<button class="legend-item ${key} ${role === key ? 'on' : ''}" data-role="${key}" aria-pressed="${role === key}"><i></i>${roles[key].label}</button>`).join('')}
          <button class="legend-item impact ${role === 'impact' ? 'on' : ''}" data-role="impact" aria-pressed="${role === 'impact'}">${icon('zap')}High impact</button>
        </div>${focus || group ? action('Reset view', 'reset-focus', 'x', 'reset-view') : ''}</div>
    </div>
    ${trailBar()}
    <div class="work-body ${explorer ? 'has-tree' : ''} ${trace.length ? 'tracing' : ''} ${selected ? 'has-inspector' : ''}">
      ${explorer ? fileTree() : ''}
      <div class="graph-column">
        <div id="stage" class="stage" tabindex="0" aria-label="Repository dependency graph. Use the arrow keys to pan.">
          <div id="graph-world" class="graph-world"></div>

        </div>
        ${traceEvidence()}
        <div class="graph-footer"><span id="graph-count"></span><span class="graph-hint">${icon('arrow-right')}${edgeMode === 'flow' ? 'Potential value flow' : edgeMode === 'call' ? 'Calls' : 'Depends on'}</span><span id="zoom-value">100%</span><div class="canvas-controls"><button data-action="zoom-in" aria-label="Zoom in" title="Zoom in">${icon('plus')}</button><button data-action="zoom-out" aria-label="Zoom out" title="Zoom out">${icon('minus')}</button><button data-action="fit" aria-label="Fit graph" title="Fit graph">${icon('maximize')}</button></div></div>
      </div>
      ${selected ? `<aside class="inspector" id="inspector" aria-label="Component details">${resizeHandle("inspector")}<div class="inspector-body">${inspector()}</div></aside>` : ''}
    </div>
  </section>`;
}

function roleClass(node: Node) {
  if (node.kind === 'group') return node.role || 'other';
  return node.role || nodeMap.get(node.path || '')?.role || 'other';
}

function matchingRole(node: Node) {
  return role === 'all' || (role === 'impact' ? node.highImpact || nodeMap.get(node.path || '')?.highImpact : (node.roles || nodeMap.get(node.path || '')?.roles || [node.role]).includes(role));
}

function fileIdsForFocus() {
  if (group) return new Set(graph.groups.find(node => node.id === group)?.members || []);
  if (!focus) return null;
  if (neighborhoodData?.graphId === graphId && neighborhoodData.focus === focus && neighborhoodData.depth === depth) return new Set(neighborhoodData.result.nodes.map(node => node.id));
  const ids = new Set([focus]);
  for (let i = 0; i < depth; i++) {
    const additions = new Set<string>();
    for (const edge of graph.edges) {
      if (edge.kind === 'flow' || edge.status !== 'internal') continue;
      const from = edge.sourceFile || edge.source;
      const to = edge.targetFile || edge.target;
      if (ids.has(from) || ids.has(to)) {
        additions.add(from);
        additions.add(to);
      }
    }
    additions.forEach(id => ids.add(id));
  }
  return ids;
}

function graphContent() {
  if (trace.length) {
    const nodes = [trace[0].source,...trace.map(e=>e.target)].map(id=>nodeMap.get(id)!);
    return {nodes, edges:trace, total:nodes.length};
  }
  const activeIds = fileIdsForFocus();
  const groupMode = scope === 'modules' && edgeMode !== 'flow' && edgeMode !== 'call';
  let nodes: Node[];
  if (edgeMode === 'flow') {
    const files = activeIds || (selected && nodeMap.get(selected)?.kind === 'file' ? new Set([selected]) : null);
    const local = graph.edges.filter(edge => edge.kind === 'flow' && (!files || files.has(edge.path || '')));
    const inputs = files ? flowInputs(files, local) : [];
    const traced = inputs.length ? forwardTrace(inputs, 42) : [];
    const relevant = new Set([...traced, ...local].flatMap(edge => [edge.source, edge.target]));
    nodes = [...relevant].map(id => nodeMap.get(id)).filter((node): node is Node => Boolean(node && matchingRole(node)));
  } else if (edgeMode === 'call') {
    const files = activeIds || (selected && nodeMap.get(selected)?.kind === 'file' ? new Set([selected]) : null);
    const relevant = new Set(graph.edges.filter(edge => edge.kind === 'call' && (!files || files.has(edge.sourceFile || '') || files.has(edge.targetFile || ''))).flatMap(edge => [edge.source, edge.target]));
    nodes = [...graph.functions, ...graph.nodes].filter(node => relevant.has(node.id) && matchingRole(node));
  } else if (groupMode) {
    nodes = graph.groups.filter(matchingRole).sort((a, b) =>
      Number(b.role === 'entry') - Number(a.role === 'entry') || Number(b.highImpact) - Number(a.highImpact) ||
      (b.members?.length || 0) - (a.members?.length || 0));
  } else {
    nodes = graph.nodes.filter(node => (!activeIds || activeIds.has(node.id)) && matchingRole(node));
    nodes.sort((a, b) => Number(b.id === focus) - Number(a.id === focus) || Number(b.id === selected) - Number(a.id === selected) || Number(b.role === 'entry') - Number(a.role === 'entry') || (b.impact?.files || 0) - (a.impact?.files || 0) || a.name.localeCompare(b.name));
  }
  if (pins.size) {
    const extras = [...pins].map(id=>nodeMap.get(id)).filter((n): n is Node =>
      !!n && (groupMode ? n.kind === 'group' : edgeMode === 'call' ? n.kind === 'function' : edgeMode !== 'flow' && n.kind === 'file'));
    nodes = [...new Set([...extras,...nodes])];
  }
  const total = nodes.length;
  nodes = nodes.slice(0, edgeMode === 'flow' ? 26 : 32);
  const ids = new Set(nodes.map(node => node.id));
  const result = new Map<string, Edge>();
  const membership = new Map(graph.groups.flatMap(g => (g.members || []).map(id => [id, g.id] as const)));
  for (const edge of graph.edges) {
    if (edgeMode === 'deps' ? !['import', 'type'].includes(edge.kind) : edge.kind !== edgeMode) continue;
    const source = (groupMode ? membership.get(edge.source) : edge.source) || '';
    const target = (groupMode ? membership.get(edge.target) : edge.target) || '';
    if (source === target || !ids.has(source) || !ids.has(target)) continue;
    const key = source + '\0' + target + (edgeMode === 'deps' ? '' : '\0' + edge.kind);
    if (!result.has(key) || edge.kind === 'import') result.set(key, { ...edge, source, target });
  }
  return { nodes, edges: [...result.values()], total };
}

function flowInputs(files: Set<string>, edges: Edge[]) {
  const origins = new Set(edges.map(edge => edge.source));
  const candidates = graph.flowSteps.filter(step => files.has(step.path || '') && origins.has(step.id));
  const requests = candidates.filter(step => step.kind === 'property' && /request|req\./i.test(step.label || ''));
  return (requests.length ? requests : candidates.filter(step => step.kind === 'parameter')).slice(0, 4);
}

function forwardTrace(inputs: Node[], limit: number) {
  const bySource = new Map<string, Edge[]>();
  for (const edge of graph.edges) {
    if (edge.kind !== 'flow') continue;
    if (!bySource.has(edge.source)) bySource.set(edge.source, []);
    bySource.get(edge.source)!.push(edge);
  }
  const queue = inputs.map(step => step.id);
  const seen = new Set(queue);
  const result: Edge[] = [];
  for (let i = 0; i < queue.length; i++) {
    for (const edge of bySource.get(queue[i]) || []) {
      if (seen.has(edge.target)) continue;
      seen.add(edge.target);
      queue.push(edge.target);
      result.push(edge);
      if (result.length >= limit) return result;
    }
  }
  return result;
}

function layout(nodes: Node[], edges: Edge[]) {
  const positions = new Map<string, [number, number]>();
  if (trace.length) {
    const cols = innerWidth <= 760 ? 1 : Math.min(4, nodes.length);
    const rowHeight = cols === 1 ? 85 : 116;
    world = { w: cols * 228, h: Math.ceil(nodes.length / cols) * rowHeight };
    nodes.forEach((node,i)=>{
      const row = Math.floor(i / cols);
      positions.set(node.id,[26 + 228 * (row%2 ? cols-1-i%cols : i%cols),(rowHeight-58)/2+rowHeight*row]);
    });
    return positions;
  }
  const incoming = new Map(nodes.map(node => [node.id, 0]));
  const outgoing = new Map(nodes.map(node => [node.id, [] as string[]]));
  for (const edge of edges) {
    incoming.set(edge.target, incoming.get(edge.target)! + 1);
    outgoing.get(edge.source)?.push(edge.target);
  }
  const ordered = [...nodes].sort((a, b) => Number(b.id === focus) - Number(a.id === focus) || Number(b.role === 'entry') - Number(a.role === 'entry') || incoming.get(a.id)! - incoming.get(b.id)!);
  const layers = new Map<string, number>();
  for (const seed of ordered) {
    if (layers.has(seed.id)) continue;
    layers.set(seed.id, 0);
    const queue = [seed.id];
    for (let index = 0; index < queue.length; index++) {
      const parent = queue[index];
      for (const child of outgoing.get(parent) || []) {
        if (layers.has(child)) continue;
        layers.set(child, Math.min(3, layers.get(parent)! + 1));
        queue.push(child);
      }
    }
  }
  const usedLayers = Math.max(1, ...Array.from(layers.values(), layer => layer + 1));
  const columns = Array.from({ length: usedLayers }, () => [] as Node[]);
  for (const node of ordered) columns[layers.get(node.id) || 0].push(node);
  for (let column = 0; column < columns.length; column++) {
    if (columns[column].length <= 6) continue;
    const overflow = columns[column].splice(6);
    if (column === columns.length - 1) columns.push([]);
    columns[column + 1].push(...overflow);
  }
  world = { w: Math.max(700, 58 + columns.length * 236 - 45), h: Math.max(455, 100 + Math.max(...columns.map(nodes => nodes.length)) * 95) };
  const padding = (world.w - (columns.length * 176 + Math.max(0, columns.length - 1) * 60)) / 2;
  columns.forEach((nodes, col) => nodes.forEach((node, i) => positions.set(node.id, [padding + col * 236, (world.h - (nodes.length - 1) * 95 - 58) / 2 + 18 + i * 95])));
  return positions;
}

const colors: Record<string, string> = { import: '#76969c', type: '#a193bf', call: '#82a7f4', flow: '#6cccb5', active: '#82e2be' };
function edgeDrawing(edge: Edge, positions: Map<string, [number, number]>, index: number) {
  const [sx, sy] = positions.get(edge.source)!;
  const [tx, ty] = positions.get(edge.target)!;
  const current = detailTab === 'function' && positions.has(activeFunction) ? activeFunction : selected;
  const highlighted = current === edge.source || current === edge.target;
  const color = highlighted ? 'active' : edge.kind;
  let path: string;
  if (sx === tx) {
    if (Math.abs(ty - sy) <= 152) {
      const below = sy < ty;
      const x = sx + 88 + (index % 3 - 1) * 13;
      const y1 = sy + (below ? 58 : 0);
      const y2 = ty + (below ? -5 : 63);
      path = `M ${x} ${y1} C ${x} ${(y1 + y2) / 2}, ${x} ${(y1 + y2) / 2}, ${x} ${y2}`;
    } else {
      const x = sx + 176;
      const elbow = x + 24 + (index % 3) * 6;
      path = `M ${x} ${sy + 29} C ${elbow} ${sy + 29} ${elbow} ${sy + 29} ${elbow} ${sy + 44} L ${elbow} ${ty + 15} Q ${elbow} ${ty + 29} ${x + 5} ${ty + 29}`;
    }
  } else {
    const direction = sx < tx ? 1 : -1;
    const start = sx + (direction > 0 ? 176 : 0);
    const end = tx + (direction > 0 ? -5 : 181);
    const offset = 29;
    const startY = sy + offset;
    const endY = ty + 29;
    const elbow = (start + end) / 2;
    const cross = tx - sx > 250;
    const lane = Math.max(startY, endY) + 51;
    path = cross
      ? `M ${start} ${startY} C ${start + 26} ${startY} ${start + 26} ${lane} ${start + 62} ${lane} L ${end - 41} ${lane} C ${end - 13} ${lane} ${end - 22} ${endY} ${end} ${endY}`
      : `M ${start} ${startY} C ${elbow} ${startY}, ${elbow} ${endY}, ${end} ${endY}`;
  }
  return `<path data-from="${attr(edge.source)}" data-to="${attr(edge.target)}" class="graph-edge ${edge.kind} ${highlighted ? 'highlighted' : ''}" d="${path}" stroke="${colors[color]}" marker-end="url(#arrow-${color})"><title>${escapeHtml(edgeLabels[edge.kind])} · ${escapeHtml(edge.label)}</title></path>`;
}

function setupCanvas() {
  const stage = $('#stage');
  if (!stage) return;
  const content = graphContent();
  const positions = layout(content.nodes, content.edges);
  const markers = Object.entries(colors).map(([id, color]) => `<marker id="arrow-${id}" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M 0 0.5 L 6 3.5 L 0 6.5" fill="none" stroke="${color}" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.2"/></marker>`).join('');
  const activeId = detailTab === 'function' && positions.has(activeFunction) ? activeFunction : selected;
  const connected = new Set([activeId]);
  for (const edge of content.edges) {
    if (edge.source === activeId) connected.add(edge.target);
    if (edge.target === activeId) connected.add(edge.source);
  }
  const cards = content.nodes.map(node => {
    const [x, y] = positions.get(node.id)!;
    const style = roleClass(node);
    const nodeSelected = selected === node.id || (detailTab === 'function' ? node.id === activeFunction : detailTab === 'trace' && node.path === selected && focus === node.path);
    const subtitle = node.kind === 'group' ? (node.members?.length || 0) + (node.members?.length === 1 ? ' file' : ' files') : node.kind === 'file' ? node.path?.split('/').slice(0, -1).join('/') || '/' : node.path ? node.path.split('/').pop() + ':' + node.line : '';
    const shortName = node.name.split('/').pop()!;
    const unique = node.kind === 'group' && !content.nodes.some(other => other !== node && other.name.split('/').pop() === shortName);
    const name = unique ? shortName : node.label || node.name;
    return `<button class="graph-node ${style} ${connected.size > 1 && !connected.has(node.id) ? 'subdued' : ''} ${nodeSelected ? 'selected' : ''}" style="left:${x}px;top:${y}px" data-node="${attr(node.id)}" title="${attr((node.path || node.name) + ' · ' + roles[style].label)}" ${nodeSelected ? 'aria-pressed="true"' : ''}><span class="node-icon">${icon(node.kind === 'group' ? 'layers' : node.kind === 'file' ? roles[style].icon : 'code-xml')}</span><span class="node-copy"><strong>${escapeHtml(name)}</strong><small>${escapeHtml(subtitle)}</small></span>${node.highImpact ? `<span class="node-impact" aria-label="High impact">${icon('zap')}</span>` : ''}</button>`;
  }).join('');
  $('#graph-world').innerHTML = content.nodes.length ? `<svg class="edges" style="width:${world.w}px;height:${world.h}px" aria-hidden="true"><defs>${markers}</defs>${[...content.edges].sort((a,b) => Number(a.source === selected || a.target === selected) - Number(b.source === selected || b.target === selected)).map((edge, index) => edgeDrawing(edge, positions, index)).join('')}</svg>${cards}` : '';
  stage.querySelector('.empty-graph')?.remove();
  if (!content.nodes.length) stage.insertAdjacentHTML('beforeend', `<div class="empty-graph">${icon('search')}<strong>No relationships in this view</strong><span>Change the filters or select a different file.</span>${action('Reset filters', 'reset-filters', 'x', 'button soft')}</div>`);
  $('#graph-count').textContent = content.nodes.length + (content.nodes.length < content.total ? ' of ' + content.total : '') + (scope === 'modules' && edgeMode !== 'call' && edgeMode !== 'flow' ? ' modules' : edgeMode === 'call' || edgeMode === 'flow' ? ' graph nodes' : ' files') + ' · ' + content.edges.length + ' connections';
  // Preview a single neighborhood without changing selection or reopening the inspector.
  const worldEl = $('#graph-world');
  worldEl.classList.remove('preview');
  function preview(id?: string) {
    const neighbors = new Set([id]);
    worldEl.querySelectorAll<SVGPathElement>('.graph-edge').forEach(edge => {
      const { from, to } = edge.dataset;
      const linked = !!id && (from === id || to === id);
      if (linked) { neighbors.add(from); neighbors.add(to); }
      edge.classList.toggle('traced', linked);
    });
    worldEl.querySelectorAll<HTMLElement>('[data-node]').forEach(node =>
      node.classList.toggle('neighbor', neighbors.has(node.dataset.node)));
    worldEl.classList.toggle('preview', !!id);
  }
  worldEl.querySelectorAll<HTMLElement>('[data-node]').forEach(node => {
    node.ondblclick = () => {
      clearTimeout(pendingClick);
      chooseNode(node.dataset.node!);
      if (nodeMap.get(node.dataset.node!)?.kind === 'group') onAction('expand-module');
      else if (!trace.length) onAction('focus');
    };
    node.onpointerenter = event => { if (event.pointerType === 'mouse') preview(node.dataset.node); };
    node.onpointerleave = () => preview();
    node.onfocus = () => {
      const bounds = node.getBoundingClientRect();
      const frame = stage.getBoundingClientRect();
      if (bounds.left < frame.left || bounds.right > frame.right || bounds.top < frame.top || bounds.bottom > frame.bottom) {
        pan.x += frame.left + (frame.width - bounds.width) / 2 - bounds.left;
        pan.y += frame.top + (frame.height - bounds.height) / 2 - bounds.top;
        updateTransform();
      }
      preview(node.dataset.node);
    };
    node.onblur = () => preview();
  });
  observer?.disconnect();
  observer = new ResizeObserver(updateTransform);
  observer.observe(stage);
  updateTransform();
  stage.addEventListener('wheel', event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    zoom(event.deltaY < 0 ? 1.12 : 0.89);
  }, { passive: false });
  stage.addEventListener('pointerdown', event => {
    if ((event.target as HTMLElement).closest('button') || event.button !== 0) return;
    drag = { x: event.clientX, y: event.clientY, startX: pan.x, startY: pan.y, id: event.pointerId };
    stage.setPointerCapture(event.pointerId);
    stage.classList.add('dragging');
  });
  stage.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId) return;
    pan.x = drag.startX + event.clientX - drag.x;
    pan.y = drag.startY + event.clientY - drag.y;
    updateTransform();
  });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => stage.addEventListener(type, () => {
    drag = null;
    stage.classList.remove('dragging');
  }));
  stage.addEventListener('keydown', event => {
    if (event.target !== stage) return;
    const directions: Record<string, [number, number]> = { ArrowUp: [0, 30], ArrowDown: [0, -30], ArrowLeft: [30, 0], ArrowRight: [-30, 0] };
    const direction = directions[event.key];
    if (!direction) return;
    event.preventDefault();
    pan.x += direction[0];
    pan.y += direction[1];
    updateTransform();
  });
}

function updateTransform() {
  const stage = $('#stage');
  if (!stage) return;
  fit = Math.max(0.01, Math.min(1.23, (stage.clientWidth - 16) / world.w, (stage.clientHeight - 8) / world.h));
  // Open narrow graphs at reading size. Fit remains available for an overview.
  if (!pan.zoom) pan.zoom = Math.max(1, 0.95 / fit);
  const scale = fit * pan.zoom;
  // Keep some of the diagram in reach even after a long touch drag.
  const overX = world.w * scale - stage.clientWidth;
  const overY = world.h * scale - stage.clientHeight;
  const boundX = stage.clientWidth * .35 + Math.max(0,-overX/2);
  const boundY = stage.clientHeight * .35 + Math.max(0,-overY/2);
  pan.x = Math.min(boundX,Math.max(-boundX - Math.max(0,overX),pan.x));
  pan.y = Math.min(boundY,Math.max(-boundY - Math.max(0,overY),pan.y));
  const x = Math.max(0, (stage.clientWidth - world.w * scale) / 2) + pan.x;
  const y = Math.max(0, (stage.clientHeight - world.h * scale) / 2) + pan.y;
  $('#graph-world').style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  $('#zoom-value').textContent = Math.round(scale * 100) + '%';
}

function zoom(by: number) {
  pan.zoom = Math.max(0.42, Math.min(3 / fit, pan.zoom * by));
  updateTransform();
}

function relationList(title: string, relations: Edge[], direction: 'in' | 'out') {
  const items = new Map<string, Edge>();
  for (const edge of relations) {
    const id = direction === 'out' ? edge.target : edge.source;
    if (!items.has(id) || edge.kind === 'import') items.set(id, edge);
  }
  return `<section class="inspector-section relationship"><h3>${icon(direction === 'out' ? 'arrow-down-right' : 'arrow-up-right')}${title}<span class="count-pill">${items.size}</span></h3>
    ${items.size ? [...items].map(([id, edge]) => {
      const node = nodeMap.get(id);
      const label = node?.name || edge.label;
      const status = edge.status === 'external' ? 'External' : edge.status === 'unresolved' ? 'Unresolved' : edge.kind === 'type' ? 'Type only' : '';
      return `<div class="relation-row">${node ? `<button class="relation-file" data-pick="${attr(id)}" title="${attr(id)}">${icon('file-code-2')}<span>${escapeHtml(label)}</span></button>` : `<span class="relation-file">${icon('plug')}<span>${escapeHtml(label)}</span></span>`}${status ? `<span class="relation-status">${status}</span>` : ''}${localLink(edge.source, edge.line, 'L' + edge.line, 'line-link')}</div>`;
    }).join('') : '<p class="muted small">No matching references.</p>'}</section>`;
}

let activeFunction = '';

function functionList(file: Node) {
  const functions = graph.functions.filter(fn => fn.path === file.id && (detailTab !== 'function' || fn.id !== activeFunction));
  if (!functions.length) return '';
  return `<section class="inspector-section mentor"><h3>${detailTab === 'function' ? 'Other functions' : 'Functions'}</h3>${functions.map(fn =>
    `<button class="mentor-row" data-pick="${attr(fn.id)}">${escapeHtml(fn.name)} <small>L${fn.line} →</small></button>`).join('')}</section>`;
}

function functionPanel(fn: Node) {
  const { callers, tests } = evidence(graph, fn);
  const site = (file: string, line: number) => localLink(file, line, escapeHtml(file) + ':' + line, 'inline-link');
  const calls = graph.details[fn.path!]?.calls.filter(call => call.source === fn.id) || [];
  const gaps = graph.details[fn.path!]?.gaps.filter(gap => gap.kind === 'call') || [];
  const description = fn.documentation || `Takes ${fn.parameters?.join(', ') || 'no named parameters'}. ${calls.length ? 'Calls ' + [...new Set(calls.map(call => call.label))].join(', ') + '.' : 'No outgoing calls were resolved in this function.'}`;
  return `<section class="inspector-section mentor">
    <h3 class="function-name">${escapeHtml(fn.name)}()</h3>${site(fn.path!, fn.line!)}
    <p>${escapeHtml(description)}</p>
    ${fn.plan ? action('Test this change', 'draft-test', 'code-xml', 'button source-button') : '<p>Analyze the repository again to enable test drafting for this snapshot.</p>'}
    <h3>Called by</h3>${callers.map((edge: Edge) => `<p class="caller"><code>${escapeHtml(edge.caller)}</code>${site(edge.sourceFile!, edge.line)}</p>`).join('') || '<p>No resolved direct callers.</p>'}
    <h3>Related tests</h3><small>Static evidence · up to three calls</small>
    ${tests.map((match: any) => `<p class="test-match"><strong>${match.reason}</strong><br>${site(match.file, match.line)}<br>${match.path.length ? match.path.map((call: Edge) => escapeHtml(call.label)).join(' → ') : 'Imports this file. A call to this function could not be established.'}</p>`).join('') || '<p>No related tests found in the analyzed files.</p>'}
    ${gaps.length ? `<p>Unresolved call in this file at ${site(fn.path!, gaps[0].line)}. The analyzer could not identify an in-repository function body.</p>` : ''}
    ${graph.coverage.unresolvedCalls ? '<small>External and dynamically selected calls may be missing.</small>' : ''}
  </section>`;
}

function draftTest(fn: Node) {
  const plan = fn.plan!;
  const field = (label: string, key: string, value = '') =>
    `<label>${label}<textarea name="${key}" rows="2" maxlength="1200">${escapeHtml(value)}</textarea></label>`;
  showDialog('Test this change', fn.name + ' · ' + fn.path + ':' + fn.line, `<div class="mentor" id="draft">
    <p><strong>${escapeHtml(fn.name)}(${escapeHtml(fn.parameters?.join(', '))})</strong></p>
    <p>${escapeHtml(plan.framework)} · ${escapeHtml(plan.format)} · ${escapeHtml(plan.nearby || 'Node default, no nearby runner detected')}</p>
    ${field('Intended behaviour change', 'intent')}
    <small>Use a JSON array for inputs, such as <code>["abc"]</code>. Put text results in double quotes.</small>
    <div class="example-fields">${field('Arguments (JSON array)', 'args') }${field('Expected result (JSON)', 'result')}</div>
    <button class="button primary" id="manual">Draft test cases</button>
    ${graph.ai ? '<button class="button soft" id="suggest">Suggest with AI</button>' : ''}
    <p role="status" id="draft-status"></p><div id="cases"></div><div id="output"></div></div>`);
  const root = $('#draft');
  const source = document.createElement('section');
  source.className = 'editor-source';
  source.innerHTML = `<header>Definition · ${localLink(fn.path!, fn.line!, 'Line ' + fn.line, 'inline-link')}</header><pre>Loading source…</pre>`;
  if (graph.repo.demo) source.querySelector('header')!.textContent = 'Definition · Line ' + fn.line;
  root.before(source);
  getJson<{source:string}>('/api/analyses/' + graphId + '/source?path=' + encodeURIComponent(fn.path!)).then(data=>{
    const pre = source.querySelector('pre')!;
    pre.innerHTML = data.source.split('\n').map((line,i)=>`<span class="source-line ${i+1===fn.line ? 'line-highlight' : ''}"><span>${i+1}</span><code>${escapeHtml(line) || ' '}</code></span>`).join('');
    const definition = pre.querySelector<HTMLElement>('.line-highlight');
    if (definition) pre.scrollTop = Math.max(0, definition.offsetTop - 65);
  }).catch(error => { source.querySelector('pre')!.textContent = error.message; });
  const status = $('#draft-status');
  const review = $('#cases');
  const output = $('#output');
  const read = (name: string, parent: HTMLElement = root) => parent.querySelector<HTMLTextAreaElement>('[name="' + name + '"]')!.value.trim();
  let revision = 0;
  root.oninput = event => {
    if (output.contains(event.target as HTMLElement)) return;
    revision++;
    output.replaceChildren();
    status.textContent = '';
    if (!review.contains(event.target as HTMLElement)) review.replaceChildren();
  };
  async function propose(ai: boolean) {
    const intent = read('intent');
    const current = ++revision;
    review.replaceChildren();
    output.replaceChildren();
    status.textContent = intent ? clarification(intent) : 'Describe the intended change first.';
    if (status.textContent) return;
    try {
      status.textContent = 'Preparing cases…';
      const cases = ai ? (await getJson<{cases: any[]}>('/api/analyses/' + graphId + '/cases', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: fn.id, intent }),
      })).cases : draftCases(intent, read('args'), read('result'));
      if (revision !== current || !root.isConnected) return;
      status.textContent = ai ? 'AI draft · review each assumption' : cases.length > 1 ? 'Rule-based boundary draft · review each assumption' : 'Manual draft · complete the example before approval';
      review.innerHTML = cases.map(item => `<fieldset><legend>Requirement · ${escapeHtml(intent)}</legend>
        ${field('Test name', 'name', item.name)}
        ${field('Arguments (JSON array)', 'inputs', item.inputs)}
        ${field('Expected result (JSON)', 'expected', item.expected)}
        ${field('Why it matters', 'why', item.why)}
        ${field('Assumption to confirm', 'assumption', item.assumption)}</fieldset>`).join('') +
        '<button class="button source-button" id="approve">Approve cases</button>';
      root.querySelector<HTMLElement>('#approve')!.onclick = () => {
        try {
          const edited = Array.from(review.querySelectorAll('fieldset'), box =>
            Object.fromEntries(['name','inputs','expected','why','assumption'].map(key => [key, read(key, box)])));
          const result = exportTest(fn, intent, edited);
          output.innerHTML = `<h3>${result.outline ? 'Test outline' : 'Node test · run locally'}</h3><code>${escapeHtml(result.destination)}</code>
            <label>Editable export<textarea id="export-code" spellcheck="false" rows="12">${escapeHtml(result.text)}</textarea></label><button class="button soft" id="copy-test">Copy test</button>
            <button class="button soft" id="download-test">Download test file</button><p role="status"></p>`;
          $('#copy-test').onclick = async () => {
            try { await navigator.clipboard.writeText($<HTMLTextAreaElement>('#export-code').value); $('#output p').textContent = 'Copied.'; }
            catch { $('#output p').textContent = 'Clipboard unavailable. Select the preview to copy it.'; }
          };
          $('#download-test').onclick = () => {
            const link = document.createElement('a');
            link.href = URL.createObjectURL(new Blob([$<HTMLTextAreaElement>('#export-code').value], { type: 'text/plain' }));
            link.download = result.destination.split('/').pop()!;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 30000);
          };
        } catch { output.textContent = 'Complete each field. Include all required arguments in a JSON array and valid JSON for the result, including quotes around strings.'; }
        output.scrollIntoView({ block: 'nearest' });
      };
    } catch (error) { if (current === revision) status.textContent = (error as Error).message; }
  }
  $('#manual').onclick = () => propose(false);
  if (graph.ai) $('#suggest').onclick = () => propose(true);
  root.querySelector('textarea')?.focus();
}

function inspector() {
  const node = nodeMap.get(selected);
  if (!node) return '';
  const style = roleClass(node);
  const file = node.kind === 'file';
  const module = node.kind === 'group';
  const summary = summaries.get(graphId + ':' + selected) || node.summary;
  const summaryLabel = summary?.mode === 'ai' ? 'AI summary' : summary?.mode === 'source' ? 'Source summary' : 'Static summary';
  const dependencyEdges = graph.edges.filter(e => e.kind === 'type' || e.kind === 'import');
  const outgoing = file ? dependencyEdges.filter(e => e.source === node.id) : [];
  const incoming = file ? dependencyEdges.filter(e => e.target === node.id) : [];
  const runtime = node.impact;
  let content = '';
  const fn = nodeMap.get(activeFunction);
  if (detailTab === 'source' && file) {
    content = '<pre class="inline-source">Loading source…</pre>';
  } else if (detailTab === 'function' && fn?.path === node.id) {
    content = functionPanel(fn) + functionList(node);
  } else if (detailTab === 'trace' && file) {
    content = functionList(node) + tracePanel(node);
  } else {
    content = `${summary ? `<section class="inspector-section summary"><h3>${icon('sparkles')}${summaryLabel}</h3><p>${escapeHtml(summary.text)}</p>${summary.unavailable ? '<p class="small muted">AI summary is currently unavailable.</p>' : ''}${summary.citations.length ? `<div class="summary-citations">${summary.citations.map(at => localLink(at.path, at.line, escapeHtml(at.path.split('/').pop()) + ':' + at.line, 'source-citation')).join('')}</div>` : ''}</section>` : ''}
      ${file ? functionList(node) : ''}
      ${runtime ? `<div class="impact-box"><span class="impact-icon">${icon('activity')}</span><div><strong>${node.highImpact ? 'High structural impact' : 'Structural impact'}</strong><small>${runtime.files} upstream ${runtime.files === 1 ? 'file' : 'files'} · ${runtime.groups} ${runtime.groups === 1 ? 'module' : 'modules'}${runtime.typeOnly ? ' · +' + runtime.typeOnly + ' type-only' : ''}</small></div></div>` : ''}
      ${file ? relationList('Depends on', outgoing, 'out') + relationList('Used by', incoming, 'in') : ''}
      ${module ? `<section class="inspector-section relationship"><h3>${icon('files')}Source files <span class="count-pill">${node.members?.length || 0}</span></h3>${(node.members || []).slice(0, 40).map(id => `<div class="relation-row"><button class="relation-file" data-pick="${attr(id)}">${icon('file-code-2')}<span>${escapeHtml(nodeMap.get(id)?.name || id)}</span></button></div>`).join('')}</section>` : ''}
      ${node.evidence && Object.keys(node.evidence).length ? `<section class="inspector-section role-evidence"><h3>${icon('circle-dot')}Role evidence</h3>${Object.values(node.evidence).map(evidence => `<p>${escapeHtml(evidence)}</p>`).join('')}</section>` : ''}
      ${node.exports?.length ? `<section class="inspector-section"><h3>${icon('code-xml')}Exports</h3><div class="export-list">${node.exports.map(name => `<code>${escapeHtml(name)}</code>`).join('')}</div></section>` : ''}`;
  }
  const pinId = detailTab === 'function' && activeFunction || selected;
  return `<div class="inspector-top"><span>${icon(module ? 'layers' : 'file-code-2')}${module ? 'Module details' : 'File details'}</span><button class="pin" data-action="pin" aria-pressed="${pins.has(pinId)}">${pins.has(pinId) ? 'Unpin' : 'Pin'}</button><button class="icon-button" data-action="close-inspector" aria-label="Close details" title="Close details">${icon('x')}</button></div>
    <div class="inspector-scroll"><div class="component-head"><span class="component-icon ${style}">${icon(module ? 'layers' : roles[style].icon)}</span><div><h3 title="${attr(node.name)}">${escapeHtml(node.name)}</h3><p title="${attr(node.path || node.name)}">${escapeHtml(node.path || 'Repository module')}${node.language ? ' · ' + escapeHtml(node.language) : ''}</p></div></div>
    <div class="component-roles">${(node.roles || [style]).map(badge).join('')}</div>
    ${file ? `<div class="detail-tabs"><button data-detail="overview" class="${detailTab === 'overview' ? 'active' : ''}">Overview</button><button data-detail="trace" class="${detailTab === 'trace' || detailTab === 'function' ? 'active' : ''}">Calls &amp; flow</button><button data-detail="source" class="${detailTab === 'source' ? 'active' : ''}">Source</button></div>` : ''}
    ${content}</div>
    <div class="inspector-bottom">${file && node.path ? localLink(node.path, 1, icon(graph.repo.demo ? 'code-xml' : 'github') + '<span>' + (graph.repo.demo ? 'View source' : 'View on GitHub') + '</span>' + icon('arrow-up-right'), 'button source-button') : action('Expand module', 'expand-module', 'layers', 'button source-button')}
    ${file ? `<button type="button" class="icon-button focus-button" data-action="focus" aria-label="${focus === node.id ? 'Expand neighborhood' : 'Focus neighborhood'}" title="${focus === node.id ? 'Expand neighborhood' : 'Focus neighborhood'}">${icon(focus === node.id ? 'plus' : 'maximize')}</button>` : ''}</div>`;
}

function tracePanel(node: Node) {
  if (node.language && !['JavaScript', 'TypeScript'].includes(node.language)) {
    return `<section class="inspector-section trace-section"><h3>${icon('workflow')}Calls &amp; flow</h3><p class="small muted">Call and value-flow tracing is available for JavaScript and TypeScript. Select Overview to see this ${escapeHtml(node.language)} file’s dependencies.</p></section>`;
  }
  const details = graph.details[node.id];
  const flowNodes = new Map(graph.flowSteps.map(step => [step.id, step]));
  const flows = details?.flows || [];
  const inputs = flowInputs(new Set([node.id]), flows);
  const trace = forwardTrace(inputs, 24);
  const shown = trace.length ? trace : flows.slice(0, 12);
  return `<section class="inspector-section trace-section"><h3>${icon('workflow')}Function calls <span class="count-pill">${details?.calls.length || 0}</span></h3>
      ${action('Show call graph','calls','git-fork','link-button')}
      ${details?.calls.length ? details.calls.slice(0, 18).map(call => `<div class="trace-row"><button class="relation-file" data-pick="${attr(call.target)}"><span>${escapeHtml(call.caller)} → ${escapeHtml(call.label)}</span></button>${localLink(node.id, call.line, 'L' + call.line, 'line-link')}</div>`).join('') : '<p class="small muted">No resolved calls from this file.</p>'}
    </section>
    <section class="inspector-section trace-section"><h3>${icon('route')}Data flow</h3>
    ${action('Show data-flow graph','flow','git-merge','link-button')}
    ${inputs.length ? `<p class="small muted">Potential flow from <code>${escapeHtml(inputs[0].label)}</code></p>` : ''}
    ${shown.length ? shown.map(edge => {
      const from = flowNodes.get(edge.source);
      const to = flowNodes.get(edge.target);
      return `<div class="trace-row flow-row"><div><strong>${escapeHtml(from?.label)} → ${escapeHtml(to?.label)}</strong><small>${escapeHtml(edge.label)}</small></div>${localLink(edge.path || node.id, edge.line, 'L' + edge.line, 'line-link')}</div>`;
    }).join('') : '<p class="small muted">No supported value trace starts in this file.</p>'}
    </section>
    ${details?.gaps.length ? `<section class="inspector-section trace-section"><h3>${icon('circle-help')}Unresolved sites <span class="count-pill">${details.gaps.length}</span></h3>${details.gaps.slice(0, 12).map(gap => `<div class="trace-row flow-row"><div><strong>${escapeHtml(gap.label)}</strong><small>${escapeHtml(gap.reason)}</small></div>${localLink(gap.path, gap.line, 'L' + gap.line, 'line-link')}</div>`).join('')}</section>` : ''}`;
}

function pathPanel() {
  const steps = pathSteps || graph.onboarding;
  return `<section class="list-panel">
    <div class="list-heading"><div class="graph-title"><span class="graph-title-icon">${icon('route')}</span><div><h2>Recommended reading order</h2><p><span id="read-progress" aria-live="polite">${progressText(steps)}</span> · Select a file name to read it on the map. Tick the number to save progress.</p></div></div>
    <label class="path-filter"><span>Start in</span><select id="path-group"><option value="">Entire repository</option>${graph.groups.map(node => `<option value="${attr(node.name)}" ${pathGroup === node.name ? 'selected' : ''}>${escapeHtml(node.name)}</option>`).join('')}</select></label></div>
    <ol class="path-list">${steps.map((step, index) => {
      const node = nodeMap.get(step.id)!;
      return `<li class="path-step"><label class="step-number"><input type="checkbox" data-read="${attr(step.id)}" aria-label="Mark ${attr(node.name)} as read" ${readFiles.has(step.id) ? 'checked' : ''}><span>${readFiles.has(step.id) ? '✓' : index+1}</span></label><div class="step-content"><div class="step-title"><button data-pick="${attr(step.id)}">${escapeHtml(node.name)}</button>${badge(node.role)}</div><code>${escapeHtml(node.path)}</code><p>${escapeHtml(step.reason)}</p>${step.from ? `<span class="step-relation">${icon('arrow-right')}${escapeHtml(nodeMap.get(step.from)?.name)} · ${localLink(step.relation === 'test' ? step.id : step.from, step.line, escapeHtml(edgeLabels[step.relation || 'import']) + ' (L' + step.line + ')', 'inline-link')}</span>` : ''}</div>${localLink(step.id, step.targetLine || 1, icon('code-xml') + ' Source', 'button soft step-source')}</li>`;
    }).join('') || '<li class="small muted">No reading path is available for this module.</li>'}</ol>
  </section>`;
}

let highImpactOnly = false;

function fileRows(text = query) {
  return graph.nodes.filter(node => (!highImpactOnly || node.highImpact) && (!text || matchScore(node, searchTerms(text)) > 0)).sort((a, b) => a.path!.localeCompare(b.path!))
    .map(node => `<tr><td><button class="file-table-name" data-pick="${attr(node.id)}">${icon('file-code-2')}<span><strong>${escapeHtml(node.name)}</strong><small>${escapeHtml(node.path)}</small></span></button></td><td>${badge(node.role)}</td><td class="desktop-cell"><code>${escapeHtml(node.group)}</code></td><td class="desktop-cell">${node.impact?.files || 0} ${node.highImpact ? '<span class="table-impact" title="High impact">' + icon('zap') + '</span>' : ''}</td><td>${localLink(node.path!, 1, icon('external-link') + '<span class="sr-only">Source</span>', 'icon-button')}</td></tr>`).join('') || '<tr><td colspan="5" class="empty-list">No files match this search.</td></tr>';
}

function functionRows() {
  const text = query.trim().toLowerCase();
  const matches = graph.functions.filter(fn => (fn.name + ' ' + fn.path).toLowerCase().includes(text));
  if (!matches.length) return '<p class="empty-list">No matching functions. Try a file name or a shorter search.</p>';
  return matches.sort((a, b) => Number(Boolean(b.plan?.binding)) - Number(Boolean(a.plan?.binding)) || a.name.localeCompare(b.name))
    .map(fn => `<button class="function-result" data-pick="${attr(fn.id)}">
      <strong>${escapeHtml(fn.name)}()</strong><code>${escapeHtml(fn.path)}:${fn.line}</code>
      <span>${fn.plan?.binding && !fn.plan.issue ? 'Node test' : 'Outline'}</span>${icon('chevron-right')}</button>`).join('');
}

function functionsPanel() {
  return `<section class="list-panel">
    <div class="list-heading"><div class="graph-title"><div><h2>Functions &amp; tests</h2>
      <p>${graph.functions.length} functions · Select a name to check callers and related tests.</p></div></div>
      ${graph.functions.length ? `<div class="search-wrap">${searchBox('Find a function or file…')}</div>` : ''}</div>
    <div class="function-columns"><span>Function</span><span>Definition</span><span>Test export</span></div><div id="function-rows">${graph.functions.length ? functionRows() :
      '<p class="empty-list">No named JavaScript or TypeScript functions were found. You can still explore file dependencies in the graph.</p>'}</div>
  </section>`;
}

function filesPanel() {
  return `<section class="list-panel"><div class="list-heading"><div class="graph-title"><span class="graph-title-icon">${icon('files')}</span><div><h2>Repository files</h2><p>${graph.coverage.files} files across ${graph.coverage.groups} modules</p></div></div><div class="search-wrap">${searchBox('Find a file…')}</div></div>
    <button class="impact-toggle" data-metric="impact" aria-pressed="${highImpactOnly}">${icon('zap')} High impact only (${graph.nodes.filter(node => node.highImpact).length})</button>
    <div class="table-wrap"><table><thead><tr><th>File</th><th>Role</th><th class="desktop-cell">Module</th><th class="desktop-cell">Upstream files</th><th><span class="sr-only">Source</span></th></tr></thead><tbody id="file-rows">${fileRows()}</tbody></table></div></section>`;
}

function searchTerms(text: string) {
  const stop = new Set(['where','is','the','show','me','flow','how','does','handled','handle','find','in','a','for','which','files','file','this','are']);
  const words = text.toLowerCase().match(/[\w./-]+/g) || [];
  return words.filter(word => !stop.has(word)).map(word => ({
    authentication: 'auth', authorization: 'auth', payments: 'payment', orders: 'order', logging: 'log',
  } as Record<string, string>)[word] || word);
}

function matchScore(node: Node, terms: string[]) {
  if (!terms.length) return 0;
  const text = [node.name, node.path, node.exports?.join(' '), node.summary?.text].map(value => (value || '').toLowerCase());
  return terms.reduce((score, word) => score + (text[0].includes(word) ? 8 : 0) + (text[1].includes(word) ? 4 : 0) + (text[2].includes(word) ? 3 : 0) + (text[3].includes(word) ? 1 : 0), 0);
}

function searchResults() {
  const popover = $('#search-results');
  if (!popover) return;
  const terms = searchTerms(query);
  popover.hidden = !query.trim() || view !== 'graph';
  if (view === 'functions') {
    $('#function-rows').innerHTML = functionRows();
    return;
  }
  if (view === 'files') {
    $('#file-rows').innerHTML = fileRows();
    return;
  }
  if (popover.hidden) return;
  const matches = graph.nodes.map(node => ({ node, score: matchScore(node, terms) })).filter(match => match.score > 0).sort((a,b) => b.score - a.score).slice(0, 7);
  popover.innerHTML = matches.length ? `<div class="search-label">Matching files</div>${matches.map(({node}) => `<button data-pick="${attr(node.id)}">${icon('file-code-2')}<span><strong>${escapeHtml(node.name)}</strong><small>${escapeHtml(node.path)}</small></span>${icon('arrow-right')}</button>`).join('')}` : '<div class="search-label">No matching files</div>';
}

async function getJson<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || value.message || 'The request could not be completed.');
  return value;
}

async function openGraph(id: string) {
  const next = await getJson<Graph>('/api/analyses/' + id + '/graph');
  graph = next;
  graphId = id;
  visited.length = 0;
  trace = [];
  pins = storedSet(':pins');
  readFiles = storedSet(':read');
  explorer = innerWidth > 1080 && saved('explorer') !== 'closed';
  for (const side of ['explorer','inspector']) {
    const width = Number(saved(side+'Size'));
    if (width > 0) document.documentElement.style.setProperty('--'+side, width+'px');
  }
  highImpactOnly = false;
  nodeMap = new Map([...graph.nodes, ...graph.groups, ...graph.functions, ...graph.flowSteps].map(node => [node.id, node]));
  scope = graph.groups.length > 1 ? 'modules' : 'files';
  selected = '';
  activeFunction = '';
  view = 'graph';
  role = 'all';
  query = '';
  focus = '';
  group = '';
  pathGroup = '';
  pathSteps = null;
  edgeMode = 'deps';
  detailTab = 'overview';
  openFilters = false;
  pan = { x: 0, y: 0, zoom: 0 };
  render();
  requestSummary();
}

async function submitRepository() {
  if (submitting) return;
  const value = $<HTMLInputElement>('#repo-input').value.trim();
  if (!value) return;
  repoValue = value;
  notice = '';
  progress = 'Submitting the repository for analysis';
  submitting = true;
  render();
  try {
    const result = await getJson<{id: string}>('/api/analyses', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: value }),
    });
    for (let attempt = 0; attempt < 100; attempt++) {
      const job = await getJson<{status: string; message: string}>('/api/analyses/' + result.id);
      if (job.status === 'complete') {
        progress = '';
        submitting = false;
        await openGraph(result.id);
        const url = new URL(location.href);
        url.searchParams.set('analysis', result.id);
        if (['#add-repository', '#analysis-features', '#analysis-steps'].includes(url.hash)) url.hash = '';
        history.replaceState(null, '', url);
        applyWorkspaceRoute();
        return;
      }
      if (job.status === 'error') throw new Error(job.message);
      progress = job.message;
      const target = $('#status-message');
      if (target) target.innerHTML = `<div class="message pending">${icon('loader-circle')}${escapeHtml(progress)}</div>`;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error('The analysis is taking longer than expected. Submit the same URL to check again.');
  } catch (error) {
    notice = (error as Error).message;
    progress = '';
    submitting = false;
    render();
  }
}

async function requestSummary() {
  if (!graph?.ai || !selected) return;
  const node = selected;
  const id = graphId;
  const key = id + ':' + node;
  if (summaries.has(key) || pendingSummary.has(key)) return;
  pendingSummary.add(key);
  try {
    const summary = await getJson<Summary>('/api/analyses/' + id + '/summary?node=' + encodeURIComponent(node));
    summaries.set(key, summary);
    if (selected === node && graphId === id && detailTab === 'overview' && $('#inspector')) {
      const panel = $('.inspector-body');
      const scroll = panel.querySelector('.inspector-scroll')?.scrollTop || 0;
      panel.innerHTML = inspector();
      const scroller = panel.querySelector('.inspector-scroll');
      if (scroller) scroller.scrollTop = scroll;
    }
  } catch {
    // The source-based summary remains visible if the network request fails.
  } finally {
    pendingSummary.delete(key);
  }
}

let neighborhoodData: { graphId: string; focus: string; depth: number; result: Graph } | undefined;
async function loadNeighborhood() {
  if (!focus) return;
  const request = { graphId, focus, depth };
  try {
    const result = await getJson<Graph>('/api/analyses/' + request.graphId + '/graph?node=' + encodeURIComponent(request.focus) + '&depth=' + request.depth);
    neighborhoodData = { ...request, result };
  } catch {
    // The loaded snapshot can still power local navigation.
  }
}

function chooseNode(id: string, track = true) {
  const node = nodeMap.get(id);
  if (!node) return;
  if (track) remember();
  const reading = view === 'path';
  if (view !== 'graph' || (trace.length && !trace.some(e=>e.source===id || e.target===id))) {
    clearFocus();
    role = 'all';
    scope = node.kind === 'group' ? 'modules' : 'files';
    edgeMode = 'deps';
    focus = node.path || '';
    depth = 1;
  }
  activeFunction = node.kind === 'function' ? node.id : '';
  const fromTrace = node.kind !== 'file' && node.kind !== 'group';
  selected = fromTrace ? node.path || '' : id;
  if (!selected) return;
  if (fromTrace) {
    detailTab = activeFunction ? 'function' : 'trace';
  } else {
    detailTab = reading ? 'source' : edgeMode === 'flow' || edgeMode === 'call' ? 'trace' : 'overview';
  }
  if (!trace.length && node.kind === 'file') {
    pan = { x: 0, y: 0, zoom: 0 };
    scope = 'files';
    group = '';
    focus = id;
    depth = 1;
    role = 'all';
    loadNeighborhood();
  }
  view = 'graph';
  syncViewLink();
  query = '';
  render();
  requestSummary();
  if (window.innerWidth > 760) window.scrollTo(0, 0);
  else $('#inspector')?.scrollIntoView({ behavior: 'auto', block: 'start' });
}

function syncViewLink() {
  const hash = { path: '#onboarding', files: '#repository-files', functions: '#functions' }[view] || '#architecture';
  if (graph && location.hash !== hash) history.replaceState(null, '', location.pathname + location.search + hash);
}

function changeView(next: string) {
  if (!['graph', 'path', 'files', 'functions'].includes(next)) return;
  view = next;
  syncViewLink();
  query = '';
  openFilters = false;
  render();
  if (next === 'graph') requestSummary();
}

function showDialog(title: string, subtitle: string, content: string) {
  const dialog = $('#dialog') as HTMLDialogElement;
  dialog.innerHTML = `<div class="modal-header"><div><h2>${escapeHtml(title)}</h2><p>${escapeHtml(subtitle)}</p></div><button class="icon-button" data-action="close-dialog" aria-label="Close dialog" title="Close dialog">${icon('x')}</button></div><div class="modal-body">${content}</div>`;
  if (!dialog.open) dialog.showModal();
}

function showCoverage() {
  if (!graph) return;
  const coverage = graph.coverage;
  const rows = [
    ...Object.entries(graph.languages || {}).map(([language, count]) => [language + ' files', count]),
    ['Source files', coverage.files],
    ['Modules', coverage.groups],
    ['Resolved file dependencies', coverage.dependencies],
    ['External package references', coverage.external],
    ['Unresolved import references', coverage.unresolved],
    ['Computed import sites', coverage.dynamicImports],
    ['Resolved function calls', coverage.calls],
    ['Unresolved or external call sites', coverage.unresolvedCalls],
    ['Inferred value-flow edges', coverage.flow],
    ['AI summaries', graph.ai ? 'Available for inspected components' : 'Source-based summaries active'],
  ];
  showDialog('Analysis coverage', (graph.repo.demo ? 'Northstar Orders example' : graph.repo.owner + '/' + graph.repo.name + ' @ ' + graph.repo.sha.slice(0, 7)) + ' · Analyzer v' + graph.version, `<div class="coverage-grid">${rows.map(([label, val]) => `<div><span>${label}</span><strong>${val}</strong></div>`).join('')}</div><ul class="coverage-notes">${graph.limitations.map(note => `<li>${escapeHtml(note)}</li>`).join('')}</ul>${graph.repo.demo ? '' : `<a class="button soft" href="${exampleUrl}">${icon('github')}Open example repository</a>`}`);
}

async function loadInlineSource() {
  const pre = $('.inline-source');
  if (!pre) return;
  const file = selected;
  const step = (pathSteps || graph.onboarding).find(item=>item.id===file);
  const line = nodeMap.get(activeFunction)?.line || step?.targetLine || 1;
  try {
    const data = await getJson<{source:string}>('/api/analyses/' + graphId + '/source?path=' + encodeURIComponent(file));
    pre.innerHTML = data.source.split('\n').map((value,i)=>`<span class="source-line ${i+1===line ? 'line-highlight' : ''}"><span>${i+1}</span><code>${escapeHtml(value) || ' '}</code></span>`).join('');
    const marked = pre.querySelector<HTMLElement>('.line-highlight');
    if (marked) pre.scrollTop = Math.max(0,marked.offsetTop - 50);
  } catch (error) { pre.textContent = (error as Error).message; }
}

async function showSource(file: string, line: number) {
  const id = graphId;
  showDialog(file, 'Source preview · line ' + line, '<div class="loading-page">Loading source…</div>');
  try {
    const source = await getJson<{source: string}>('/api/analyses/' + id + '/source?path=' + encodeURIComponent(file));
    if (!($('#dialog') as HTMLDialogElement).open) return;
    showDialog(file, 'Source preview · line ' + line, `<pre class="source-preview">${source.source.split('\n').map((text, index) => `<span class="source-line ${index + 1 === line ? 'line-highlight' : ''}" id="source-line-${index + 1}"><span>${index + 1}</span><code>${escapeHtml(text) || ' '}</code></span>`).join('')}</pre>`);
    $('#source-line-' + line)?.scrollIntoView({ block: 'center' });
  } catch (error) {
    if (($('#dialog') as HTMLDialogElement).open) showDialog(file, 'Source preview', `<p>${escapeHtml((error as Error).message)}</p>`);
  }
}

function clearFocus() {
  trace = [];
  focus = '';
  group = '';
  pan = { x: 0, y: 0, zoom: 0 };
}

function onAction(name: string) {
  switch (name) {
    case 'explorer': explorer = !explorer; save('explorer', explorer ? 'open' : 'closed'); render(); return;
    case 'back': previous(); return;
    case 'route': traceDialog(); return;
    case 'exit-trace': clearFocus(); selected = activeFunction = ''; edgeMode = 'deps'; render(); return;
    case 'pin': togglePin(detailTab === 'function' && activeFunction || selected); return;
    case 'share': {
      const url = new URL(location.href);
      url.searchParams.delete('symbol');
      const id = detailTab === 'function' && activeFunction || selected;
      url.searchParams.delete('from');
      url.searchParams.delete('to');
      url.searchParams.delete('relation');
      if (view==='graph' && trace.length) {
        url.searchParams.set('from',trace[0].source);
        url.searchParams.set('to',trace[trace.length-1].target);
        url.searchParams.set('relation',edgeMode);
      }
      if (id && view === 'graph') url.searchParams.set('component',id);
      else url.searchParams.delete('component');
      showDialog('Share snapshot','This link opens the current section and selection while the snapshot is available.',
        `<input id="share-url" readonly aria-label="Snapshot URL" value="${attr(url.href)}"><button class="button primary" id="copy-url">Copy link</button>`);
      $('#copy-url').onclick = async () => {
        $<HTMLInputElement>('#share-url').select();
        try { await navigator.clipboard.writeText(url.href); $('#copy-url').textContent = 'Copied'; }
        catch { $('#copy-url').textContent = 'Select and copy the link'; }
      };
      return;
    }
    case 'settings':
      showDialog('Workspace settings','Display preferences for this browser.',
        `<form class="route-form"><label>Map background<select id="texture"><option value="dots">Dots</option><option value="plain">Plain</option></select></label>
          <label>Motion<select id="motion"><option value="system">Use system preference</option><option value="off">Reduce motion</option></select></label></form>`);
      for (const key of ['texture','motion']) {
        const select = $<HTMLSelectElement>('#'+key);
        if (saved(key)) select.value = saved(key);
        select.onchange = () => { save(key,select.value); document.documentElement.dataset[key] = select.value; };
      }
      return;
    case 'graph': case 'files': case 'path': changeView(name); return;
    case 'draft-test': {
      const fn = nodeMap.get(activeFunction);
      if (fn?.plan) draftTest(fn);
      return;
    }
    case 'coverage': showCoverage(); return;
    case 'close-dialog': ($('#dialog') as HTMLDialogElement).close(); return;
    case 'zoom-in': zoom(1.2); return;
    case 'zoom-out': zoom(1 / 1.2); return;
    case 'fit': pan = { x: 0, y: 0, zoom: 1 }; updateTransform(); return;
    case 'close-inspector':
      selected = '';
      activeFunction = '';
      detailTab = 'overview';
      render();
      $('#stage')?.focus();
      return;
    case 'filters': openFilters = !openFilters; render(); return;
    case 'reset-filters': edgeMode = 'deps'; role = 'all'; openFilters = false; clearFocus(); render(); return;
    case 'reset-focus': clearFocus(); onAction('close-inspector'); return;
    case 'focus':
      remember();
      trace=[];
      depth = focus === selected ? Math.min(2, depth + 1) : 1;
      focus = selected;
      scope = 'files';
      group = '';
      pan = { x: 0, y: 0, zoom: 0 };
      loadNeighborhood();
      render();
      return;
    case 'expand-module':
      remember();
      pan = {x:0,y:0,zoom:0};
      group = selected;
      scope = 'files';
      focus = '';
      render();
      return;
    case 'calls': case 'flow':
      edgeMode = name === 'calls' ? 'call' : 'flow';
      scope = 'files';
      role = 'all';
      clearFocus();
      detailTab = 'trace';
      render();
      return;
  }
}

document.addEventListener('click', event => {
  const element = (event.target as Element).closest<HTMLElement>('[data-tree],[data-jump],[data-unpin],[data-action],[data-nav],[data-source],[data-metric],[data-scope],[data-role],[data-node],[data-pick],[data-detail]');
  if (!element) {
    if (!(event.target as HTMLElement).closest('.search-wrap')) $('#search-results')?.setAttribute('hidden', '');
    return;
  }
  const data = element.dataset;
  if (data.tree) {
    remember();
    clearFocus();
    edgeMode = 'deps';
    explorer = explorer && innerWidth > 980;
    chooseNode(data.tree,false);
    return;
  }
  if (data.jump) {
    jumpTo(data.jump);
    const selectedNode = Array.from(document.querySelectorAll<HTMLElement>('[data-node]')).find(el=>el.dataset.node === data.jump);
    if (innerWidth > 760) selectedNode?.focus({preventScroll:true});
    return;
  }
  if (data.unpin) { togglePin(data.unpin); return; }
  if (data.source) { showSource(data.source, Number(data.line) || 1); return; }
  if (data.nav) {
    changeView(data.nav);
    $('.workspace-nav [aria-current]')?.focus({ preventScroll: true });
    return;
  }
  if (data.action) { onAction(data.action); return; }
  if (data.metric === 'impact') {
    highImpactOnly = !highImpactOnly;
    element.setAttribute('aria-pressed', String(highImpactOnly));
    $('#file-rows').innerHTML = fileRows();
    return;
  }
  if (data.scope) {
    remember();
    scope = data.scope;
    if (scope === 'modules' && ['flow','call'].includes(edgeMode)) edgeMode = 'deps';
    if (scope === 'modules' && nodeMap.get(selected)?.kind !== 'group') selected = '';
    clearFocus();
    render();
    return;
  }
  if (data.role) {
    trace=[];
    pan = { x: 0, y: 0, zoom: 0 };
    role = role === data.role ? 'all' : data.role;
    render();
    return;
  }
  if (data.node || data.pick) {
    if (data.node && event.detail > 0 && matchMedia('(pointer:fine)').matches) {
      clearTimeout(pendingClick);
      if (event.detail === 1) pendingClick = window.setTimeout(() => {
        if (element.isConnected) chooseNode(data.node!);
      }, 240);
      return;
    }
    if (element.closest('.search-popover') && /\bflow\b/i.test(query)) edgeMode = 'call';
    chooseNode(data.node || data.pick!);
    return;
  }
  if (data.detail) {
    detailTab = data.detail;
    const panel = $('.inspector-body');
    panel.innerHTML = inspector();
    if (detailTab === 'source') void loadInlineSource();
    panel.querySelector<HTMLElement>('[data-detail="' + detailTab + '"]')?.focus();
  }
});

document.addEventListener('submit', event => {
  if ((event.target as HTMLElement).id !== 'repo-form') return;
  event.preventDefault();
  submitRepository();
});

document.addEventListener('input', event => {
  const input = event.target as HTMLInputElement;
  if (input.id === 'repo-input') {
    repoValue = input.value;
    return;
  }
  if (input.id === 'graph-search') {
    query = input.value;
    const marker = ++lastSearch;
    requestAnimationFrame(() => { if (marker === lastSearch) searchResults(); });
  }
});

document.addEventListener('focusin', event => {
  if ((event.target as HTMLElement).id === 'graph-search' && query) searchResults();
});

document.addEventListener('keydown', event => {
  const target = event.target as HTMLElement;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && graph && !target.closest('dialog')) {
    event.preventDefault();
    if (!$('#graph-search')) changeView('graph');
    $('#graph-search').focus();
    return;
  }
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !target.closest('input, textarea, select, dialog')) {
    const search = $('#graph-search');
    if (search) { event.preventDefault(); search.focus(); }
  }
  if (event.key === 'Escape' && !target.closest('dialog,input,textarea,select')) {
    if (openFilters) onAction('filters');
    else if (selected && view === 'graph') onAction('close-inspector');
  }
  if (target.id === 'graph-search' && event.key === 'Escape') $('#search-results')?.setAttribute('hidden', '');
  if (target.id === 'graph-search' && event.key === 'Enter' && view === 'graph') {
    event.preventDefault();
    const id = $('#search-results')?.querySelector<HTMLElement>('[data-pick]')?.dataset.pick;
    if (id) {
      if (/\bflow\b/i.test(query)) edgeMode = 'call';
      chooseNode(id);
    }
  }
});

document.addEventListener('change', async event => {
  const select = event.target as HTMLSelectElement;
  if (select.dataset.read) {
    const id = select.dataset.read;
    if (readFiles.has(id)) readFiles.delete(id); else readFiles.add(id);
    save(graphId+':read', JSON.stringify([...readFiles]));
    const steps = pathSteps || graph.onboarding;
    $('#read-progress').textContent = progressText(steps);
    select.nextElementSibling!.textContent = readFiles.has(id) ? '✓' : String(steps.findIndex(step=>step.id===id)+1);
    return;
  }
  if (select.id === 'filter-edges' || select.id === 'filter-role') {
    trace=[];
    if (select.id === 'filter-edges') {
      edgeMode = select.value;
      if (edgeMode === 'flow' || edgeMode === 'call') scope = 'files';
    } else {
      role = select.value;
    }
    render();
    $(`#${select.id}`)?.focus();
  }
  if (select.id === 'path-group') {
    pathGroup = select.value;
    const request = ++pathRequest;
    try {
      const result = await getJson<Graph>('/api/analyses/' + graphId + '/graph?group=' + encodeURIComponent(pathGroup));
      if (request !== pathRequest || view !== 'path') return;
      pathSteps = result.onboarding;
      render();
    } catch (error) {
      notice = (error as Error).message;
      render();
    }
  }
});

$('#dialog').addEventListener('click', event => {
  if (event.target === $('#dialog')) ($('#dialog') as HTMLDialogElement).close();
});

for (const key of ['texture','motion']) document.documentElement.dataset[key] = saved(key);
let submittedUrl = '';
if (location.hash === '#submit') {
  try {
    submittedUrl = sessionStorage.getItem('repoatlas:pending') || '';
    sessionStorage.removeItem('repoatlas:pending');
  } catch { /* The workspace form also works without session storage. */ }
  history.replaceState(null, '', location.pathname + location.search);
}
const requestedAnalysis = new URLSearchParams(location.search).get('analysis');
const validAnalysis = requestedAnalysis && (requestedAnalysis === 'demo' || /^[a-f0-9-]{36}$/i.test(requestedAnalysis));
const initialGraph = validAnalysis
  ? openGraph(requestedAnalysis).catch(error => {
      notice = (error as Error).message;
      render();
    })
  : Promise.resolve();

if (!validAnalysis) {
  if (requestedAnalysis) notice = 'This analysis link is invalid.';
  if (submittedUrl) repoValue = submittedUrl;
  render();
  if (submittedUrl) void submitRepository();
}

function applyWorkspaceRoute() {
  if (location.hash === '#add-repository') {
    $<HTMLInputElement>('#repo-input')?.focus({ preventScroll: true });
    return;
  }
  if (!graph) return;
  switch (location.hash) {
    case '#architecture': changeView('graph'); break;
    case '#onboarding': changeView('path'); break;
    case '#functions': changeView('functions'); break;
    case '#repository-files': changeView('files'); break;
    case '#analysis-coverage': showCoverage(); break;
  }
}

void initialGraph.then(()=>{
  applyWorkspaceRoute();
  const url = new URL(location.href);
  const id = url.searchParams.get('component') || (graph?.repo.demo && graph.functions.find(fn=>fn.name===url.searchParams.get('symbol'))?.id);
  const relation = url.searchParams.get('relation');
  if (graph && (relation==='call'||relation==='import')) {
    trace = shortestPath(graph.edges.filter(e=>e.kind===relation),url.searchParams.get('from'),url.searchParams.get('to'));
    if (trace.length) {
      edgeMode = relation;
      scope = 'files';
      pan.zoom = innerWidth < 760 ? 0 : 1;
      render();
    }
    for (const key of ['from','to','relation']) url.searchParams.delete(key);
    history.replaceState(null,'',url);
  }
  if (graph && id && nodeMap.has(id)) {
    url.searchParams.delete('component');
    url.searchParams.delete('symbol');
    history.replaceState(null,'',url);
    jumpTo(id);
  }
});
window.addEventListener('hashchange', () => { void initialGraph.then(()=>{
  applyWorkspaceRoute();
  const url = new URL(location.href);
  const id = url.searchParams.get('component') || (graph?.repo.demo && graph.functions.find(fn=>fn.name===url.searchParams.get('symbol'))?.id);
  const relation = url.searchParams.get('relation');
  if (graph && (relation==='call'||relation==='import')) {
    trace = shortestPath(graph.edges.filter(e=>e.kind===relation),url.searchParams.get('from'),url.searchParams.get('to'));
    if (trace.length) {
      edgeMode = relation;
      scope = 'files';
      pan.zoom = innerWidth < 760 ? 0 : 1;
      render();
    }
    for (const key of ['from','to','relation']) url.searchParams.delete(key);
    history.replaceState(null,'',url);
  }
  if (graph && id && nodeMap.has(id)) {
    url.searchParams.delete('component');
    url.searchParams.delete('symbol');
    history.replaceState(null,'',url);
    jumpTo(id);
  }
}); });
