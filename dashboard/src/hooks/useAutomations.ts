import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { automationsApi, llmApi, type AutomationRulePayload, type LlmConnectAttempt } from '../services/automations';

/** How often the AI account status is read again while the page is open. */
export const LLM_STATUS_REFRESH_MS = 30_000;
/** How often a pending ChatGPT sign-in is polled. */
export const LLM_CONNECT_POLL_MS = 3_000;

const rulesKey = (sessionId: string) => ['automation-rules', sessionId] as const;
const LLM_STATUS_KEY = ['llm', 'status'] as const;

export function useAutomationRulesQuery(sessionId: string) {
  return useQuery({
    queryKey: rulesKey(sessionId),
    queryFn: () => automationsApi.list(sessionId),
    enabled: !!sessionId,
  });
}

export function useSaveAutomationRuleMutation(sessionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ruleId, data }: { ruleId?: string; data: AutomationRulePayload }) =>
      ruleId ? automationsApi.update(sessionId, ruleId, data) : automationsApi.create(sessionId, data),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: rulesKey(sessionId) }),
  });
}

export function useToggleAutomationRuleMutation(sessionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ruleId, enabled }: { ruleId: string; enabled: boolean }) =>
      automationsApi.update(sessionId, ruleId, { enabled }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: rulesKey(sessionId) }),
  });
}

export function useDeleteAutomationRuleMutation(sessionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ruleId: string) => automationsApi.remove(sessionId, ruleId),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: rulesKey(sessionId) }),
  });
}

export function useLlmStatusQuery(enabled: boolean) {
  return useQuery({
    queryKey: LLM_STATUS_KEY,
    queryFn: llmApi.status,
    enabled,
    refetchInterval: LLM_STATUS_REFRESH_MS,
  });
}

export function useLlmModelsQuery(enabled: boolean) {
  return useQuery({ queryKey: ['llm', 'models'], queryFn: llmApi.models, enabled });
}

/** Polls a sign-in attempt until it leaves `pending`. */
export function useLlmConnectAttemptQuery(attemptId: string | null) {
  return useQuery({
    queryKey: ['llm', 'connect', attemptId],
    queryFn: () => llmApi.connectStatus(attemptId!),
    enabled: !!attemptId,
    refetchInterval: query =>
      (query.state.data as LlmConnectAttempt | undefined)?.status === 'pending' || !query.state.data
        ? LLM_CONNECT_POLL_MS
        : false,
  });
}

export function useConnectLlmMutation() {
  return useMutation({ mutationFn: llmApi.connect });
}

export function useDisconnectLlmMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: llmApi.disconnect,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['llm'] }),
  });
}

export function useLlmSettingsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: llmApi.saveSettings,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: LLM_STATUS_KEY }),
  });
}

/** Read the AI status again, e.g. once a sign-in completes. */
export function useRefreshLlmStatus() {
  const queryClient = useQueryClient();
  return () => void queryClient.invalidateQueries({ queryKey: ['llm'] });
}
