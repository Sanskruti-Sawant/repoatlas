import test from 'node:test';
import assert from 'node:assert/strict';
import { shortestPath } from '../src/routes.mjs';

test('path tracing uses directed, resolved edges and the fewest hops even across cycles', () => {
  const edges = [['a','b'],['b','a'],['b','c'],['c','d'],['a','e'],['e','d']].map(([source,target])=>({source,target,status:'internal'}));
  edges.push({source:'a',target:'d',status:'unresolved'});
  assert.deepEqual(shortestPath(edges,'a','d'),edges.slice(4,6));
  assert.deepEqual(shortestPath(edges,'d','a'),[]);
  assert.deepEqual(shortestPath(edges,'a','a'),[]);
  assert.deepEqual(shortestPath(edges,'a','missing'),[]);
});
