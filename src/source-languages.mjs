import { createRequire } from 'node:module';
import path from 'node:path/posix';
import treeSitter from '@vscode/tree-sitter-wasm';

export const scriptPattern = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const nativeExtensions = { '.py': 'Python', '.java': 'Java', '.go': 'Go' };
export const supportedLanguages = 'JavaScript, TypeScript, Python, Java, and Go';
export function sourceLanguage(file) {
  const extension = path.extname(file).toLowerCase();
  if (scriptPattern.test(file)) return /tsx?$/.test(extension) ? 'TypeScript' : 'JavaScript';
  return nativeExtensions[extension];
}

const parserDir = path.dirname(createRequire(import.meta.url).resolve('@vscode/tree-sitter-wasm'));
const { Parser, Language } = treeSitter;
await Parser.init({ locateFile: file => path.join(parserDir, file) });
const parsers = new Map(await Promise.all(Object.values(nativeExtensions).map(async name => {
  const parser = new Parser();
  parser.setLanguage(await Language.load(path.join(parserDir, 'tree-sitter-' + name.toLowerCase() + '.wasm')));
  return [name, parser];
})));

const field = (node, name) => node?.childForFieldName(name);
const line = node => node.startPosition.row + 1;
const compact = node => node?.text.replace(/\s+/g, '') || '';
const within = (file, directory) => directory === '.' || file === directory || file.startsWith(directory + '/');

function visit(root, callback) {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    callback(node);
    for (let i = node.namedChildCount - 1; i >= 0; i--) pending.push(node.namedChild(i));
  }
}

function addIndex(index, key, value) {
  if (!index.has(key)) index.set(key, new Set());
  index.get(key).add(value);
}

