import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sourceLanguage } from './source-languages.mjs';

export const limits = { files: 1200, fileBytes: 160000, sourceBytes: 12000000, gitBytes: 90000000, seconds: 80 };
const skipped = /(?:^|\/)(?:node_modules|vendor|vendors|dist|build|target|__pycache__|\.venv|coverage|generated|\.git|\.next|\.yarn|fixtures|__snapshots__)(?:\/|$)/i;
const wanted = file => !skipped.test(file) && (sourceLanguage(file) || /(?:^|\/)(?:(?:package|[jt]sconfig)\.json|go\.mod)$/.test(file)) && !/\.(?:min|generated)\.[jt]s$/.test(file);

export function githubRepository(value) {
  if (typeof value !== 'string') throw new Error('Paste a public GitHub repository URL.');
  const match = value.trim().match(/^https:\/\/github\.com\/([\w.-]{1,100})\/([\w.-]{1,100})\/?$/i);
  if (!match) throw new Error('Enter a GitHub repository URL such as https://github.com/owner/repository.');
  const owner = match[1];
  const name = match[2].replace(/\.git$/i, '');
  if (!name || [owner, name].some(part => part === '.' || part === '..' || part.startsWith('-'))) throw new Error('Enter a valid GitHub repository URL.');
  return { owner, name, url: 'https://github.com/' + owner + '/' + name };
}

function git(args, { cwd, timeout = 30000, max = 3000000, input, packRoot } = {}) {
  return new Promise((resolve, reject) => {
    const cmd = spawn('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'protocol.file.allow=never', '-c', 'http.followRedirects=false', ...args], {
      cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const output = [];
    let length = 0;
    let errors = '';
    let issue;
    function stop(message) {
      issue ||= message;
      cmd.kill('SIGKILL');
    }
    const timer = setTimeout(() => stop('The repository fetch exceeded the time limit.'), timeout);
    let monitor;
    if (packRoot) {
      monitor = setInterval(async () => {
        const pack = path.join(packRoot, 'objects', 'pack');
        const names = await readdir(pack).catch(() => []);
        const sizes = await Promise.all(names.map(name => stat(path.join(pack, name)).then(info => info.size).catch(() => 0)));
        if (sizes.reduce((sum, size) => sum + size, 0) > limits.gitBytes) stop('The repository exceeds the Git download size limit.');
      }, 200);
    }
    cmd.stdout.on('data', chunk => {
      length += chunk.length;
      if (length > max) stop('The repository exceeds the analysis size limit.');
      else output.push(chunk);
    });
    cmd.stderr.on('data', chunk => { if (errors.length < 8000) errors += chunk.toString(); });
    cmd.stdin.on('error', () => {});
    cmd.stdin.end(input);
    cmd.on('error', reject);
    cmd.on('close', code => {
      clearTimeout(timer);
      clearInterval(monitor);
      if (code === 0 && !issue) resolve(Buffer.concat(output));
      else reject(new Error(issue || (/not found|could not read Username|authentication/i.test(errors)
        ? 'The repository is unavailable. Check that it exists and is public.'
        : 'GitHub could not be reached or the repository could not be fetched. Try again shortly.')));
    });
  });
}

export async function fetchRepository(repo, progress, cached) {
  const root = await mkdtemp(path.join(tmpdir(), 'architecture-repo-'));
  try {
    progress('fetching', 'Fetching the default branch from GitHub');
    const remote = await git(['ls-remote', '--symref', repo.url + '.git', 'HEAD'], { timeout: 15000 });
    const ref = remote.toString().match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1];
    const sha = remote.toString().match(/^([0-9a-f]{40})\tHEAD$/m)?.[1];
    if (!ref || !sha) throw new Error('The repository has no accessible default branch.');
    const snapshot = { ...repo, ref, sha };
    const reused = cached(snapshot);
    if (reused) return { snapshot, reused };
    await git(['clone', '--bare', '--depth=1', '--single-branch', '--no-tags', '--', repo.url + '.git', root], { timeout: 35000, packRoot: root });
    snapshot.sha = (await git(['rev-parse', 'HEAD'], { cwd: root })).toString().trim();
    snapshot.ref = (await git(['symbolic-ref', '--short', 'HEAD'], { cwd: root })).toString().trim();
    progress('indexing', 'Indexing source files and project configuration');
    const listing = (await git(['ls-tree', '-rlz', 'HEAD'], { cwd: root, max: 14000000 })).toString();
    const paths = [];
    let bytes = 0;
    let excluded = 0;
    for (const record of listing.split('\0')) {
      const recordMatch = record.match(/^(100\d+) blob ([0-9a-f]{40})\s+(\d+)\t([\s\S]+)$/);
      if (!recordMatch) continue;
      const [, , id, length, file] = recordMatch;
      if (!wanted(file)) continue;
      const size = Number(length);
      if (size > limits.fileBytes || paths.length >= limits.files || bytes + size > limits.sourceBytes) {
        excluded++;
        continue;
      }
      bytes += size;
      paths.push({ id, size, file });
    }
    const raw = await git(['cat-file', '--batch'], {
      cwd: root, input: paths.map(item => item.id + '\n').join(''), max: limits.sourceBytes + 200000,
    });
    const files = new Map();
    let offset = 0;
    for (const { id, size, file } of paths) {
      const headerEnd = raw.indexOf(10, offset);
      if (headerEnd < 0 || raw.subarray(offset, headerEnd).toString() !== id + ' blob ' + size) throw new Error('Git returned an incomplete source snapshot.');
      const content = raw.subarray(headerEnd + 1, headerEnd + 1 + size);
      if (!content.includes(0)) files.set(file, content.toString('utf8'));
      offset = headerEnd + size + 2;
    }
    return { snapshot, files, excluded };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function readFixture(root) {
  const files = new Map();
  async function visit(folder, prefix) {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      const file = prefix + item.name;
      const absolute = path.join(folder, item.name);
      if (item.isDirectory()) await visit(absolute, file + '/');
      else if (item.isFile() && wanted(file)) files.set(file, await readFile(absolute, 'utf8'));
    }
  }
  await visit(root, '');
  return files;
}
