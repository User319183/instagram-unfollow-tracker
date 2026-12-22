# Instagram Unfollow Tracker

A Tampermonkey userscript that shows who unfollowed you on Instagram, and lets you look up other public accounts too. It talks to Instagram's own web endpoints and watches Instagram's requests so it can keep up when headers and tokens change.

**Author:** [Sathvik Sridar](https://github.com/User319183)

---

## Features

- **API-first, no dialogs** — talks directly to Instagram's private web endpoints. No popup dialogs, no simulated clicks.
- **Live header capture** — hooks Instagram's own `fetch` and XHR requests at `document-start` to grab `X-IG-WWW-Claim`, `X-Bloks-Version-Id`, `X-ASBD-ID` and friendship cursors as Instagram uses them. Falls back to sensible defaults if nothing has been captured yet.
- **Look up other accounts** — enter any public username to see their unfollowers/fans (people they follow who don't follow back, and vice versa). Other people's private accounts usually can't be read because Instagram restricts that to the account owner.
- **Detects new unfollowers** — compares each scan to the last one and flags new non-follow-backs; the first scan is just a baseline.
- **Activity log** — records true unfollow events (people who were in the previous followers list and aren't in the new one).
- **Toast notifications** — on-screen alerts when someone unfollows you (capped at a few toasts per scan).
- **Works from any page** — feed, explore, DMs, profile. It only needs the `ds_user_id` and `csrftoken` cookies.
- **Auto-scan** — scans your own account shortly after load and then every 15 minutes while the tab is open (10-minute cooldown between automatic scans).
- **Dark panel UI** — floating button with badge count, stats cards, tabs for Overview / Unfollowers / Fans / Activity, and a recent-accounts dropdown.
- **Export** — copy, CSV, or TXT export of unfollowers and fans.

## Installation

1. Install **[Tampermonkey](https://www.tampermonkey.net/)** for your browser.
2. Download [`instagram-unfollow-tracker.user.js`](instagram-unfollow-tracker.user.js).
3. Drag the file onto any browser tab. Tampermonkey will prompt to install.
4. Navigate to [instagram.com](https://www.instagram.com). The floating button appears in the bottom-right corner.

## How It Works

### API Interception

At `document-start` the script wraps `window.fetch` (and `XMLHttpRequest.open` / `setRequestHeader`) before Instagram's own code loads. Whenever Instagram sends a request with `X-IG-WWW-Claim`, `X-Bloks-Version-Id`, or `X-ASBD-ID`, the script saves those values to `sessionStorage`. It also reads `www_claim` from the initial page data and picks up the `max_id` cursor from friendship URLs. Errors while capturing are ignored so Instagram's requests are never affected.

### Looking Up Accounts

Looking up a username tries several methods in order, moving on whenever one fails:

1. `/api/v1/fbsearch/account_serp/?query=<username>` (the current web account search)
2. `/api/v1/users/web_profile_info/?username=<username>`
3. Fetching the profile page HTML and reading the profile id from Instagram's page props (`page_id: profilePage_<id>` / `PolarisProfilePostsTabRoot` props)
4. Old topsearch, `?__a=1&__d=dis` profile JSON, usernameinfo, and `/embed/` page scraping fallbacks

A single 404 or empty response is not treated as "user doesn't exist" — the script keeps trying the remaining methods. A profile is only rejected as not found if every method fails.

### Scan Flow

1. Read `ds_user_id` and `csrftoken` from cookies, and the target's numeric id.
2. Fetch the target's following list from `/api/v1/friendships/{userId}/following/`.
3. Fetch the target's followers list from `/api/v1/friendships/{userId}/followers/`.
   - For your own account, Instagram returns stable opaque cursors, so pages are fetched 100 at a time.
   - For other accounts, Instagram uses numeric offsets over a ranking that shuffles slightly between requests. To avoid duplicate/skipped users, the script slides an overlapping window forward (half a page at a time) and unions the results.
4. Compute **Unfollowers** — people the target follows who don't follow them back.
5. Compute **Fans** — people who follow the target but aren't followed back.
6. Compare against the previous scan: flag new unfollowers (skipped on the first scan) and log true unfollow events from people who disappeared from the followers list.
7. Save data under the target's account id, update the badge/toasts, and re-render the panel.

### Rate Limiting

Requests between pages are delayed with jitter: roughly 600–900 ms for the first few pages and 1.1–1.65 s after that, with a 1.2–1.8 s pause between the following and followers lists. Transient 429/5xx/network failures are retried a couple of times with backoff (honoring `Retry-After` when present). Automatic scans wait for a 10-minute cooldown; manual scans can be started any time but only one scan runs at once.

Scanning other accounts makes more requests than scanning your own because of the overlapping windows, so large accounts can take a while.

## Architecture

```
document-start hook
       │
       ▼
 wrap fetch + XHR ──── save WWW-Claim / Bloks / ASBD-ID / cursor ──── sessionStorage
       │
       ▼
 DOMContentLoaded ──── inject styles, floating button, panel
       │
       ▼
 auto-scan (8–12s after load, then every 15m) / manual scan
       │
       ▼
 resolve username ──── account_serp / web_profile_info / profile HTML / fallbacks
       │
       ▼
 paginate friendships ──── following[] + followers[]
       │
       ▼
 diff ──── unfollowers[], fans[], newUnfollowers[], log
       │
       ▼
 render panel + badge + toasts
```

## Security & Privacy

- All data stays in your browser's `sessionStorage`, keyed per account (`igt_v3_data_<userId>`, plus `igt_v3_meta` and `igt_v3_recent`). Nothing is sent to any third party.
- The script only talks to `instagram.com` — the same domain you're already authenticated to.
- `ds_user_id` and `csrftoken` are read from cookies and used only in requests to Instagram.
- Open source. Read every line. There is no obfuscation.

## Limitations

- Requires Tampermonkey (or an equivalent userscript manager).
- Instagram changes endpoints, headers, and page HTML regularly. The capture/fallback system handles a lot of it, but lookups or scans can still break when Instagram retires a surface.
- Private accounts that aren't yours are subject to Instagram's restrictions, so follower/following lists for them may be blocked or fail.
- Other-account scans use overlapping pagination windows and therefore make more requests and take longer than your own scan. There is a safety cap of 5,000 requests and a 50,000 offset limit.
- Data is stored in `sessionStorage`, so it is per-tab and disappears when the tab is closed. Auto-scan only runs while an Instagram tab is open.
- Not a mobile app. Browser-only.

## Changelog

### v1.5

- Fixed looking up other accounts with a full fallback chain: `/api/v1/fbsearch/account_serp/` → `web_profile_info` → profile page HTML (`page_id: profilePage_<id>` / `PolarisProfilePostsTabRoot` props) → topsearch → profile JSON → `usernameinfo` → `/embed/`. Sends default `X-IG-WWW-Claim`, `X-ASBD-ID`, and `X-Requested-With` headers, validates usernames, and reports clearer errors instead of claiming "not found" on a single failed endpoint.
- Fixed lookups for usernames containing periods a 404/empty response from `web_profile_info` no longer aborts the lookup.
- Fixed inaccurate Unfollowers/Fans for other accounts: other users' lists use unstable numeric-offset pagination, which duplicated and skipped entries. Scans of other accounts now slide an overlapping window forward and union/dedupe results. Your own account still uses stable cursors.
- Live header capture now also inspects `Request`/`Headers` objects and XHR traffic, and capture errors can no longer interfere with Instagram's own `fetch()` calls.
- Hardened pagination: retries transient 429/5xx responses, guards against repeated cursors, validates response shapes instead of treating a changed API response as an empty list, and aborts instead of saving partial data past the page cap.
- Fixed scan diffing: first scan is treated as a baseline (doesn't flag everyone as NEW), list comparisons use Sets instead of repeated `indexOf` scans, duplicates are removed, and the activity log is capped at 500 entries.
- Fixed auto-scan clobbering the account you're currently viewing, added the recurring 15-minute scan, and prevented concurrent scans. Switching accounts or tabs mid-scan no longer leaves the scan button stuck.
- Recent accounts now remember private/follow state, tabs reset correctly when switching accounts, and all usernames/log messages are HTML-escaped. Toasts stack instead of overlapping, and copy has a clipboard fallback.

### v1.4

- Reworked relationship definitions so each tab has a clear, accurate meaning:
  - **Unfollowers** — people you follow who don't follow you back.
  - **Fans** — people who follow you but you don't follow back.
  - **Overview** — shows total following, total followers, and unfollower count; also highlights new unfollowers since the last scan.
  - **Activity** — logs true unfollow events (people who used to follow you and stopped) with timestamps.
- Badge count now reflects new unfollowers (people you follow who don't follow you back and weren't on the prior scan's list).
- Split the old single "Not Following Back" list into separate **Unfollowers** and **Fans** tabs with independent export buttons.
- Fixed an issue where the previous tab could appear empty for accounts that follow mostly mutual users.

### v1.3

- Increased page size from 50 to 100 users per page to reduce request count.
- Reduced per-page delays to 600 ms early and 1.1 s later with stronger jitter.
- Reduced delay between following and followers scans from 2.5 s to 1.2 s.
- Sped up progress bar tick to match faster pagination.

### v1.2

- Replaced the GraphQL `query_hash` scan path with Instagram's current `api/v1/friendships/{userId}/following/` and `.../followers/` endpoints.
- Replaced the query-hash capture logic with live capture of `X-IG-WWW-Claim`, outgoing `X-Bloks-Version-Id`, and `next_max_id` cursors.
- Improved error parsing for `status: "fail"`, `checkpoint_url`, `login_required`, and rate-limit responses so the user sees meaningful messages instead of raw HTTP codes.
- Added header sanity checks before scan: verifies `ds_user_id` and `csrftoken` cookies are present.
- Made the scan progress bar driven by actual pagination progress instead of a fixed timer.
- Version reset to 1.2 to reflect public release numbering (third public update).

### v1.1

- Fixed user lookup failing with "429 / blocked" error by adding a search API fallback (`searchUserFallback`) that hits Instagram's topsearch endpoint when the profile API is rate-limited.
- Rewrote HTML profile scraper (`scrapeProfilePage`) to handle modern Instagram pages that no longer include `window._sharedData` or `window.__initialDataLoaded`. Now extracts from `window.__additionalDataLoaded`, structured `ld+json` tags, and more robust script scanning.
- Added jittered delays between paginated API calls and a 1200ms delay before fallback scraping to reduce rate-limit triggering.
- Switched to `sessionStorage` (per-account keys) instead of `localStorage` to prevent data leaking across Instagram accounts.
- Added recent-user lookup history for quick re-scanning.

### v1.0

- Initial public release.
- Live GraphQL hash capture via `fetch` interception.
- Self-healing fallback chain with hardcoded hashes.
- Glass-panel UI with toast notifications, dark stats cards, and floating action button.
- Auto-scan on load with 10-minute cooldown.
- Direct API pagination for following and followers lists.

## Disclaimer

This project is for educational purposes. It violates Instagram's Terms of Service. Use at your own risk. The authors are not responsible for account restrictions, bans, or any other consequences of using this software.

## Credits

**Author:** [Sathvik Sridar](https://github.com/User319183)
