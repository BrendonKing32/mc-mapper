import { strict as assert } from 'node:assert';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '..');
const chrome = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((path) => path && existsSync(path));
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const token = 'a'.repeat(64);

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitFor(fn, description, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await fn()) return; } catch {}
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    child.kill('SIGTERM');
  });
}

class DevTools {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const request = this.pending.get(message.id);
        if (!request) return;
        this.pending.delete(message.id);
        message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result);
      } else {
        for (const listener of this.listeners.get(message.method) ?? []) listener(message.params);
      }
    };
  }
  call(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  async navigate(method, params = {}) {
    let timer;
    const loaded = new Promise((resolve) => {
      this.listeners.set('Page.loadEventFired', [resolve]);
    });
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Navigation timed out')), 20_000);
    });
    try {
      await this.call(method, params);
      await Promise.race([loaded, timeout]);
    } finally {
      clearTimeout(timer);
      this.listeners.delete('Page.loadEventFired');
    }
  }
}

test('real Worker and browser retain offline navigation and never cache sync or OAuth', { timeout: 120_000 }, async () => {
  assert.ok(chrome, 'Install Chrome/Chromium or set CHROME_PATH to run the browser regression.');
  assert.ok(existsSync(join(root, 'dist', 'sw.js')), 'Run npm run build before this test.');
  const temp = await mkdtemp(join(tmpdir(), 'mc-mapper-offline-'));
  const config = join(temp, 'wrangler.json');
  const persist = join(temp, 'd1');
  const profile = join(temp, 'chrome');
  const assets = join(temp, 'assets');
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let worker, browser, client;
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
  try {
    await cp(join(root, 'dist'), assets, { recursive: true });
    await writeFile(config, JSON.stringify({
      name: 'mc-mapper-offline-test', compatibility_date: '2025-01-01',
      main: join(root, 'worker', 'index.ts'),
      assets: { directory: assets, binding: 'ASSETS' },
      d1_databases: [{ binding: 'DB', database_name: 'offline-test', database_id: '00000000-0000-4000-8000-000000000001' }],
      vars: { GITHUB_CLIENT_ID: 'local-test', GITHUB_CLIENT_SECRET: 'local-placeholder' },
    }));
    const execute = (...args) => {
      const result = spawnSync(process.execPath, [wrangler, 'd1', 'execute', 'offline-test', '--local',
        '--config', config, '--persist-to', persist, ...args], { cwd: root, env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr || result.stdout);
    };
    execute('--file', join(root, 'migrations', '0001_sync.sql'));
    const hash = createHash('sha256').update(token).digest('hex');
    execute('--command', `INSERT INTO sessions VALUES ('${hash}', '123', 'browser-test', 4102444800)`);
    worker = spawn(process.execPath, [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port),
      '--config', config, '--persist-to', persist], { cwd: root, env, stdio: 'ignore' });
    await waitFor(async () => (await fetch(origin)).ok, 'local Worker');
    const index = await fetch(`${origin}/index.html`, { redirect: 'manual' });
    assert.equal(index.status, 307);
    assert.equal(index.headers.get('location'), '/');

    browser = spawn(chrome, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
      `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
    let devtoolsPort;
    await waitFor(async () => {
      devtoolsPort = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
      return devtoolsPort > 0;
    }, 'headless browser');
    const devtools = `http://127.0.0.1:${devtoolsPort}`;
    const target = await (await fetch(`${devtools}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    client = new DevTools(ws);
    await client.call('Page.enable');
    await client.call('Runtime.enable');
    await client.call('Network.enable');
    const cookie = await client.call('Network.setCookie', {
      url: origin, name: '__Host-mc_session', value: token, path: '/', secure: true, httpOnly: true,
    });
    assert.equal(cookie.success, true);
    await client.navigate('Page.navigate', { url: origin });
    await waitFor(() => client.evaluate('document.readyState === "complete" && !!document.querySelector("#offlineStatus")'), 'first online visit');
    await client.evaluate('navigator.serviceWorker.ready');
    await client.evaluate(`localStorage.setItem('mc-mapper:seeds:v1', JSON.stringify([{
      id:'offline', name:'Offline seed', seed:'42', edition:'java', version:'26.4', dimension:'overworld',
      notes:'kept locally', visited:[], pins:[], routes:[], tags:[], rating:null, created_at:1
    }]))`);
    await client.navigate('Page.reload');
    await waitFor(() => client.evaluate(`!!navigator.serviceWorker.controller &&
      document.querySelector('#saved')?.textContent.includes('Offline seed') &&
      document.querySelector('#syncStatus')?.textContent.includes('Synced with GitHub as browser-test')`), 'controlled online reload and sync');
    const online = await client.evaluate(`(async () => {
      const response = await fetch('/api/seeds', {headers:{'X-Sync-User':'123'}});
      const auth = await fetch('/auth/github', {redirect:'manual'});
      const cache = await caches.open((await caches.keys()).find(name => name.startsWith('mc-mapper:')));
      const index = await cache.match(location.origin + '/');
      return {document:await response.json(), auth:auth.type, indexRedirected:index?.redirected};
    })()`);
    assert.equal(online.document.seeds[0].name, 'Offline seed');
    assert.equal(online.auth, 'opaqueredirect');
    assert.equal(online.indexRedirected, false);

    const swPath = join(assets, 'sw.js');
    const oldWorker = await readFile(swPath, 'utf8');
    const oldVersion = oldWorker.match(/const cacheName = `\$\{prefix\}([0-9a-f]{64})`;/)?.[1];
    assert.ok(oldVersion, 'Built service worker has a versioned cache.');
    const newVersion = oldVersion === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64);
    await writeFile(swPath, oldWorker.replace(oldVersion, newVersion));
    await waitFor(async () => (await (await fetch(`${origin}/sw.js`, { cache: 'no-store' })).text()).includes(newVersion), 'updated service worker');
    await client.evaluate('(async () => { await (await navigator.serviceWorker.getRegistration()).update(); })()');
    await waitFor(() => client.evaluate('(async () => !!(await navigator.serviceWorker.getRegistration()).waiting)()'), 'waiting offline update');
    const cacheNames = await client.evaluate('caches.keys()');
    assert.ok(cacheNames.some((name) => name.endsWith(oldVersion)));
    assert.ok(cacheNames.some((name) => name.endsWith(newVersion)));
    await client.navigate('Page.navigate', { url: 'about:blank' });
    await delay(500);
    await client.navigate('Page.navigate', { url: origin });
    await waitFor(() => client.evaluate(`(async () => {
      const names = await caches.keys();
      return !!navigator.serviceWorker.controller && names.some(name => name.endsWith('${newVersion}')) &&
        !names.some(name => name.endsWith('${oldVersion}'));
    })()`), 'offline update activation');

    await client.call('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await client.navigate('Page.reload');
    await waitFor(() => client.evaluate(`document.querySelector('#saved')?.textContent.includes('Offline seed')`), 'offline reload and local data');
    const offline = await client.evaluate(`(async () => {
      const wasm = await fetch('/wasm/cubiomes.wasm');
      let apiBlocked = false, authBlocked = false;
      try { await fetch('/api/session'); } catch { apiBlocked = true; }
      try { await fetch('/auth/github', {redirect:'manual'}); } catch { authBlocked = true; }
      document.querySelector('#seed').value = '42';
      document.querySelector('#seedForm').requestSubmit();
      return {controlled:!!navigator.serviceWorker.controller, wasm:wasm.ok, apiBlocked, authBlocked};
    })()`);
    assert.deepEqual(offline, { controlled: true, wasm: true, apiBlocked: true, authBlocked: true });
    await waitFor(() => client.evaluate(`(() => {
      const canvas = document.querySelector('#map'), ctx = canvas?.getContext('2d');
      if (!ctx || !canvas.width || !canvas.height) return false;
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data, colors = new Set();
      for (let i = 0; i < pixels.length; i += 400) {
        if (pixels[i + 3]) colors.add(pixels[i] + ',' + pixels[i + 1] + ',' + pixels[i + 2]);
        if (colors.size > 8) return true;
      }
      return false;
    })()`), 'offline rendered map');
    await client.navigate('Page.navigate', { url: `${origin}/index.html?seed=42` });
    await waitFor(() => client.evaluate(`document.querySelector('#saved')?.textContent.includes('Offline seed')`), 'offline index.html navigation');
  } finally {
    client?.ws.close();
    await stop(browser);
    await stop(worker);
    await rm(temp, { recursive: true, force: true });
  }
});
