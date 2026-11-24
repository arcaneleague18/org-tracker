import {
  ContributorStats,
  OrgOverview,
  RepositorySummary,
  DailyActivityPoint,
  PunchcardSlot,
  ActivityEvent,
  RepoContribution
} from '../types';
import { RawMember, RawRepo, RawCommit, RawPull, RawReview, RawIssue } from './githubApi';

export interface RawSyncData {
  members: RawMember[];
  repos: RawRepo[];
  commitsByRepo: Record<string, RawCommit[]>;
  pullsByRepo: Record<string, RawPull[]>;
  reviewsByRepoPull: Record<string, RawReview[]>;
  issuesByRepo: Record<string, RawIssue[]>;
}

interface RepoStatRecord {
  name: string;
  commits: number;
  prs: number;
  prsMerged: number;
  prsClosed: number;
  reviews: number;
  issues: number;
  linesAdded: number;
  linesDeleted: number;
  linesChanged: number;
}

interface ContributorRecord {
  login: string;
  name: string;
  avatarUrl: string;
  profileUrl: string;
  commitsCount: number;
  prsCreated: number;
  prsMerged: number;
  prsClosed: number;
  reviewsCount: number;
  issuesCount: number;
  linesAdded: number;
  linesDeleted: number;
  activeDates: Set<string>;
  repos: Map<string, RepoStatRecord>;
  events: ActivityEvent[];
  punchcard: Record<string, { count: number; dates: Set<string> }>;
  activityByDate: Record<string, number>;
}

/**
 * Safely parses an untrusted raw date string or timestamp.
 * If raw is missing, malformed, or yields an Invalid Date (NaN timestamp),
 * it returns fallbackDate (defaults to current Date).
 */
export function parseSafeDate(raw: unknown, fallbackDate: Date = new Date()): Date {
  if (!raw) return fallbackDate;
  if (raw instanceof Date) {
    return isNaN(raw.getTime()) ? fallbackDate : raw;
  }
  if (typeof raw === 'number') {
    const d = new Date(raw);
    return isNaN(d.getTime()) ? fallbackDate : d;
  }
  if (typeof raw !== 'string') return fallbackDate;
  const trimmed = raw.trim();
  if (!trimmed) return fallbackDate;
  const parsed = new Date(trimmed);
  return isNaN(parsed.getTime()) ? fallbackDate : parsed;
}

