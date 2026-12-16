import { evidence, clarification, draftCases, exportTest } from './mentor.mjs';
import { icons } from './icons';

type Summary = { text: string; mode: string; citations: {path: string; line: number}[]; unavailable?: boolean };
type Node = { plan?: { framework: string; format: string; nearby?: string }; documentation?: string; parameters?: string[]; id: string; name: string; kind: string; path?: string; group?: string; language?: string; role: string; roles?: string[]; evidence?: Record<string, string>; highImpact?: boolean; impact?: { files: number; groups: number; typeOnly: number }; members?: string[]; summary?: Summary; exports?: string[]; label?: string; line?: number };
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
let mobileMenu = false;
let pan = { x: 0, y: 0, zoom: 1 };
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

function sidebar() {
  return `<aside class="sidebar ${mobileMenu ? 'mobile-open' : ''}">
    <button class="wordmark" data-nav="graph"><span class="brand-mark"><img src="/repoatlas-mark.png" alt="" width="38" height="38"></span><span><strong>RepoAtlas</strong><small>ARCHITECTURE NAVIGATOR</small></span></button>
    <div class="sidebar-main">
      <div class="nav-label">WORKSPACE</div>
      <button class="repo-card" data-nav="graph"><span class="repo-logo">${icon('github')}</span><span><strong>${repositoryLabel()}</strong><small>${graph && !graph.repo.demo ? escapeHtml(graph.repo.owner) : 'Example repository'}</small></span>${icon('chevron-right')}</button>
      <div class="nav-label explore-label">EXPLORE</div>
      <nav aria-label="Workspace">
        ${[['graph', 'network', 'Architecture graph'], ['path', 'route', 'Onboarding path'], ['files', 'files', 'Repository files']].map(([id, glyph, label]) => `<button data-nav="${id}" aria-label="${label}" class="nav-item ${view === id ? 'active' : ''}" ${view === id ? 'aria-current="page"' : ''}>${icon(glyph)}<span>${label}</span></button>`).join('')}
      </nav>
    </div>
    <div class="sidebar-bottom">
      <button class="nav-item help-link" data-action="coverage" aria-label="Analysis coverage">${icon('circle-help')}<span>Analysis coverage</span>${icon('chevron-right')}</button>
      <div class="sidebar-footer"><span class="status-dot"></span> Static analyzer <span class="version">v${escapeHtml(graph?.version || '1.0.0')}</span></div>
    </div>
  </aside>`;
}

function metrics() {
  if (!graph) return '';
  const info = [
    [graph.coverage.files, 'Source files', 'file-code-2', 'purple', 'files'],
    [graph.coverage.groups, 'Modules', 'layers-3', 'blue', 'modules'],
    [graph.coverage.dependencies, 'Dependencies', 'git-fork', 'green', 'dependencies'],
    [graph.nodes.filter(node => node.highImpact).length, 'High-impact files', 'activity', 'amber', 'impact'],
  ];
  return `<div class="metrics">${info.map(([value, label, glyph, tone, id]) => `<button class="metric" data-metric="${id}"><span class="metric-icon ${tone}">${icon(String(glyph))}</span><span><strong>${value}</strong><small>${label}</small></span></button>`).join('')}</div>`;
}

function repositoryForm(showExample = false) {
  return `<form id="repo-form" class="repo-form${showExample ? ' workspace-start-form' : ''}">
    <label class="repo-input">${icon('github')}<span class="sr-only">Public GitHub repository URL</span><input id="repo-input" type="text" inputmode="url" autocomplete="off" placeholder="${showExample ? 'https://github.com/owner/repository' : 'Paste a public GitHub repository URL'}" value="${attr(repoValue)}" required></label>
    <button class="button primary" type="submit" ${submitting ? 'disabled' : ''}>${icon(submitting ? 'loader-circle' : 'search')}<span>${submitting ? 'Analyzing…' : 'Analyze repository'}</span></button>
    ${showExample ? `<a class="button soft example-link" href="${exampleUrl}">${icon('boxes')}<span>View example repo</span>${icon('arrow-up-right')}</a>` : ''}
  </form>`;
}

