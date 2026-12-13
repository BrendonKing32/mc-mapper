interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}

interface Env {
  DB?: { prepare(query: string): D1Statement };
  ASSETS: { fetch(request: Request): Promise<Response> };
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
}

type User = { id: string; login: string };
type Session = { user_id: string; login: string };
type Document = { revision: number; seeds_json: string };

const SESSION_COOKIE = '__Host-mc_session';
const STATE_COOKIE = '__Host-mc_oauth_state';
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const STATE_SECONDS = 10 * 60;
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const now = () => Math.floor(Date.now() / 1000);
const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: noStore });
}

function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`;
}

function getCookie(request: Request, name: string): string | null {
  const found = (request.headers.get('Cookie') ?? '').split(';')
    .map(part => part.trim()).filter(part => part.startsWith(`${name}=`));
  if (found.length !== 1) return null;
  const value = found[0].slice(name.length + 1);
  return /^[a-f0-9]{64}$/.test(value) ? value : null;
}

function randomToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hash(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function redirect(path: string, cookies: string[] = []): Response {
  const headers = new Headers({ ...noStore, Location: path });
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 303, headers });
}

function configured(env: Env): boolean {
  return !!(env.DB && env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

async function session(request: Request, env: Env): Promise<Session | null> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token || !env.DB) return null;
  return env.DB.prepare('SELECT user_id, login FROM sessions WHERE token_hash = ? AND expires_at > ?')
    .bind(await hash(token), now()).first<Session>();
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isDimension = (value: unknown) => value === 'overworld' || value === 'nether' || value === 'end';

function validPin(value: unknown): boolean {
  return isObject(value) && isString(value.id) && value.id.length > 0 &&
    isString(value.name) && isNumber(value.x) && isNumber(value.z) &&
    isDimension(value.dimension) && isNumber(value.created_at);
}

function validSeed(value: unknown): boolean {
  return isObject(value) && isString(value.id) && value.id.length > 0 &&
    isString(value.name) && isString(value.seed) && value.seed.length > 0 &&
    (value.edition === 'java' || value.edition === 'bedrock') &&
    isString(value.version) && value.version.length > 0 &&
    isDimension(value.dimension) && isString(value.notes) && isNumber(value.created_at) &&
    Array.isArray(value.visited) && value.visited.every(isString) &&
    Array.isArray(value.pins) && value.pins.every(validPin);
}

async function readBody(request: Request): Promise<unknown> {
  const declared = request.headers.get('Content-Length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) throw new Error('size');
  if (!request.body) throw new Error('json');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Error('size');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('json'); }
}

async function githubStart(env: Env): Promise<Response> {
  if (!configured(env)) return json({ error: 'GitHub sign-in is not configured.' }, 503);
  const state = randomToken();
  await env.DB!.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').bind(now()).run();
  await env.DB!.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now()).run();
  await env.DB!.prepare('INSERT INTO oauth_states (state_hash, expires_at) VALUES (?, ?)')
    .bind(await hash(state), now() + STATE_SECONDS).run();
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', env.GITHUB_CLIENT_ID!);
  url.searchParams.set('scope', 'read:user');
  url.searchParams.set('state', state);
  return redirect(url.toString(), [cookie(STATE_COOKIE, state, STATE_SECONDS)]);
}

async function githubCallback(request: Request, env: Env): Promise<Response> {
  const clearState = cookie(STATE_COOKIE, '', 0);
  if (!configured(env)) return json({ error: 'GitHub sign-in is not configured.' }, 503);
  const url = new URL(request.url);
  const state = url.searchParams.get('state');
  const stateCookie = getCookie(request, STATE_COOKIE);
  if (!state || !stateCookie || state !== stateCookie) {
    return redirect('/?auth_error=invalid_state', [clearState]);
  }
  const used = await env.DB!.prepare('DELETE FROM oauth_states WHERE state_hash = ? AND expires_at > ? RETURNING state_hash')
    .bind(await hash(state), now()).first();
  if (!used) return redirect('/?auth_error=invalid_state', [clearState]);
  const code = url.searchParams.get('code');
  if (url.searchParams.has('error') || !code) return redirect('/?auth_error=github_denied', [clearState]);
  try {
    const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      redirect: 'manual',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code }),
    });
    const tokenData: unknown = await tokenResponse.json();
    if (!tokenResponse.ok || !isObject(tokenData) || !isString(tokenData.access_token) || !tokenData.access_token) {
      return redirect('/?auth_error=github_token', [clearState]);
    }
    const userResponse = await fetch('https://api.github.com/user', {
      redirect: 'manual',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${tokenData.access_token}`, 'User-Agent': 'mc-mapper' },
    });
    const profile: unknown = await userResponse.json();
    if (!userResponse.ok || !isObject(profile) || !Number.isSafeInteger(profile.id) ||
      (profile.id as number) <= 0 || !isString(profile.login) || !profile.login) {
      return redirect('/?auth_error=github_user', [clearState]);
    }
    const token = randomToken();
    await env.DB!.prepare('INSERT INTO sessions (token_hash, user_id, login, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await hash(token), String(profile.id), profile.login, now() + SESSION_SECONDS).run();
    const previous = getCookie(request, SESSION_COOKIE);
    if (previous) await env.DB!.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await hash(previous)).run();
    return redirect('/', [clearState, cookie(SESSION_COOKIE, token, SESSION_SECONDS)]);
  } catch {
    return redirect('/?auth_error=github_unavailable', [clearState]);
  }
}

