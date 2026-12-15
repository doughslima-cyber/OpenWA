import { LlmGatewayClient, LlmGatewayError, llmGatewayConfig, taskText } from './llm-gateway.client';

type Reply = { status: number; body?: unknown } | Error;

/** A fetch that answers from a queue and records every call. */
function fakeFetch(replies: Reply[]) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = ((url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, init });
    const next = replies.shift();
    if (!next) return Promise.reject(new Error('unexpected call'));
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(
      new Response(next.body === undefined ? '' : JSON.stringify(next.body), { status: next.status }),
    );
  }) as unknown as typeof fetch;
  return { calls, impl };
}

function client(replies: Reply[], start = 0) {
  let clock = start;
  const { calls, impl } = fakeFetch(replies);
  const c = new LlmGatewayClient(
    { baseUrl: 'http://codex-gateway:8080', token: 'tok' },
    {
      fetchImpl: impl,
      now: () => clock,
      sleep: ms => {
        clock += ms;
        return Promise.resolve();
      },
    },
  );
  return { c, calls };
}

const messages = [{ role: 'user' as const, content: 'oi' }];

describe('llmGatewayConfig', () => {
  it('needs both the URL and the token, and drops a trailing slash', () => {
    expect(llmGatewayConfig({ CODEX_GATEWAY_URL: 'http://g:8080/', CODEX_GATEWAY_TOKEN: 't' })).toEqual({
      baseUrl: 'http://g:8080',
      token: 't',
    });
    expect(llmGatewayConfig({ CODEX_GATEWAY_URL: 'http://g:8080', CODEX_GATEWAY_TOKEN: ' ' })).toBeNull();
    expect(llmGatewayConfig({})).toBeNull();
  });
});

describe('LlmGatewayClient.generate', () => {
  it('creates the task with the bearer token, polls it and returns the text', async () => {
    const { c, calls } = client([
      { status: 202, body: { task_id: 'codex-1', status: 'pending' } },
      { status: 200, body: { task_id: 'codex-1', status: 'pending' } },
      { status: 200, body: { task_id: 'codex-1', status: 'completed', result: '  Olá! Como posso ajudar?  ' } },
    ]);
    await expect(c.generate(messages, { pollMs: 1000 })).resolves.toBe('Olá! Como posso ajudar?');
    expect(calls[0].url).toBe('http://codex-gateway:8080/v1/task');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(calls[0].init.body as string)).toEqual(expect.objectContaining({ messages }));
    expect(calls[1].url).toBe('http://codex-gateway:8080/v1/task/codex-1');
  });

  it('a gateway with no connected account is a 503 not_connected', async () => {
    const { c } = client([{ status: 503, body: { error: { type: 'codex_not_connected' } } }]);
    await expect(c.generate(messages)).rejects.toMatchObject({ status: 503, type: 'codex_not_connected' });
  });

  it('a task completed with {"error": ...} is a failure, not an answer', async () => {
    const { c } = client([
      { status: 202, body: { task_id: 't', status: 'pending' } },
      { status: 200, body: { status: 'completed', result: '{"error":"cota da conta esgotada"}' } },
    ]);
    await expect(c.generate(messages, { pollMs: 1 })).rejects.toMatchObject({ type: 'generation_failed' });
  });

  it('gives up at the deadline with task_timeout', async () => {
    const { c } = client([
      { status: 202, body: { task_id: 't', status: 'pending' } },
      { status: 200, body: { status: 'pending' } },
      { status: 200, body: { status: 'pending' } },
    ]);
    await expect(c.generate(messages, { timeoutMs: 2500, pollMs: 1000 })).rejects.toMatchObject({
      status: 504,
      type: 'task_timeout',
    });
  });

  it('a poll that hits a restarting gateway is retried; a 404 means the task is lost', async () => {
    const retried = client([
      { status: 202, body: { task_id: 't', status: 'pending' } },
      new Error('ECONNREFUSED'),
      { status: 502, body: {} },
      { status: 200, body: { status: 'completed', result: 'pronto' } },
    ]);
    await expect(retried.c.generate(messages, { pollMs: 10 })).resolves.toBe('pronto');

    const lost = client([
      { status: 202, body: { task_id: 't', status: 'pending' } },
      { status: 404, body: { error: { type: 'task_not_found' } } },
    ]);
    await expect(lost.c.generate(messages, { pollMs: 10 })).rejects.toMatchObject({ type: 'task_lost' });
  });

  it('an unreachable gateway on creation is gateway_unreachable', async () => {
    const { c } = client([new Error('ECONNREFUSED')]);
    const error = await c.generate(messages).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmGatewayError);
    expect(error).toMatchObject({ status: 502, type: 'gateway_unreachable' });
  });

  it('a refused token is reported as such', async () => {
    const { c } = client([{ status: 401, body: { error: { type: 'unauthorized' } } }]);
    await expect(c.generate(messages)).rejects.toMatchObject({ type: 'gateway_unauthorized' });
  });
});

describe('taskText', () => {
  it('keeps a JSON answer that is not exactly an error object', () => {
    expect(taskText('{"error":"x","other":1}')).toBe('{"error":"x","other":1}');
    expect(() => taskText('   ')).toThrow(LlmGatewayError);
    expect(() => taskText(undefined)).toThrow(LlmGatewayError);
  });
});
