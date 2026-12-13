import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from './index.ts';

let db, env;
const origin = 'https://mapper.example';
const seed = {
  id: 'one', name: 'Home', seed: '42', edition: 'java', version: '1.20',
  dimension: 'overworld', notes: '', visited: [], pins: [], created_at: 1,
};

function request(path, options = {}) {
  return new Request(origin + path, options);
}
function call(path, options = {}) {
  return worker.fetch(request(path, options), env);
}
function cookie(response, name) {
  return response.headers.getSetCookie().find(c => c.startsWith(name + '='))?.split(';')[0];
}
async function createSession(id, login = id) {
  const token = id.padEnd(64, '0');
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const hash = Buffer.from(bytes).toString('hex');
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(hash, id, login, Math.floor(Date.now() / 1000) + 3600);
  return `__Host-mc_session=${token}`;
}
function put(session, revision, seeds, extraHeaders = {}) {
  return call('/api/seeds', {
    method: 'PUT',
    headers: { Origin: origin, Cookie: session, 'X-Sync-User': session.split('=')[1][0], 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify({ revision, seeds }),
  });
}

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_sync.sql', import.meta.url), 'utf8'));
  env = {
    DB: { prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() { return db.prepare(sql).get(...args) ?? null; },
            async run() { return db.prepare(sql).run(...args); },
          };
        },
      };
    } },
    ASSETS: { fetch: async () => new Response('asset') },
    GITHUB_CLIENT_ID: 'client', GITHUB_CLIENT_SECRET: 'secret',
  };
});
afterEach(() => db.close());

describe('sync API', () => {
  it('isolates users, preserves fields, syncs deletions and rejects stale writes', async () => {
    const a = await createSession('a'), b = await createSession('b');
    let response = await call('/api/seeds', { headers: { Cookie: a, 'X-Sync-User': 'a' } });
    assert.deepEqual(await response.json(), { revision: 0, seeds: [] });
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const enriched = { ...seed, future: { anything: true } };
    response = await put(a, 0, [enriched]);
    assert.deepEqual(await response.json(), { revision: 1, seeds: [enriched] });
    response = await put(a, 1, []);
    assert.deepEqual(await response.json(), { revision: 2, seeds: [] });
    response = await put(a, 1, [seed]);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { revision: 2, seeds: [] });
    assert.deepEqual(await (await call('/api/seeds', { headers: { Cookie: b, 'X-Sync-User': 'b' } })).json(), { revision: 0, seeds: [] });
    assert.equal((await put(b, 2, [seed])).status, 409);
    assert.equal((await put(b, 0, [seed])).status, 200);
  });

  it('allows only one simultaneous writer at the same revision', async () => {
    const a = await createSession('a');
    const responses = await Promise.all([put(a, 0, [seed]), put(a, 0, [])]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  });

  it('rejects unauthenticated, malformed, oversized and cross-origin requests', async () => {
    const a = await createSession('a');
    assert.equal((await call('/api/seeds')).status, 401);
    assert.equal((await put(a, 0, [{ ...seed, pins: [null] }])).status, 400);
    assert.equal((await put(a, 0, [seed], { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await put(a, 0, [seed], { 'X-Sync-User': 'b' })).status, 409);
    assert.equal((await call('/api/seeds', { headers: { Cookie: a } })).status, 409);
    assert.equal((await call('/api/seeds', { headers: { Cookie: a, 'X-Sync-User': 'b' } })).status, 409);
    assert.equal((await call('/api/logout', { method: 'POST', headers: { Cookie: a } })).status, 403);
    assert.equal((await put(a, 0, [seed], { 'Content-Length': String(11 * 1024 * 1024) })).status, 413);
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(10 * 1024 * 1024 + 1)); controller.close(); },
    });
    assert.equal((await call('/api/seeds', {
      method: 'PUT', headers: { Origin: origin, Cookie: a, 'X-Sync-User': 'a', 'Content-Type': 'application/json' },
      body: stream, duplex: 'half',
    })).status, 413);
    assert.deepEqual(await (await call('/api/seeds', { headers: { Cookie: a, 'X-Sync-User': 'a' } })).json(), { revision: 0, seeds: [] });
  });

  it('logs out without deleting synced data', async () => {
    const a = await createSession('a');
    await put(a, 0, [seed]);
    const logout = headers => call('/api/logout', { method: 'POST', headers: { Origin: origin, ...headers } });
    assert.equal((await logout({ 'X-Sync-User': 'a' })).status, 401);
    assert.equal((await logout({ Cookie: a })).status, 409);
    assert.equal((await logout({ Cookie: a, 'X-Sync-User': 'b' })).status, 409);
    assert.deepEqual(await (await call('/api/session', { headers: { Cookie: a } })).json(), { user: { id: 'a', login: 'a' } });
    const response = await logout({ Cookie: a, 'X-Sync-User': 'a' });
    assert.equal(response.status, 200);
    assert.match(cookie(response, '__Host-mc_session'), /=$/);
    assert.deepEqual(await (await call('/api/session', { headers: { Cookie: a } })).json(), { user: null });
    const next = await createSession('a');
    assert.deepEqual(await (await call('/api/seeds', { headers: { Cookie: next, 'X-Sync-User': 'a' } })).json(), { revision: 1, seeds: [seed] });
  });
});

