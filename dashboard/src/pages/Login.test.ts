// Login page under the bare `node --test` runner, on the jsdom harness the other page tests use. The
// form signs in with email and password through POST /auth/login, exchanges the minted key for the
// HttpOnly browser session cookie (POST /auth/session, then GET /auth/session to see the cookie was
// kept) and hands the session's metadata up; bad credentials, a lockout and a gateway that is down each
// read as their own message; and the form's alignment must follow the document direction set on <html>.
import '../test-helpers/register-hooks.ts';
import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';

let sent: { url: string; body: unknown } | null = null;
let exchangedKey: string | null = null;
let exchangedCredentials: RequestCredentials | undefined;
const requests: string[] = [];
let reply: () => Response = okReply;
let sessionReply: () => Response = okSessionReply;
let confirmReply: () => Response = okSessionReply;

const USER = { id: 'u1', email: 'ana@example.com', name: 'Ana', role: 'admin', isActive: true, createdAt: '' };

function okReply(): Response {
  return new Response(
    JSON.stringify({
      apiKey: 'owa_k1_minted',
      expiresAt: '',
      role: 'admin',
      engineType: 'baileys',
      scoped: false,
      user: USER,
    }),
    { headers: { 'Content-Type': 'application/json' } },
  );
}

function okSessionReply(): Response {
  return new Response(
    JSON.stringify({ valid: true, role: 'admin', engineType: 'baileys', scoped: false, apiKeyId: 'key-admin-1' }),
    { headers: { 'Content-Type': 'application/json' } },
  );
}

function installFetchStub(): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    requests.push(`${method} ${url}`);
    if (url.endsWith('/api/auth/session')) {
      if (method === 'GET') return Promise.resolve(confirmReply());
      exchangedKey = new Headers(init?.headers).get('X-API-Key');
      exchangedCredentials = init?.credentials;
      return Promise.resolve(sessionReply());
    }
    sent = { url, body: JSON.parse(String(init?.body ?? 'null')) as unknown };
    return Promise.resolve(reply());
  }) as typeof fetch;
}

let rtl: typeof import('@testing-library/react');
let Login: (typeof import('./Login.tsx'))['Login'];

before(async () => {
  const { installJsdomGlobals } = await import('../test-helpers/jsdom.ts');
  await installJsdomGlobals();
  (globalThis as Record<string, unknown>).__APP_VERSION__ = '0.0.0-test';
  (globalThis as Record<string, unknown>).__BUILD_TIME__ = '2026-01-01T00:00:00.000Z';
  installFetchStub();
  const { i18nReady } = await import('../i18n/index.ts');
  await i18nReady;
  rtl = await import('@testing-library/react');
  ({ Login } = await import('./Login.tsx'));
});

afterEach(() => {
  sent = null;
  exchangedKey = null;
  exchangedCredentials = undefined;
  requests.length = 0;
  reply = okReply;
  sessionReply = okSessionReply;
  confirmReply = okSessionReply;
  sessionStorage.clear();
  localStorage.clear();
  rtl.cleanup();
});

function fill(email: string, password: string): void {
  const { screen, fireEvent } = rtl;
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

test('signs in with the trimmed email, exchanges the minted key for the session cookie and hands up its metadata', async () => {
  const logins: unknown[] = [];
  rtl.render(createElement(Login, { onLogin: ((session: unknown) => logins.push(session)) as never }));

  fill('  ana@example.com ', 'correct horse battery');

  await rtl.waitFor(() => assert.equal(logins.length, 1));
  assert.deepEqual(logins, [
    { role: 'admin', engineType: 'baileys', scoped: false, apiKeyId: 'key-admin-1', deniedPermissions: [] },
  ]);
  assert.ok((sent?.url ?? '').endsWith('/api/auth/login'));
  assert.deepEqual(sent?.body, { email: 'ana@example.com', password: 'correct horse battery' });
  assert.deepEqual(requests, ['POST /api/auth/login', 'POST /api/auth/session', 'GET /api/auth/session']);
  assert.equal(exchangedKey, 'owa_k1_minted');
  assert.equal(exchangedCredentials, 'include');
  // The key lives only in the HttpOnly cookie; the tab keeps the user's name and email, not the key.
  assert.equal(sessionStorage.getItem('openwa_api_key'), null);
  assert.equal(localStorage.getItem('openwa_api_key'), null);
  assert.equal(JSON.parse(sessionStorage.getItem('openmsg_user') ?? '{}').email, 'ana@example.com');
});

test('an empty field never reaches the gateway', () => {
  rtl.render(createElement(Login, { onLogin: () => assert.fail('signed in without credentials') }));
  fill('ana@example.com', '');
  assert.equal(sent, null);
  assert.equal(document.querySelector('.error-message')?.textContent, 'Enter your email and password');
});

async function submitAndReadError(): Promise<string> {
  rtl.render(createElement(Login, { onLogin: () => assert.fail('refused credentials signed in') }));
  fill('ana@example.com', 'wrong password');
  return rtl.waitFor(() => {
    const el = document.querySelector('.error-message');
    assert.ok(el);
    return el.textContent ?? '';
  });
}

test('a 401 reads as invalid credentials', async () => {
  reply = () =>
    new Response(JSON.stringify({ statusCode: 401, message: 'Invalid email or password' }), { status: 401 });
  assert.equal(await submitAndReadError(), 'Invalid email or password');
  assert.deepEqual(requests, ['POST /api/auth/login']);
});

// The only feedback a failed sign-in gives is this message, so it has to reach a screen reader.
test('a refused sign-in is announced', async () => {
  reply = () => new Response(JSON.stringify({ statusCode: 401 }), { status: 401 });
  await submitAndReadError();
  assert.equal(rtl.screen.getByRole('alert').textContent, 'Invalid email or password');
});

test('a 429 reads as too many attempts', async () => {
  reply = () => new Response(JSON.stringify({ statusCode: 429 }), { status: 429 });
  assert.equal(await submitAndReadError(), 'Too many attempts. Wait a few minutes and try again.');
});

test('a proxy error page while the gateway is down is a connection error, not bad credentials', async () => {
  reply = () => new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } });
  assert.equal(await submitAndReadError(), 'Unable to connect to server. Please try again.');
});

