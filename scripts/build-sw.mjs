import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const dist = 'dist';
async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const paths = await Promise.all(entries.map((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  }));
  return paths.flat();
}

const paths = (await files(dist)).filter((path) => path !== join(dist, 'sw.js')).sort();
const assets = await Promise.all(paths.map(async (path) => ({
  path: path === join(dist, 'index.html') ? './' : relative(dist, path).split(sep).join('/'),
  integrity: `sha256-${createHash('sha256').update(await readFile(path)).digest('base64')}`,
})));
const template = await readFile('scripts/sw-template.js', 'utf8');
const version = createHash('sha256').update(JSON.stringify(assets)).update(template).digest('hex');
await writeFile(join(dist, 'sw.js'), template
  .replace('__PRECACHE_ASSETS__', JSON.stringify(assets))
  .replace('__PRECACHE_VERSION__', version));