export function aggregateOrgData(data: RawSyncData, orgName: string): {
  contributors: ContributorStats[];
  repositories: RepositorySummary[];
  overview: OrgOverview;
} {
  const contributorMap = new Map<string, ContributorRecord>();

  const getOrCreateRepoStat = (ctor: ContributorRecord, repoName: string): RepoStatRecord => {
    let stat = ctor.repos.get(repoName);
    if (!stat) {
      stat = {
        name: repoName,
        commits: 0,
        prs: 0,
        prsMerged: 0,
        prsClosed: 0,
        reviews: 0,
        issues: 0,
        linesAdded: 0,
        linesDeleted: 0,
        linesChanged: 0
      };
      ctor.repos.set(repoName, stat);
    }
    return stat;
  };

  const getOrCreateContributor = (login: string, avatarUrl?: string, htmlUrl?: string): ContributorRecord => {
    const key = login.toLowerCase();
    let ctor = contributorMap.get(key);
    if (!ctor) {
      ctor = {
        login,
        name: login,
        avatarUrl: avatarUrl || `https://github.com/${login}.png`,
        profileUrl: htmlUrl || `https://github.com/${login}`,
        commitsCount: 0,
        prsCreated: 0,
        prsMerged: 0,
        prsClosed: 0,
        reviewsCount: 0,
        issuesCount: 0,
        linesAdded: 0,
        linesDeleted: 0,
        activeDates: new Set<string>(),
        repos: new Map<string, RepoStatRecord>(),
        events: [],
        punchcard: {},
        activityByDate: {}
      };
      contributorMap.set(key, ctor);
    }
    return ctor;
  };

  // Initialize from org members
  for (const member of data.members) {
    getOrCreateContributor(member.login, member.avatar_url, member.html_url);
  }

  const orgDailyMap: Record<string, { commits: number; prs: number; reviews: number }> = {};

  const recordDailyPoint = (dateStr: string, type: 'commits' | 'prs' | 'reviews') => {
    if (!orgDailyMap[dateStr]) {
      orgDailyMap[dateStr] = { commits: 0, prs: 0, reviews: 0 };
    }
    orgDailyMap[dateStr][type]++;
  };

  // 1. Process Commits
  for (const [repoName, commits] of Object.entries(data.commitsByRepo)) {
    for (const c of commits) {
      const authorLogin = c.author?.login || c.commit?.author?.name || c.commit?.committer?.name || 'unknown';
      const ctor = getOrCreateContributor(
        authorLogin,
        c.author?.avatar_url,
        c.author ? `https://github.com/${c.author.login}` : undefined
      );

      ctor.commitsCount++;
      if (!c.stats) throw new Error('Missing commit statistics for ' + c.sha);
      const added = c.stats.additions;
      const deleted = c.stats.deletions;
      ctor.linesAdded += added;
      ctor.linesDeleted += deleted;

      const fallbackCommitDate = parseSafeDate(c.commit?.committer?.date, new Date());
      const dateObj = parseSafeDate(c.commit?.committer?.date, parseSafeDate(c.commit?.author?.date, fallbackCommitDate));
      const dateStr = dateObj.toISOString().split('T')[0];
      ctor.activeDates.add(dateStr);
      ctor.activityByDate[dateStr] = (ctor.activityByDate[dateStr] || 0) + 1;
      recordDailyPoint(dateStr, 'commits');

      const repoStat = getOrCreateRepoStat(ctor, repoName);
      repoStat.commits++;
      repoStat.linesAdded += added;
      repoStat.linesDeleted += deleted;
      repoStat.linesChanged += added + deleted;

      {
        const rawMessage = c.commit?.message || 'Commit';
        ctor.events.push({
          id: `commit-${repoName}-${c.sha}`,
          type: 'commit',
          title: rawMessage.split('\n')[0] || 'Commit',
          repo: repoName,
          timestamp: dateObj.toLocaleDateString(),
          isoDate: dateObj.toISOString(),
          dateStr,
          dayOfWeek: dateObj.getUTCDay(),
          hour: dateObj.getUTCHours(),
          url: c.html_url
        });
      }
    }
  }

  // 2. Process Pull Requests
  for (const [repoName, pulls] of Object.entries(data.pullsByRepo)) {
    for (const pr of pulls) {
      if (!pr.user) continue;
      const ctor = getOrCreateContributor(pr.user.login, pr.user.avatar_url, `https://github.com/${pr.user.login}`);

      ctor.prsCreated++;
      if (pr.merged_at) {
        ctor.prsMerged++;
      } else if (pr.closed_at) {
        ctor.prsClosed++;
      }

      const dateObj = parseSafeDate(pr.merged_at || pr.created_at);
      const dateStr = dateObj.toISOString().split('T')[0];
      ctor.activeDates.add(dateStr);
      ctor.activityByDate[dateStr] = (ctor.activityByDate[dateStr] || 0) + 1;
      recordDailyPoint(dateStr, 'prs');

      const repoStat = getOrCreateRepoStat(ctor, repoName);
      repoStat.prs++;
      if (pr.merged_at) {
        repoStat.prsMerged++;
      } else if (pr.closed_at) {
        repoStat.prsClosed++;
      }

      {
        ctor.events.push({
          id: `pr-${repoName}-${pr.number}`,
          type: pr.merged_at ? 'pr_merged' : 'pr_opened',
          title: `${pr.merged_at ? 'Merged' : 'Opened'} PR #${pr.number}: ${pr.title || 'Untitled'}`,
          repo: repoName,
          timestamp: dateObj.toLocaleDateString(),
          isoDate: dateObj.toISOString(),
          dateStr,
          dayOfWeek: dateObj.getUTCDay(),
          hour: dateObj.getUTCHours(),
          url: pr.html_url
        });
      }
    }
  }

  // 3. Process Reviews
  for (const [key, reviews] of Object.entries(data.reviewsByRepoPull)) {
    const repoName = key.split(':')[0] || 'repo';
    for (const rev of reviews) {
      if (!rev.user) continue;
      const ctor = getOrCreateContributor(rev.user.login);
      ctor.reviewsCount++;

      const dateObj = parseSafeDate(rev.submitted_at);
      const dateStr = dateObj.toISOString().split('T')[0];
      ctor.activeDates.add(dateStr);
      ctor.activityByDate[dateStr] = (ctor.activityByDate[dateStr] || 0) + 1;
      recordDailyPoint(dateStr, 'reviews');

      const repoStat = getOrCreateRepoStat(ctor, repoName);
      repoStat.reviews++;

      {
        ctor.events.push({
          id: `rev-${rev.id}`,
          type: 'review',
          title: `Reviewed code on ${repoName} (${(rev.state || 'submitted').toLowerCase()})`,
          repo: repoName,
          timestamp: dateObj.toLocaleDateString(),
          isoDate: dateObj.toISOString(),
          dateStr,
          dayOfWeek: dateObj.getUTCDay(),
          hour: dateObj.getUTCHours()
        });
      }
    }
  }

  // 4. Process Issues
  for (const [repoName, issues] of Object.entries(data.issuesByRepo)) {
    for (const iss of issues) {
      if (!iss.user) continue;
      const ctor = getOrCreateContributor(iss.user.login);
      ctor.issuesCount++;

      const dateObj = parseSafeDate(iss.created_at);
      const dateStr = dateObj.toISOString().split('T')[0];
      ctor.activeDates.add(dateStr);
      ctor.activityByDate[dateStr] = (ctor.activityByDate[dateStr] || 0) + 1;

      const repoStat = getOrCreateRepoStat(ctor, repoName);
      repoStat.issues++;

      {
        ctor.events.push({
          id: `iss-${repoName}-${iss.number}`,
          type: 'issue',
          title: `Created Issue #${iss.number}: ${iss.title || 'Untitled'}`,
          repo: repoName,
          timestamp: dateObj.toLocaleDateString(),
          isoDate: dateObj.toISOString(),
          dateStr,
          dayOfWeek: dateObj.getUTCDay(),
          hour: dateObj.getUTCHours()
        });
      }
    }
  }

  // Convert map to array and calculate impact scores
  const contributorsList: ContributorStats[] = Array.from(contributorMap.values()).map((c) => {
    c.punchcard = {};
    for (const event of c.events) {
      if (event.dayOfWeek === undefined || event.hour === undefined || !event.dateStr) continue;
      const key = event.dayOfWeek + '-' + event.hour;
      const slot = c.punchcard[key] ||= { count: 0, dates: new Set<string>() };
      slot.count++;
      slot.dates.add(event.dateStr);
    }
    const punchcardSlots: PunchcardSlot[] = [];
    for (let day = 0; day < 7; day++) {
      for (let hour = 0; hour < 24; hour++) {
        const slotData = c.punchcard[`${day}-${hour}`];
        const count = slotData ? slotData.count : 0;
        const dates = slotData ? Array.from(slotData.dates).sort() : [];
        punchcardSlots.push({ day, hour, count, dates });
      }
    }

    const reposList: RepoContribution[] = Array.from(c.repos.values());

    // Calculate raw impact
    const rawScore =
      c.commitsCount * 3 +
      c.prsMerged * 5 +
      c.reviewsCount * 4 +
      c.issuesCount * 2 +
      Math.round((c.linesAdded + c.linesDeleted) / 250);

    // Sort recent activity newest first
    const sortedActivity = [...c.events].sort((a, b) => {
      const timeA = a.isoDate ? new Date(a.isoDate).getTime() : new Date(a.timestamp).getTime();
      const timeB = b.isoDate ? new Date(b.isoDate).getTime() : new Date(b.timestamp).getTime();
      return (isNaN(timeB) ? 0 : timeB) - (isNaN(timeA) ? 0 : timeA);
    });

    return {
      login: c.login,
      name: c.name,
      avatarUrl: c.avatarUrl,
      profileUrl: c.profileUrl,
      role: 'Member',
      commitsCount: c.commitsCount,
      prsCreated: c.prsCreated,
      prsMerged: c.prsMerged,
      prsClosed: c.prsClosed,
      reviewsCount: c.reviewsCount,
      issuesCount: c.issuesCount,
      linesAdded: c.linesAdded,
      linesDeleted: c.linesDeleted,
      impactScore: rawScore,
      rank: 0,
      activeDays: c.activeDates.size,
      repositories: reposList.sort((a, b) => b.commits - a.commits),
      recentActivity: sortedActivity,
      punchcard: punchcardSlots,
      activityByDate: c.activityByDate
    };
  });

  // Sort by impact score and normalize
  contributorsList.sort((a, b) => b.impactScore - a.impactScore);
  const maxScore = contributorsList[0]?.impactScore || 1;

  contributorsList.forEach((c, idx) => {
    c.rank = idx + 1;
    // Normalize impact score to 0 - 100 with 1 decimal place
    c.impactScore = Number(((c.impactScore / maxScore) * 100).toFixed(1));
  });

  // Build repository summaries
  const repositoriesList: RepositorySummary[] = data.repos.map((r) => {
    const repoCommits = data.commitsByRepo[r.name] || [];
    const repoPulls = data.pullsByRepo[r.name] || [];

    const committers = new Map<string, { login: string; commits: number }>();
    for (const c of repoCommits) {
      const login = c.author?.login || c.commit?.author?.name || c.commit?.committer?.name || 'unknown';
      const key = login.toLowerCase();
      const entry = committers.get(key) || { login, commits: 0 };
      entry.commits++;
      committers.set(key, entry);
    }

    // Retain every contributor, including ties at the old three-person cutoff.
    const topContributors = Array.from(committers.values())
      .sort((a, b) => b.commits - a.commits || a.login.localeCompare(b.login));

    return {
      name: r.name,
      isPrivate: r.private,
      description: r.description,
      language: r.language,
      stars: r.stargazers_count,
      forks: r.forks_count,
      updatedAt: r.updated_at,
      commitsCount: repoCommits.length,
      prsCount: repoPulls.length,
      topContributors
    };
  });

  // Daily activity sorted by date
  const sortedDates = Object.keys(orgDailyMap).sort();
  const dailyActivityPoints: DailyActivityPoint[] = sortedDates.map((date) => {
    const pt = orgDailyMap[date];
    return {
      date,
      commits: pt.commits,
      prs: pt.prs,
      reviews: pt.reviews,
      total: pt.commits + pt.prs + pt.reviews
    };
  });

  // Total sums
  const totalCommits = contributorsList.reduce((acc, c) => acc + c.commitsCount, 0);
  const totalPrs = contributorsList.reduce((acc, c) => acc + c.prsCreated, 0);
  const totalPrsMerged = contributorsList.reduce((acc, c) => acc + c.prsMerged, 0);
  const totalReviews = contributorsList.reduce((acc, c) => acc + c.reviewsCount, 0);
  const totalIssues = contributorsList.reduce((acc, c) => acc + c.issuesCount, 0);
  const totalLinesAdded = contributorsList.reduce((acc, c) => acc + c.linesAdded, 0);
  const totalLinesDeleted = contributorsList.reduce((acc, c) => acc + c.linesDeleted, 0);
  const activeContributors = contributorsList.filter((c) => c.activeDays > 0).length;

  const reviewedPrs = Object.entries(data.pullsByRepo).reduce((sum, [repo, pulls]) =>
    sum + pulls.filter(pr => (data.reviewsByRepoPull[repo + ':' + pr.number] || []).length > 0).length, 0);
  const reviewParticipation = totalPrs > 0 ? Math.round(reviewedPrs / totalPrs * 100) : 0;

  const overview: OrgOverview = {
    orgName,
    totalContributors: activeContributors,
    totalCommits,
    totalPrs,
    totalPrsMerged,
    totalReviews,
    totalIssues,
    totalLinesAdded,
    totalLinesDeleted,
    reviewParticipationRate: reviewParticipation,
    activeReposCount: repositoriesList.length,
    dailyActivity: dailyActivityPoints
  };

  return {
    contributors: contributorsList.filter(c => c.activeDays > 0),
    repositories: repositoriesList,
    overview
  };
}
