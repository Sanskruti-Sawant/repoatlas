import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyze, onboarding } from '../src/analyzer.mjs';
import { githubRepository, readFixture } from '../src/repository.mjs';

const example = analyze(await readFixture(new URL('../fixture', import.meta.url).pathname), { demo: true });

test('the example follows imports in the correct direction and reports source lines', () => {
  const route = 'src/routes/orders.ts';
  const service = 'src/services/order-service.ts';
  const alias = example.edges.find(edge => edge.source === route && edge.target === service);
  assert.equal(alias.kind, 'import');
  assert.equal(alias.label, '@core/services/order-service');
  assert.equal(alias.line, 1);
  assert.ok(example.edges.some(edge => edge.source === 'src/index.ts' && edge.target === 'src/domain/order-schema.ts' && edge.kind === 'type'));
  assert.ok(example.edges.some(edge => edge.source === 'src/index.ts' && edge.target === 'src/server.ts' && edge.kind === 'import'));
  assert.deepEqual(example.nodes.find(node => node.id === route).roles, ['logic']);
  assert.ok(example.nodes.find(node => node.id === 'src/utils/logger.ts').highImpact);
});

test('the request body reaches the storage adapter through resolved call and flow edges', () => {
  const route = 'src/routes/orders.ts';
  const service = 'src/services/order-service.ts';
  const store = 'src/integrations/database.ts';
  assert.ok(example.edges.some(edge => edge.kind === 'call' && edge.sourceFile === route && edge.targetFile === service && edge.label === 'submitOrder'));
  assert.ok(example.edges.some(edge => edge.kind === 'call' && edge.sourceFile === service && edge.targetFile === store && edge.label === 'saveOrder'));
  const input = example.flowSteps.find(step => step.path === route && step.label === 'request.body');
  const reachable = new Set([input.id]);
  const queue = [input.id];
  for (let i = 0; i < queue.length; i++) {
    for (const edge of example.edges) {
      if (edge.kind === 'flow' && edge.source === queue[i] && !reachable.has(edge.target)) {
        reachable.add(edge.target);
        queue.push(edge.target);
      }
    }
  }
  assert.ok(example.flowSteps.some(step => step.path === store && step.kind === 'parameter' && step.label === 'order' && reachable.has(step.id)));
});

test('the onboarding path links entry, route, service, domain, storage, and a test', () => {
  const steps = onboarding(example);
  assert.deepEqual(steps.slice(0, 5).map(step => step.id), [
    'src/server.ts', 'src/routes/orders.ts', 'src/services/order-service.ts',
    'src/domain/order-schema.ts', 'src/integrations/database.ts',
  ]);
  assert.equal(steps.at(-1).relation, 'test');
  assert.ok(steps.every(step => step.reason && step.line > 0));
});

test('cycles, type-only impact, workspace packages and computed sites stay distinct', () => {
  const files = new Map([
    ['packages/alpha/package.json', '{"name":"@demo/alpha","exports":"./src/index.ts"}'],
    ['packages/beta/package.json', '{"name":"@demo/beta","exports":{".":"./src/index.ts"}}'],
    ['packages/alpha/src/index.ts', "import { b } from '@demo/beta'; export const a = () => b;"],
    ['packages/beta/src/index.ts', "import { a } from '@demo/alpha'; export const b = () => a;"],
    ['packages/beta/src/types.ts', "import type { a } from '@demo/alpha'; export type Check = typeof a;"],
    ['src/dynamic.ts', "export function invoke(registry: any, key: string) { import(key); return registry[key](); }"],
    ['src/missing.ts', "export { missing } from './unavailable'; export { external } from 'external-library';"],
  ]);
  const graph = analyze(files, { name: 'fixture' });
  const node = graph.nodes.find(node => node.id === 'packages/alpha/src/index.ts');
  assert.deepEqual(node.impact, { files: 1, groups: 1, typeOnly: 1 });
  assert.ok(graph.edges.some(edge => edge.source === node.id && edge.target === 'packages/beta/src/index.ts' && edge.status === 'internal'));
  assert.ok(graph.details['src/dynamic.ts'].gaps.some(gap => gap.kind === 'call' && gap.line === 1));
  assert.equal(graph.coverage.dynamicImports, 1);
  assert.equal(graph.coverage.unresolved, 1);
  assert.equal(graph.coverage.external, 1);
});

test('repository URL input only accepts a public GitHub repository route', () => {
  assert.deepEqual(githubRepository(' https://github.com/lukeed/clsx.git/ '), {
    owner: 'lukeed', name: 'clsx', url: 'https://github.com/lukeed/clsx',
  });
  for (const value of ['https://example.test/a/b', 'https://github.com/a/b/tree/main', 'https://github.com/a/..', 'https://github.com/a/b?token=secret']) {
    assert.throws(() => githubRepository(value));
  }
});
