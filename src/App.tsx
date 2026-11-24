import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ContributorStats,
  RepositorySummary,
  OrgOverview,
  DateRangeOption,
  SyncStatus,
  DashboardCredentials,
} from './types';
import { cacheService } from './services/cacheService';
import { githubApi, getLatestRateLimit } from './services/githubApi';
import { syncOrganization, filterRepositories } from './services/syncService';
import type { RawSyncData } from './services/dataAggregator';
import { aggregateOrgData } from './services/dataAggregator';
import { Header } from './components/Header';
import { OverviewCards } from './components/OverviewCards';
import { ActivityHeatmap } from './components/ActivityHeatmap';
import { ContributorLeaderboard } from './components/ContributorLeaderboard';
import { ContributorDetailModal } from './components/ContributorDetailModal';
import { RepoBreakdown } from './components/RepoBreakdown';
import { SettingsModal } from './components/SettingsModal';
import { SyncProgressModal } from './components/SyncProgressModal';
import { SecurityGateModal } from './components/SecurityGateModal';

const emptyOrgOverview: OrgOverview = {
  orgName: 'Move2Move',
  totalContributors: 0,
  totalCommits: 0,
  totalPrs: 0,
  totalPrsMerged: 0,
  totalReviews: 0,
  totalIssues: 0,
  totalLinesAdded: 0,
  totalLinesDeleted: 0,
  reviewParticipationRate: 0,
  activeReposCount: 0,
  dailyActivity: []
};

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) in CSV exports.
 * If a value starts with formula triggers (=, +, -, @, \t, \r), prepends a single quote (').
 * Also escapes inner double quotes and encloses the value in quotes.
 */
function sanitizeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '""';
  const str = String(val);
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export const App: React.FC = () => {
  const [credentials, setCredentials] = useState<DashboardCredentials>(() => cacheService.getCredentials());
  const [dateRange, setDateRange] = useState<DateRangeOption>('all');
  const reportScope = `${({ '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days', year: 'Last 365 days', all: 'All time' })[dateRange]} · Default branch · Includes merge commits`;
  const [theme, setTheme] = useState<'dark' | 'light'>(() => cacheService.getTheme());

  // Excluded repos -- client-side filter, persisted to localStorage
  const [excludedRepos, setExcludedRepos] = useState<string[]>(() => cacheService.getExcludedRepos());

  const [rawData, setRawData] = useState<RawSyncData | null>(null);
  const syncGeneration = useRef(0);

  const [selectedContributor, setSelectedContributor] = useState<ContributorStats | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Security Gate / First-Time Captcha
  const [isCaptchaVerified, setIsCaptchaVerified] = useState<boolean>(() => cacheService.isCaptchaVerified());
  const [isSecurityGateOpen, setIsSecurityGateOpen] = useState<boolean>(() => !cacheService.isCaptchaVerified());

  const handleCaptchaVerified = useCallback(() => {
    cacheService.setCaptchaVerified(true);
    setIsCaptchaVerified(true);
    setIsSecurityGateOpen(false);
  }, []);

  const handleOpenSecurityGate = useCallback(() => {
    setIsSecurityGateOpen(true);
  }, []);


  const [syncStatus, setSyncStatus] = useState<SyncStatus>({
    isSyncing: false,
    phase: 'idle',
    currentRepo: '',
    progress: 0,
    rateLimitRemaining: null,
    rateLimitReset: null,
    lastSyncedAt: null,
    errorMessage: null
  });

  const rawRepositories = rawData?.repos || [];
  const allRepoNames = useMemo(() => (rawData?.repos || []).map(r => r.name).sort(), [rawData]);
  const { contributors, repositories, overview } = useMemo(() => {
    if (!rawData) return { contributors: [] as ContributorStats[], repositories: [] as RepositorySummary[], overview: { ...emptyOrgOverview, orgName: credentials.org } };
    return aggregateOrgData(filterRepositories(rawData, excludedRepos), credentials.org);
  }, [rawData, excludedRepos, credentials.org]);

  // Apply theme class to body
  useEffect(() => {
    document.body.classList.toggle('theme-light', theme === 'light');
  }, [theme]);



  const handleTriggerSync = useCallback(async () => {
    if (!credentials.password || !isCaptchaVerified) return;
    const generation = ++syncGeneration.current;
    const isCurrent = () => generation === syncGeneration.current;
    setErrorMessage(null);
    setSyncStatus(prev => ({ ...prev, isSyncing: true, phase: 'members', currentRepo: '', progress: 5, errorMessage: null }));
    try {
      const data = await syncOrganization(credentials, dateRange, (repo, progress) => {
        if (isCurrent()) setSyncStatus(prev => ({ ...prev, phase: 'commits', currentRepo: repo, progress,
          rateLimitRemaining: getLatestRateLimit()?.remaining ?? null }));
      }, isCurrent);
      if (!isCurrent()) return;
      setRawData(data);
      cacheService.saveCachedData(data, credentials.org, dateRange);
      setSyncStatus(prev => ({ ...prev, isSyncing: false, phase: 'done', progress: 100, currentRepo: '',
        lastSyncedAt: new Date().toISOString(), rateLimitRemaining: getLatestRateLimit()?.remaining ?? null }));
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : 'Sync failed';
      setErrorMessage(message);
      setSyncStatus(prev => ({ ...prev, isSyncing: false, phase: 'error', errorMessage: message }));
    }
  }, [credentials, dateRange, isCaptchaVerified]);

  // Exactly one attempt per configuration/window. Failure and empty results do not retrigger it.
  useEffect(() => {
    ++syncGeneration.current;
    setRawData(null);
    setSelectedContributor(null);
    setErrorMessage(null);
    setSyncStatus(prev => ({ ...prev, isSyncing: false, phase: 'idle', progress: 0, lastSyncedAt: null, errorMessage: null }));
    if (!isCaptchaVerified || !credentials.password) return;
    const cached = cacheService.getCachedData(credentials.org, dateRange);
    if (cached) {
      const generation = syncGeneration.current;
      // Revalidate access before restoring private data after a reload or password rotation.
      void githubApi.testConnection(credentials.password, credentials.org).then(() => {
        if (generation !== syncGeneration.current) return;
        setRawData(cached.data);
        setSyncStatus(prev => ({ ...prev, phase: 'done', progress: 100, lastSyncedAt: cached.timestamp }));
      }).catch((error: Error) => {
        if (generation !== syncGeneration.current) return;
        cacheService.clearCache();
        setErrorMessage(error.message);
        setIsSettingsOpen(true);
      });
    } else {
      void handleTriggerSync();
    }
    return () => { ++syncGeneration.current; };
  }, [credentials, dateRange, isCaptchaVerified, handleTriggerSync]);

  const handleToggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    cacheService.setTheme(nextTheme);
  };

  const handleSaveCredentials = (newCreds: DashboardCredentials) => {
    ++syncGeneration.current;
    cacheService.saveCredentials(newCreds);
    setCredentials({ password: newCreds.password.trim(), org: newCreds.org.trim() });
  };

  const handleClearCredentials = () => {
    ++syncGeneration.current;
    cacheService.clearCredentials();
    setCredentials(prev => ({ ...prev, password: '' }));
  };

  // --- Repo Exclusion Handlers ---

  const handleToggleRepoExclusion = useCallback((repoName: string) => {
    setExcludedRepos((prev) => {
      const lower = repoName.trim().toLowerCase();
      const isCurrentlyExcluded = prev.some((r) => r.trim().toLowerCase() === lower);
      let next: string[];
      if (isCurrentlyExcluded) {
        next = prev.filter((r) => r.trim().toLowerCase() !== lower);
      } else {
        next = [...prev, repoName.trim()];
      }
      cacheService.saveExcludedRepos(next);
      return next;
    });
  }, []);

  const handleSetAllReposIncluded = useCallback(() => {
    setExcludedRepos([]);
    cacheService.saveExcludedRepos([]);
  }, []);

  const handleSetAllReposExcluded = useCallback(() => {
    const all = rawRepositories.map((r) => r.name);
    setExcludedRepos(all);
    cacheService.saveExcludedRepos(all);
  }, [rawRepositories]);

  const handleExportCsv = () => {
    if (contributors.length === 0) return;

    const headers = [
      'Rank',
      'Handle',
      'Name',
      'Role',
      'Impact Score',
      'Commits',
      'PRs Merged',
      'PRs Created',
      'Code Reviews',
      'Lines Added',
      'Lines Deleted',
      'Active Days',
      'Primary Repositories'
    ].map(sanitizeCsvCell);

    const rows = contributors.map((c) => [
      sanitizeCsvCell(c.rank),
      sanitizeCsvCell(`@${c.login}`),
      sanitizeCsvCell(c.name),
      sanitizeCsvCell(c.role),
      sanitizeCsvCell(c.impactScore),
      sanitizeCsvCell(c.commitsCount),
      sanitizeCsvCell(c.prsMerged),
      sanitizeCsvCell(c.prsCreated),
      sanitizeCsvCell(c.reviewsCount),
      sanitizeCsvCell(c.linesAdded),
      sanitizeCsvCell(c.linesDeleted),
      sanitizeCsvCell(c.activeDays),
      sanitizeCsvCell(c.repositories.map((r) => r.name).join(', '))
    ]);

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `Move2Move_contributions_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="app-tactical-root">
      {/* Tactical HUD Header */}
      <Header
        orgName={credentials.org || 'Move2Move'}
        dateRange={dateRange}
        onChangeDateRange={setDateRange}
        syncStatus={syncStatus}
        onTriggerSync={handleTriggerSync}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onExportCsv={handleExportCsv}
        isSignedIn={Boolean(credentials.password)}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        allRepoNames={allRepoNames}
        excludedRepos={excludedRepos}
        onToggleRepoExclusion={handleToggleRepoExclusion}
        onIncludeAllRepos={handleSetAllReposIncluded}
        onExcludeAllRepos={handleSetAllReposExcluded}
      />

      {/* Main Tactical Canvas */}
      <main className="container main-tactical-content">
        {/* Dashboard Sign-In Banner (Only if neither password nor server proxy is available) */}
        {!credentials.password && (
          <div className="tactical-unconfigured-banner font-mono">
            <div className="unconfigured-left">
              <span className="unconfigured-tag">[ RESTRICTED_ACCESS // PASSWORD_REQUIRED ]</span>
              <p className="unconfigured-text">
                Move2Move organization repositories are private. Enter the shared dashboard password in CONFIG. Repository data is fetched using the administrator’s server-side GitHub token.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              className="btn-tactical btn-tactical-hazard unconfigured-btn"
            >
              [ SIGN IN ]
            </button>
          </div>
        )}

        {/* Error Alert Bar */}
        {errorMessage && (
          <div className="tactical-error-banner font-mono">
            <span className="error-prefix">[ CRITICAL_ALERT // API_ERROR ]</span>
            <span className="error-body">{errorMessage}</span>
            <div className="error-ctrls">
              <button
                type="button"
                onClick={() => setIsSettingsOpen(true)}
                className="btn-tactical btn-tactical-hazard"
              >
                [OPEN_CONFIG]
              </button>
              <button
                type="button"
                onClick={() => setErrorMessage(null)}
                className="btn-tactical"
              >
                [DISMISS]
              </button>
            </div>
          </div>
        )}

        {/* 1. Diagnostics: Overview Metrics Modules */}
        <OverviewCards overview={overview} />

        {/* 2. Temporal Matrix: Organization Heatmap */}
        <ActivityHeatmap dailyActivity={overview.dailyActivity} />

        {/* 3. Personnel: Contributor Leaderboard Dossier */}
        <ContributorLeaderboard
          contributors={contributors}
          onSelectContributor={(c) => setSelectedContributor(c)}
        />

        {/* 4. Inventory: Repositories Directory */}
        <RepoBreakdown repositories={repositories} reportScope={reportScope} />
      </main>

      {/* Tactical Sub-Footer */}
      <footer className="tactical-footer font-mono">
        <div className="hazard-stripe" />
        <div className="container footer-content-row">
          <div className="footer-meta-left">
            <span className="footer-sys">[ MOVE2MOVE_TELEMETRY_ENGINE // REV_2.4 ]</span>
            <span className="footer-class">[ CLASSIFICATION: PRIVATE // PROTOCOL: GITHUB_REST_V3 ]</span>
          </div>
          <div className="footer-meta-right">
            <button
              type="button"
              onClick={handleOpenSecurityGate}
              className="footer-link-tactical"
              title="Identity & Hardware Security Gateway (Poké Claw Captcha)"
            >
              {isCaptchaVerified ? '[SECURITY: VERIFIED]' : '[SECURITY: GATE_ACTIVE]'}
            </button>
            <span className="footer-pipe">|</span>
            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              className="footer-link-tactical"
            >
              [CONFIG]
            </button>
            <span className="footer-pipe">|</span>
            <button
              type="button"
              onClick={handleToggleTheme}
              className="footer-link-tactical"
            >
              {theme === 'dark' ? '[THEME: LIGHT]' : '[THEME: DARK]'}
            </button>
            <span className="footer-pipe">|</span>
            <span className="footer-status-tag">[STATUS: ONLINE]</span>
          </div>
        </div>
      </footer>

      {/* First-Time Access Control Security Gate (Claw Machine Captcha) */}
      <SecurityGateModal
        isOpen={isSecurityGateOpen}
        onVerified={handleCaptchaVerified}
        onDismiss={isCaptchaVerified ? () => setIsSecurityGateOpen(false) : undefined}
        allowBypass={isCaptchaVerified}
      />

      {/* Declassified Contributor Dossier Modal */}
      {selectedContributor && (
        <ContributorDetailModal
          reportScope={reportScope}
          contributor={
            contributors.find((c) => c.login.toLowerCase() === selectedContributor.login.toLowerCase()) ||
            selectedContributor
          }
          onClose={() => setSelectedContributor(null)}
        />
      )}

      {/* Settings Modal */}
      {isSettingsOpen && (
        <SettingsModal
          initialCredentials={credentials}
          onSave={handleSaveCredentials}
          onClear={handleClearCredentials}
          onClose={() => setIsSettingsOpen(false)}
        />
      )}

      {/* Syncing Modal */}
      <SyncProgressModal status={syncStatus} />


      <style>{`
        .app-tactical-root {
          min-height: 100vh;
          display: flex;
          flex-direction: column;
        }
        .main-tactical-content {
          flex: 1;
        }
        .tactical-unconfigured-banner {
          margin: 1.5rem 0 0.5rem 0;
          background: var(--bg-panel);
          border: 1px solid var(--accent-hazard);
          border-left-width: 4px;
          padding: 1.25rem 1.5rem;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 1.5rem;
          max-width: 100%;
          box-sizing: border-box;
        }
        .unconfigured-left {
          flex: 1;
          min-width: 0;
        }
        .unconfigured-tag {
          color: var(--accent-hazard);
          font-weight: 700;
          font-size: 0.85rem;
          display: block;
          margin-bottom: 0.35rem;
        }
        .unconfigured-text {
          font-size: 0.78rem;
          color: var(--text-dim);
          line-height: 1.5;
          margin: 0;
        }
        .unconfigured-btn {
          white-space: nowrap;
          padding: 0.6rem 1.2rem;
        }
        .tactical-error-banner {
          margin: 1.25rem 0 0.5rem 0;
          background: var(--bg-panel);
          border: 1px solid var(--accent-hazard);
          border-left-width: 4px;
          padding: 0.85rem 1.25rem;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 1rem;
          font-size: 0.72rem;
          max-width: 100%;
          box-sizing: border-box;
        }
        .error-prefix {
          color: var(--accent-hazard);
          font-weight: 700;
        }
        .error-body {
          color: var(--text-phosphor);
          flex: 1;
          min-width: 0;
          word-break: break-word;
        }
        .error-ctrls {
          display: flex;
          gap: 0.5rem;
          flex-wrap: wrap;
        }
        .tactical-footer {
          border-top: 1px solid var(--border-tactical);
          background: var(--bg-panel);
          margin-top: auto;
          width: 100%;
          max-width: 100%;
          box-sizing: border-box;
        }
        .footer-content-row {
          padding: 1.5rem 0;
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 1rem;
          font-size: 0.68rem;
        }
        .footer-meta-left {
          display: flex;
          flex-direction: column;
          gap: 0.2rem;
        }
        .footer-sys {
          color: var(--text-phosphor);
          font-weight: 700;
        }
        .footer-class {
          color: var(--text-ghost);
        }
        .footer-meta-right {
          display: flex;
          align-items: center;
          gap: 0.65rem;
          flex-wrap: wrap;
        }
        .footer-link-tactical {
          background: transparent;
          border: none;
          color: var(--text-dim);
          font-family: var(--font-mono);
          font-size: 0.68rem;
          cursor: pointer;
        }
        .footer-link-tactical:hover {
          color: var(--accent-hazard);
        }
        .footer-pipe {
          color: var(--text-ghost);
        }
        .footer-status-tag {
          color: var(--accent-radar);
          font-weight: 700;
        }

        @media (max-width: 768px) {
          .tactical-unconfigured-banner {
            padding: 0.85rem 1rem;
            gap: 1rem;
          }
          .tactical-error-banner {
            padding: 0.75rem 1rem;
            gap: 0.75rem;
          }
          .footer-content-row {
            flex-direction: column;
            align-items: flex-start;
            gap: 0.75rem;
            padding: 1rem 0;
          }
        }
      `}</style>
    </div>
  );
};
