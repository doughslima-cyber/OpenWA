// Autoreplies (OpenMsg): the session's automation rules, with a fixed text or an AI answer. The ChatGPT
// account the AI answers come from is connected on the Infrastructure page (components/AiAccountCard).
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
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
  useDeleteAutomationRuleMutation,
  useLlmStatusQuery,
  useSaveAutomationRuleMutation,
  useToggleAutomationRuleMutation,
} from '../hooks/useAutomations';
import type { AutomationRule, AutomationRulePayload } from '../services/automations';
import { buildConditions, readConditions } from '../utils/automationConditions';
import { PageHeader } from '../components/PageHeader';
import { Modal } from '../components/Modal';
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

  const setCooldown = (value: string) => {
    setCooldownTouched(true);
    setForm(current => ({ ...current, cooldown: value }));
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
  const cooldownField = (
    <div className="form-group automations-cooldown">
      <label htmlFor="automation-cooldown">{t('automations.form.cooldown')}</label>
      <input
        id="automation-cooldown"
        type="number"
        min={0}
        max={COOLDOWN_MAX}
        value={form.cooldown}
        onChange={event => setCooldown(event.target.value)}
        disabled={!canWrite}
      />
      <small>{t(form.mode === 'ai' ? 'automations.form.cooldownAiHint' : 'automations.form.cooldownHint')}</small>
    </div>
  );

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

      {/* The status route needs an unscoped operator key: the same keys that edit rules here. */}
      {!scoped && canWrite && <AiNotice isAdmin={isAdmin} />}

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
                  <div
                    key={rule.id}
                    className={`automations-rule-row ${editing?.id === rule.id ? 'selected' : ''}`}
                    role="listitem"
                  >
                    <button className="automations-rule-item" onClick={() => openRule(rule)} type="button">
                      <span className="automations-rule-title">
                        <span className="automations-rule-name">{rule.name}</span>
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

          <section className="automations-editor" aria-labelledby="automations-editor-title">
            <div className="automations-editor-header">
              <div>
                <h2 id="automations-editor-title">
                  {t(editing ? 'automations.form.editTitle' : 'automations.form.createTitle')}
                </h2>
                <span>{editing ? editing.name : t('automations.form.createHint')}</span>
              </div>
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
              <div className="automations-section">
                <h3>{t('automations.form.sectionReply')}</h3>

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
                  <div className="automations-mode-options">
                    <label htmlFor="automation-mode-ai" className={form.mode === 'ai' ? 'checked' : ''}>
                      <input
                        id="automation-mode-ai"
                        type="radio"
                        name="automation-mode"
                        checked={form.mode === 'ai'}
                        onChange={() => setMode('ai')}
                        aria-label={t('automations.form.modeAi')}
                        aria-describedby="automation-mode-ai-desc"
                      />
                      <span className="automations-mode-icon" aria-hidden="true">
                        <Sparkles size={18} />
                      </span>
                      <span className="automations-mode-text">
                        <strong>{t('automations.form.modeAi')}</strong>
                        <small id="automation-mode-ai-desc">{t('automations.form.modeAiDesc')}</small>
                      </span>
                    </label>
                    <label htmlFor="automation-mode-fixed" className={form.mode === 'fixed' ? 'checked' : ''}>
                      <input
                        id="automation-mode-fixed"
                        type="radio"
                        name="automation-mode"
                        checked={form.mode === 'fixed'}
                        onChange={() => setMode('fixed')}
                        aria-label={t('automations.form.modeFixed')}
                        aria-describedby="automation-mode-fixed-desc"
                      />
                      <span className="automations-mode-icon" aria-hidden="true">
                        <MessageSquareText size={18} />
                      </span>
                      <span className="automations-mode-text">
                        <strong>{t('automations.form.modeFixed')}</strong>
                        <small id="automation-mode-fixed-desc">{t('automations.form.modeFixedDesc')}</small>
                      </span>
                    </label>
                  </div>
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
                    <div className="automations-field-meta">
                      <small>{t('automations.form.aiPromptHint')}</small>
                      <small className="automations-counter">
                        {form.aiPrompt.length}/{AI_PROMPT_MAX}
                      </small>
                    </div>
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
              </div>

              <div className="automations-section">
                <h3>{t('automations.form.sectionWhen')}</h3>

                {advanced ? (
                  <>
                    <p className="automations-advanced" role="note">
                      <AlertTriangle size={16} />
                      {t('automations.form.advanced')}
                    </p>
                    <div className="automations-row">{cooldownField}</div>
                  </>
                ) : (
                  <>
                    <div className="automations-row">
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
                      {cooldownField}
                    </div>
                    <ToggleRow
                      id="automation-groups"
                      label={t('automations.form.groups')}
                      hint={t('automations.form.groupsHint')}
                      checked={form.groups}
                      disabled={!canWrite}
                      onChange={checked => setForm({ ...form, groups: checked })}
                    />
                  </>
                )}

                <ToggleRow
                  id="automation-enabled"
                  label={t('automations.form.enabled')}
                  hint={t('automations.form.enabledHint')}
                  checked={form.enabled}
                  disabled={!canWrite}
                  onChange={checked => setForm({ ...form, enabled: checked })}
                />
              </div>

              {formError && (
                <p className="automations-form-error" role="alert">
                  <AlertCircle size={16} />
                  {formError}
                </p>
              )}
            </div>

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

function ToggleRow({
  id,
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="automations-toggle-row">
      <div className="automations-toggle-text">
        <label htmlFor={id}>{label}</label>
        <small id={`${id}-hint`}>{hint}</small>
      </div>
      <span className="automations-switch">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={event => onChange(event.target.checked)}
          disabled={disabled}
          aria-describedby={`${id}-hint`}
        />
        <span aria-hidden="true" />
      </span>
    </div>
  );
}

/**
 * A one-line warning while AI rules cannot answer. The account itself is connected on the
 * Infrastructure page, which only an admin opens.
 */
function AiNotice({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useTranslation();
  const { data: status, error } = useLlmStatusQuery(true);
  let message = '';
  if (error || (status?.configured && !status.reachable)) message = t('automations.notice.unreachable');
  else if (status && !status.configured) message = t('automations.notice.off');
  else if (status && !status.connected)
    message = t(isAdmin ? 'automations.notice.notConnectedAdmin' : 'automations.notice.notConnected');
  if (!message) return null;
  return (
    <div className="automations-notice" role="status">
      <AlertTriangle size={18} />
      <p>{message}</p>
      {isAdmin && status?.configured && (
        <Link className="btn-secondary btn-sm" to="/infrastructure">
          {t('automations.notice.open')}
          <ArrowRight size={14} />
        </Link>
      )}
    </div>
  );
}
