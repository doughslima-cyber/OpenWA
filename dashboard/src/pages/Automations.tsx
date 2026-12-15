// Autoreplies (OpenMsg): the session's automation rules, with a fixed text or an AI answer, and the
// ChatGPT account the AI answers come from.
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  MessageSquareText,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useRole } from '../hooks/useRole';
import { useToast } from '../hooks/useToast';
import { useSessionsQuery } from '../hooks/queries';
import {
  useAutomationRulesQuery,
  useConnectLlmMutation,
  useDeleteAutomationRuleMutation,
  useDisconnectLlmMutation,
  useLlmConnectAttemptQuery,
  useLlmModelsQuery,
  useLlmSettingsMutation,
  useLlmStatusQuery,
  useRefreshLlmStatus,
  useSaveAutomationRuleMutation,
  useToggleAutomationRuleMutation,
} from '../hooks/useAutomations';
import type { AutomationRule, AutomationRulePayload } from '../services/automations';
import { buildConditions, readConditions } from '../utils/automationConditions';
import { PageHeader } from '../components/PageHeader';
import { Modal } from '../components/Modal';
import { copyToClipboard } from '../utils/clipboard';
import './Automations.css';

const NAME_MAX = 100;
const TEXT_MAX = 4096;
const AI_PROMPT_MAX = 4000;
const COOLDOWN_MAX = 86_400;
/** A fixed reply keeps the API's default quiet period; an AI conversation answers every message. */
const DEFAULT_COOLDOWN = { fixed: 60, ai: 0 } as const;

type ReplyMode = 'fixed' | 'ai';

interface RuleForm {
  name: string;
  mode: ReplyMode;
  replyText: string;
  aiPrompt: string;
  groups: boolean;
  keyword: string;
  cooldown: string;
  enabled: boolean;
}

const emptyForm = (mode: ReplyMode = 'ai'): RuleForm => ({
  name: '',
  mode,
  replyText: '',
  aiPrompt: '',
  groups: false,
  keyword: '',
  cooldown: String(DEFAULT_COOLDOWN[mode]),
  enabled: true,
});

function formFromRule(rule: AutomationRule): RuleForm {
  const read = readConditions(rule.conditions);
  return {
    name: rule.name,
    mode: rule.aiPrompt ? 'ai' : 'fixed',
    replyText: rule.replyText,
    aiPrompt: rule.aiPrompt ?? '',
    groups: read.groups,
    keyword: read.keyword,
    cooldown: String(rule.cooldownSeconds),
    enabled: rule.enabled,
  };
}

