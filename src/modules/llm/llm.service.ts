import {
  BadGatewayException,
  BadRequestException,
  HttpStatus,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  GatewayResponse,
  GenerateOptions,
  LlmGatewayClient,
  LlmGatewayError,
  LlmMessage,
  llmGatewayConfig,
} from './llm-gateway.client';
import type { LlmConnectAttemptDto, LlmModelDto, LlmSettingsDto, LlmStatusDto } from './dto/llm.dto';

/** Values taken from the gateway are cut to this length before they reach a response. */
const FIELD_MAX = 200;

const text = (value: unknown, max = FIELD_MAX): string | null =>
  typeof value === 'string' && value ? value.slice(0, max) : null;

/**
 * The AI account and generations (OpenMsg). Everything goes through the codex-gateway service; with
 * CODEX_GATEWAY_URL or CODEX_GATEWAY_TOKEN blank the AI is off: `status()` says so, the account routes
 * answer 503 `LLM_NOT_CONFIGURED`, and an AI rule sends its fallback text.
 */
@Injectable()
export class LlmService {
  private readonly client: LlmGatewayClient | null;

  constructor() {
    const config = llmGatewayConfig();
    this.client = config ? new LlmGatewayClient(config) : null;
  }

  /** Test seam: a service bound to a given client (or none). */
  static withClient(client: LlmGatewayClient | null): LlmService {
    const service = Object.create(LlmService.prototype) as LlmService;
    (service as unknown as { client: LlmGatewayClient | null }).client = client;
    return service;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  /** One generation. Throws {@link LlmGatewayError} on any failure, including the AI being off. */
  async generate(messages: LlmMessage[], options?: GenerateOptions): Promise<string> {
    if (!this.client) throw new LlmGatewayError(503, 'not_configured', 'The AI gateway is not configured');
    return this.client.generate(messages, options);
  }

  /** Where the AI stands. Never throws: an unreachable gateway is a state the dashboard shows. */
  async status(): Promise<LlmStatusDto> {
    const off: LlmStatusDto = {
      configured: this.client !== null,
      reachable: false,
      connected: false,
      account: null,
      model: null,
      effort: null,
      lastUse: null,
      lastError: null,
      retryAt: null,
    };
    if (!this.client) return off;
    let response: GatewayResponse;
    try {
      response = await this.client.request('GET', '/v1/status');
    } catch {
      return off;
    }
    if (response.status !== 200) return off;
    const body = response.body;
    const account = body.account && typeof body.account === 'object' ? (body.account as Record<string, unknown>) : null;
    return {
      configured: true,
      reachable: true,
      connected: body.connected === true,
      account: account ? { email: text(account.email), plan: text(account.plan, 40) } : null,
      model: text(body.model, 80),
      effort: text(body.effort, 40),
      lastUse: text(body.lastUse, 40),
      lastError: text(body.lastError),
      retryAt: text(body.retryAt, 60),
    };
  }

  /** Start the ChatGPT device login: the link and one-time code the person types at OpenAI. */
  async startConnect(): Promise<LlmConnectAttemptDto> {
    const response = await this.call('POST', '/v1/connect');
    if (response.status !== 200) throw this.gatewayFailure();
    return connectAttempt(response.body);
  }

  async connectStatus(id: string): Promise<LlmConnectAttemptDto> {
    const response = await this.call('GET', `/v1/connect/${encodeURIComponent(id)}`);
    if (response.status === 404) {
      throw new NotFoundException({
        statusCode: HttpStatus.NOT_FOUND,
        error: 'Not Found',
        message: 'No sign-in attempt with this id; start a new one',
        code: 'LLM_CONNECT_NOT_FOUND',
      });
    }
    if (response.status !== 200) throw this.gatewayFailure();
    return connectAttempt(response.body);
  }

  async disconnect(): Promise<void> {
    const response = await this.call('DELETE', '/v1/connect');
    if (response.status !== 200) throw this.gatewayFailure();
  }

  async models(): Promise<LlmModelDto[]> {
    const response = await this.call('GET', '/v1/models');
    if (response.status !== 200) throw this.gatewayFailure();
    const models = Array.isArray(response.body.models) ? (response.body.models as unknown[]) : [];
    return models
      .filter(
        (m): m is Record<string, unknown> =>
          !!m && typeof m === 'object' && typeof (m as { slug?: unknown }).slug === 'string',
      )
      .map(m => ({
        slug: String(m.slug).slice(0, 80),
        name: text(m.name, 80) ?? String(m.slug).slice(0, 80),
        description: text(m.description, 300) ?? '',
        efforts: Array.isArray(m.efforts)
          ? m.efforts.filter((e): e is string => typeof e === 'string').map(e => e.slice(0, 40))
          : [],
        defaultEffort: text(m.defaultEffort, 40),
      }));
  }

  async configure(settings: LlmSettingsDto): Promise<LlmSettingsDto> {
    const response = await this.call('PUT', '/v1/settings', { model: settings.model, effort: settings.effort });
    if (response.status === 422) {
      throw new BadRequestException({
        statusCode: HttpStatus.BAD_REQUEST,
        error: 'Bad Request',
        message: 'The connected account does not offer this model or reasoning effort',
        code: 'LLM_INVALID_SETTINGS',
      });
    }
    if (response.status !== 200) throw this.gatewayFailure();
    return { model: settings.model, effort: settings.effort };
  }

  private async call(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<GatewayResponse> {
    if (!this.client) {
      throw new ServiceUnavailableException({
        statusCode: HttpStatus.SERVICE_UNAVAILABLE,
        error: 'Service Unavailable',
        message: 'The AI gateway is not configured (CODEX_GATEWAY_URL and CODEX_GATEWAY_TOKEN)',
        code: 'LLM_NOT_CONFIGURED',
      });
    }
    try {
      return await this.client.request(method, path, body);
    } catch {
      throw this.gatewayFailure();
    }
  }

  private gatewayFailure(): BadGatewayException {
    return new BadGatewayException({
      statusCode: HttpStatus.BAD_GATEWAY,
      error: 'Bad Gateway',
      message: 'The AI gateway is unreachable or refused the request',
      code: 'LLM_GATEWAY_UNAVAILABLE',
    });
  }
}

function connectAttempt(body: Record<string, unknown>): LlmConnectAttemptDto {
  const status = text(body.status, 20);
  const account = body.account && typeof body.account === 'object' ? (body.account as Record<string, unknown>) : null;
  return {
    id: text(body.id, 80) ?? '',
    status:
      status === 'connected' || status === 'failed' || status === 'expired' || status === 'cancelled'
        ? status
        : 'pending',
    // The dashboard renders this as a link, so only OpenAI's own sign-in page is passed on.
    verificationUrl:
      typeof body.verificationUrl === 'string' && /^https:\/\/auth\.openai\.com\/\S*$/.test(body.verificationUrl)
        ? text(body.verificationUrl, 300)
        : null,
    userCode: text(body.userCode, 20),
    expiresAt: text(body.expiresAt, 40),
    account: account ? { email: text(account.email), plan: text(account.plan, 40) } : null,
  };
}
