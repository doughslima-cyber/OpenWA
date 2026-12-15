// Render tests for the Autoreplies page (OpenMsg), on the Templates.test.ts harness: an AI rule is
// saved with its instructions, fallback and "not in groups" condition; conditions the form does not
// model survive a save; and the page warns while AI rules cannot answer. The ChatGPT sign-in itself is
// tested in components/AiAccountCard.test.ts.
import '../test-helpers/register-hooks.ts';
import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type { QueryClient } from '@tanstack/react-query';
import { buildConditions, readConditions } from '../utils/automationConditions.ts';

type Rule = Record<string, unknown> & { id: string };

let rules: Rule[] = [];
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
let llmStatus: Record<string, unknown> = { ...baseStatus };

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(data === undefined ? null : JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function installFetchStub(): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    if (path === '/api/sessions') {
      return Promise.resolve(
        jsonResponse([
          {
            id: 'sess-1',
            name: 'padaria',
            status: 'ready',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ]),
      );
    }
    if (path === '/api/sessions/sess-1/automation-rules') {
      if (method === 'GET') return Promise.resolve(jsonResponse(rules));
      writes.push({ method, path, body });
      const created = { id: `rule-${rules.length + 1}`, sessionId: 'sess-1', ...body } as Rule;
      rules = [...rules, created];
      return Promise.resolve(jsonResponse(created, 201));
    }
    const ruleMatch = /^\/api\/sessions\/sess-1\/automation-rules\/(.+)$/.exec(path);
    if (ruleMatch) {
      writes.push({ method, path, body });
      const current = rules.find(rule => rule.id === ruleMatch[1])!;
      const updated = { ...current, ...body };
      rules = rules.map(rule => (rule.id === current.id ? updated : rule));
      return Promise.resolve(jsonResponse(updated));
    }
    if (path === '/api/llm/status') return Promise.resolve(jsonResponse(llmStatus));
    if (path === '/api/llm/models') return Promise.resolve(jsonResponse([]));
    if (path === '/api/llm/connect' && method === 'POST') {
      writes.push({ method, path, body });
      return Promise.resolve(
        jsonResponse({
          id: 'att-1',
          status: 'pending',
          verificationUrl: 'https://auth.openai.com/codex/device',
          userCode: 'ABCD-1234',
          expiresAt: '2026-01-01T00:15:00.000Z',
          account: null,
        }),
      );
    }
    if (path === '/api/llm/connect/att-1') {
      if (attemptStatus === 'connected')
        llmStatus = { ...baseStatus, connected: true, account: { email: 'ia@padaria.test', plan: 'plus' } };
      return Promise.resolve(
        jsonResponse({
          id: 'att-1',
          status: attemptStatus,
          verificationUrl: 'https://auth.openai.com/codex/device',
          userCode: 'ABCD-1234',
          expiresAt: '2026-01-01T00:15:00.000Z',
          account: null,
        }),
      );
    }
    return Promise.resolve(jsonResponse({ message: `unstubbed ${method} ${path}` }, 404));
  }) as typeof fetch;
}

let rtl: typeof import('@testing-library/react');
let Automations: (typeof import('./Automations.tsx'))['Automations'];
let RoleProvider: (typeof import('../components/RoleProvider.tsx'))['RoleProvider'];
let ToastProvider: (typeof import('../components/Toast.tsx'))['ToastProvider'];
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
  ({ RoleProvider } = await import('../components/RoleProvider.tsx'));
  ({ ToastProvider } = await import('../components/Toast.tsx'));
  ({ Automations } = await import('./Automations.tsx'));
});

afterEach(() => {
  rtl.cleanup();
  queryClient?.clear();
  queryClient = undefined;
  rules = [];
  writes.length = 0;
  llmStatus = { ...baseStatus };
  attemptStatus = 'pending';
});

function renderPage(role: 'admin' | 'operator' | 'viewer'): void {
  window.sessionStorage.setItem('openwa_user_role', role);
  queryClient = new reactQuery.QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 1_000 }, mutations: { gcTime: 1_000 } },
  });
  rtl.render(
    createElement(
      reactQuery.QueryClientProvider,
      { client: queryClient },
      createElement(
        MemoryRouter,
        null,
        createElement(RoleProvider, null, createElement(ToastProvider, null, createElement(Automations))),
      ),
    ),
  );
}

test('the form models "not in groups" and one keyword, and flags anything else as advanced', () => {
  assert.deepEqual(buildConditions(false, ''), { conditions: [{ field: 'isGroup', operator: 'is', value: false }] });
  assert.equal(buildConditions(true, '  '), null);
  assert.deepEqual(readConditions(buildConditions(false, 'pedido')), {
    groups: false,
    keyword: 'pedido',
    advanced: false,
  });
  assert.deepEqual(readConditions(null), { groups: true, keyword: '', advanced: false });
  assert.equal(
    readConditions({ conditions: [{ field: 'sender', operator: 'is', value: '5511999999999' }] }).advanced,
    true,
  );
});