test('a network failure is a connection error', async () => {
  reply = () => {
    throw new TypeError('Failed to fetch');
  };
  assert.equal(await submitAndReadError(), 'Unable to connect to server. Please try again.');
});

// A browser that refuses the session cookie (an API on another site, blocked third-party cookies, a Secure cookie on
// a plain-http page) still gets a 200 from the exchange, and every request after it answers 401.
test('an exchange whose session cookie the browser did not keep stays on the form and says why', async () => {
  confirmReply = () =>
    new Response(JSON.stringify({ statusCode: 401, message: 'Session is required' }), { status: 401 });
  assert.equal(
    await submitAndReadError(),
    'The key was accepted, but this browser did not keep the session cookie. The dashboard and the API must be on the same site, or served from the same origin.',
  );
  assert.deepEqual(requests, ['POST /api/auth/login', 'POST /api/auth/session', 'GET /api/auth/session']);
});

// A 200 that is not the gateway's answer (a reverse proxy serving the app's HTML for a misrouted /api) or that does not
// say the session is valid must not sign anyone in.
for (const [label, body] of [
  ['an HTML page', '<!doctype html><title>OpenMsg</title>'],
  ['valid: false', JSON.stringify({ valid: false })],
] as const) {
  test(`a session exchange answering 200 with ${label} is a connection error, not a sign-in`, async () => {
    sessionReply = () => new Response(body, { status: 200 });
    assert.equal(await submitAndReadError(), 'Unable to connect to server. Please try again.');
  });
}

test('a temporary password asks for a password of their own and signs in with it', async () => {
  const bodies: unknown[] = [];
  const logins: unknown[] = [];
  reply = () => {
    bodies.push(sent?.body);
    return bodies.length === 1
      ? new Response(JSON.stringify({ passwordChangeRequired: true }), { status: 200 })
      : okReply();
  };
  rtl.render(createElement(Login, { onLogin: ((session: unknown) => logins.push(session)) as never }));
  fill('ana@example.com', 'temporary pw');

  const { screen, fireEvent } = rtl;
  const next = await screen.findByLabelText('New password');
  assert.ok(screen.getByText('Your password is temporary. Choose your own password to continue.'));

  fireEvent.change(next, { target: { value: 'my own password' } });
  fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'something else' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save password and sign in' }));
  assert.equal(document.querySelector('.error-message')?.textContent, 'The passwords do not match');
  assert.equal(bodies.length, 1);

  fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'my own password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save password and sign in' }));
  await rtl.waitFor(() => assert.equal(logins.length, 1));
  assert.deepEqual(bodies[1], { email: 'ana@example.com', password: 'temporary pw', newPassword: 'my own password' });
});

test('reusing the temporary password reads as its own message', async () => {
  let calls = 0;
  reply = () =>
    ++calls === 1
      ? new Response(JSON.stringify({ passwordChangeRequired: true }), { status: 200 })
      : new Response(JSON.stringify({ statusCode: 400, code: 'SAME_PASSWORD' }), { status: 400 });
  rtl.render(createElement(Login, { onLogin: () => assert.fail('signed in with a reused password') }));
  fill('ana@example.com', 'temporary pw');
  const { screen, fireEvent } = rtl;
  fireEvent.change(await screen.findByLabelText('New password'), { target: { value: 'temporary pw' } });
  fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'temporary pw' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save password and sign in' }));
  const message = await rtl.waitFor(() => {
    const text = document.querySelector('.error-message')?.textContent;
    assert.ok(text);
    return text;
  });
  assert.equal(message, 'The new password must be different from the current one');
});

test('the login form aligns to the document direction, which is set on <html>', () => {
  const css = readFileSync(fileURLToPath(new URL('./Login.css', import.meta.url)), 'utf8');
  // i18n sets `dir` on the document element only, so a `[dir]` compound after another selector part
  // would need a second element carrying `dir` inside the page and never matches.
  assert.deepEqual(css.match(/[^\s,{}][^,{}]*\s\[dir[^\]]*\][^{]*/g) ?? [], []);
  assert.match(css, /\.login-container \.login-form \{\s*text-align: start;\s*\}/);
});

// The language picker shows the language in use; its name says it picks the language and keeps the shown words.
test('the language picker is named for what it sets and for the language it shows', () => {
  rtl.render(createElement(Login, { onLogin: () => undefined }));
  assert.ok(rtl.screen.getByRole('button', { name: 'Language, English' }));
});

test('an explicit sign-out notice renders inside an alert banner on the login screen', () => {
  const notice = 'Sign-out did not reach the gateway. Your browser session cookie may still be active.';
  rtl.render(createElement(Login, { onLogin: () => undefined, notice }));
  const alert = rtl.screen.getByRole('alert');
  assert.equal(alert.textContent, notice);
});