function statusMessage() {
  return `<div id="status-message" aria-live="polite">${progress ? `<div class="message pending">${icon('loader-circle')}${escapeHtml(progress)}</div>` : notice ? `<div class="message error">${icon('circle-help')}${escapeHtml(notice)}</div>` : ''}</div>`;
}

function workspaceStart() {
  const features = [
    { icon: 'network', title: 'Architecture and source', description: 'See how the repository is organized and inspect what each file depends on.', topics: ['Dependency graph', 'Repository files', 'Source links'] },
    { icon: 'git-fork', title: 'Behavior and impact', description: 'Follow calls and inferred data flow, and see which files are used across modules.', topics: ['Function calls', 'Data flow', 'File roles and impact'] },
    { icon: 'route', title: 'Developer onboarding', description: 'Find a reading order, understand each component, and see where analysis has gaps.', topics: ['Reading path', 'Summaries', 'Analysis coverage'] },
  ];
  return `<main class="workspace-start">
    <header class="workspace-start-header">
      <a class="workspace-start-brand" href="/" aria-label="Return to RepoAtlas landing page"><span class="brand-mark"><img src="/repoatlas-mark.png" alt="" width="29" height="29"></span><strong>RepoAtlas</strong></a>
      <nav aria-label="Repository setup"><a href="/">Home</a><a href="#analysis-features">Analysis</a><a href="#analysis-steps">How it works</a></nav>
    </header>
    <div class="workspace-start-content">
      <section class="workspace-start-intro" aria-labelledby="add-repository-title">
        <div class="workspace-intro-copy">
          <h1 id="add-repository-title">Add GitHub repo link</h1>
          <p class="workspace-start-description">Map a public GitHub repository written in JavaScript, TypeScript, Python, Java, or Go.</p>
          ${repositoryForm(true)}
          ${statusMessage()}
        </div>
        <img class="workspace-pixel-art" src="/repository-pixel.webp" width="480" height="480" alt="">
      </section>
      <section class="workspace-features" id="analysis-features" aria-labelledby="workspace-features-title">
        <h2 id="workspace-features-title">What the analysis shows</h2>
        <ul class="workspace-feature-grid">${features.map(({ icon: glyph, title, description, topics }) => `
          <li>
            <span class="workspace-feature-icon">${icon(glyph)}</span>
            <h3>${title}</h3>
            <p>${description}</p>
            <ul class="workspace-feature-topics">${topics.map(topic => `<li>${topic}</li>`).join('')}</ul>
          </li>
        `).join('')}</ul>
      </section>
      <section class="workspace-steps" id="analysis-steps" aria-labelledby="workspace-steps-title">
        <h2 id="workspace-steps-title">How it works</h2>
        <ol>
          <li><span class="workspace-step-index" aria-hidden="true">01</span><div><h3>Submit a repository</h3><p>RepoAtlas reads the default branch and records the exact commit it analyzes.</p></div></li>
          <li><span class="workspace-step-index" aria-hidden="true">02</span><div><h3>Explore the results</h3><p>Start with the graph, select a file to follow its connections, or open the onboarding path.</p></div></li>
        </ol>
      </section>
    </div>
  </main>`;
}

function header() {
  const title = view === 'path' ? 'Onboarding path' : view === 'files' ? 'Repository files' : 'Repository overview';
  const sub = view === 'path' ? 'Follow the code from an entry point into the core logic.' : view === 'files' ? 'Browse analyzed source files and inspect their relationships.' : 'Explore how your codebase fits together, one dependency at a time.';
  return `<header class="topbar">
      <div class="crumbs"><button class="icon-button mobile-toggle" data-action="menu" aria-label="Toggle navigation">${icon('panel-left-close')}</button><a class="icon-button workspace-home" href="/" aria-label="Return to RepoAtlas landing page" title="Back to landing page">${icon('arrow-left')}</a><span>Workspace</span>${icon('chevron-right')}<strong>${repositoryLabel()}</strong></div>
      <div class="top-actions"><span class="branch">${icon('git-branch')}${escapeHtml(graph?.repo.ref || 'main')}</span>${graph?.repo.demo ? `<span class="example-pill"><i></i>Example repo</span>` : graph?.repo.sha ? `<a class="commit" href="${attr(graph.repo.url + '/commit/' + graph.repo.sha)}" target="_blank" rel="noopener noreferrer">${escapeHtml(graph.repo.sha.slice(0, 7))}${icon('arrow-up-right')}</a>` : ''}</div>
    </header>
    <div class="page-content">
      <div class="page-title"><div><h1>${title}</h1><p>${sub}</p></div>${view === 'graph' ? action('Onboarding path', 'path', 'route', 'button soft') : action('Architecture graph', 'graph', 'network', 'button soft')}</div>
      ${repositoryForm()}
      ${statusMessage()}
      ${view === 'graph' ? metrics() : ''}
      <div id="main-view">${view === 'graph' ? graphPanel() : view === 'path' ? pathPanel() : filesPanel()}</div>
    </div>`;
}