test('an operator creates an AI rule with instructions, fallback, no groups and no quiet period', async () => {
  llmStatus = { ...baseStatus, connected: true, account: { email: 'ia@padaria.test', plan: 'plus' } };
  const { screen, fireEvent, waitFor } = rtl;
  renderPage('operator');

  await screen.findByText('No rules yet');
  // A connected account needs no warning, and the account controls live on the Infrastructure page.
  await waitFor(() => assert.equal(queryClient!.getQueryState(['llm', 'status'])?.status, 'success'));
  assert.equal(screen.queryByRole('status'), null);
  assert.equal(screen.queryByRole('button', { name: 'Disconnect' }), null);

  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Atendimento' } });
  fireEvent.change(screen.getByLabelText('Instructions for the AI'), {
    target: { value: 'Você é o assistente da padaria.' },
  });
  fireEvent.change(screen.getByLabelText('Fallback text'), { target: { value: 'Já respondemos!' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create rule' }));

  await waitFor(() => assert.equal(writes.length, 1, 'the rule never reached the API'));
  assert.deepEqual(writes[0].body, {
    name: 'Atendimento',
    replyText: 'Já respondemos!',
    aiPrompt: 'Você é o assistente da padaria.',
    conditions: { conditions: [{ field: 'isGroup', operator: 'is', value: false }] },
    cooldownSeconds: 0,
    enabled: true,
  });
});

test('a fixed-text rule needs no instructions and sends aiPrompt null', async () => {
  const { screen, fireEvent, waitFor } = rtl;
  renderPage('operator');
  await screen.findByText('No rules yet');

  fireEvent.click(screen.getByLabelText('Fixed text'));
  assert.equal(screen.queryByLabelText('Instructions for the AI'), null);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Fora do horário' } });
  fireEvent.change(screen.getByLabelText('Reply text'), { target: { value: 'Abrimos às 7h.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create rule' }));

  await waitFor(() => assert.equal(writes.length, 1));
  assert.equal(writes[0].body?.aiPrompt, null);
  assert.equal(writes[0].body?.cooldownSeconds, 60);
});

test('saving a rule keeps the conditions the form does not model', async () => {
  const advanced = { conditions: [{ field: 'sender', operator: 'is', value: '5511999999999' }] };
  rules = [
    {
      id: 'rule-1',
      sessionId: 'sess-1',
      name: 'VIP',
      enabled: true,
      conditions: advanced,
      replyText: 'Olá!',
      aiPrompt: null,
      cooldownSeconds: 60,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ];
  const { screen, fireEvent, waitFor } = rtl;
  renderPage('operator');

  fireEvent.click(await screen.findByText('VIP'));
  await screen.findByText(/conditions created through the API/);
  fireEvent.change(screen.getByLabelText('Reply text'), { target: { value: 'Olá, VIP!' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

  await waitFor(() => assert.equal(writes.length, 1));
  assert.equal(writes[0].method, 'PUT');
  assert.deepEqual(writes[0].body?.conditions, advanced);
  assert.equal(writes[0].body?.replyText, 'Olá, VIP!');
});

test('an admin is told to connect the account and gets a link to Infrastructure', async () => {
  renderPage('admin');
  await rtl.screen.findByText(/until you connect one/);
  const link = rtl.screen.getByRole('link', { name: /Connect in Infrastructure/ });
  assert.equal(link.getAttribute('href'), '/infrastructure');
  // The sign-in itself is no longer on this page.
  assert.equal(rtl.screen.queryByRole('button', { name: 'Connect ChatGPT account' }), null);
});

test('an operator is told an admin connects the account, with no link to a page it cannot open', async () => {
  renderPage('operator');
  await rtl.screen.findByText(/until an admin connects one in Infrastructure/);
  assert.equal(rtl.screen.queryByRole('link', { name: /Infrastructure/ }), null);
});

test('without a gateway the page says AI replies are off and links nowhere', async () => {
  llmStatus = { ...baseStatus, configured: false, reachable: false };
  renderPage('admin');
  await rtl.screen.findByText(/AI replies are off on this server/);
  assert.equal(rtl.screen.queryByRole('link', { name: /Infrastructure/ }), null);
});

test('a viewer sees the rules read-only and no AI account card', async () => {
  renderPage('viewer');
  await rtl.screen.findByText('No rules yet');
  assert.equal(rtl.screen.queryByRole('status'), null);
  assert.equal(rtl.screen.queryByRole('button', { name: 'Create rule' }), null);
  rtl.screen.getByRole('button', { name: 'View only' });
});