async function readDocument(env: Env, userId: string): Promise<{ revision: number; seeds: unknown[] }> {
  const row = await env.DB!.prepare('SELECT revision, seeds_json FROM seed_documents WHERE user_id = ?')
    .bind(userId).first<Document>();
  if (!row) return { revision: 0, seeds: [] };
  const seeds: unknown = JSON.parse(row.seeds_json);
  if (!Array.isArray(seeds) || !seeds.every(validSeed)) throw new Error('Invalid stored data');
  return { revision: row.revision, seeds };
}

async function api(request: Request, env: Env, path: string): Promise<Response> {
  if (!env.DB) return json({ error: 'Database is not configured.' }, 503);
  const method = request.method;
  if (method !== 'GET' && request.headers.get('Origin') !== new URL(request.url).origin) {
    return json({ error: 'Invalid origin.' }, 403);
  }
  if (path === '/api/session' && method === 'GET') {
    const s = await session(request, env);
    const user: User | null = s ? { id: s.user_id, login: s.login } : null;
    return json({ user });
  }
  if (path === '/api/logout' && method === 'POST') {
    const s = await session(request, env);
    if (!s) return json({ error: 'Sign in required.' }, 401);
    if (request.headers.get('X-Sync-User') !== s.user_id) {
      return json({ error: 'Signed-in user changed.' }, 409);
    }
    const token = getCookie(request, SESSION_COOKIE);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await hash(token)).run();
    const response = json({ ok: true });
    response.headers.append('Set-Cookie', cookie(SESSION_COOKIE, '', 0));
    return response;
  }
  if (path !== '/api/seeds' || (method !== 'GET' && method !== 'PUT')) return json({ error: 'Not found.' }, 404);
  const s = await session(request, env);
  if (!s) return json({ error: 'Sign in required.' }, 401);
  if (request.headers.get('X-Sync-User') !== s.user_id) {
    return json({ error: 'Signed-in user changed.' }, 409);
  }
  if (method === 'GET') return json(await readDocument(env, s.user_id));
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') ?? '')) {
    return json({ error: 'Expected application/json.' }, 415);
  }
  let body: unknown;
  try { body = await readBody(request); }
  catch (error) { return json({ error: error instanceof Error && error.message === 'size' ? 'Request too large.' : 'Invalid JSON.' }, error instanceof Error && error.message === 'size' ? 413 : 400); }
  if (!isObject(body) || !Number.isSafeInteger(body.revision) || (body.revision as number) < 0 ||
    (body.revision as number) >= Number.MAX_SAFE_INTEGER || !Array.isArray(body.seeds) || !body.seeds.every(validSeed)) {
    return json({ error: 'Invalid seed document.' }, 400);
  }
  const serialized = JSON.stringify(body.seeds);
  const row = await env.DB.prepare(`INSERT INTO seed_documents (user_id, revision, seeds_json)
    SELECT ?, 1, ? WHERE ? = 0 OR EXISTS (SELECT 1 FROM seed_documents WHERE user_id = ?)
    ON CONFLICT(user_id) DO UPDATE SET revision = seed_documents.revision + 1, seeds_json = excluded.seeds_json
    WHERE seed_documents.revision = ? RETURNING revision, seeds_json`)
    .bind(s.user_id, serialized, body.revision, s.user_id, body.revision).first<Document>();
  if (!row) return json(await readDocument(env, s.user_id), 409);
  return json({ revision: row.revision, seeds: JSON.parse(row.seeds_json) });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    try {
      if (path === '/auth/github' && request.method === 'GET') return await githubStart(env);
      if (path === '/auth/github/callback' && request.method === 'GET') return await githubCallback(request, env);
      if (path.startsWith('/api/') || path.startsWith('/auth/')) return await api(request, env, path);
      return await env.ASSETS.fetch(request);
    } catch {
      return json({ error: 'Service unavailable.' }, 503);
    }
  },
};
