import ts from 'typescript';
import path from 'node:path/posix';
import { analyzeAdditionalLanguages, scriptPattern, sourceLanguage, supportedLanguages } from './source-languages.mjs';

import { inspectFunctions } from './function-info.mjs';

export const VERSION = '1.2.0';
const sourcePath = file => '/repo/' + file;
const relative = file => file.slice(6);
const roles = {
  entry: 'Entry point', logic: 'Business logic', utility: 'Utility', integration: 'Integration', other: 'Other',
};
const location = (sf, node) => ({ path: relative(sf.fileName), line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });

function addEdge(edges, edge) {
  const key = [edge.source, edge.target, edge.kind, edge.line, edge.label].join('\0');
  if (!edges.has(key)) edges.set(key, edge);
}

export function analyze(files, repo) {
  const sourceFiles = [...files.keys()].filter(sourceLanguage);
  if (!sourceFiles.length) throw new Error('No supported source files were found. Supported languages are ' + supportedLanguages + '.');
  const additional = analyzeAdditionalLanguages(files);
  const virtual = new Map([...files].map(([file, content]) => [sourcePath(file), content]));
  const directories = new Set(['/repo']);
  for (const file of virtual.keys()) {
    for (let dir = path.dirname(file); dir.startsWith('/repo/'); dir = path.dirname(dir)) directories.add(dir);
  }
  const defaultOptions = {
    allowJs: true, noEmit: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve, skipLibCheck: true, noLib: true,
  };
  const host = {
    ...ts.createCompilerHost(defaultOptions),
    getCurrentDirectory: () => '/repo',
    fileExists: file => virtual.has(file),
    readFile: file => virtual.get(file),
    directoryExists: dir => directories.has(dir),
    realpath: file => file,
    getDirectories: dir => [...directories].filter(candidate => candidate !== dir && path.dirname(candidate) === dir),
    getSourceFile(file, version) {
      const content = virtual.get(file);
      if (content !== undefined) return ts.createSourceFile(file, content, version, true);
    },
  };

  const configs = new Map();
  const packages = new Map();
  const safeReadDirectory = () => [];
  for (const [file, content] of files) {
    const dir = path.dirname(file);
    if (path.basename(file) === 'package.json') {
      try {
        const pkg = JSON.parse(content);
        if (pkg && typeof pkg === 'object') packages.set(dir, pkg);
      } catch { /* Malformed manifests have no usable metadata. */ }
    }
    if (/(?:^|\/)[jt]sconfig\.json$/.test(file)) {
      const parsed = ts.readConfigFile(sourcePath(file), host.readFile);
      if (!parsed.error && (!configs.has(dir) || file.endsWith('tsconfig.json'))) {
        const config = ts.parseJsonConfigFileContent(parsed.config, { ...host, readDirectory: safeReadDirectory, useCaseSensitiveFileNames: true }, path.dirname(sourcePath(file)), defaultOptions, sourcePath(file));
        configs.set(dir, config.options);
      }
    }
  }

  function nearest(map, file) {
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
      if (map.has(dir)) return dir;
      if (dir === '.') return undefined;
    }
  }

  const workspaceNames = new Map([...packages].filter(([, pkg]) => typeof pkg.name === 'string').map(([dir, pkg]) => [pkg.name, dir]));
  const entryPaths = new Set();
  const workspaceRoots = [...packages.keys()].some(dir => dir !== '.');
  const flattened = value => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(flattened) : [];
  function existingFile(base) {
    const stem = base.replace(/\.(?:mjs|cjs|js)$/, '');
    return [base, ...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js'].map(ext => stem + ext)]
      .find(candidate => virtual.has(sourcePath(candidate)) && scriptPattern.test(candidate));
  }
  for (const [dir, pkg] of packages) {
    for (const target of flattened([pkg.bin, pkg.main, pkg.module, pkg.exports])) {
      const file = existingFile(path.join(dir, target));
      if (file) entryPaths.add(file);
    }
  }

  const resolution = new Map();
  function resolve(specifier, importer) {
    const cacheKey = importer + '\0' + specifier;
    if (resolution.has(cacheKey)) return resolution.get(cacheKey);
    const options = configs.get(nearest(configs, relative(importer))) || defaultOptions;
    const resolved = ts.resolveModuleName(specifier, importer, options, host).resolvedModule;
    const bareName = specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
    const workspace = workspaceNames.get(bareName);
    const pkg = packages.get(workspace);
    const subpath = specifier.slice(bareName.length + 1);
    const entry = workspace === undefined ? undefined : existingFile(path.join(workspace,
      (subpath && flattened(pkg.exports?.['./' + subpath])[0]) || subpath || flattened(pkg.exports?.['.'] ?? pkg.exports)[0] || flattened([pkg.module, pkg.main])[0] || 'src/index'));
    const result = resolved && virtual.has(resolved.resolvedFileName) && scriptPattern.test(resolved.resolvedFileName) ? resolved : entry ? {
      resolvedFileName: sourcePath(entry), extension: entry.match(/\.[^.]+$/)[0], isExternalLibraryImport: false,
    } : undefined;
    resolution.set(cacheKey, result);
    return result;
  }
  host.resolveModuleNames = (specifiers, importer) => specifiers.map(specifier => resolve(specifier, importer));
  const program = ts.createProgram(sourceFiles.filter(file => scriptPattern.test(file)).map(sourcePath), defaultOptions, host);
  const checker = program.getTypeChecker();
  const nodes = new Map();
  const edges = new Map();
  const groups = new Map();
  const functions = [];
  const invocationSites = [];
  const declarations = new Map();
  const gaps = new Map();
  const flowSteps = new Map();
  const byFile = new Map();
  let unresolvedCalls = 0;
  let dynamicImports = 0;

  for (const file of sourceFiles) {
    const extension = additional.records.get(file);
    const pkg = extension ? undefined : nearest(packages, file);
    const folder = path.dirname(file);
    const fallback = folder === '.' ? 'root' : file.split('/').slice(0, file.startsWith('src/') && folder !== 'src' ? 2 : 1).join('/');
    const group = extension?.package && folder !== '.' ? folder : workspaceRoots && pkg && pkg !== '.' ? packages.get(pkg).name || pkg : fallback;
    const sf = program.getSourceFile(sourcePath(file));
    const exports = extension ? [...extension.exports].slice(0, 16)
      : (sf?.symbol ? checker.getExportsOfModule(sf.symbol) : []).slice(0, 16).map(symbol => symbol.name);
    const evidence = {};
    const description = extension?.description || files.get(file).match(/\/\*\*\s*([^\n*][^\n]*?)(?:\s*\*\/|\n)/)?.[1]?.trim();
    if (extension?.entry) evidence.entry = extension.entry;
    else if (entryPaths.has(file)) evidence.entry = 'Declared as a package entry in package.json';
    else if (/(^|\/)(?:server|main|cli|index)\.[^.]+$|\/(?:app|pages)\/(?:.*\/)?(?:route|page)\.[^.]+$/i.test(file)) evidence.entry = 'Conventional entry-point filename';
    if (/(^|\/)(?:routes?|services?|domain|controllers?|use[-_]?cases?|handlers?)(?:\/|[.-])/i.test(file)) evidence.logic = 'Located in a route, service, or domain layer';
    if (/(^|\/)(?:utils?|helpers?|shared|common)(?:\/|[.-])/i.test(file)) evidence.utility = 'Located in a shared utility layer';
    if (/(^|\/)(?:adapters?|integrations?|clients?|database|gateways?)(?:\/|[.-])/i.test(file)) evidence.integration = 'Located at an external integration boundary';
    const node = { id: file, kind: 'file', name: path.basename(file), path: file, language: sourceLanguage(file), group, exports, evidence, roles: [], description, lines: sf?.getLineStarts().length ?? files.get(file).split('\n').length, line: 1 };
    nodes.set(file, node);
    if (!groups.has(group)) groups.set(group, { id: 'group:' + group, kind: 'group', name: group, members: [] });
    groups.get(group).members.push(file);
    byFile.set(file, { calls: [], flows: [], gaps: [] });
  }

  for (const edge of additional.edges) addEdge(edges, edge);

  function reference(sf, syntax, specifier, kind) {
    const at = location(sf, syntax);
    const resolved = resolve(specifier, sf.fileName);
    const targetFile = resolved && relative(resolved.resolvedFileName);
    const internal = targetFile && nodes.has(targetFile);
    const options = configs.get(nearest(configs, at.path));
    const alias = Object.keys(options?.paths || {}).some(pattern => {
      const [prefix, suffix] = pattern.split('*');
      return suffix === undefined ? specifier === prefix : specifier.startsWith(prefix) && specifier.endsWith(suffix);
    });
    const status = internal ? 'internal' : /^\.{1,2}\/|^\/|^#/.test(specifier) || alias ? 'unresolved' : 'external';
    addEdge(edges, {
      source: at.path, target: internal ? targetFile : status + ':' + specifier,
      kind, status, line: at.line, label: specifier,
    });
    if (/(?:^|\/)(?:pg|mongoose|stripe|redis|prisma|aws-sdk|axios)(?:\/|$)/i.test(specifier)) {
      nodes.get(at.path).evidence.integration ||= 'Imports ' + specifier;
    }
  }

  function rememberGap(sf, node, reason, kind) {
    const at = location(sf, node);
    const label = node.getText(sf).replace(/\s+/g, ' ').slice(0, 90);
    const gap = { ...at, label, reason, kind };
    const id = [at.path, at.line, kind, label].join(':');
    if (gaps.has(id)) return;
    gaps.set(id, gap);
    const list = byFile.get(at.path).gaps;
    if (list.length < 40) list.push(gap);
  }

  const functionName = node => node.name?.getText() || (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent) ? node.parent.name?.getText() : undefined);
  for (const sf of program.getSourceFiles()) {
    const file = relative(sf.fileName);
    if (!nodes.has(file)) continue;
    function visit(node, owner) {
      if (ts.isFunctionLike(node) && node.body) {
        const name = functionName(node);
        if (name || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
          const at = location(sf, node);
          owner = { id: file + '#fn:' + node.getStart(sf), kind: 'function', name: name || 'default', ...at, syntax: node, sf };
          functions.push(owner);
          declarations.set(node, owner);
        }
      }
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
        const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
        const mixed = bindings && 'elements' in bindings ? bindings.elements : [];
        const typeOnly = Boolean(node.isTypeOnly || node.importClause?.isTypeOnly || (!node.importClause?.name && mixed.length && mixed.every(e => e.isTypeOnly)));
        reference(sf, node, node.moduleSpecifier.text, typeOnly ? 'type' : 'import');
        if (!typeOnly && mixed.some(e => e.isTypeOnly)) reference(sf, node, node.moduleSpecifier.text, 'type');
      }
      if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && node.moduleReference.expression && ts.isStringLiteralLike(node.moduleReference.expression)) {
        reference(sf, node, node.moduleReference.expression.text, node.isTypeOnly ? 'type' : 'import');
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const expr = node.expression;
        const args = node.arguments || [];
        if (expr.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(expr) && expr.text === 'require') {
          if (args[0] && ts.isStringLiteralLike(args[0])) reference(sf, node, args[0].text, 'import');
          else {
            dynamicImports++;
            rememberGap(sf, node, 'The module specifier is computed at runtime.', 'import');
          }
        } else {
          invocationSites.push({ node, sf, owner });
          if (/\b(?:listen|createServer|serve)\s*$/.test(expr.getText(sf))) nodes.get(file).evidence.entry ||= 'Contains a server startup call';
          if (/^(?:fetch|axios(?:\..+)?)$/.test(expr.getText(sf))) nodes.get(file).evidence.integration ||= 'Contains an outbound HTTP call';
        }
      }
      ts.forEachChild(node, child => visit(child, owner));
    }
    visit(sf, undefined);
  }

  const callsBySyntax = new Map();
  for (const { node, sf, owner } of invocationSites) {
    const at = location(sf, node);
    const decl = checker.getResolvedSignature(node)?.declaration;
    let target = decl && declarations.get(decl);
    if (!target && decl?.name) {
      const symbol = checker.getSymbolAtLocation(decl.name);
      target = symbol?.declarations?.map(candidate => declarations.get(candidate)).find(Boolean);
    }
    if (target) {
      const call = { source: owner?.id || at.path, target: target.id, sourceFile: at.path, targetFile: target.path, kind: 'call', status: 'internal', line: at.line, targetLine: target.line, label: target.name, caller: owner?.name || '(module scope)' };
      callsBySyntax.set(node, target);
      addEdge(edges, call);
      byFile.get(at.path).calls.push(call);
    } else {
      unresolvedCalls++;
      rememberGap(sf, node, 'No in-repository function body could be resolved.', 'call');
    }
  }

  // Connect local bindings, request property reads, call arguments, and return values.
  // Assignment edges are conservative and do not model branch feasibility or object mutation.
  for (const fn of functions) {
    const local = new Map();
    const ensure = (id, label, at, kind) => {
      if (!flowSteps.has(id)) flowSteps.set(id, { id, label, ...at, kind, functionId: fn.id });
      return id;
    };
    const bind = (name, kind) => {
      const symbol = checker.getSymbolAtLocation(name);
      if (!symbol) return undefined;
      const id = ensure(fn.id + ':' + name.getStart(fn.sf), name.getText(fn.sf), location(fn.sf, name), kind);
      local.set(symbol, id);
      return id;
    };
    for (const parameter of fn.syntax.parameters) bind(parameter.name, 'parameter');
    function collect(node) {
      if (node !== fn.syntax.body && ts.isFunctionLike(node)) return;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) bind(node.name, 'binding');
      ts.forEachChild(node, collect);
    }
    collect(fn.syntax.body);
    const ret = ensure(fn.id + ':return', 'Return from ' + fn.name, { path: fn.path, line: fn.line }, 'return');
    function connect(origins, target, syntax, label) {
      if (!target) return;
      const at = location(fn.sf, syntax);
      for (const source of new Set(origins)) {
        if (source === target || edges.size > 100000) continue;
        const edge = { source, target, kind: 'flow', status: 'inferred', ...at, label };
        addEdge(edges, edge);
        const list = byFile.get(at.path).flows;
        if (list.length < 150) list.push(edge);
      }
    }
    function origins(node) {
      if (!node) return [];
      if (ts.isIdentifier(node)) {
        const id = local.get(checker.getSymbolAtLocation(node));
        return id ? [id] : [];
      }
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const from = origins(node.expression);
        if (!from.length) return [];
        const id = ensure(fn.id + ':value:' + node.getStart(fn.sf), node.getText(fn.sf).slice(0, 100), location(fn.sf, node), 'property');
        connect(from, id, node, 'Property read');
        return [id];
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const target = callsBySyntax.get(node);
        const all = (node.arguments || []).map(origins);
        const callId = ensure(fn.id + ':call:' + node.getStart(fn.sf), node.expression.getText(fn.sf).slice(0, 100), location(fn.sf, node), target ? 'call' : 'boundary');
        if (target) {
          (node.arguments || []).forEach((arg, index) => {
            const parameter = target.syntax.parameters[index];
            if (!parameter || !ts.isIdentifier(parameter.name) || parameter.dotDotDotToken) return;
            const parameterId = target.id + ':' + parameter.name.getStart(target.sf);
            if (!flowSteps.has(parameterId)) flowSteps.set(parameterId, { id: parameterId, label: parameter.name.text, ...location(target.sf, parameter.name), kind: 'parameter', functionId: target.id });
            connect(all[index], parameterId, arg, 'Argument to ' + target.name);
          });
          connect([target.id + ':return'], callId, node, 'Result of ' + target.name);
        } else {
          connect(all.flat(), callId, node, 'Trace ends at unresolved call');
        }
        return [callId];
      }
      if (ts.isPropertyAssignment(node)) return origins(node.initializer);
      if (ts.isShorthandPropertyAssignment(node)) {
        const id = local.get(checker.getShorthandAssignmentValueSymbol(node));
        return id ? [id] : [];
      }
      if (ts.isFunctionLike(node)) return [];
      const result = [];
      ts.forEachChild(node, child => { result.push(...origins(child)); });
      return result;
    }
    function trace(node) {
      if (node !== fn.syntax.body && ts.isFunctionLike(node)) return;
      if (ts.isVariableDeclaration(node)) {
        connect(origins(node.initializer), local.get(checker.getSymbolAtLocation(node.name)), node, 'Assignment');
        return;
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left)) {
        connect(origins(node.right), local.get(checker.getSymbolAtLocation(node.left)), node, 'Assignment');
        return;
      }
      if (ts.isReturnStatement(node)) {
        connect(origins(node.expression), ret, node, 'Return value');
        return;
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        origins(node);
        return;
      }
      ts.forEachChild(node, trace);
    }
    if (ts.isBlock(fn.syntax.body)) trace(fn.syntax.body);
    else connect(origins(fn.syntax.body), ret, fn.syntax.body, 'Return value');
  }

  const dependencyEdges = [...edges.values()].filter(edge => ['import', 'type'].includes(edge.kind));
  const runtimeIncoming = new Map(sourceFiles.map(file => [file, new Set()]));
  const allIncoming = new Map(sourceFiles.map(file => [file, new Set()]));
  for (const edge of dependencyEdges.filter(edge => edge.status === 'internal')) {
    if (edge.kind === 'import') runtimeIncoming.get(edge.target).add(edge.source);
    allIncoming.get(edge.target).add(edge.source);
  }
  function reach(file, incoming) {
    const visited = new Set([file]);
    const pending = [file];
    for (let i = 0; i < pending.length; i++) {
      for (const next of incoming.get(pending[i])) {
        if (visited.has(next)) continue;
        visited.add(next);
        pending.push(next);
      }
    }
    pending.shift();
    return { count: pending.length, groups: new Set(pending.map(next => nodes.get(next).group)).size };
  }

  for (const node of nodes.values()) {
    node.roles = Object.keys(node.evidence);
    if (!node.roles.length) node.roles = ['other'];
    node.role = node.roles[0];
    const runtime = reach(node.id, runtimeIncoming);
    const combined = reach(node.id, allIncoming);
    node.impact = { files: runtime.count, groups: runtime.groups, typeOnly: combined.count - runtime.count };
    node.highImpact = runtime.count >= 4 && runtime.groups >= 2;
    node.summary = node.description
      ? { text: node.description, mode: 'source', citations: [{ path: node.path, line: additional.records.get(node.path)?.descriptionLine || files.get(node.path).slice(0, files.get(node.path).indexOf('/**')).split('\n').length }] }
      : { text: node.exports.length ? 'Exports ' + node.exports.slice(0, 4).join(', ') + ' for the ' + node.group + ' module.' : 'Contains ' + roles[node.role].toLowerCase() + ' code in the ' + node.group + ' module.', mode: 'static', citations: [{ path: node.path, line: 1 }] };
  }
  for (const group of groups.values()) {
    const members = group.members.map(id => nodes.get(id));
    group.role = Object.keys(roles).find(role => members.some(node => node.role === role));
    group.roles = [...new Set(members.flatMap(node => node.roles))];
    group.highImpact = members.some(node => node.highImpact);
    group.summary = {
      text: group.name + ' contains ' + members.length + ' source ' + (members.length === 1 ? 'file' : 'files') + '. Its file roles include ' + group.roles.map(role => roles[role].toLowerCase()).join(', ') + '.',
      mode: 'static', citations: members.slice(0, 2).map(node => ({ path: node.path, line: 1 })),
    };
  }
  inspectFunctions(functions, files, packages, nearest, checker);
  const nodeList = [...nodes.values()].sort((a, b) => a.path.localeCompare(b.path));
  const groupList = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
  const languages = {};
  for (const node of nodeList) languages[node.language] = (languages[node.language] || 0) + 1;
  const limitations = ['Static analysis uses source and checked-in configuration. Installed dependencies and runtime wiring may be unresolved.'];
  if (languages.JavaScript || languages.TypeScript) {
    limitations.push('Data flow represents potential assignments, arguments and returns. Branches, heap state and unresolved calls can limit traces.');
  }
  if (additional.records.size) {
    limitations.push('Python, Java, and Go support static file dependencies. JavaScript and TypeScript also support call and value-flow tracing.');
  }
  if (languages.Go) limitations.push('Go package imports use checked-in go.mod files. Build tags and references within the same package are outside this coverage.');
  if (additional.capped) limitations.push('Large package-wide imports include up to 24 matching source files per reference.');
  const partial = [...additional.records.values()].filter(record => record.partial).length;
  if (partial) limitations.push(partial + ' source files had syntax errors and may have partial dependency coverage.');
  const graph = {
    repo, version: VERSION, languages, nodes: nodeList, groups: groupList, edges: [...edges.values()],
    functions: functions.map(({ syntax, sf, ...fn }) => fn), flowSteps: [...flowSteps.values()], details: Object.fromEntries(byFile),
    coverage: {
      files: nodeList.length, groups: groupList.length, dependencies: dependencyEdges.filter(edge => edge.status === 'internal').length,
      external: dependencyEdges.filter(edge => edge.status === 'external').length,
      unresolved: dependencyEdges.filter(edge => edge.status === 'unresolved').length,
      calls: callsBySyntax.size, unresolvedCalls, dynamicImports, flow: [...edges.values()].filter(edge => edge.kind === 'flow').length,
    },
    limitations,
  };
  return graph;
}

