# Move2Move contributions dashboard

A React + TypeScript dashboard for GitHub organization contributions: contributor rankings, commits, pull requests, reviews, issues, real code churn, UTC activity heatmaps and punchcards, repository filters, and CSV exports.

## Run locally

Use Node.js 22.15+ (Node.js 24 recommended).

```sh
npm install
npm run dev
```

Open http://localhost:3000. Configure the server secrets in your ignored .env file (see [.env.example](./.env.example)):

```env
VITE_GITHUB_ORG=Move2Move
GITHUB_TOKEN=your_github_pat
DASHBOARD_PASSWORD=a_long_random_shared_password
```

Complete the game interaction shown on entry, open **CONFIG**, and enter the shared dashboard password. Use **Test Handshake**, then **Sign In**. The organization is configured by the administrator. **RE-INDEX** refreshes data explicitly.

## Authentication and private data

The administrator supplies one server-side **GITHUB_TOKEN** with access to the organization repositories. Viewers enter the shared **DASHBOARD_PASSWORD** in CONFIG, so their individual GitHub repository permissions do not limit the dashboard. Everyone with the dashboard password can read the allowed telemetry routes for repositories accessible to the administrator’s PAT in the configured organization. Share it only with people authorized to see that data.

The browser sends the password to the same-origin [/api/github](./api/github.ts) proxy in an x-dashboard-password header. The proxy verifies it before making any GitHub request, scopes requests to VITE_GITHUB_ORG, and uses only the server PAT upstream. Missing/incorrect passwords receive 401; missing server configuration receives 503. A browser-supplied GitHub token cannot override the server PAT. Responses are marked private, no-store, and authenticated upstream redirects are rejected.

The password and private dashboard caches live in **sessionStorage**, with an in-memory fallback when storage is unavailable. The GitHub PAT never enters browser storage or application assets. Organization, theme and repository exclusions are non-secret preferences stored in localStorage. Signing out clears the password and private caches; changing the password or organization invalidates caches. Legacy browser PATs are removed on startup. Cached private reports are revalidated against the server before they are restored after reload or switching windows.

Use HTTPS for hosted deployments. Never prefix GITHUB_TOKEN or DASHBOARD_PASSWORD with VITE_; those variables are server-only. Use a long randomly generated dashboard password. Rotate it by changing DASHBOARD_PASSWORD in .env and restarting development, or updating Vercel settings and redeploying. Rotation rejects future API requests with the old password; it cannot revoke data a viewer has already read or exported. GH_TOKEN and VITE_GITHUB_TOKEN are not used.

The claw-machine challenge is a browser interaction, not authentication or an API security boundary. Repository exclusions affect display and scoring; they are not access controls.

For the administrator’s fine-grained token, select the organization as resource owner and grant read access to the selected repositories' Contents, Pull requests, Issues and Metadata, plus organization Members. Organization approval may be required. A classic token needs repo and read:org; authorize it for SAML SSO if your organization requires it. A token only sees resources GitHub permits it to read.

## Metrics and date windows

- Windows cover the trailing 7, 30, 90 or 365 days; ALL includes all fetched history. Changing windows loads the matching fresh cache or starts one sync.
- Commits come from the repository's default branch. Filtering uses the commit's committer timestamp, with author time as fallback. Churn uses GitHub's actual per-commit additions/deletions, never random estimates. The same commit present in two repositories counts in each repository.
- PR statistics use a **creation cohort**: PRs created within the selected window. Merged counts include cohort PRs merged by the sync snapshot. This makes the merge percentage a fraction of the selected PR cohort, rather than a count of every merge occurring in that window. Merged timeline entries use merge time; unmerged entries use creation time.
- Reviews are submitted review records within the window, including reviews on PRs created before the window. Pending reviews are excluded. Issues count issues created in the window, even though GitHub's issues endpoint filters by update time.
- Review participation is the percentage of cohort PRs with at least one submitted review in the window. Multiple reviews of one PR do not inflate this percentage.
- Active contributors have at least one commit, cohort PR, review or issue. Unlinked commit authors are identified by their git author name, which may not match a GitHub account. Display names default to login; member roles are not inferred.
- Heatmap days and punchcard hours use UTC. The organization heatmap counts commit, PR and review events; issues contribute to active days and contributor punchcards.