function readPython(root, info) {
  const first = root.namedChildren.find(node => node.type !== 'comment');
  const docstring = first?.type === 'expression_statement' && first.namedChild(0)?.type === 'string' ? first.namedChild(0) : null;
  const doc = docstring?.namedChildren.find(node => node.type === 'string_content')?.text.trim().split('\n')[0];
  if (doc) {
    info.description = doc.slice(0, 500);
    info.descriptionLine = line(docstring);
  }
  for (const statement of root.namedChildren) {
    const definition = statement.type === 'decorated_definition' ? field(statement, 'definition') : statement;
    if (['function_definition', 'class_definition'].includes(definition?.type)) {
      const name = field(definition, 'name')?.text;
      if (name && !name.startsWith('_')) info.exports.add(name);
    }
    if (statement.type === 'if_statement' && /^__name__\s*==\s*['"]__main__['"]$/.test(field(statement, 'condition')?.text || '')) {
      info.entry = 'Has a Python __main__ guard';
    }
  }
  visit(root, node => {
    if (!['import_statement', 'import_from_statement'].includes(node.type) || node.hasError) return;
    const names = node.childrenForFieldName('name').map(item => compact(item.type === 'aliased_import' ? field(item, 'name') : item));
    let kind = 'import';
    for (let child = node, parent = child.parent; parent; child = parent, parent = child.parent) {
      if (parent.type === 'if_statement' && field(parent, 'consequence')?.id === child.id && /^(?:typing\.)?TYPE_CHECKING$/.test(compact(field(parent, 'condition')))) {
        kind = 'type';
        break;
      }
    }
    if (node.type === 'import_statement') info.imports.push(...names.map(name => ({ name, kind, line: line(node) })));
    else info.imports.push({ name: compact(field(node, 'module_name')), names, kind, line: line(node) });
  });
}

const javaTypes = ['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration', 'annotation_type_declaration'];

function readJava(root, info) {
  const packageNode = root.namedChildren.find(node => node.type === 'package_declaration');
  info.package = compact(packageNode?.namedChildren.find(node => ['identifier', 'scoped_identifier'].includes(node.type)));
  for (const node of root.namedChildren) {
    if (javaTypes.includes(node.type)) {
      const name = field(node, 'name')?.text;
      if (name) info.exports.add(name);
    }
    if (node.type === 'import_declaration' && !node.hasError) {
      const identifier = node.namedChildren.find(child => ['identifier', 'scoped_identifier'].includes(child.type));
      const wildcard = node.namedChildren.some(child => child.type === 'asterisk');
      const isStatic = node.children.some(child => child.type === 'static');
      if (identifier) info.imports.push({ name: compact(identifier), wildcard, isStatic, kind: 'import', line: line(node) });
    }
  }
  visit(root, node => {
    if (node.type === 'type_identifier' && node.parent?.type !== 'scoped_type_identifier'
      && field(node.parent, 'name')?.id !== node.id) info.symbols.set(node.text, line(node));
    if (node.type === 'method_declaration' && field(node, 'name')?.text === 'main' && field(node, 'type')?.text === 'void'
      && node.namedChildren.find(child => child.type === 'modifiers')?.children.some(child => child.type === 'static')) {
      info.entry = 'Declares a Java static main method';
    }
  });
}

function readGo(root, info) {
  info.package = root.namedChildren.find(node => node.type === 'package_clause')?.namedChild(0)?.text || '';
  const declarations = ['type_spec', 'var_spec', 'const_spec'];
  for (const statement of root.namedChildren) {
    if (statement.type === 'function_declaration' && info.package === 'main' && field(statement, 'name')?.text === 'main') {
      info.entry = 'Declares main in a Go main package';
    }
    if (statement.type === 'function_declaration') {
      const name = field(statement, 'name')?.text;
      if (/^\p{Lu}/u.test(name || '')) info.exports.add(name);
      continue;
    }
    if (!/^(?:type|var|const)_declaration$/.test(statement.type)) continue;
    visit(statement, node => {
      if (declarations.includes(node.type)) {
        for (const name of node.childrenForFieldName('name')) {
          if (/^\p{Lu}/u.test(name.text)) info.exports.add(name.text);
        }
      }
    });
  }
  visit(root, node => {
    if (node.type === 'import_spec' && !node.hasError) {
      const literal = field(node, 'path')?.text;
      if (!literal) return;
      try {
        const name = literal.startsWith('`') ? literal.slice(1, -1) : JSON.parse(literal);
        info.imports.push({ name, alias: field(node, 'name')?.text, kind: 'import', line: line(node) });
      } catch { /* Skip malformed or nonstandard import escapes. */ }
    }
    if (node.type === 'selector_expression' && field(node, 'operand')?.type === 'identifier') {
      const qualifier = field(node, 'operand').text;
      const member = field(node, 'field')?.text;
      if (member) addIndex(info.qualified, qualifier, member);
    }
    if (node.type === 'qualified_type') {
      const qualifier = field(node, 'package')?.text;
      const member = field(node, 'name')?.text;
      if (qualifier && member) addIndex(info.qualified, qualifier, member);
    }
  });
}

const readers = { Python: readPython, Java: readJava, Go: readGo };
const maxPackageFiles = 24;

export function analyzeAdditionalLanguages(files) {
  const records = new Map();
  const pythonModules = new Map();
  const javaTypesByName = new Map();
  const javaPackages = new Map();
  const goPackages = new Map();
  const goModules = new Map();
  let capped = false;
  for (const [file, source] of files) {
    if (path.basename(file) === 'go.mod') {
      const module = source.match(/^\s*module\s+["`]?(?<name>[^\s"`]+)["`]?/m)?.groups.name;
      if (module) addIndex(goModules, module, path.dirname(file));
    }
    const language = sourceLanguage(file);
    const parser = parsers.get(language);
    if (!parser) continue;
    const info = { file, language, imports: [], exports: new Set(), symbols: new Map(), qualified: new Map(), package: '' };
    const tree = parser.parse(source);
    if (tree) {
      try {
        readers[language](tree.rootNode, info);
        info.partial = tree.rootNode.hasError;
      } finally {
        tree.delete();
      }
    } else {
      info.partial = true;
    }
    records.set(file, info);
    if (language === 'Python') {
      const parts = file.replace(/(?:^|\/)__init__\.py$/i, '').replace(/\.py$/i, '').split('/').filter(Boolean);
      for (let i = 0; i < parts.length; i++) addIndex(pythonModules, parts.slice(i).join('/'), file);
    }
    if (language === 'Java') {
      for (const name of info.exports) addIndex(javaTypesByName, [info.package, name].filter(Boolean).join('.'), file);
      addIndex(javaPackages, info.package, file);
    }
    if (language === 'Go' && !file.endsWith('_test.go')) addIndex(goPackages, path.dirname(file), file);
  }

  const goPrefixes = [...goModules.keys()].sort((a, b) => b.length - a.length);
  function nearestUnique(values, importer) {
    if (!values?.size) return undefined;
    const list = [...values];
    if (list.length === 1) return list[0];
    const ancestors = path.dirname(importer).split('/');
    const score = candidate => {
      const components = path.dirname(candidate).split('/');
      let count = 0;
      while (count < ancestors.length && ancestors[count] === components[count]) count++;
      return count;
    };
    list.sort((a, b) => score(b) - score(a));
    return score(list[0]) > score(list[1]) ? list[0] : undefined;
  }

  function pythonTargets(info, reference) {
    const dots = reference.name.match(/^\.+/)?.[0].length || 0;
    const moduleName = reference.name.slice(dots).replaceAll('.', '/');
    let hasLocalCandidate = Boolean(dots);
    let relativeRoot = path.dirname(info.file);
    let reachableRelative = true;
    for (let i = 1; i < dots; i++) {
      if (relativeRoot === '.') reachableRelative = false;
      relativeRoot = path.dirname(relativeRoot);
    }
    const resolve = name => {
      if (dots) {
        if (!reachableRelative) return undefined;
        const base = path.join(relativeRoot, name);
        return [base + '.py', path.join(base, '__init__.py')].find(file => records.has(file));
      }
      const candidates = pythonModules.get(name);
      if (candidates?.size) hasLocalCandidate = true;
      const rootCandidates = new Set([name + '.py', name + '/__init__.py', 'src/' + name + '.py', 'src/' + name + '/__init__.py'].filter(file => candidates?.has(file)));
      return nearestUnique(rootCandidates.size ? rootCandidates : candidates, info.file);
    };
    const base = resolve(moduleName);
    const children = (reference.names || []).map(name => resolve([moduleName, name.replaceAll('.', '/')].filter(Boolean).join('/')));
    const targets = [...children.filter(Boolean)];
    if (base) targets.push(base);
    return { targets, status: hasLocalCandidate ? 'unresolved' : 'external' };
  }

  function javaTargets(info, reference) {
    if (reference.wildcard && !reference.isStatic) {
      const candidates = javaPackages.get(reference.name);
      const targets = [...info.symbols.keys()].map(name => nearestUnique(javaTypesByName.get(reference.name + '.' + name), info.file)).filter(Boolean);
      return { targets: targets.length ? targets : [...(candidates || [])], status: candidates ? 'unresolved' : 'external' };
    }
    const qualified = reference.isStatic && !reference.wildcard ? reference.name.slice(0, reference.name.lastIndexOf('.')) : reference.name;
    const candidates = javaTypesByName.get(qualified);
    const target = nearestUnique(candidates, info.file);
    return { targets: target ? [target] : [], status: candidates ? 'unresolved' : 'external' };
  }

  function goTargets(info, reference) {
    const prefix = goPrefixes.find(module => reference.name === module || reference.name.startsWith(module + '/'));
    if (!prefix) return { targets: [], status: 'external' };
    const roots = [...goModules.get(prefix)].sort((a, b) => b.length - a.length);
    const root = roots.find(dir => within(info.file, dir)) || (roots.length === 1 ? roots[0] : undefined);
    if (root === undefined) return { targets: [], status: 'unresolved' };
    const directory = path.join(root, reference.name.slice(prefix.length + 1));
    const files = [...(goPackages.get(directory) || [])];
    const packages = new Set(files.map(file => records.get(file).package));
    const qualifier = reference.alias || (packages.size === 1 ? [...packages][0] : path.basename(directory));
    const names = info.qualified.get(qualifier);
    const selected = names ? files.filter(file => [...names].some(name => records.get(file).exports.has(name))) : [];
    return { targets: selected.length ? selected : files, status: 'unresolved' };
  }

  const resolvers = { Python: pythonTargets, Java: javaTargets, Go: goTargets };
  const edges = [];
  for (const info of records.values()) {
    const imports = info.imports.slice();
    if (info.language === 'Java') {
      const importedTypes = new Set(imports.filter(reference => !reference.wildcard && !reference.isStatic)
        .map(reference => reference.name.split('.').at(-1)));
      for (const [name, line] of info.symbols) {
        const qualified = [info.package, name].filter(Boolean).join('.');
        if (!info.exports.has(name) && !importedTypes.has(name) && javaTypesByName.has(qualified)) imports.push({ name: qualified, kind: 'import', line });
      }
    }
    for (const reference of imports) {
      const result = resolvers[info.language](info, reference);
      const targets = [...new Set(result.targets)];
      const label = reference.name + (reference.wildcard ? '.*' : '') + (reference.names?.length ? ' → ' + reference.names.join(', ') : '');
      if (!targets.length) {
        edges.push({ source: info.file, target: result.status + ':' + label, kind: reference.kind, status: result.status, label, line: reference.line });
        continue;
      }
      const dependencies = targets.filter(file => file !== info.file);
      if (dependencies.length > maxPackageFiles) capped = true;
      for (const target of dependencies.slice(0, maxPackageFiles)) {
        edges.push({ source: info.file, target, kind: reference.kind, status: 'internal', label, line: reference.line });
      }
    }
  }
  return { records, edges, capped };
}
