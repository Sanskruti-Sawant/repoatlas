import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyze, onboarding } from '../src/analyzer.mjs';

const files = new Map([
  ['js/main.js', "import { value } from './value.js'; console.log(value);"],
  ['js/value.js', 'export const value = 1;'],
  ['ts/main.ts', "export type Payload = { id: string };"],
  ['src/store/__init__.py', ''],
  ['src/store/main.py', [
    '"""Start the store application."""',
    'from typing import TYPE_CHECKING',
    'from . import service as backend',
    'from store.service import run',
    'if TYPE_CHECKING:',
    '    from .models import Item',
    'else:',
    '    import store.runtime',
    'if __name__ == "__main__":',
    '    backend.run()',
  ].join('\n')],
  ['src/store/service.py', 'def run(): pass'],
  ['src/store/models.py', 'class Item: pass'],
  ['src/store/runtime.py', ''],
  ['java/app/Main.java', [
    'package app;',
    'import static app.data.Store.query;',
    'import java.util.*;',
    'class Main {',
    '    public static void main(String[] args) { Item item = query(); }',
    '}',
  ].join('\n')],
  ['java/app/Item.java', 'package app; class Item {}'],
  ['java/app/data/Store.java', 'package app.data; public class Store {}'],
  ['go/go.mod', 'module example.com/atlas\n\ngo 1.24'],
  ['go/cmd/main.go', 'package main\nimport (\n "fmt"\n stock "example.com/atlas/inventory"\n)\nfunc main() { fmt.Println(stock.Open()) }'],
  ['go/inventory/open.go', 'package inventory\nfunc Open() string { return "" }'],
  ['go/inventory/close.go', 'package inventory\nfunc Close() {}'],
]);

const graph = analyze(files, { name: 'polyglot' });
const edge = (source, target, kind = 'import') => graph.edges.find(item =>
  item.source === source && item.target === target && item.kind === kind);
const node = id => graph.nodes.find(item => item.id === id);

test('mixed repositories include language coverage and explicit entry points', () => {
  assert.deepEqual(graph.languages, { JavaScript: 2, TypeScript: 1, Python: 5, Java: 3, Go: 3 });
  assert.equal(node('src/store/main.py').language, 'Python');
  assert.match(node('src/store/main.py').summary.text, /Start the store application/);
  for (const entry of ['src/store/main.py', 'java/app/Main.java', 'go/cmd/main.go']) {
    assert.ok(node(entry).roles.includes('entry'), entry);
  }
  assert.equal(edge('js/main.js', 'js/value.js').line, 1);
});

test('Python relative, absolute, and type-only dependencies link to source', () => {
  const main = 'src/store/main.py';
  assert.equal(edge(main, 'src/store/service.py').line, 3);
  assert.equal(edge(main, 'src/store/__init__.py').line, 3);
  assert.equal(edge(main, 'src/store/models.py', 'type').line, 6);
  assert.equal(edge(main, 'src/store/runtime.py').line, 8);
  assert.equal(edge(main, 'external:typing → TYPE_CHECKING').status, 'external');
});

test('Java static imports and same-package types resolve independently of external packages', () => {
  const main = 'java/app/Main.java';
  assert.equal(edge(main, 'java/app/data/Store.java').line, 2);
  assert.equal(edge(main, 'java/app/Item.java').line, 5);
  assert.equal(edge(main, 'external:java.util.*').status, 'external');
});

test('Go follows the module path and narrows aliased package dependencies by symbol', () => {
  const main = 'go/cmd/main.go';
  assert.equal(edge(main, 'go/inventory/open.go').line, 4);
  assert.equal(edge(main, 'go/inventory/close.go'), undefined);
  assert.equal(edge(main, 'external:fmt').status, 'external');
  const goOnly = analyze(new Map([...files].filter(([id]) => id.startsWith('go/'))), { name: 'go-only' });
  assert.equal(goOnly.coverage.dependencies, 1);
  assert.ok(onboarding(goOnly).length > 0);
});