Raw impact points are:

```text
commits × 3 + merged PRs × 5 + reviews × 4 + issues × 2
+ round((lines added + lines deleted) / 250)
```

Scores are normalized against the highest score in the included repositories (leader = 100). Scores are relative to the current selection, not absolute productivity measurements.

## Completeness, filtering and caching

All list endpoints are paginated. Reviews are fetched for every PR, and commit detail requests supply real churn statistics. Sync processes up to three repositories concurrently, overlapping their commit, PR and issue lists and detail requests. A single shared limit caps actual HTTP requests at four, including response-body reads, so nested workers cannot multiply the request concurrency. This can require many requests for large organizations or ALL history. Quota and permission failures stop the sync visibly rather than silently publishing zero reviews/issues or a partial successful report. GitHub rate-limit headers are displayed; automatic failures do not trigger endless retries. Retry with RE-INDEX after resolving access or quota issues.

Immutable commit statistics are reused in a bounded in-memory cache (up to 2,000 commits) during the browser session. Refreshing or changing date windows can reuse those details while fetching fresh activity lists and reviews. Signing out, clearing private caches or changing the password clears the commit cache. No additional environment variables are needed.

A sync snapshot excludes activity after its start time. A failed refresh preserves the previous report for that same configuration. Changing organization, credentials or window clears the displayed report while the new selection loads. Superseded syncs cannot overwrite a newer selection.

Private caches are separated by organization and date window, expire after 15 minutes, and are invalidated on password changes or sign-out. Repository filters instantly rerun the same aggregator on the full cached raw dataset. All repositories are fetched, so exclusions do **not** save upstream API requests. Manage exclusions through the repository selector; VITE_EXCLUDED_REPOS is not supported.

## Verification

```sh
npm test
npm run build
```

Tests use Node's built-in runner and the installed TypeScript compiler, with mocked GitHub responses and dummy tokens. They cover missing/incorrect dashboard passwords, server-PAT isolation, organization scoping, pagination, failed permissions, deterministic churn, more than 100 activity events, date boundaries, review coverage, superseded syncs, cache isolation/expiry, bounded parallel HTTP requests and commit-stat reuse. No live GitHub requests are made by the tests.

## Deploy to Vercel

Import the repository with the Vite preset. Build with npm run build and publish dist. Set GITHUB_TOKEN and DASHBOARD_PASSWORD as server environment variables and VITE_GITHUB_ORG as the organization. Redeploy after changing environment settings. Give authorized viewers only the dashboard password; keep the PAT private. No separate always-running backend server is required.

[vercel.json](./vercel.json) preserves API routes and routes the SPA to index.html. Development and production use the same proxy handler. The Vite preview command serves static built assets only; use npm run dev or Vercel for working API routes.

## Structure

- [src/App.tsx](./src/App.tsx): dashboard state, sync lifecycle, filters and CSV export.
- [src/services/syncService.ts](./src/services/syncService.ts): window bounds and repository data collection.
- [src/services/githubApi.ts](./src/services/githubApi.ts): typed GitHub requests, pagination and quota headers.
- [src/services/dataAggregator.ts](./src/services/dataAggregator.ts): deterministic scoring and activity summaries.
- [src/services/cacheService.ts](./src/services/cacheService.ts): session dashboard password and scoped cache lifecycle.
- [api/github.ts](./api/github.ts): password-protected, organization-scoped GitHub proxy, shared with Vite development.
- [src/components](./src/components): overview, leaderboard, repository browser, filters and dialogs.
- [tests](./tests): offline regression tests.

The existing [security audit](./sec-audit.md) is a historical report about an earlier architecture; it does not describe the current authentication or caching design.
