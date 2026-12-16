// Breadth-first search keeps the displayed explanation to the fewest resolved hops.
export function shortestPath(edges, start, end) {
  if (!start || !end || start === end) return [];
  const links = new Map();
  for (const edge of edges) {
    if (edge.status !== 'internal') continue;
    if (!links.has(edge.source)) links.set(edge.source, []);
    links.get(edge.source).push(edge);
  }
  const queue = [start];
  const prev = new Map([[start, null]]);
  for (const id of queue) {
    for (const edge of links.get(id) || []) {
      if (prev.has(edge.target)) continue;
      prev.set(edge.target, edge);
      if (edge.target === end) {
        const route = [];
        for (let e = edge; e; e = prev.get(e.source)) route.push(e);
        return route.reverse();
      }
      queue.push(edge.target);
    }
  }
  return [];
}