export function onboarding(graph, group) {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const candidates = graph.nodes.filter(node => (!group || node.group === group) && !/\b(?:test|spec)s?\b/.test(node.path));
  const seed = candidates.filter(node => node.roles.includes('entry')).sort((a, b) =>
    Number(/(?:server|main|cli)\./.test(b.name)) - Number(/(?:server|main|cli)\./.test(a.name)) || b.impact.files - a.impact.files)[0] || candidates[0];
  if (!seed) return [];
  const steps = [{ id: seed.id, reason: seed.roles.includes('entry') ? 'Start with the application entry point and identify how execution begins.' : 'Start with a source file in this module.', line: 1 }];
  const seen = new Set([seed.id]);
  const order = [
    [node => /(?:routes?|handlers?|controllers?)/i.test(node.path), 'See how the application receives and routes a request or command.'],
    [node => node.roles.includes('logic') && /(?:services?|use[-_]?cases?)/i.test(node.path), 'Follow the core operation and see how it coordinates the domain and integrations.'],
    [node => node.roles.includes('logic'), 'Read the domain rules or validation that shape the operation.'],
    [node => node.roles.includes('integration'), 'See where the operation crosses a storage or external service boundary.'],
    [node => node.roles.includes('utility'), 'Review a shared helper used along this path.'],
  ];
  const relations = new Map();
  for (const edge of graph.edges) {
    if (edge.kind !== 'call' && (!['import', 'type'].includes(edge.kind) || edge.status !== 'internal')) continue;
    const from = edge.sourceFile || edge.source;
    if (!relations.has(from)) relations.set(from, []);
    relations.get(from).push(edge);
  }
  function add(edge, reason) {
    const target = edge.targetFile || edge.target;
    seen.add(target);
    steps.push({ id: target, from: edge.sourceFile || edge.source, relation: edge.kind, line: edge.line, targetLine: edge.targetLine, reason });
  }
  for (const [matches, reason] of order) {
    const related = [...steps].reverse().flatMap(step => relations.get(step.id) || []);
    const edge = related.find(candidate => {
      const target = candidate.targetFile || candidate.target;
      return nodes.has(target) && !seen.has(target) && matches(nodes.get(target));
    });
    if (edge) add(edge, reason);
  }
  while (steps.length < 5) {
    const edge = [...steps].reverse().flatMap(step => relations.get(step.id) || []).find(candidate => {
      const id = candidate.targetFile || candidate.target;
      return nodes.has(id) && !seen.has(id);
    });
    if (!edge) break;
    add(edge, 'Follow a dependency from a file already on this path.');
  }
  const test = graph.edges.find(edge => edge.status === 'internal' && /\b(?:test|spec)s?\b/.test(edge.source) && seen.has(edge.target));
  if (test) steps.push({ id: test.source, from: test.target, relation: 'test', line: test.line, reason: 'Finish with a test that exercises a component along the path.' });
  return steps;
}
