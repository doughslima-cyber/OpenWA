// OpenMsg: the ChatGPT account behind AI autoreplies, as a card of the Infrastructure page (admin only).
// It reuses the page's card classes (infra-card, card-header, status-indicator, form-group) and adds
// only what the sign-in needs, in AiAccountCard.css.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Bot, Copy, ExternalLink, Loader2, LogOut, Save, Sparkles } from 'lucide-react';
import { useToast } from '../hooks/useToast';
import {
  useConnectLlmMutation,
  useDisconnectLlmMutation,
  useLlmConnectAttemptQuery,
  useLlmModelsQuery,
  useLlmSettingsMutation,
  useLlmStatusQuery,
  useRefreshLlmStatus,
} from '../hooks/useAutomations';
import { Modal } from './Modal';
import { copyToClipboard } from '../utils/clipboard';
import './AiAccountCard.css';

type ApiError = Error & { status?: number; code?: string };

/** `HH:MM` in the browser's time zone. */
function hourMinute(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function AiAccountCard() {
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
  const { data: models = [] } = useLlmModelsQuery(connected);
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
  const canConnect = !!status?.configured && !!status.reachable && !connected;

  // The pill in the card header, in the page's status-indicator colors.
  let pill: { cls: string; label: string } = { cls: 'sqlite', label: t('automations.ai.loading') };
  let heading = '';
  let hint = '';
  if (error) {
    pill = { cls: 'disconnected', label: t('automations.ai.statusUnreachable') };
    heading = t('automations.ai.unreachable');
    hint = errorText(error);
  } else if (status && !status.configured) {
    pill = { cls: 'sqlite', label: t('automations.ai.statusOff') };
    heading = t('automations.ai.off');
    hint = t('automations.ai.offHint');
  } else if (status && !status.reachable) {
    pill = { cls: 'disconnected', label: t('automations.ai.statusUnreachable') };
    heading = t('automations.ai.unreachable');
    hint = t('automations.ai.unreachableHint');
  } else if (status && !connected) {
    pill = { cls: 'disconnected', label: t('automations.ai.statusNotConnected') };
    heading = t('automations.ai.notConnected');
    hint = t('automations.ai.notConnectedHint');
  } else if (status) {
    pill = { cls: 'connected', label: t('automations.ai.statusConnected') };
  }

  return (
    <section className="infra-card ai-account-card" aria-labelledby="ai-account-title">
      <div className="card-header">
        <div className="header-left">
          {isLoading ? <Loader2 size={20} className="animate-spin" /> : <Bot size={20} />}
          <h2 id="ai-account-title">{t('automations.ai.title')}</h2>
        </div>
        <span className={`status-indicator ${pill.cls}`}>● {pill.label}</span>
      </div>

      <p className="ai-account-desc">{t('automations.ai.description')}</p>

      {heading && (
        <div className="ai-account-state">
          <div>
            <strong>{heading}</strong>
            {hint && <small>{hint}</small>}
          </div>
          {canConnect && (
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

      {pendingAttempt && (
        <div className="ai-account-connect" role="status">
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
              {t('automations.ai.connecting.step2')} <code className="ai-account-code">{pendingAttempt.userCode}</code>
              <button
                className="icon-btn"
                title={t('automations.ai.connecting.copy')}
                aria-label={t('automations.ai.connecting.copy')}
                onClick={() =>
                  void copyToClipboard(pendingAttempt.userCode ?? '').then(ok =>
                    ok ? toast.success(t('automations.ai.connecting.copied')) : toast.error(t('common.copyFailed')),
                  )
                }
                type="button"
              >
                <Copy size={14} />
              </button>
            </li>
          </ol>
          <p className="ai-account-waiting">
            <Loader2 size={14} className="animate-spin" /> {t('automations.ai.connecting.waiting')}
            {pendingAttempt.expiresAt
              ? ` ${t('automations.ai.connecting.expires', { time: hourMinute(pendingAttempt.expiresAt) })}`
              : ''}
          </p>
        </div>
      )}

      {attempt && (attempt.status === 'failed' || attempt.status === 'expired') && (
        <p className="ai-account-error" role="alert">
          <AlertTriangle size={14} />
          {t(attempt.status === 'expired' ? 'automations.ai.connectExpired' : 'automations.ai.connectFailed')}
        </p>
      )}

      {connected && status && (
        <>
          <dl className="ai-account-details">
            <div>
              <dt>{t('automations.ai.accountLabel')}</dt>
              <dd>{status.account?.email ?? '-'}</dd>
            </div>
            <div>
              <dt>{t('automations.ai.planLabel')}</dt>
              <dd>{status.account?.plan ?? '-'}</dd>
            </div>
          </dl>

          {models.length > 0 && (
            <div className="config-form">
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="ai-account-model">{t('automations.ai.model')}</label>
                  <select
                    id="ai-account-model"
                    value={model}
                    onChange={event => {
                      const next = models.find(m => m.slug === event.target.value);
                      setModel(event.target.value);
                      if (next && !next.efforts.includes(effort))
                        setEffort(next.defaultEffort ?? next.efforts[0] ?? '');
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
                  <label htmlFor="ai-account-effort">{t('automations.ai.effort')}</label>
                  <select id="ai-account-effort" value={effort} onChange={event => setEffort(event.target.value)}>
                    {efforts.map(level => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {status?.lastError && (
        <p className="ai-account-error">
          <AlertTriangle size={14} />
          {t('automations.ai.lastError', { error: status.lastError })}
          {status.retryAt ? ` · ${t('automations.ai.retryAt', { time: hourMinute(status.retryAt) })}` : ''}
        </p>
      )}

      {connected && (
        <div className="ai-account-actions">
          <button className="btn-secondary btn-sm" onClick={() => setConfirmDisconnect(true)} type="button">
            <LogOut size={14} />
            {t('automations.ai.disconnect')}
          </button>
          {models.length > 0 && (
            <button
              className="btn-primary btn-sm"
              onClick={() => void saveSettings()}
              disabled={!settingsChanged || settingsMutation.isPending}
              type="button"
            >
              {settingsMutation.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              {t('automations.ai.saveSettings')}
            </button>
          )}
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
