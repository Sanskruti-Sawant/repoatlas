import ts from 'typescript';
import path from 'node:path/posix';

export function inspectFunctions(functions, files, packages, nearest, checker) {
  const cache = new Map();
  const tests = [];
  for (const [file, text] of files) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const runner = text.match(/(?:from\s*|require\s*\(\s*)['"](node:test|vitest|@jest\/globals|mocha)['"]/);
    if (runner) tests.push({ file, runner: runner[1], root: nearest(packages, file) });
  }
  for (const fn of functions) {
    const { syntax, sf } = fn;
    const declaration = ts.isVariableDeclaration(syntax.parent) ? syntax.parent : syntax;
    if (!cache.has(fn.path)) {
      const root = nearest(packages, fn.path);
      const pkg = packages.get(root) || {};
      const dir = path.dirname(fn.path);
      const nearby = tests.filter(test => test.root === root).sort((a, b) =>
        path.relative(dir, a.file).split('/').length - path.relative(dir, b.file).split('/').length)[0];
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const framework = nearby?.runner || ['vitest', 'jest', 'mocha', 'ava'].find(name => deps[name]) || 'node:test';
      const format = /\.c[jt]s$/.test(fn.path) ? 'CommonJS' :
        /\.m[jt]s$/.test(fn.path) || pkg.type === 'module' || ts.isExternalModule(sf) ? 'ESM' : 'CommonJS';
      const folder = nearby ? path.dirname(nearby.file) : dir;
      const extension = format === 'ESM' ? '.mjs' : '.cjs';
      const destination = path.join(folder, path.parse(fn.path).name + '.change.test' + extension);
      const relative = path.relative(folder, fn.path);
      const specifier = (relative.startsWith('../') ? '' : './') + relative;
      const issue = framework !== 'node:test' ? 'Adapt this outline to the detected test framework.'
        : /\.[jt]sx$/.test(fn.path) || /[?#%\\]/.test(fn.path) ? 'This module needs a project-specific loader or import path.'
        : /[.]ts$/.test(fn.path) && format === 'CommonJS' ? 'Confirm the project TypeScript loader before importing this module.' : '';
      const bindings = new Map();
      // Bind simple CommonJS assignments only when the right side identifies the declaration.
      for (const statement of sf.statements) {
        if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) continue;
        const { left, right, operatorToken } = statement.expression;
        if (operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isIdentifier(right)) continue;
        const match = left.getText(sf).match(/^(?:module\.)?exports\.([\w$]+)$|^module\.exports$/);
        if (!match) continue;
        const target = checker.getSymbolAtLocation(right);
        for (const decl of target?.declarations || []) bindings.set(decl, match[1] || 'module.exports');
      }
      for (const symbol of sf.symbol ? checker.getExportsOfModule(sf.symbol) : []) {
        const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        for (const decl of target.declarations || []) {
          if (!bindings.has(decl) && !['export=', '__esModule'].includes(symbol.name)) bindings.set(decl, symbol.name);
        }
      }
      cache.set(fn.path, { bindings, plan: { destination, specifier, framework, format, issue, nearby: nearby?.file } });
    }
    const { bindings, plan } = cache.get(fn.path);
    const binding = bindings.get(declaration);
    const required = syntax.parameters.filter(p => !p.initializer && !p.questionToken && !p.dotDotDotToken).length;
    fn.plan = { ...plan, required, binding, issue: syntax.asteriskToken ? 'A generator requires an explicit iteration setup.' : plan.issue };
    fn.parameters = syntax.parameters.map(p => p.name.getText(sf).slice(0, 60)).slice(0, 12);
    fn.documentation = ts.getJSDocCommentsAndTags(declaration).find(tag => typeof tag.comment === 'string')?.comment?.slice(0, 400);
  }
}
