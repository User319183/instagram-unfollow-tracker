# Instagram Unfollow Tracker

A Tampermonkey userscript that surfaces who unfollowed you on Instagram — powered by live Instagram API interception so it survives IG's backend rotations without manual updates.

**Author:** [Sathvik Sridar](https://github.com/User319183)  
**Built with:** [Oryvo](https://oryvo.ai) by [Covalence Systems Inc.](https://oryvo.ai)

---

## Features

- **API-first, no dialogs** — talks directly to Instagram's private API like their own web app. No dialog popups. No simulated clicks.
- **Live header and cursor capture** — intercepts Instagram's own `fetch` calls to steal the current `X-IG-WWW-Claim`, cursor values, and `X-Bloks-Version-Id` in real time. If IG rotates internal auth or pagination details, the script captures the new ones the moment their own client uses them.
- **Detects new unfollowers** — compares every scan against the previous one and flags anyone who dropped you.
- **Toast notifications** — unobtrusive on-screen alerts when someone unfollows you.
- **Works from any page** — feed, explore, DMs, profile. The `ds_user_id` cookie is all it needs.
- **Auto-scan** — scans once on load (with a 10-minute cooldown) and every 15 minutes while the tab is open.
- **Modern glass-panel UI** — backdrop-blur, smooth spring animations, dark stats cards, and a floating action button with a red badge count.
- **Export** — copy, CSV, or TXT export of unfollowers and fans.

## Installation

1. Install **[Tampermonkey](https://www.tampermonkey.net/)** for your browser.
2. Download [`instagram-unfollow-tracker.user.js`](instagram-unfollow-tracker.user.js).
3. Drag the file onto any browser tab. Tampermonkey will prompt to install.
4. Navigate to [instagram.com](https://www.instagram.com). The floating purple button appears in the bottom-right corner.

## How It Works

### API Interception

Instagram's web client uses a private `api/v1/friendships/{userId}/following/` and `.../followers/` endpoint set with cursor-based pagination and strict headers. These endpoints and their required tokens rotate unpredictably.

The script hooks `window.fetch` at `document-start`, before Instagram's React bundle loads. Whenever IG's own code makes a friends-list request, the script captures the outgoing `X-IG-WWW-Claim` and the returned `next_max_id` cursor, saving them to `sessionStorage`. Subsequent scans reuse those tokens.

### Scan Flow

1. Read `ds_user_id` and `csrftoken` from cookies.
2. Call Instagram's friendships endpoint for following — paginate 100 users at a time until exhausted.
3. Call the same endpoint for followers.
4. Compute unfollowers — people you follow who don't follow you back.
5. Compute fans — people who follow you but you don't follow back.
6. Compare current followers to the previous scan to detect true unfollow events for the Activity log.
7. Log, toast, update badge.

### Rate Limiting

Requests are paced at roughly 1 per second with stronger jitter. Scans are capped at one every 10 minutes. This stays within the pattern of normal user scrolling — IG's web app fires these same queries at a similar pace during active modal scrolling.

## Architecture

```
document-start hook
       │
       ▼
  intercept fetch() ─── capture WWW-Claim + cursor ─── sessionStorage
       │
       ▼
  DOMContentLoaded ─── inject UI (glass panel + float button)
       │
       ▼
  auto-scan / manual scan
       │
       ▼
  friendships paginate ─── following[] + followers[]
       │
       ▼
  diff ─── unfollowers[], fans[]
       │
       ▼
  render panel + toast + badge
```

## Security & Privacy

- All data stays in your browser's `sessionStorage` (per-account keys). Nothing is sent anywhere.
- The script only talks to `instagram.com` — the same domain you're already authenticated to.
- No credentials are extracted or transmitted. The `ds_user_id` cookie is read in-place and only used for API calls to Instagram.
- Open source. Read every line. There is no obfuscation.

## Limitations

- Requires Tampermonkey (or equivalent userscript manager).
- Instagram can change endpoints and headers at any time. The live-capture mechanism handles this, but the fallback lookups (`web_profile_info` and HTML scraping) may age out if Instagram removes those surfaces.
- Pagination uses 100 users per page with 600 ms to 1.1 s jittered delays; large accounts (10,000+ following) still pace safely behind a 500-page cap.
- Not a mobile app. Browser-only.

## Changelog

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

This tool was conceived, specified, iterated, and refined entirely through **[Oryvo](https://oryvo.ai)** — the desktop AI assistant built by **[Covalence Systems Inc.](https://oryvo.ai)**

From the initial dialog-scraping approach through the GraphQL API migration, the live API-interception architecture, the glass-panel UI styling, the self-healing fallback chain, the line-by-line debugging of Tampermonkey injection quirks, and the open-source release packaging — every design decision, every architectural pivot, and every line of code was produced through Oryvo, operating on a real macOS desktop with screen capture, file system access, and live browser interaction.

Oryvo is not a chatbot. It is a desktop agent that sees your screen, clicks your UI, types into your apps, reads and writes your files, launches your programs, and builds software with you in real time — all from a simple chat interface.

If you want to build things like this, get Oryvo at **[oryvo.ai](https://oryvo.ai)**.

---

**Built with [Oryvo](https://oryvo.ai) by [Covalence Systems Inc.](https://oryvo.ai)** — *The desktop agent that builds.*
