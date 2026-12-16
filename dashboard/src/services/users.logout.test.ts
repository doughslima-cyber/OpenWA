// The OpenMsg sign-out (POST /auth/logout, which deletes a sign-in key and needs the session cookie) runs inside
// upstream's logout, so a sign-in started while it is pending waits for it and for DELETE /auth/session: neither
// request can then revoke the fresh session.
import '../test-helpers/register-hooks.ts';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

let authApi: (typeof import('./api.ts'))['authApi'];
let signOut: (typeof import('./users.ts'))['signOut'];

before(async () => {
  const { installJsdomGlobals } = await import('../test-helpers/jsdom.ts');
  await installJsdomGlobals();
  ({ authApi } = await import('./api.ts'));
  ({ signOut } = await import('./users.ts'));
});

const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
const tick = () => new Promise(resolve => setImmediate(resolve));

test('a sign-in started during a slow /auth/logout waits for it and for DELETE /auth/session', async () => {
  const order: string[] = [];
  let finishLogout!: () => void;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    if (method === 'POST' && url.endsWith('/auth/logout')) {
      order.push('logout:start');
      return new Promise<Response>(resolve => {
        finishLogout = () => {
          order.push('logout:end');
          resolve(new Response('{}', { status: 200 }));
        };
      });
    }
    if (method === 'DELETE' && url.endsWith('/auth/session')) {
      order.push('delete');
      return ok({ ok: true });
    }
    if (method === 'POST' && url.endsWith('/auth/session')) {
      order.push('create');
      return ok({ valid: true, role: 'admin', apiKeyId: 'k-new' });
    }
    return Promise.resolve(new Response('{}', { status: 404 }));
  }) as typeof fetch;

  const logout = authApi.deleteSession({ beforeDelete: () => signOut({ timeoutMs: 1_000 }) });
  const signIn = authApi.createSession('owa_new_key');
  await tick();
  assert.deepEqual(
    order,
    ['logout:start'],
    'neither the DELETE nor the new sign-in may start before /auth/logout ends',
  );

  finishLogout();
  await Promise.all([logout, signIn]);
  assert.deepEqual(order, ['logout:start', 'logout:end', 'delete', 'create']);
});

test('a hung /auth/logout is aborted at its timeout, and the logout still deletes the session', async () => {
  let logoutSignal: AbortSignal | undefined;
  let deleted = false;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const url = String(input);
    if (method === 'POST' && url.endsWith('/auth/logout')) {
      logoutSignal = init?.signal ?? undefined;
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    }
    if (method === 'DELETE' && url.endsWith('/auth/session')) {
      deleted = true;
      return ok({ ok: true });
    }
    return Promise.resolve(new Response('{}', { status: 404 }));
  }) as typeof fetch;

  const result = await authApi.deleteSession({ beforeDelete: () => signOut({ timeoutMs: 50 }), retryDelayMs: 0 });
  assert.equal(logoutSignal?.aborted, true, 'the sign-out request is aborted, not left running');
  assert.equal(deleted, true);
  assert.equal(result.ok, true);
});
