// Autoreply rules and the AI account behind AI replies (OpenMsg). Kept apart from api.ts so upstream
// changes there merge without touching this fork's additions.
import { request } from './api';

export type FilterOperator = 'is' | 'isNot' | 'contains' | 'equals';

export interface FilterCondition {
  field: string;
  operator: FilterOperator;
  value: string | string[] | boolean;
  caseSensitive?: boolean;
}

export interface RuleConditions {
  conditions: FilterCondition[];
}

export interface AutomationRule {
  id: string;
  sessionId: string;
  name: string;
  enabled: boolean;
  conditions: RuleConditions | null;
  /** The fixed reply, or the fallback when `aiPrompt` is set. */
  replyText: string;
  /** AI instructions; null means the fixed `replyText` is sent. */
  aiPrompt?: string | null;
  cooldownSeconds: number;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationRulePayload {
  name: string;
  replyText: string;
  aiPrompt: string | null;
  conditions: RuleConditions | null;
  cooldownSeconds: number;
  enabled: boolean;
}

export interface LlmAccount {
  email: string | null;
  plan: string | null;
}

export interface LlmStatus {
  /** CODEX_GATEWAY_URL and CODEX_GATEWAY_TOKEN are set on the server. */
  configured: boolean;
  reachable: boolean;
  connected: boolean;
  account: LlmAccount | null;
  model: string | null;
  effort: string | null;
  lastUse: string | null;
  lastError: string | null;
  retryAt: string | null;
}

export type LlmConnectStatus = 'pending' | 'connected' | 'failed' | 'expired' | 'cancelled';

export interface LlmConnectAttempt {
  id: string;
  status: LlmConnectStatus;
  verificationUrl: string | null;
  userCode: string | null;
  expiresAt: string | null;
  account: LlmAccount | null;
}

export interface LlmModel {
  slug: string;
  name: string;
  description: string;
  efforts: string[];
  defaultEffort: string | null;
}

const rulesBase = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}/automation-rules`;

export const automationsApi = {
  list: (sessionId: string) => request<AutomationRule[]>(rulesBase(sessionId)),
  create: (sessionId: string, data: AutomationRulePayload) =>
    request<AutomationRule>(rulesBase(sessionId), { method: 'POST', body: JSON.stringify(data) }),
  update: (sessionId: string, ruleId: string, data: Partial<AutomationRulePayload>) =>
    request<AutomationRule>(`${rulesBase(sessionId)}/${encodeURIComponent(ruleId)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  remove: (sessionId: string, ruleId: string) =>
    request<void>(`${rulesBase(sessionId)}/${encodeURIComponent(ruleId)}`, { method: 'DELETE' }),
};

export const llmApi = {
  status: () => request<LlmStatus>('/llm/status'),
  connect: () => request<LlmConnectAttempt>('/llm/connect', { method: 'POST' }),
  connectStatus: (attemptId: string) => request<LlmConnectAttempt>(`/llm/connect/${encodeURIComponent(attemptId)}`),
  disconnect: () => request<void>('/llm/connect', { method: 'DELETE' }),
  models: () => request<LlmModel[]>('/llm/models'),
  saveSettings: (settings: { model: string; effort: string }) =>
    request<{ model: string; effort: string }>('/llm/settings', { method: 'PUT', body: JSON.stringify(settings) }),
};
