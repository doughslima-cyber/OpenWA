// Render tests for the AI account card of the Infrastructure page (OpenMsg), on the Automations.test.ts
// harness: an admin connects the ChatGPT account with the device code, a connected account shows its
// email, plan and model controls, and without a gateway there is nothing to connect.
import '../test-helpers/register-hooks.ts';
import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import type { QueryClient } from '@tanstack/react-query';

const writes: Array<{ method: string; path: string; body: Record<string, unknown> | null }> = [];
let attemptStatus = 'pending';

const baseStatus = {
  configured: true,
  reachable: true,
  connected: false,
  account: null,
  model: null,
  effort: null,
  lastUse: null,
  lastError: null,
  retryAt: null,
};
const connectedStatus = {
  ...baseStatus,
  connected: true,
  account: { email: 'ia@padaria.test', plan: 'plus' },
  model: 'gpt-a',
  effort: 'low',
};
let llmStatus: Record<string, unknown> = { ...baseStatus };

const MODELS = [
  { slug: 'gpt-a', name: 'GPT A', efforts: ['low', 'medium'], defaultEffort: 'low' },
  { slug: 'gpt-b', name: 'GPT B', efforts: ['medium', 'high'], defaultEffort: 'high' },
];

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(data === undefined ? null : JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const attempt = () => ({
  id: 'att-1',
  status: attemptStatus,
  verificationUrl: 'https://auth.openai.com/codex/device',
  userCode: 'ABCD-1234',
  expiresAt: '2026-01-01T00:15:00.000Z',
  account: null,
});

function installFetchStub(): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    if (path === '/api/llm/status') return Promise.resolve(jsonResponse(llmStatus));
    if (path === '/api/llm/models') return Promise.resolve(jsonResponse(MODELS));
    if (path === '/api/llm/settings' && method === 'PUT') {
      writes.push({ method, path, body });
      llmStatus = { ...llmStatus, ...body };
      return Promise.resolve(jsonResponse(llmStatus));
    }
    if (path === '/api/llm/connect' && method === 'POST') {
      writes.push({ method, path, body });
      return Promise.resolve(jsonResponse(attempt()));
    }
    if (path === '/api/llm/connect/att-1') {
      if (attemptStatus === 'connected') llmStatus = { ...connectedStatus };
      return Promise.resolve(jsonResponse(attempt()));
    }
    return Promise.resolve(jsonResponse({ message: `unstubbed ${method} ${path}` }, 404));
  }) as typeof fetch;
}

let rtl: typeof import('@testing-library/react');
let AiAccountCard: (typeof import('./AiAccountCard.tsx'))['AiAccountCard'];
let ToastProvider: (typeof import('./Toast.tsx'))['ToastProvider'];
let reactQuery: typeof import('@tanstack/react-query');
let queryClient: QueryClient | undefined;

before(async () => {
  const { installJsdomGlobals } = await import('../test-helpers/jsdom.ts');
  await installJsdomGlobals();
  installFetchStub();
  // Loaded only once window exists: query-core decides at import whether it runs on a server, and on a
  // server it never schedules refetchInterval, so the sign-in poll would never fire.
  reactQuery = await import('@tanstack/react-query');
  const { i18nReady } = await import('../i18n/index.ts');
  await i18nReady;
  rtl = await import('@testing-library/react');
  ({ ToastProvider } = await import('./Toast.tsx'));
  ({ AiAccountCard } = await import('./AiAccountCard.tsx'));
});

afterEach(() => {
  rtl.cleanup();
  queryClient?.clear();
  queryClient = undefined;
  writes.length = 0;
  llmStatus = { ...baseStatus };
  attemptStatus = 'pending';
});

function renderCard(): void {
  queryClient = new reactQuery.QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 1_000 }, mutations: { gcTime: 1_000 } },
  });
  rtl.render(
    createElement(
      reactQuery.QueryClientProvider,
      { client: queryClient },
      createElement(
        ToastProvider,
        null,
        createElement('div', { className: 'infrastructure-page' }, createElement(AiAccountCard)),
      ),
    ),
  );
}

test('an admin connects the ChatGPT account with the device code', async () => {
  const { screen, fireEvent, waitFor } = rtl;
  renderCard();

  await screen.findByText('Not connected', { exact: false });
  fireEvent.click(await screen.findByRole('button', { name: 'Connect ChatGPT account' }));
  await screen.findByText('ABCD-1234');
  const link = screen.getByRole('link', { name: /auth\.openai\.com/ });
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(link.getAttribute('target'), '_blank');

  attemptStatus = 'connected';
  await waitFor(() => screen.getByText('ia@padaria.test'), { timeout: 10_000 });
  assert.equal(screen.queryByText('ABCD-1234'), null);
  screen.getByText('plus');
  assert.equal(screen.queryByRole('button', { name: 'Connect ChatGPT account' }), null);
});

test('a connected account changes model and effort together', async () => {
  llmStatus = { ...connectedStatus };
  const { screen, fireEvent, waitFor } = rtl;
  renderCard();

  const modelSelect = (await screen.findByLabelText('Model')) as HTMLSelectElement;
  await waitFor(() => assert.equal(modelSelect.value, 'gpt-a'));
  const save = screen.getByRole('button', { name: 'Save model' }) as HTMLButtonElement;
  assert.equal(save.disabled, true, 'nothing changed yet');

  // Moving to a model without the current effort picks that model's default effort.
  fireEvent.change(modelSelect, { target: { value: 'gpt-b' } });
  assert.equal((screen.getByLabelText('Reasoning effort') as HTMLSelectElement).value, 'high');
  fireEvent.click(save);

  await waitFor(() => assert.equal(writes.length, 1));
  assert.deepEqual(writes[0], { method: 'PUT', path: '/api/llm/settings', body: { model: 'gpt-b', effort: 'high' } });
});

test('without a gateway the card says AI replies are off and offers no connect', async () => {
  llmStatus = { ...baseStatus, configured: false, reachable: false };
  renderCard();
  await rtl.screen.findByText('AI replies are off');
  assert.equal(rtl.screen.queryByRole('button', { name: 'Connect ChatGPT account' }), null);
});