function render() {
  observer?.disconnect();
  $('#app').innerHTML = graph ? sidebar() + '<main class="main">' + header() + '</main>' : workspaceStart();
  if (graph && view === 'graph') setupCanvas();
}

function searchBox(hint = 'Find a file or feature…') {
  return `<label class="search-box">${icon('search')}<span class="sr-only">Search files, symbols or features</span><input id="graph-search" autocomplete="off" placeholder="${hint}" value="${attr(query)}"><kbd>/</kbd></label><div class="search-popover" id="search-results" hidden></div>`;
}

function graphPanel() {
  return `<section class="workspace">
    <div class="graph-heading">
      <div class="graph-title"><span class="graph-title-icon">${icon('network')}</span><div><h2>Architecture graph</h2><p>Follow arrows to dependencies. Select a component to inspect its source.</p></div></div>
      <div class="toolbar">
        <div class="segmented" aria-label="Graph level">
          <button data-scope="modules" class="${scope === 'modules' ? 'active' : ''}">${icon('layers')}<span>Modules</span></button>
          <button data-scope="files" class="${scope === 'files' ? 'active' : ''}">${icon('file-code-2')}<span>Files</span></button>
        </div>
        <div class="search-wrap">${searchBox()}</div>
        <div class="filter-wrap">${action('Filters', 'filters', 'list-filter', 'button filter-button' + (role !== 'all' || edgeMode !== 'deps' ? ' checked' : ''), 'aria-expanded="' + openFilters + '"')}
          ${openFilters ? `<div class="filter-menu"><label>Relationship<select id="filter-edges">${[['deps','Dependencies'],['import','Runtime imports'],['type','Type-only imports'],['call','Function calls'],['flow','Data flow']].map(([v, l]) => `<option value="${v}" ${v === edgeMode ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label>File role<select id="filter-role"><option value="all">All roles</option>${Object.entries(roles).map(([v,r]) => `<option value="${v}" ${v === role ? 'selected' : ''}>${r.label}</option>`).join('')}<option value="impact" ${role === 'impact' ? 'selected' : ''}>High impact</option></select></label>${action('Reset filters','reset-filters','x','filter-reset')}</div>` : ''}
        </div>
      </div>
    </div>
    <div class="work-body ${selected ? 'has-inspector' : ''}">
      <div class="graph-column">
        <div class="graph-subbar"><div class="legend">
          ${['entry', 'logic', 'integration', 'utility'].map(key => `<button class="legend-item ${key} ${role === key ? 'on' : ''}" data-role="${key}" aria-pressed="${role === key}"><i></i>${roles[key].label}</button>`).join('')}
          <button class="legend-item impact ${role === 'impact' ? 'on' : ''}" data-role="impact" aria-pressed="${role === 'impact'}">${icon('zap')}High impact</button>
        </div>${focus || group ? action('Reset view', 'reset-focus', 'x', 'reset-view') : ''}</div>
        <div id="stage" class="stage" tabindex="0" aria-label="Repository dependency graph. Use the arrow keys to pan.">
          <div id="graph-world" class="graph-world"></div>
          <div class="canvas-controls"><button data-action="zoom-in" aria-label="Zoom in" title="Zoom in">${icon('plus')}</button><button data-action="zoom-out" aria-label="Zoom out" title="Zoom out">${icon('minus')}</button><button data-action="fit" aria-label="Fit graph" title="Fit graph">${icon('maximize')}</button></div>
          <button id="mini-map" class="mini-map" data-action="fit" title="Fit graph" aria-label="Fit graph using minimap"></button>
        </div>
        <div class="graph-footer"><span id="graph-count"></span><span class="graph-hint">${icon('arrow-right')}${edgeMode === 'flow' ? 'Potential value flow' : edgeMode === 'call' ? 'Calls' : 'Depends on'}</span><span id="zoom-value">100%</span></div>
      </div>
      ${selected ? `<aside class="inspector" id="inspector" aria-label="Component details">${inspector()}</aside>` : ''}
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

const colors: Record<string, string> = { import: '#887ba5', type: '#a193bf', call: '#82a7f4', flow: '#6cccb5', active: '#bd9cff' };
function edgeDrawing(edge: Edge, positions: Map<string, [number, number]>, index: number) {
  const [sx, sy] = positions.get(edge.source)!;
  const [tx, ty] = positions.get(edge.target)!;
  const current = detailTab === 'function' ? activeFunction : selected;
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
  return `<path class="graph-edge ${edge.kind} ${highlighted ? 'highlighted' : ''}" d="${path}" stroke="${colors[color]}" marker-end="url(#arrow-${color})"><title>${escapeHtml(edgeLabels[edge.kind])} · ${escapeHtml(edge.label)}</title></path>`;
}

function setupCanvas() {
  const stage = $('#stage');
  if (!stage) return;
  const content = graphContent();
  const positions = layout(content.nodes, content.edges);
  const markers = Object.entries(colors).map(([id, color]) => `<marker id="arrow-${id}" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M 0 0.5 L 6 3.5 L 0 6.5" fill="none" stroke="${color}" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.2"/></marker>`).join('');
  const columns = [...new Set([...positions.values()].map(([x]) => x))].sort((a, b) => a - b);
  const layers = columns.map((x, index) => {
    const members = content.nodes.filter(node => positions.get(node.id)![0] === x);
    const label = columns.length === 1 ? 'Components' : index === 0 ? 'Starting points' :
      index === columns.length - 1 ? 'Dependencies' : 'Layer ' + (index + 1);
    return `<div class="diagram-zone" style="left:${x - 12}px;height:${world.h - 24}px"><strong>${label}</strong> · ${members.length}</div>`;
  }).join('');
  const activeId = detailTab === 'function' ? activeFunction : selected;
  const connected = new Set([activeId]);
  for (const edge of content.edges) {
    if (edge.source === activeId) connected.add(edge.target);
    if (edge.target === activeId) connected.add(edge.source);
  }
  const cards = content.nodes.map(node => {
    const [x, y] = positions.get(node.id)!;
    const style = roleClass(node);
    const nodeSelected = selected === node.id || (detailTab === 'function' ? node.id === activeFunction : detailTab === 'trace' && node.path === selected && focus === node.path);
    const subtitle = node.kind === 'group' ? (node.members?.length || 0) + ' files · ' + roles[style].label : node.kind === 'file' ? node.path?.split('/').slice(0, -1).join('/') || '/' : node.path ? node.path.split('/').pop() + ':' + node.line : '';
    const shortName = node.name.split('/').pop()!;
    const unique = node.kind === 'group' && !content.nodes.some(other => other !== node && other.name.split('/').pop() === shortName);
    const name = unique ? shortName : node.label || node.name;
    return `<button class="graph-node ${style} ${connected.size > 1 && !connected.has(node.id) ? 'subdued' : ''} ${nodeSelected ? 'selected' : ''}" style="left:${x}px;top:${y}px" data-node="${attr(node.id)}" title="${attr((node.path || node.name) + ' · ' + roles[style].label)}" ${nodeSelected ? 'aria-pressed="true"' : ''}><span class="node-icon">${icon(node.kind === 'group' ? 'layers' : node.kind === 'file' ? roles[style].icon : 'code-xml')}</span><span class="node-copy"><strong>${escapeHtml(name)}</strong><small>${escapeHtml(subtitle)}</small></span>${node.highImpact ? `<span class="node-impact" aria-label="High impact">${icon('zap')}</span>` : ''}</button>`;
  }).join('');
  $('#graph-world').innerHTML = content.nodes.length ? `${layers}<svg class="edges" style="width:${world.w}px;height:${world.h}px" aria-hidden="true"><defs>${markers}</defs>${[...content.edges].sort((a,b) => Number(a.source === selected || a.target === selected) - Number(b.source === selected || b.target === selected)).map((edge, index) => edgeDrawing(edge, positions, index)).join('')}</svg>${cards}` : '';
  stage.querySelector('.empty-graph')?.remove();
  if (!content.nodes.length) stage.insertAdjacentHTML('beforeend', `<div class="empty-graph">${icon('search')}<strong>No relationships in this view</strong><span>Change the filters or select a different file.</span>${action('Reset filters', 'reset-filters', 'x', 'button soft')}</div>`);
  $('#graph-count').textContent = content.nodes.length + (content.nodes.length < content.total ? ' of ' + content.total : '') + (scope === 'modules' && edgeMode !== 'call' && edgeMode !== 'flow' ? ' modules' : edgeMode === 'call' || edgeMode === 'flow' ? ' graph nodes' : ' files') + ' · ' + content.edges.length + ' connections';
  $('#mini-map').innerHTML = `<svg viewBox="0 0 ${world.w} ${world.h}" aria-hidden="true">${[...positions.values()].map(([x, y]) => `<rect x="${x}" y="${y}" width="176" height="58" rx="12"/>`).join('')}<rect class="minimap-frame" x="9" y="8" width="${world.w - 18}" height="${world.h - 16}" rx="16"/></svg>`;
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
  fit = Math.max(0.15, Math.min(1.23, (stage.clientWidth - 16) / world.w, (stage.clientHeight - 8) / world.h));
  const scale = fit * pan.zoom;
  const x = (stage.clientWidth - world.w * scale) / 2 + pan.x;
  const y = (stage.clientHeight - world.h * scale) / 2 + pan.y;
  $('#graph-world').style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  $('#zoom-value').textContent = Math.round(pan.zoom * 100) + '%';
}

function zoom(by: number) {
  pan.zoom = Math.max(0.42, Math.min(3, pan.zoom * by));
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
  const functions = graph.functions.filter(fn => fn.path === file.id);
  if (!functions.length) return '';
  return `<section class="inspector-section mentor"><h3>Functions</h3>${functions.map(fn =>
    `<button class="mentor-row" data-pick="${attr(fn.id)}">${escapeHtml(fn.name)} <small>L${fn.line} →</small></button>`).join('')}</section>`;
}

function functionPanel(fn: Node) {
  const { callers, tests } = evidence(graph, fn);
  const site = (file: string, line: number) => localLink(file, line, escapeHtml(file) + ':' + line, 'inline-link');
  const calls = graph.details[fn.path!]?.calls.filter(call => call.source === fn.id) || [];
  const gaps = graph.details[fn.path!]?.gaps.filter(gap => gap.kind === 'call') || [];
  const description = fn.documentation || `Takes ${fn.parameters?.join(', ') || 'no named parameters'}. ${calls.length ? 'Calls ' + [...new Set(calls.map(call => call.label))].join(', ') + '.' : 'No outgoing calls were resolved in this function.'}`;
  return `<section class="inspector-section mentor">
    <h3>${escapeHtml(fn.name)}()</h3>${site(fn.path!, fn.line!)}
    <p>${escapeHtml(description)}</p>
    ${fn.plan ? action('Test this change', 'draft-test', 'code-xml', 'button source-button') : '<p>Analyze the repository again to enable test drafting for this snapshot.</p>'}
    <h3>Called by</h3>${callers.map((edge: Edge) => `<p>${escapeHtml(edge.caller)} · ${site(edge.sourceFile!, edge.line)}</p>`).join('') || '<p>No resolved direct callers.</p>'}
    <h3>Related tests</h3><small>Static evidence · up to three calls</small>
    ${tests.map((match: any) => `<p><strong>${match.reason}</strong><br>${site(match.file, match.line)}<br>${match.path.length ? match.path.map((call: Edge) => escapeHtml(call.label)).join(' → ') : 'Imports this file. A call to this function could not be established.'}</p>`).join('') || '<p>No related tests found in the analyzed files.</p>'}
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
    <div class="example-fields">${field('Arguments · JSON array', 'args') }${field('Expected result · JSON', 'result')}</div>
    <button class="button soft" id="manual">Draft from example</button>
    ${graph.ai ? '<button class="button soft" id="suggest">Suggest with AI</button>' : ''}
    <p role="status" id="draft-status"></p><div id="cases"></div><div id="output"></div></div>`);
  const root = $('#draft');
  const status = $('#draft-status');
  const review = $('#cases');
  const output = $('#output');
  const read = (name: string, parent: HTMLElement = root) => parent.querySelector<HTMLTextAreaElement>('[name="' + name + '"]')!.value.trim();
  let revision = 0;
  root.oninput = event => {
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
        ${field('Arguments · JSON array', 'inputs', item.inputs)}
        ${field('Expected result · JSON', 'expected', item.expected)}
        ${field('Why it matters', 'why', item.why)}
        ${field('Assumption to confirm', 'assumption', item.assumption)}</fieldset>`).join('') +
        '<button class="button source-button" id="approve">Confirm assumptions and approve</button>';
      root.querySelector<HTMLElement>('#approve')!.onclick = () => {
        try {
          const edited = Array.from(review.querySelectorAll('fieldset'), box =>
            Object.fromEntries(['name','inputs','expected','why','assumption'].map(key => [key, read(key, box)])));
          const result = exportTest(fn, intent, edited);
          output.innerHTML = `<h3>${result.outline ? 'Test outline' : 'Node test · run locally'}</h3><code>${escapeHtml(result.destination)}</code>
            <pre>${escapeHtml(result.text)}</pre><button class="button soft" id="copy-test">Copy test</button>
            <button class="button soft" id="download-test">Download test file</button><p role="status"></p>`;
          $('#copy-test').onclick = async () => {
            try { await navigator.clipboard.writeText(result.text); $('#output p').textContent = 'Copied.'; }
            catch { $('#output p').textContent = 'Clipboard unavailable. Select the preview to copy it.'; }
          };
          $('#download-test').onclick = () => {
            const link = document.createElement('a');
            link.href = URL.createObjectURL(new Blob([result.text], { type: 'text/plain' }));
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
  if (detailTab === 'function' && fn?.path === node.id) {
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
  return `<div class="inspector-top"><span>${icon(module ? 'layers' : 'file-code-2')}${module ? 'Module details' : 'File details'}</span><button class="icon-button" data-action="close-inspector" aria-label="Close details" title="Close details">${icon('x')}</button></div>
    <div class="inspector-scroll"><div class="component-head"><span class="component-icon ${style}">${icon(module ? 'layers' : roles[style].icon)}</span><div><h3 title="${attr(node.name)}">${escapeHtml(node.name)}</h3><p title="${attr(node.path || node.name)}">${escapeHtml(node.path || 'Repository module')}${node.language ? ' · ' + escapeHtml(node.language) : ''}</p></div></div>
    <div class="component-roles">${(node.roles || [style]).map(badge).join('')}</div>
    ${file ? `<div class="detail-tabs"><button data-detail="overview" class="${detailTab === 'overview' ? 'active' : ''}">Overview</button><button data-detail="trace" class="${detailTab === 'trace' ? 'active' : ''}">Calls &amp; flow</button></div>` : ''}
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
    <div class="list-heading"><div class="graph-title"><span class="graph-title-icon">${icon('route')}</span><div><h2>Recommended reading order</h2><p>${steps.length} ${steps.length === 1 ? 'step' : 'steps'} based on repository relationships</p></div></div>
    <label class="path-filter"><span>Start in</span><select id="path-group"><option value="">Entire repository</option>${graph.groups.map(node => `<option value="${attr(node.name)}" ${pathGroup === node.name ? 'selected' : ''}>${escapeHtml(node.name)}</option>`).join('')}</select></label></div>
    <ol class="path-list">${steps.map((step, index) => {
      const node = nodeMap.get(step.id)!;
      return `<li class="path-step"><span class="step-number">${index + 1}</span><div class="step-content"><div class="step-title"><button data-pick="${attr(step.id)}">${escapeHtml(node.name)}</button>${badge(node.role)}</div><code>${escapeHtml(node.path)}</code><p>${escapeHtml(step.reason)}</p>${step.from ? `<span class="step-relation">${icon('arrow-right')}${escapeHtml(nodeMap.get(step.from)?.name)} · ${localLink(step.relation === 'test' ? step.id : step.from, step.line, escapeHtml(edgeLabels[step.relation || 'import']) + ' (L' + step.line + ')', 'inline-link')}</span>` : ''}</div>${localLink(step.id, step.targetLine || 1, icon('code-xml') + ' Source', 'button soft step-source')}</li>`;
    }).join('') || '<li class="small muted">No reading path is available for this module.</li>'}</ol>
  </section>`;
}

function fileRows(text = query) {
  return graph.nodes.filter(node => (role !== 'impact' || node.highImpact) && (!text || matchScore(node, searchTerms(text)) > 0)).sort((a, b) => a.path!.localeCompare(b.path!))
    .map(node => `<tr><td><button class="file-table-name" data-pick="${attr(node.id)}">${icon('file-code-2')}<span><strong>${escapeHtml(node.name)}</strong><small>${escapeHtml(node.path)}</small></span></button></td><td>${badge(node.role)}</td><td class="desktop-cell"><code>${escapeHtml(node.group)}</code></td><td class="desktop-cell">${node.impact?.files || 0} ${node.highImpact ? '<span class="table-impact" title="High impact">' + icon('zap') + '</span>' : ''}</td><td>${localLink(node.path!, 1, icon('external-link') + '<span class="sr-only">Source</span>', 'icon-button')}</td></tr>`).join('') || '<tr><td colspan="5" class="empty-list">No files match this search.</td></tr>';
}

function filesPanel() {
  return `<section class="list-panel"><div class="list-heading"><div class="graph-title"><span class="graph-title-icon">${icon('files')}</span><div><h2>${role === 'impact' ? 'High-impact files' : 'Analyzed source files'}</h2><p>${graph.coverage.files} source files in this snapshot</p></div></div><div class="search-wrap">${searchBox('Find a file…')}</div></div>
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
  pan = { x: 0, y: 0, zoom: 1 };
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
    if (selected === node && graphId === id && $('#inspector')) {
      const panel = $('#inspector');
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

function chooseNode(id: string) {
  const node = nodeMap.get(id);
  if (!node) return;
  activeFunction = node.kind === 'function' ? node.id : '';
  const fromTrace = node.kind !== 'file' && node.kind !== 'group';
  selected = fromTrace ? node.path || '' : id;
  if (!selected) return;
  if (fromTrace) {
    detailTab = activeFunction ? 'function' : 'trace';
  } else {
    detailTab = edgeMode === 'flow' || edgeMode === 'call' ? 'trace' : 'overview';
  }
  if (node.kind === 'file') {
    scope = 'files';
    group = '';
    focus = id;
    depth = 1;
    role = 'all';
    loadNeighborhood();
  }
  view = 'graph';
  mobileMenu = false;
  query = '';
  render();
  requestSummary();
  if (window.innerWidth <= 760) $('#inspector')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function changeView(next: string, keepImpact = false) {
  if (!['graph', 'path', 'files'].includes(next)) return;
  view = next;
  query = '';
  if (next === 'files' && !keepImpact) role = 'all';
  mobileMenu = false;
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
    ['Resolved file dependencies', coverage.dependencies],
    ['External package references', coverage.external],
    ['Unresolved import references', coverage.unresolved],
    ['Computed import sites', coverage.dynamicImports],
    ['Resolved function calls', coverage.calls],
    ['Unresolved or external call sites', coverage.unresolvedCalls],
    ['Inferred value-flow edges', coverage.flow],
    ['AI summaries', graph.ai ? 'Available for inspected components' : 'Source-based summaries active'],
  ];
  showDialog('Analysis coverage', graph.repo.demo ? 'Northstar Orders example' : graph.repo.owner + '/' + graph.repo.name + ' @ ' + graph.repo.sha.slice(0, 7), `<div class="coverage-grid">${rows.map(([label, val]) => `<div><span>${label}</span><strong>${val}</strong></div>`).join('')}</div><ul class="coverage-notes">${graph.limitations.map(note => `<li>${escapeHtml(note)}</li>`).join('')}</ul>${graph.repo.demo ? '' : `<a class="button soft" href="${exampleUrl}">${icon('github')}Open example repository</a>`}`);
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
  focus = '';
  group = '';
  pan = { x: 0, y: 0, zoom: 1 };
}

function onAction(name: string) {
  switch (name) {
    case 'graph': case 'files': case 'path': changeView(name); return;
    case 'draft-test': {
      const fn = nodeMap.get(activeFunction);
      if (fn?.plan) draftTest(fn);
      return;
    }
    case 'menu': mobileMenu = !mobileMenu; render(); return;
    case 'coverage': showCoverage(); return;
    case 'close-dialog': ($('#dialog') as HTMLDialogElement).close(); return;
    case 'zoom-in': zoom(1.2); return;
    case 'zoom-out': zoom(1 / 1.2); return;
    case 'fit': pan = { x: 0, y: 0, zoom: 1 }; updateTransform(); return;
    case 'close-inspector': selected = ''; render(); return;
    case 'filters': openFilters = !openFilters; render(); return;
    case 'reset-filters': edgeMode = 'deps'; role = 'all'; openFilters = false; clearFocus(); render(); return;
    case 'reset-focus': clearFocus(); render(); return;
    case 'focus':
      depth = focus === selected ? Math.min(2, depth + 1) : 1;
      focus = selected;
      scope = 'files';
      group = '';
      pan = { x: 0, y: 0, zoom: 1 };
      loadNeighborhood();
      render();
      return;
    case 'expand-module':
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
  const element = (event.target as Element).closest<HTMLElement>('[data-action],[data-nav],[data-source],[data-metric],[data-scope],[data-role],[data-node],[data-pick],[data-detail]');
  if (!element) {
    if (!(event.target as HTMLElement).closest('.search-wrap')) $('#search-results')?.setAttribute('hidden', '');
    return;
  }
  const data = element.dataset;
  if (data.source) { showSource(data.source, Number(data.line) || 1); return; }
  if (data.nav) { changeView(data.nav); return; }
  if (data.action) { onAction(data.action); return; }
  if (data.metric) {
    if (data.metric === 'files' || data.metric === 'impact') {
      role = data.metric === 'impact' ? 'impact' : 'all';
      changeView('files', true);
    } else {
      scope = data.metric === 'modules' ? 'modules' : 'files';
      role = 'all';
      edgeMode = 'deps';
      clearFocus();
      changeView('graph');
    }
    return;
  }
  if (data.scope) {
    scope = data.scope;
    if (scope === 'modules' && ['flow','call'].includes(edgeMode)) edgeMode = 'deps';
    if (scope === 'modules' && nodeMap.get(selected)?.kind !== 'group') selected = '';
    clearFocus();
    render();
    return;
  }
  if (data.role) {
    role = role === data.role ? 'all' : data.role;
    render();
    return;
  }
  if (data.node || data.pick) {
    if (element.closest('.search-popover') && /\bflow\b/i.test(query)) edgeMode = 'call';
    chooseNode(data.node || data.pick!);
    return;
  }
  if (data.detail) {
    detailTab = data.detail;
    const panel = $('#inspector');
    panel.innerHTML = inspector();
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
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !target.closest('input, textarea, select, dialog')) {
    const search = $('#graph-search');
    if (search) { event.preventDefault(); search.focus(); }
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
  if (select.id === 'filter-edges' || select.id === 'filter-role') {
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
  render();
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
    case '#repository-files': changeView('files'); break;
    case '#analysis-coverage': showCoverage(); break;
  }
}

void initialGraph.then(applyWorkspaceRoute);
window.addEventListener('hashchange', () => { void initialGraph.then(applyWorkspaceRoute); });
