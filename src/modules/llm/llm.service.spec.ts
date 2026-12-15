import {
  BadGatewayException,
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GatewayResponse, LlmGatewayClient, LlmGatewayError } from './llm-gateway.client';
import { LlmService } from './llm.service';

/** A client whose request() answers from a map of "METHOD path" to a response or an error. */
function serviceWith(routes: Record<string, GatewayResponse | Error>) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const client = {
    request: (method: string, path: string, body?: unknown): Promise<GatewayResponse> => {
      calls.push({ method, path, body });
      const answer = routes[`${method} ${path}`];
      if (!answer) return Promise.reject(new Error(`unexpected ${method} ${path}`));
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve(answer);
    },
  } as unknown as LlmGatewayClient;
  return { service: LlmService.withClient(client), calls };
}

const codeOf = (error: unknown) => (error as { getResponse: () => { code?: string } }).getResponse().code;

describe('LlmService', () => {
  describe('without CODEX_GATEWAY_URL/TOKEN', () => {
    const service = LlmService.withClient(null);

    it('reports the AI as not configured and never throws on status', async () => {
      expect(service.isConfigured()).toBe(false);
      await expect(service.status()).resolves.toMatchObject({ configured: false, reachable: false, connected: false });
    });

    it('answers the account routes with 503 LLM_NOT_CONFIGURED and refuses a generation', async () => {
      const error = await service.startConnect().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(codeOf(error)).toBe('LLM_NOT_CONFIGURED');
      await expect(service.generate([])).rejects.toBeInstanceOf(LlmGatewayError);
    });
  });

  it('maps the gateway status, keeping only the account e-mail and plan', async () => {
    const { service } = serviceWith({
      'GET /v1/status': {
        status: 200,
        body: {
          connected: true,
          account: { email: 'ia@openmsg.test', plan: 'plus', activeUntil: '2027-01-01' },
          model: 'gpt-5.6-luna',
          effort: 'low',
          lastUse: '2026-12-15T10:00:00.000Z',
          lastError: '',
          running: 1,
        },
      },
    });
    await expect(service.status()).resolves.toEqual({
      configured: true,
      reachable: true,
      connected: true,
      account: { email: 'ia@openmsg.test', plan: 'plus' },
      model: 'gpt-5.6-luna',
      effort: 'low',
      lastUse: '2026-12-15T10:00:00.000Z',
      lastError: null,
      retryAt: null,
    });
  });

  it('an unreachable gateway is a status, not an error', async () => {
    const { service } = serviceWith({ 'GET /v1/status': new LlmGatewayError(502, 'gateway_unreachable', 'x') });
    await expect(service.status()).resolves.toMatchObject({ configured: true, reachable: false, connected: false });
  });

  it('passes on the sign-in link only when it is on auth.openai.com', async () => {
    const good = serviceWith({
      'POST /v1/connect': {
        status: 200,
        body: {
          id: 'login-1',
          status: 'pending',
          verificationUrl: 'https://auth.openai.com/codex/device',
          userCode: '7QVV-A2OUH',
          expiresAt: '2026-12-15T10:15:00.000Z',
        },
      },
    });
    await expect(good.service.startConnect()).resolves.toEqual({
      id: 'login-1',
      status: 'pending',
      verificationUrl: 'https://auth.openai.com/codex/device',
      userCode: '7QVV-A2OUH',
      expiresAt: '2026-12-15T10:15:00.000Z',
      account: null,
    });

    const bad = serviceWith({
      'POST /v1/connect': { status: 200, body: { id: 'l', status: 'pending', verificationUrl: 'https://evil.test/x' } },
    });
    await expect(bad.service.startConnect()).resolves.toMatchObject({ verificationUrl: null });
  });

  it('a replaced sign-in attempt is 404 LLM_CONNECT_NOT_FOUND', async () => {
    const { service } = serviceWith({ 'GET /v1/connect/old': { status: 404, body: {} } });
    const error = await service.connectStatus('old').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect(codeOf(error)).toBe('LLM_CONNECT_NOT_FOUND');
  });

  it('a model the account does not offer is 400 LLM_INVALID_SETTINGS', async () => {
    const { service, calls } = serviceWith({ 'PUT /v1/settings': { status: 422, body: {} } });
    const error = await service.configure({ model: 'gpt-9', effort: 'low' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(codeOf(error)).toBe('LLM_INVALID_SETTINGS');
    expect(calls[0].body).toEqual({ model: 'gpt-9', effort: 'low' });
  });

  it('a gateway that cannot be reached is 502 LLM_GATEWAY_UNAVAILABLE', async () => {
    const { service } = serviceWith({ 'DELETE /v1/connect': new LlmGatewayError(502, 'gateway_unreachable', 'x') });
    const error = await service.disconnect().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadGatewayException);
    expect(codeOf(error)).toBe('LLM_GATEWAY_UNAVAILABLE');
  });

  it('lists the models with their efforts, skipping malformed entries', async () => {
    const { service } = serviceWith({
      'GET /v1/models': {
        status: 200,
        body: {
          models: [
            { slug: 'gpt-5.6-luna', name: 'GPT-5.6-Luna', efforts: ['low', 'medium'], defaultEffort: 'medium' },
            { name: 'no slug' },
          ],
        },
      },
    });
    await expect(service.models()).resolves.toEqual([
      {
        slug: 'gpt-5.6-luna',
        name: 'GPT-5.6-Luna',
        description: '',
        efforts: ['low', 'medium'],
        defaultEffort: 'medium',
      },
    ]);
  });
});
