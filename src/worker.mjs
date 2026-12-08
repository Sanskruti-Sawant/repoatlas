import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { analyze, VERSION } from './analyzer.mjs';
import { fetchRepository } from './repository.mjs';

process.once('message', async ({ repo, data, id }) => {
  const key = snapshot => createHash('sha256').update([snapshot.url.toLowerCase(), snapshot.sha, VERSION].join('\0')).digest('hex');
  const progress = (status, message) => process.send({ status, message });
  try {
    const result = await fetchRepository(repo, progress, snapshot => {
      const filename = path.join(data, key(snapshot) + '.json');
      return existsSync(filename) ? filename : null;
    });
    if (result.reused) {
      process.send({ status: 'complete', filename: result.reused, cached: true });
    } else {
      progress('analyzing', 'Resolving dependencies, calls, and data flow');
      const graph = analyze(result.files, result.snapshot);
      if (result.excluded) graph.limitations.push(result.excluded + ' eligible files were skipped because of analysis size limits.');
      graph.coverage.excluded = result.excluded;
      mkdirSync(data, { recursive: true });
      const filename = path.join(data, key(result.snapshot) + '.json');
      const temp = filename + '.' + id + '.tmp';
      writeFileSync(temp, JSON.stringify(graph));
      renameSync(temp, filename);
      process.send({ status: 'complete', filename });
    }
  } catch (error) {
    process.send({ status: 'error', message: error.message });
  } finally {
    process.disconnect();
  }
});
