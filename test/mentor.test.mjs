import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { analyze } from '../src/analyzer.mjs';
import { readFixture } from '../src/repository.mjs';
import { evidence, clarification, draftCases, exportTest, validateCases } from '../src/mentor.mjs';

const library = new Map([
  ['package.json', '{"type":"module"}'],
  ['books.js', 'export function available(n) { return n > 1 } export function title() { return "title" }'],
  ['music.js', 'export function available(n) { return n > 0 }'],
  ['catalog.js', "import { available } from './books.js'; export function find(n) { return n ? available(n) : again(n) } function again(n) { return find(n) }"],
  ['test/book.test.js', "import test from 'node:test'; import { available } from '../books.js'; test('stock', () => { available(1); available(2) })"],
  ['test/catalog.test.js', "import { find } from '../catalog.js'; find(2)"],
  ['test/title.test.js', "import { title } from '../books.js'; title()"],
  ['test/music.test.js', "import { available } from '../music.js'; available(3)"],
]);
const graph = analyze(library, { name: 'library' });
const book = graph.functions.find(fn => fn.path === 'books.js' && fn.name === 'available');

test('rank evidence by symbol, bound cycles and separate imports from calls', () => {
  const result = evidence(graph, book);
  assert.deepEqual(result.tests.map(item => [item.reason, item.file]), [
    ['Direct call', 'test/book.test.js'], ['Indirect call', 'test/catalog.test.js'], ['File reference', 'test/title.test.js'],
  ]);
  assert.deepEqual(result.tests[1].path.map(call => call.label), ['find', 'available']);
  assert.ok(result.callers.some(call => call.caller === 'find'));
  assert.deepEqual(evidence(graph, { id: 'absent', path: 'absent.js' }).tests, []);
});

test('ask for missing conditions and derive boundaries from the requirement', () => {
  assert.match(clarification('Large orders qualify'), /threshold/);
  assert.match(clarification('Orders qualify at 1000'), /exact/);
  const cases = draftCases('Orders of ₹1,000 or more qualify', '', '');
  assert.deepEqual(cases.map(item => item.inputs), ['[999]', '[1000]', '[1001]']);
  assert.deepEqual(cases.map(item => item.expected), ['false', 'true', 'true']);
  assert.throws(() => validateCases([{ name: 'bad' }]));
  assert.ok(exportTest({ plan: { ...book.plan, binding: undefined } }, 'change', cases).outline);
  assert.ok(exportTest({ plan: { ...book.plan, issue: 'Requires Vitest' } }, 'change', cases).outline);
});

async function verifyChange(files, fn, intent, cases, replacement) {
  const dir = await mkdtemp(path.join(tmpdir(), 'mentor-check-'));
  try {
    const draft = exportTest(fn, intent, cases);
    assert.equal(draft.outline, false);
    for (const file of ['package.json', fn.path, draft.destination]) {
      await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await writeFile(path.join(dir, file), file === draft.destination ? draft.text : files.get(file));
    }
    // A nested Node test runner skips discovery when it inherits the parent context.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = () => spawnSync(process.execPath, ['--test', '--test-reporter=tap', draft.destination], {
      cwd: dir, encoding: 'utf8', env,
    });
    const old = run();
    assert.equal(old.status, 1, old.stdout + old.stderr);
    assert.match(old.stdout, /ERR_ASSERTION|Expected values/);
    await writeFile(path.join(dir, fn.path), replacement);
    const next = run();
    assert.equal(next.status, 0, next.stdout + next.stderr);
    assert.match(next.stdout, /# pass [1-9]/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('exported Node test fails then passes for library inventory', async () => {
  const intent = 'At least 1 copy should return true';
  await verifyChange(library, book, intent, draftCases(intent, '', ''), 'export function available(n) { return n >= 1 }');
});

test('Northstar manual draft checks the intended currency change without AI', async () => {
  const files = await readFixture(new URL('../fixture', import.meta.url).pathname);
  const demo = analyze(files, { demo: true });
  const fn = demo.functions.find(item => item.name === 'normalizeCurrency');
  assert.equal(evidence(demo, fn).tests[0].reason, 'Direct call');
  const intent = 'Whitespace-only currency codes should return USD';
  const cases = draftCases(intent, '["   "]', '"USD"');
  await verifyChange(files, fn, intent, cases, files.get(fn.path).replace('toUpperCase()', "toUpperCase() || 'USD'"));
});

test('identify CommonJS, non-Node runners and inaccessible declarations from source', () => {
  const source = new Map([
    ['lib.cjs', 'function rate(n) { return n } module.exports = rate;'],
    ['helper.js', 'function privateHelper() { return 0 }'],
    ['web/package.json', '{"devDependencies":{"vitest":"1"}}'],
    ['web/count.mjs', 'export function count() { return 1 }'],
  ]);
  const result = analyze(source, { name: 'formats' });
  const find = name => result.functions.find(fn => fn.name === name);
  const cases = draftCases('Echo the argument', '[2]', '2');
  assert.match(exportTest(find('rate'), 'Echo', cases).text, /require\("\.\/lib.cjs"\)/);
  assert.throws(() => exportTest(find('rate'), 'Echo', draftCases('Echo', '[]', '2')));
  assert.ok(exportTest(find('privateHelper'), 'Echo', cases).outline);
  assert.ok(exportTest(find('count'), 'Echo', cases).outline);
});
