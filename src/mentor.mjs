const testPath = /(?:^|\/)(?:__tests__|tests?|specs?)\/|(?:^|[./_-])(?:test|spec)\.[cm]?[jt]sx?$/i;

export function evidence(graph, fn) {
  const incoming = new Map();
  for (const edge of graph.edges) {
    if (edge.kind !== 'call' || edge.status !== 'internal') continue;
    if (!incoming.has(edge.target)) incoming.set(edge.target, []);
    incoming.get(edge.target).push(edge);
  }
  const matches = new Map();
  const seen = new Set([fn.id]);
  const queue = [{ id: fn.id, chain: [] }];
  for (const { id, chain } of queue) {
    for (const call of incoming.get(id) || []) {
      const path = [call, ...chain];
      if (testPath.test(call.sourceFile)) {
        if (!matches.has(call.sourceFile)) matches.set(call.sourceFile, {
          file: call.sourceFile, line: call.line, reason: chain.length ? 'Indirect call' : 'Direct call', path,
        });
      } else if (path.length < 3 && !seen.has(call.source)) {
        seen.add(call.source);
        queue.push({ id: call.source, chain: path });
      }
    }
  }
  for (const edge of graph.edges) {
    if (['import', 'type'].includes(edge.kind) && edge.target === fn.path && testPath.test(edge.source) && !matches.has(edge.source)) {
      matches.set(edge.source, { file: edge.source, line: edge.line, reason: 'File reference', path: [] });
    }
  }
  return { callers: incoming.get(fn.id) || [], tests: [...matches.values()] };
}

export function clarification(intent) {
  if (!/\b(large|small|minimum|maximum|threshold|qualif\w*|eligible|limit|discount|expensive|high|low)\b/i.test(intent)) return '';
  if (!/\d/.test(intent)) return 'What is the threshold, and does the exact threshold qualify?';
  if (!/(?:[<>]=?|\b(?:at least|at most|or more|or less|above|below|over|under|inclusive|exclusive|greater than|less than)\b)/i.test(intent)) return 'Does the exact threshold qualify? State the comparison explicitly.';
  return '';
}

export function draftCases(intent, args, expected) {
  const boundary = intent.replace(/(\d),(?=\d{3}\b)/g, '$1').match(/-?\d+(?:\.\d+)?/g);
  const lower = /at least|or more|>|greater than|above|\bover\b/i.test(intent);
  const upper = /at most|or less|<|less than|below|\bunder\b/i.test(intent);
  if (!args.trim() && !expected.trim() && boundary?.length === 1 && lower !== upper && /\b(?:qualifies|qualify|eligible|return[s]? true)\b/i.test(intent)
      && !/\b(?:no|never|not|false|unless|except)\b/i.test(intent)) {
    const threshold = Number(boundary[0]);
    const inclusive = /at least|at most|or more|or less|[<>]=|inclusive/i.test(intent);
    return [-1, 0, 1].map(offset => ({
      name: ['Below', 'At', 'Above'][offset + 1] + ' ' + threshold,
      inputs: JSON.stringify([threshold + offset]),
      expected: String(offset === 0 ? inclusive : lower === (offset > 0)),
      why: offset ? 'Check the adjacent value on this side of the threshold.' : 'Check whether equality is included.',
      assumption: 'Confirm a single numeric argument, unit steps and a boolean result.',
    }));
  }
  return [{ name: intent.slice(0, 100), inputs: args, expected, why: 'Check the stated change using your example.', assumption: 'Confirm the argument order and JSON return value.' }];
}

export function validateCases(cases) {
  const keys = ['name', 'inputs', 'expected', 'why', 'assumption'];
  if (!Array.isArray(cases) || !cases.length || cases.length > 5) throw Error('Invalid draft size');
  return cases.map(item => {
    if (!keys.every(key => typeof item?.[key] === 'string' && item[key].trim() && item[key].length <= 1200)) throw Error('Invalid case');
    if (!Array.isArray(JSON.parse(item.inputs))) throw Error('Expected an argument list');
    JSON.parse(item.expected);
    return Object.fromEntries(keys.map(key => [key, item[key]]));
  });
}

export function exportTest(fn, intent, cases) {
  const { destination, specifier, framework, binding, format, issue } = fn.plan;
  const reason = issue || (!binding ? 'A direct public export is required. Select a public caller or supply a wrapper.' : '');
  if (reason) return { destination: destination + '.txt', outline: true, text: reason + '\n' + framework + ' outline\n' + intent + '\n' + JSON.stringify(cases, null, 2) };
  const reviewed = validateCases(cases);
  if (reviewed.some(item => JSON.parse(item.inputs).length < fn.plan.required)) {
    throw Error('Include all required function arguments.');
  }
  const quote = JSON.stringify;
  const esm = format === 'ESM';
  const lines = esm
    ? ["import test from 'node:test';", "import assert from 'node:assert/strict';", 'import * as subject from ' + quote(specifier) + ';']
    : ["const test = require('node:test');", "const assert = require('node:assert/strict');", 'const subject = require(' + quote(specifier) + ');'];
  for (const item of reviewed) {
    const target = binding === 'module.exports' ? 'subject' : 'subject[' + quote(binding) + ']';
    lines.push('', 'test(' + quote(item.name) + ', async () => {',
      '  const args = JSON.parse(' + quote(item.inputs) + ');',
      '  assert.deepStrictEqual(await ' + target + '(...args), JSON.parse(' + quote(item.expected) + '));', '});');
  }
  return { destination, outline: false, text: lines.join('\n') + '\n' };
}