describe('GitHub OAuth', () => {
  it('requires configuration and preserves static asset handling', async () => {
    delete env.GITHUB_CLIENT_SECRET;
    assert.equal((await call('/auth/github')).status, 503);
    assert.equal(await (await call('/')).text(), 'asset');
    env.GITHUB_CLIENT_SECRET = 'secret';
    delete env.DB;
    const session = await call('/api/session');
    assert.equal(session.status, 503);
    assert.equal(session.headers.get('Cache-Control'), 'no-store');
    assert.equal((await call('/api/seeds')).status, 503);
    assert.equal((await call('/auth/github')).status, 503);
    assert.equal(await (await call('/')).text(), 'asset');
  });

  it('surfaces a denied authorization and consumes the state', async () => {
    const start = await call('/auth/github');
    const state = new URL(start.headers.get('Location')).searchParams.get('state');
    const stateCookie = cookie(start, '__Host-mc_oauth_state');
    const callback = `/auth/github/callback?error=access_denied&state=${state}`;
    assert.equal((await call(callback, { headers: { Cookie: stateCookie } })).headers.get('Location'), '/?auth_error=github_denied');
    assert.equal((await call(callback, { headers: { Cookie: stateCookie } })).headers.get('Location'), '/?auth_error=invalid_state');
  });

  it('checks one-time state and stores only a hashed session token', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async url => String(url).includes('access_token')
      ? Response.json({ access_token: 'github-secret-token' })
      : Response.json({ id: 123, login: 'example' });
    try {
      const start = await call('/auth/github');
      const state = new URL(start.headers.get('Location')).searchParams.get('state');
      const stateCookie = cookie(start, '__Host-mc_oauth_state');
      assert.match(start.headers.get('Set-Cookie'), /Secure; HttpOnly; SameSite=Lax/);
      assert.equal((await call(`/auth/github/callback?code=ok&state=${state}`)).headers.get('Location'), '/?auth_error=invalid_state');
      const callback = await call(`/auth/github/callback?code=ok&state=${state}`, { headers: { Cookie: stateCookie } });
      assert.equal(callback.headers.get('Location'), '/');
      const sessionCookie = cookie(callback, '__Host-mc_session');
      assert.deepEqual(await (await call('/api/session', { headers: { Cookie: sessionCookie } })).json(), { user: { id: '123', login: 'example' } });
      const stored = JSON.stringify(db.prepare('SELECT * FROM sessions').all());
      assert.ok(!stored.includes(sessionCookie.split('=')[1]));
      assert.ok(!stored.includes('github-secret-token'));
      assert.equal((await call(`/auth/github/callback?code=ok&state=${state}`, { headers: { Cookie: stateCookie } })).headers.get('Location'), '/?auth_error=invalid_state');
    } finally { globalThis.fetch = originalFetch; }
  });
});
