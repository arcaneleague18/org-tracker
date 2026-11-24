import React, { useState } from 'react';
import { DashboardCredentials } from '../types';
import { githubApi, RateLimitStatus } from '../services/githubApi';
import { cacheService } from '../services/cacheService';
import { RefreshIcon } from './Icons';

interface SettingsModalProps {
  initialCredentials: DashboardCredentials;
  onSave: (credentials: DashboardCredentials) => void;
  onClear: () => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  initialCredentials,
  onSave,
  onClear,
  onClose
}) => {
  const [dashboardPassword, setDashboardPassword] = useState(() => cacheService.getDashboardPassword());
  const org = import.meta.env.VITE_GITHUB_ORG || initialCredentials.org || 'Move2Move';
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    success: boolean;
    userLogin?: string;
    orgName?: string;
    rateLimit?: RateLimitStatus | null;
    error?: string;
  } | null>(null);

  const handleTestConnection = async () => {
    if (!org.trim()) {
      setTestResult({ success: false, error: 'ORG_SLUG_REQUIRED: SPECIFY TARGET GITHUB ORGANIZATION.' });
      return false;
    }

    setIsTesting(true);
    setTestResult(null);

    try {
      const res = await githubApi.testConnection(dashboardPassword.trim() || undefined, org.trim());
      setTestResult({
        success: true,
        userLogin: res.userLogin,
        orgName: res.orgName,
        rateLimit: res.rateLimit,
      });
      return true;
    } catch (err: unknown) {
      const e = err as Error;
      setTestResult({
        success: false,
        error: e.message || 'CONNECTION_HANDSHAKE_FAILED.'
      });
      return false;
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async () => {
    if (!await handleTestConnection()) return;
    onSave({
      password: dashboardPassword.trim(),
      org: org.trim()
    });
    onClose();
  };

  const handleClear = () => {
    setDashboardPassword('');
    cacheService.clearDashboardPassword();
    setTestResult(null);
    onClear();
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-dialog-tactical with-crosshairs font-mono" onClick={(e) => e.stopPropagation()}>
        <div className="hazard-stripe" />
        <div className="settings-inner">
          <div className="settings-header">
            <div>
              <span className="telemetry-eyebrow">SYSTEM // CONFIGURATION</span>
              <h3 className="macro-title settings-title">System Configuration</h3>
              <p className="settings-desc">
                [ ACCESS_PROTOCOL: GITHUB_REST_V3 // SECURE_PROXY ]
              </p>
            </div>
            <button type="button" onClick={onClose} className="btn-tactical btn-close">
              [ESC / CLOSE]
            </button>
          </div>

          <div className="settings-body">
            <div className="security-dossier-callout">
              <span className="sec-tag">[ SHARED DASHBOARD ACCESS ]</span>
              <p className="sec-text">
                Sign in with the dashboard password from your administrator. Repository data is fetched using the administrator’s GitHub token, which stays on the server.
              </p>
            </div>
            <div className="tactical-field-group">
              <label className="field-label" htmlFor="org-slug">[ ORGANIZATION ]</label>
              <input id="org-slug" type="text" value={org} readOnly className="tactical-text-input" />
              <span className="field-help">Configured by the dashboard administrator.</span>
            </div>
            <div className="tactical-field-group">
              <label className="field-label" htmlFor="dashboard-password">[ DASHBOARD PASSWORD ]</label>
              <input id="dashboard-password" type="password" value={dashboardPassword}
                onChange={e => { setDashboardPassword(e.target.value); setTestResult(null); }}
                onKeyDown={e => { if (e.key === 'Enter' && !isTesting && dashboardPassword.trim()) void handleSave(); }}
                autoComplete="current-password" placeholder="Enter the shared dashboard password"
                className="tactical-text-input" />
              <span className="field-help">Saved only for this browser session. Signing out clears cached private reports.</span>
            </div>

            {/* Handshake Result */}
            {testResult && (
              <div className={`handshake-feedback ${testResult.success ? 'feedback-ok' : 'feedback-err'}`}>
                {testResult.success ? (
                  <div>
                    <span className="feedback-hdr">[ HANDSHAKE: SUCCESSFUL ]</span>
                    <p className="feedback-sub">
                      DATA SOURCE: @{testResult.userLogin} // ORG: {testResult.orgName} // ACCESS: SHARED_DASHBOARD
                      {testResult.rateLimit && (
                        <span> // QUOTA_REMAINING: {testResult.rateLimit.remaining} / {testResult.rateLimit.limit} CALLS</span>
                      )}
                    </p>
                  </div>
                ) : (
                  <div>
                    <span className="feedback-hdr">[ HANDSHAKE: FAILED ]</span>
                    <p className="feedback-sub">{testResult.error}</p>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="settings-footer">
            {dashboardPassword.trim() ? (
              <button
                type="button"
                onClick={handleClear}
                className="btn-tactical btn-tactical-hazard"
                title="Sign out and clear cached private data"
              >
                [SIGN OUT]
              </button>
            ) : (
              <div />
            )}

            <div className="footer-actions-right">
              <button
                type="button"
                onClick={handleTestConnection}
                disabled={isTesting || !org.trim() || !dashboardPassword.trim()}
                className="btn-tactical"
              >
                <RefreshIcon size={12} spinning={isTesting} />
                <span>{isTesting ? 'TESTING...' : '[TEST_HANDSHAKE]'}</span>
              </button>

              <button
                type="button"
                onClick={handleSave}
                disabled={isTesting || !org.trim() || !dashboardPassword.trim()}
                className="btn-tactical btn-tactical-hazard"
              >
                [SIGN IN]
              </button>
            </div>
          </div>
        </div>
      </div>

      <style>{`
        .settings-inner {
          padding: 1.5rem 1.75rem;
          display: flex;
          flex-direction: column;
          gap: 1.25rem;
        }
        .settings-header {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          border-bottom: 1px solid var(--border-tactical);
          padding-bottom: 1rem;
        }
        .settings-title {
          font-size: 1.3rem;
          color: var(--text-phosphor);
          margin-top: 0.25rem;
        }
        .settings-desc {
          font-size: 0.68rem;
          color: var(--text-dim);
          margin-top: 0.25rem;
        }
        .settings-body {
          display: flex;
          flex-direction: column;
          gap: 1.25rem;
        }
        .security-dossier-callout {
          background: var(--bg-crt);
          border: 1px solid var(--border-tactical);
          border-left-width: 3px;
          border-left-color: var(--accent-radar);
          padding: 0.75rem 1rem;
          display: flex;
          flex-direction: column;
          gap: 0.25rem;
        }
        .sec-tag {
          font-size: 0.65rem;
          font-weight: 700;
          color: var(--accent-radar);
        }
        .sec-text {
          font-size: 0.68rem;
          color: var(--text-dim);
          line-height: 1.45;
        }
        .tactical-field-group {
          display: flex;
          flex-direction: column;
          gap: 0.35rem;
        }
        .field-label-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
        }
        .env-badge {
          font-size: 0.6rem;
          padding: 0.1rem 0.4rem;
          letter-spacing: 0.05em;
          border: 1px solid currentColor;
        }
        .field-label {
          font-size: 0.68rem;
          font-weight: 700;
          color: var(--text-phosphor);
        }
        .tactical-text-input {
          background: var(--bg-crt);
          border: 1px solid var(--border-bright);
          color: var(--text-phosphor);
          font-family: var(--font-mono);
          font-size: 0.8rem;
          padding: 0.65rem 0.85rem;
          outline: none;
        }
        .tactical-text-input:focus {
          border-color: var(--accent-hazard);
        }
        .field-help {
          font-size: 0.65rem;
          color: var(--text-dim);
        }
        .field-help code {
          background: #222;
          color: var(--accent-hazard);
          padding: 0.1rem 0.3rem;
        }
        .protocol-manual-box {
          background: var(--bg-crt);
          border: 1px solid var(--border-tactical);
          padding: 0.85rem 1rem;
          font-size: 0.68rem;
        }
        .manual-title {
          color: var(--text-dim);
          font-weight: 700;
          display: block;
          margin-bottom: 0.4rem;
        }
        .manual-steps {
          padding-left: 1.25rem;
          color: var(--text-dim);
          line-height: 1.6;
        }
        .manual-steps strong {
          color: var(--text-phosphor);
        }
        .manual-steps code {
          background: #222;
          color: var(--accent-hazard);
          padding: 0.1rem 0.3rem;
        }
        .handshake-feedback {
          border: 1px solid var(--border-tactical);
          padding: 0.85rem 1rem;
          font-size: 0.72rem;
        }
        .feedback-ok {
          background: rgba(74, 246, 38, 0.08);
          border-color: var(--accent-radar);
          color: var(--accent-radar);
        }
        .feedback-err {
          background: rgba(255, 42, 42, 0.08);
          border-color: var(--accent-hazard);
          color: var(--accent-hazard);
        }
        .feedback-hdr {
          font-weight: 700;
          display: block;
        }
        .feedback-sub {
          font-size: 0.68rem;
          color: var(--text-phosphor);
          margin-top: 0.25rem;
        }
        .settings-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          border-top: 1px solid var(--border-tactical);
          padding-top: 1rem;
        }
        .footer-actions-right {
          display: flex;
          align-items: center;
          gap: 0.65rem;
          margin-left: auto;
        }
      `}</style>
    </div>
  );
};