/** `HH:MM` in the browser's time zone. */
function hourMinute(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

type ApiError = Error & { status?: number; code?: string };

export function Automations() {
  const { t } = useTranslation();
  useDocumentTitle(t('automations.title'));
  const toast = useToast();
  const { canWrite, isAdmin, scoped } = useRole();
  const { data: sessions = [], isLoading: loadingSessions, error: sessionsError } = useSessionsQuery();
  const sessionsFailed = !!sessionsError && sessions.length === 0;
  const [sessionId, setSessionId] = useState('');
  const [editing, setEditing] = useState<AutomationRule | null>(null);
  const [form, setForm] = useState<RuleForm>(emptyForm());
  const [cooldownTouched, setCooldownTouched] = useState(false);
  const [formError, setFormError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<AutomationRule | null>(null);

  useEffect(() => {
    if (sessions.some(session => session.id === sessionId)) return;
    const next = sessions[0]?.id ?? '';
    if (next === sessionId) return;
    setSessionId(next);
    setEditing(null);
    setForm(emptyForm());
  }, [sessionId, sessions]);

  const { data: rules = [], isLoading: loadingRules, error: rulesError } = useAutomationRulesQuery(sessionId);
  const saveMutation = useSaveAutomationRuleMutation(sessionId);
  const toggleMutation = useToggleAutomationRuleMutation(sessionId);
  const deleteMutation = useDeleteAutomationRuleMutation(sessionId);

  const advanced = useMemo(() => (editing ? readConditions(editing.conditions).advanced : false), [editing]);

  const resetForm = () => {
    setEditing(null);
    setForm(emptyForm());
    setCooldownTouched(false);
    setFormError('');
  };

  const openRule = (rule: AutomationRule) => {
    setEditing(rule);
    setForm(formFromRule(rule));
    setCooldownTouched(true);
    setFormError('');
  };

  const setMode = (mode: ReplyMode) => {
    setForm(current => ({
      ...current,
      mode,
      // A new rule follows the mode's default quiet period until the operator types one.
      cooldown: !editing && !cooldownTouched ? String(DEFAULT_COOLDOWN[mode]) : current.cooldown,
    }));
  };

  const validate = (): string => {
    if (!form.name.trim()) return t('automations.form.errors.name');
    if (form.mode === 'ai' && !form.aiPrompt.trim()) return t('automations.form.errors.aiPrompt');
    if (!form.replyText.trim())
      return t(form.mode === 'ai' ? 'automations.form.errors.fallback' : 'automations.form.errors.replyText');
    const cooldown = Number(form.cooldown);
    if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > COOLDOWN_MAX)
      return t('automations.form.errors.cooldown', { max: COOLDOWN_MAX });
    return '';
  };

  const handleSave = async () => {
    const error = validate();
    setFormError(error);
    if (error || !sessionId) return;
    const data: AutomationRulePayload = {
      name: form.name.trim(),
      replyText: form.replyText.trim(),
      aiPrompt: form.mode === 'ai' ? form.aiPrompt.trim() : null,
      // Conditions the form does not model are sent back untouched.
      conditions: advanced && editing ? editing.conditions : buildConditions(form.groups, form.keyword),
      cooldownSeconds: Number(form.cooldown),
      enabled: form.enabled,
    };
    try {
      const saved = await saveMutation.mutateAsync({ ruleId: editing?.id, data });
      toast.success(t(editing ? 'automations.toast.updated' : 'automations.toast.created'));
      openRule(saved);
    } catch (err) {
      toast.error(
        t('automations.toast.saveFailed', { message: err instanceof Error ? err.message : t('common.unknownError') }),
      );
    }
  };

  const handleToggle = async (rule: AutomationRule) => {
    try {
      await toggleMutation.mutateAsync({ ruleId: rule.id, enabled: !rule.enabled });
      toast.success(t(rule.enabled ? 'automations.toast.disabled' : 'automations.toast.enabled'));
    } catch (err) {
      toast.error(
        t('automations.toast.saveFailed', { message: err instanceof Error ? err.message : t('common.unknownError') }),
      );
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteMutation.mutateAsync(deleteTarget.id);
      toast.success(t('automations.toast.deleted'));
      if (editing?.id === deleteTarget.id) resetForm();
      setDeleteTarget(null);
    } catch (err) {
      toast.error(
        t('automations.toast.deleteFailed', { message: err instanceof Error ? err.message : t('common.unknownError') }),
      );
    }
  };

  if (loadingSessions) {
    return (
      <div className="automations-page automations-loading">
        <Loader2 className="animate-spin" size={32} />
      </div>
    );
  }

  const rulesForbidden = (rulesError as ApiError | null)?.status === 403;

  return (
    <div className="automations-page">
      <PageHeader
        title={t('automations.title')}
        subtitle={t('automations.subtitle')}
        actions={
          <select
            className="automations-session-select"
            aria-label={t('automations.sessionSelect')}
            value={sessionId}
            onChange={event => {
              setSessionId(event.target.value);
              resetForm();
            }}
          >
            {sessions.length === 0 && (
              <option value="">{t(sessionsFailed ? 'dashboard.loadError' : 'automations.noSessions')}</option>
            )}
            {sessions.map(session => (
              <option key={session.id} value={session.id}>
                {session.name}
              </option>
            ))}
          </select>
        }
      />

      {!scoped && canWrite && <AiAccountCard isAdmin={isAdmin} />}

      {sessionsFailed ? (
        <div className="automations-empty-page" role="alert">
          <AlertCircle size={48} strokeWidth={1} />
          <h3>{t('dashboard.loadError')}</h3>
          <p>{sessionsError.message}</p>
        </div>
      ) : sessions.length === 0 ? (
        <div className="automations-empty-page">
          <Bot size={48} strokeWidth={1} />
          <h3>{t('automations.empty.noSessionsTitle')}</h3>
          <p>{t('automations.empty.noSessionsDesc')}</p>
        </div>
      ) : (
        <div className="automations-workspace">
          <aside className="automations-library">
            <div className="automations-library-header">
              <div>
                <h2>{t('automations.list.title')}</h2>
                <span>{t('automations.list.count', { count: rules.length })}</span>
              </div>
              <button
                className="btn-primary automations-new-btn"
                onClick={resetForm}
                disabled={!canWrite}
                type="button"
              >
                <Plus size={16} />
                {t('automations.list.newRule')}
              </button>
            </div>
            <p className="automations-order-hint">{t('automations.list.order')}</p>

            {loadingRules || !sessionId ? (
              <div className="automations-loading-inline">
                <Loader2 className="animate-spin" size={24} />
              </div>
            ) : rulesError && rules.length === 0 ? (
              <div className="automations-empty-list" role="alert">
                <AlertCircle size={40} strokeWidth={1} />
                <h3>{t(rulesForbidden ? 'automations.empty.forbiddenTitle' : 'automations.empty.loadErrorTitle')}</h3>
                <p>{rulesForbidden ? t('automations.empty.forbiddenDesc') : rulesError.message}</p>
              </div>
            ) : rules.length === 0 ? (
              <div className="automations-empty-list">
                <Bot size={40} strokeWidth={1} />
                <h3>{t('automations.empty.title')}</h3>
                <p>{t('automations.empty.description')}</p>
              </div>
            ) : (
              <div className="automations-rule-list" role="list">
                {rules.map(rule => (
                  <div key={rule.id} className="automations-rule-row" role="listitem">
                    <button
                      className={`automations-rule-item ${editing?.id === rule.id ? 'selected' : ''}`}
                      onClick={() => openRule(rule)}
                      type="button"
                    >
                      <span className="automations-rule-title">
                        {rule.name}
                        <span className={`automations-badge ${rule.aiPrompt ? 'ai' : 'fixed'}`}>
                          {rule.aiPrompt ? <Sparkles size={12} /> : <MessageSquareText size={12} />}
                          {t(rule.aiPrompt ? 'automations.list.ai' : 'automations.list.fixed')}
                        </span>
                        {!rule.enabled && (
                          <span className="automations-badge off">{t('automations.list.disabled')}</span>
                        )}
                      </span>
                      <span className="automations-rule-body">{rule.aiPrompt || rule.replyText}</span>
                    </button>
                    {canWrite && (
                      <label className="automations-switch" title={t('automations.toggleAria', { name: rule.name })}>
                        <input
                          type="checkbox"
                          checked={rule.enabled}
                          onChange={() => void handleToggle(rule)}
                          disabled={toggleMutation.isPending}
                          aria-label={t('automations.toggleAria', { name: rule.name })}
                        />
                        <span aria-hidden="true" />
                      </label>
                    )}
                  </div>
                ))}
              </div>
            )}
          </aside>

          <section className="automations-editor">
            <div className="automations-editor-header">
              <h2>{t(editing ? 'automations.form.editTitle' : 'automations.form.createTitle')}</h2>
              {editing && canWrite && (
                <button
                  className="icon-btn danger"
                  title={t('common.delete')}
                  aria-label={t('common.delete')}
                  onClick={() => setDeleteTarget(editing)}
                  type="button"
                >
                  <Trash2 size={16} />
                </button>
              )}
            </div>

            <div className="automations-form">
              <div className="form-group">
                <label htmlFor="automation-name">{t('automations.form.name')}</label>
                <input
                  id="automation-name"
                  value={form.name}
                  maxLength={NAME_MAX}
                  onChange={event => setForm({ ...form, name: event.target.value })}
                  placeholder={t('automations.form.namePlaceholder')}
                  disabled={!canWrite}
                />
              </div>

              <fieldset className="automations-mode" disabled={!canWrite}>
                <legend>{t('automations.form.mode')}</legend>
                <label htmlFor="automation-mode-ai" className={form.mode === 'ai' ? 'checked' : ''}>
                  <input
                    id="automation-mode-ai"
                    type="radio"
                    name="automation-mode"
                    checked={form.mode === 'ai'}
                    onChange={() => setMode('ai')}
                  />
                  <Sparkles size={16} />
                  {t('automations.form.modeAi')}
                </label>
                <label htmlFor="automation-mode-fixed" className={form.mode === 'fixed' ? 'checked' : ''}>
                  <input
                    id="automation-mode-fixed"
                    type="radio"
                    name="automation-mode"
                    checked={form.mode === 'fixed'}
                    onChange={() => setMode('fixed')}
                  />
                  <MessageSquareText size={16} />
                  {t('automations.form.modeFixed')}
                </label>
              </fieldset>

              {form.mode === 'ai' && (
                <div className="form-group">
                  <label htmlFor="automation-ai-prompt">{t('automations.form.aiPrompt')}</label>
                  <textarea
                    id="automation-ai-prompt"
                    rows={8}
                    value={form.aiPrompt}
                    maxLength={AI_PROMPT_MAX}
                    onChange={event => setForm({ ...form, aiPrompt: event.target.value })}
                    placeholder={t('automations.form.aiPromptPlaceholder')}
                    disabled={!canWrite}
                  />
                  <small>{t('automations.form.aiPromptHint')}</small>
                </div>
              )}

              <div className="form-group">
                <label htmlFor="automation-reply">
                  {t(form.mode === 'ai' ? 'automations.form.fallback' : 'automations.form.replyText')}
                </label>
                <textarea
                  id="automation-reply"
                  rows={form.mode === 'ai' ? 3 : 6}
                  value={form.replyText}
                  maxLength={TEXT_MAX}
                  onChange={event => setForm({ ...form, replyText: event.target.value })}
                  placeholder={t(
                    form.mode === 'ai' ? 'automations.form.fallbackPlaceholder' : 'automations.form.replyPlaceholder',
                  )}
                  disabled={!canWrite}
                />
                {form.mode === 'ai' && <small>{t('automations.form.fallbackHint')}</small>}
              </div>

              {advanced ? (
                <p className="automations-advanced" role="note">
                  <AlertTriangle size={16} />
                  {t('automations.form.advanced')}
                </p>
              ) : (
                <>
                  <div className="form-group">
                    <label htmlFor="automation-keyword">{t('automations.form.keyword')}</label>
                    <input
                      id="automation-keyword"
                      value={form.keyword}
                      onChange={event => setForm({ ...form, keyword: event.target.value })}
                      placeholder={t('automations.form.keywordPlaceholder')}
                      disabled={!canWrite}
                    />
                  </div>
                  <label htmlFor="automation-groups" className="automations-check">
                    <input
                      id="automation-groups"
                      type="checkbox"
                      checked={form.groups}
                      onChange={event => setForm({ ...form, groups: event.target.checked })}
                      disabled={!canWrite}
                    />
                    {t('automations.form.groups')}
                  </label>
                </>
              )}

              <div className="form-group automations-cooldown">
                <label htmlFor="automation-cooldown">{t('automations.form.cooldown')}</label>
                <input
                  id="automation-cooldown"
                  type="number"
                  min={0}
                  max={COOLDOWN_MAX}
                  value={form.cooldown}
                  onChange={event => {
                    setCooldownTouched(true);
                    setForm({ ...form, cooldown: event.target.value });
                  }}
                  disabled={!canWrite}
                />
                <small>
                  {t(form.mode === 'ai' ? 'automations.form.cooldownAiHint' : 'automations.form.cooldownHint')}
                </small>
              </div>

              <label htmlFor="automation-enabled" className="automations-check">
                <input
                  id="automation-enabled"
                  type="checkbox"
                  checked={form.enabled}
                  onChange={event => setForm({ ...form, enabled: event.target.checked })}
                  disabled={!canWrite}
                />
                {t('automations.form.enabled')}
              </label>

              {formError && (
                <p className="automations-form-error" role="alert">
                  {formError}
                </p>
              )}

              <div className="automations-editor-actions">
                <button className="btn-secondary" onClick={resetForm} disabled={saveMutation.isPending} type="button">
                  {t('common.cancel')}
                </button>
                <button
                  className="btn-primary"
                  onClick={() => void handleSave()}
                  disabled={!canWrite || saveMutation.isPending || !sessionId}
                  type="button"
                >
                  {saveMutation.isPending ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle2 size={18} />}
                  {canWrite
                    ? t(editing ? 'automations.form.save' : 'automations.form.create')
                    : t('automations.form.viewOnly')}
                </button>
              </div>
            </div>
          </section>
        </div>
      )}

      {deleteTarget && (
        <Modal
          open
          onClose={() => setDeleteTarget(null)}
          title={t('automations.delete.title')}
          className="modal-sm"
          closeLabel={t('common.close')}
          footer={
            <>
              <button className="btn-secondary" onClick={() => setDeleteTarget(null)} type="button">
                {t('common.cancel')}
              </button>
              <button
                className="btn-danger"
                onClick={() => void handleDelete()}
                disabled={deleteMutation.isPending}
                type="button"
              >
                {deleteMutation.isPending ? <Loader2 size={18} className="animate-spin" /> : <Trash2 size={18} />}
                {t('common.delete')}
              </button>
            </>
          }
        >
          <p>{t('automations.delete.confirm', { name: deleteTarget.name })}</p>
        </Modal>
      )}
    </div>
  );
}

/** The ChatGPT account behind AI rules: its state for everyone who edits rules, its controls for admins. */
function AiAccountCard({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useTranslation();
  const toast = useToast();
  const { data: status, isLoading, error } = useLlmStatusQuery(true);
  const refreshStatus = useRefreshLlmStatus();
  const connectMutation = useConnectLlmMutation();
  const disconnectMutation = useDisconnectLlmMutation();
  const settingsMutation = useLlmSettingsMutation();
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const { data: attempt } = useLlmConnectAttemptQuery(attemptId);
  const connected = !!status?.connected;
  const { data: models = [] } = useLlmModelsQuery(isAdmin && connected);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');

  useEffect(() => {
    setModel(status?.model ?? '');
    setEffort(status?.effort ?? '');
  }, [status?.model, status?.effort]);

  useEffect(() => {
    if (attempt?.status === 'connected') {
      toast.success(t('automations.ai.connectedToast'));
      setAttemptId(null);
      refreshStatus();
    }
    // toast and refreshStatus are stable per render tree; only the attempt status drives this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt?.status]);

  const errorText = (err: unknown) => {
    const code = (err as ApiError | null)?.code;
    const known = ['LLM_NOT_CONFIGURED', 'LLM_GATEWAY_UNAVAILABLE', 'LLM_INVALID_SETTINGS', 'LLM_CONNECT_NOT_FOUND'];
    if (code && known.includes(code)) return t(`automations.ai.errors.${code}`);
    return t('automations.ai.errors.generic', {
      message: err instanceof Error ? err.message : t('common.unknownError'),
    });
  };

  const startConnect = async () => {
    try {
      const started = await connectMutation.mutateAsync();
      setAttemptId(started.id);
    } catch (err) {
      toast.error(errorText(err));
    }
  };

  const disconnect = async () => {
    try {
      await disconnectMutation.mutateAsync();
      toast.success(t('automations.ai.disconnected'));
      setConfirmDisconnect(false);
    } catch (err) {
      toast.error(errorText(err));
    }
  };

  const saveSettings = async () => {
    try {
      await settingsMutation.mutateAsync({ model, effort });
      toast.success(t('automations.ai.settingsSaved'));
    } catch (err) {
      toast.error(errorText(err));
    }
  };

  const selectedModel = models.find(m => m.slug === model);
  const efforts = selectedModel?.efforts ?? (effort ? [effort] : []);
  const settingsChanged = !!model && !!effort && (model !== status?.model || effort !== status?.effort);
  const pendingAttempt = attempt && attempt.status === 'pending' ? attempt : null;

  let tone: 'ok' | 'warn' | 'off' = 'off';
  let heading = t('automations.ai.loading');
  let hint = '';
  if (error) {
    tone = 'warn';
    heading = t('automations.ai.unreachable');
    hint = errorText(error);
  } else if (status && !status.configured) {
    heading = t('automations.ai.off');
    hint = t('automations.ai.offHint');
  } else if (status && !status.reachable) {
    tone = 'warn';
    heading = t('automations.ai.unreachable');
    hint = t('automations.ai.unreachableHint');
  } else if (status && !status.connected) {
    tone = 'warn';
    heading = t('automations.ai.notConnected');
    hint = t('automations.ai.notConnectedHint');
  } else if (status) {
    tone = 'ok';
    heading = t('automations.ai.connected', { email: status.account?.email ?? '-' });
    hint = [
      status.account?.plan ? t('automations.ai.plan', { plan: status.account.plan }) : '',
      status.model ? t('automations.ai.modelLine', { model: status.model, effort: status.effort ?? '-' }) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  }

  return (
    <section className={`automations-ai-card ${tone}`} aria-labelledby="automations-ai-title">
      <div className="automations-ai-main">
        <div className="automations-ai-icon" aria-hidden="true">
          {isLoading ? <Loader2 className="animate-spin" size={20} /> : <Bot size={20} />}
        </div>
        <div className="automations-ai-text">
          <h2 id="automations-ai-title">{t('automations.ai.title')}</h2>
          <p className="automations-ai-heading">{heading}</p>
          {hint && <p className="automations-ai-hint">{hint}</p>}
          {status?.lastError && (
            <p className="automations-ai-error">
              <AlertTriangle size={14} />
              {t('automations.ai.lastError', { error: status.lastError })}
              {status.retryAt ? ` · ${t('automations.ai.retryAt', { time: hourMinute(status.retryAt) })}` : ''}
            </p>
          )}
          {!isAdmin && status?.configured && <p className="automations-ai-hint">{t('automations.ai.adminOnly')}</p>}
        </div>
        {isAdmin && status?.configured && status.reachable && (
          <div className="automations-ai-actions">
            {connected ? (
              <button className="btn-secondary" onClick={() => setConfirmDisconnect(true)} type="button">
                {t('automations.ai.disconnect')}
              </button>
            ) : (
              <button
                className="btn-primary"
                onClick={() => void startConnect()}
                disabled={connectMutation.isPending || !!pendingAttempt}
                type="button"
              >
                {connectMutation.isPending ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
                {t(attempt && attempt.status !== 'pending' ? 'automations.ai.reconnect' : 'automations.ai.connect')}
              </button>
            )}
          </div>
        )}
      </div>

      {isAdmin && pendingAttempt && (
        <div className="automations-ai-connect" role="status">
          <h3>{t('automations.ai.connecting.title')}</h3>
          <ol>
            <li>
              {t('automations.ai.connecting.step1')}{' '}
              {pendingAttempt.verificationUrl && (
                <a href={pendingAttempt.verificationUrl} target="_blank" rel="noopener noreferrer">
                  {pendingAttempt.verificationUrl}
                  <ExternalLink size={12} />
                </a>
              )}
            </li>
            <li>
              {t('automations.ai.connecting.step2')}{' '}
              <code className="automations-ai-code">{pendingAttempt.userCode}</code>
              <button
                className="icon-btn"
                title={t('automations.ai.connecting.copy')}
                aria-label={t('automations.ai.connecting.copy')}
                onClick={() =>
                  void copyToClipboard(pendingAttempt.userCode ?? '').then(
                    ok => ok && toast.success(t('automations.ai.connecting.copied')),
                  )
                }
                type="button"
              >
                <Copy size={14} />
              </button>
            </li>
          </ol>
          <p className="automations-ai-hint">
            <Loader2 size={14} className="animate-spin" /> {t('automations.ai.connecting.waiting')}
            {pendingAttempt.expiresAt
              ? ` ${t('automations.ai.connecting.expires', { time: hourMinute(pendingAttempt.expiresAt) })}`
              : ''}
          </p>
        </div>
      )}

      {isAdmin && attempt && (attempt.status === 'failed' || attempt.status === 'expired') && (
        <p className="automations-ai-error" role="alert">
          <AlertTriangle size={14} />
          {t(attempt.status === 'expired' ? 'automations.ai.connectExpired' : 'automations.ai.connectFailed')}
        </p>
      )}

      {isAdmin && connected && models.length > 0 && (
        <div className="automations-ai-settings">
          <div className="form-group">
            <label htmlFor="automations-ai-model">{t('automations.ai.model')}</label>
            <select
              id="automations-ai-model"
              value={model}
              onChange={event => {
                const next = models.find(m => m.slug === event.target.value);
                setModel(event.target.value);
                if (next && !next.efforts.includes(effort)) setEffort(next.defaultEffort ?? next.efforts[0] ?? '');
              }}
            >
              {!selectedModel && model && <option value={model}>{model}</option>}
              {models.map(m => (
                <option key={m.slug} value={m.slug}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          <div className="form-group">
            <label htmlFor="automations-ai-effort">{t('automations.ai.effort')}</label>
            <select id="automations-ai-effort" value={effort} onChange={event => setEffort(event.target.value)}>
              {efforts.map(level => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </div>
          <button
            className="btn-secondary"
            onClick={() => void saveSettings()}
            disabled={!settingsChanged || settingsMutation.isPending}
            type="button"
          >
            {settingsMutation.isPending && <Loader2 size={16} className="animate-spin" />}
            {t('automations.ai.saveSettings')}
          </button>
        </div>
      )}

      {confirmDisconnect && (
        <Modal
          open
          onClose={() => setConfirmDisconnect(false)}
          title={t('automations.ai.disconnectTitle')}
          className="modal-sm"
          closeLabel={t('common.close')}
          footer={
            <>
              <button className="btn-secondary" onClick={() => setConfirmDisconnect(false)} type="button">
                {t('common.cancel')}
              </button>
              <button
                className="btn-danger"
                onClick={() => void disconnect()}
                disabled={disconnectMutation.isPending}
                type="button"
              >
                {disconnectMutation.isPending && <Loader2 size={18} className="animate-spin" />}
                {t('automations.ai.disconnect')}
              </button>
            </>
          }
        >
          <p>{t('automations.ai.disconnectConfirm')}</p>
        </Modal>
      )}
    </section>
  );
}
