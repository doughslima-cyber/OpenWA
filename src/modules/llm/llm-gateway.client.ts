/**
 * Client for the AI gateway (OpenMsg, `codex-gateway/`): the Codex CLI signed in to a ChatGPT account,
 * spoken to over the Hermes task contract. A generation is `POST /v1/task`, then `GET /v1/task/<id>`
 * until the task completes; the account routes (`/v1/status`, `/v1/connect`, `/v1/models`,
 * `/v1/settings`) are plain request/response.
 *
 * The gateway is reached on the internal Compose network with a bearer token; nothing here follows a
 * URL taken from a request, so the webhook SSRF guard does not apply.
 */

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmGatewayConfig {
  baseUrl: string;
  token: string;
}

/**
 * A gateway call that did not produce what was asked. `type` is a fixed machine word (never text
 * from the model or the conversation), so it is safe to log.
 */
export class LlmGatewayError extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    message: string,
  ) {
    super(message);
    this.name = 'LlmGatewayError';
  }
}

export interface GatewayResponse {
  status: number;
  body: Record<string, unknown>;
}

/** The gateway as configured by CODEX_GATEWAY_URL and CODEX_GATEWAY_TOKEN, or null while either is blank. */
export function llmGatewayConfig(env: NodeJS.ProcessEnv = process.env): LlmGatewayConfig | null {
  const baseUrl = (env.CODEX_GATEWAY_URL ?? '').trim().replace(/\/+$/, '');
  const token = (env.CODEX_GATEWAY_TOKEN ?? '').trim();
  return baseUrl && token ? { baseUrl, token } : null;
}

const TASK_DONE = new Set(['completed', 'succeeded', 'done']);
const TASK_WAITING = new Set(['pending', 'queued', 'running', 'processing', 'in_progress']);
const TASK_FAILED = new Set(['failed', 'error', 'cancelled']);

export interface GenerateOptions {
  /** Whole generation, creation and polling included. */
  timeoutMs?: number;
  pollMs?: number;
}

export interface LlmGatewayClientDeps {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Bound on each single HTTP request to the gateway. */
  requestTimeoutMs?: number;
}

export class LlmGatewayClient {
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly requestTimeoutMs: number;

  constructor(
    private readonly config: LlmGatewayConfig,
    deps: LlmGatewayClientDeps = {},
  ) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.now = deps.now ?? Date.now;
    this.requestTimeoutMs = deps.requestTimeoutMs ?? 20_000;
  }

  /**
   * One request. Resolves with any HTTP status (the caller decides what a 404 or 422 means) and
   * rejects only when the gateway could not be reached or did not answer in time.
   */
  async request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<GatewayResponse> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch {
      throw new LlmGatewayError(502, 'gateway_unreachable', 'The AI gateway could not be reached');
    }
    const raw = await response.text().catch(() => '');
    let parsed: unknown;
    try {
      parsed = raw ? JSON.parse(raw) : {};
    } catch {
      parsed = {};
    }
    const record =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    return { status: response.status, body: record };
  }

  /** Generate one text answer for the conversation in `messages`. */
  async generate(messages: LlmMessage[], options: GenerateOptions = {}): Promise<string> {
    const timeoutMs = options.timeoutMs ?? 90_000;
    const pollMs = options.pollMs ?? 2_000;
    const deadline = this.now() + timeoutMs;

    const created = await this.request('POST', '/v1/task', { model: 'codex', messages, stream: false });
    if (created.status === 503) {
      throw new LlmGatewayError(
        503,
        errorType(created.body) || 'not_connected',
        'The ChatGPT account is not connected',
      );
    }
    if (created.status === 401) {
      throw new LlmGatewayError(502, 'gateway_unauthorized', 'The AI gateway refused CODEX_GATEWAY_TOKEN');
    }
    if (created.status < 200 || created.status >= 300) {
      throw new LlmGatewayError(502, errorType(created.body) || 'task_refused', 'The AI gateway refused the task');
    }
    const id = stringField(created.body, 'task_id') || stringField(created.body, 'id');
    if (!id) throw new LlmGatewayError(502, 'invalid_task', 'The AI gateway did not return a task');

    let task = created.body;
    for (;;) {
      const status = stringField(task, 'status').toLowerCase();
      if (TASK_DONE.has(status)) return taskText(task.result);
      if (TASK_FAILED.has(status)) throw new LlmGatewayError(502, 'task_failed', 'The AI gateway task failed');
      if (status && !TASK_WAITING.has(status)) {
        throw new LlmGatewayError(502, 'invalid_task', 'The AI gateway returned an unknown task state');
      }
      if (this.now() + pollMs > deadline) {
        throw new LlmGatewayError(504, 'task_timeout', 'The AI answer did not arrive in time');
      }
      await this.sleep(pollMs);
      task = await this.poll(id, deadline, pollMs);
    }
  }

  /**
   * One poll. A network error or a 5xx (the gateway restarting) is retried until the deadline; a 404
   * means the task is gone (a restart dropped the in-memory task list).
   */
  private async poll(id: string, deadline: number, pollMs: number): Promise<Record<string, unknown>> {
    for (;;) {
      try {
        const found = await this.request('GET', `/v1/task/${encodeURIComponent(id)}`);
        if (found.status === 404) throw new LlmGatewayError(502, 'task_lost', 'The AI gateway lost the task');
        if (found.status >= 200 && found.status < 300) return found.body;
        if (found.status < 500 && found.status !== 429) {
          throw new LlmGatewayError(502, 'task_refused', 'The AI gateway refused the task lookup');
        }
      } catch (error) {
        if (!(error instanceof LlmGatewayError) || error.type !== 'gateway_unreachable') throw error;
      }
      if (this.now() + pollMs > deadline) {
        throw new LlmGatewayError(504, 'task_timeout', 'The AI answer did not arrive in time');
      }
      await this.sleep(pollMs);
    }
  }
}

function stringField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === 'string' ? value : '';
}

function errorType(body: Record<string, unknown>): string {
  const error = body.error;
  if (error && typeof error === 'object' && typeof (error as Record<string, unknown>).type === 'string') {
    return ((error as Record<string, unknown>).type as string).slice(0, 80);
  }
  return '';
}

/**
 * The finished task's text. The gateway completes a failed generation as `completed` with
 * `{"error": "..."}` as the result, so a result that is exactly that object is a failure, not an answer.
 */
export function taskText(result: unknown): string {
  if (typeof result !== 'string') throw new LlmGatewayError(502, 'invalid_response', 'The AI gateway returned no text');
  let parsed: unknown;
  try {
    parsed = JSON.parse(result);
  } catch {
    parsed = undefined;
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const keys = Object.keys(parsed);
    if (keys.length === 1 && keys[0] === 'error') {
      throw new LlmGatewayError(502, 'generation_failed', 'The AI gateway could not generate an answer');
    }
  }
  const text = result.trim();
  if (!text) throw new LlmGatewayError(502, 'invalid_response', 'The AI gateway returned no text');
  return text;
}
