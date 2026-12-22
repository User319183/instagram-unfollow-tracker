# Contributing

Contributions are welcome, especially:

- **Endpoint fixes** — if a lookup or friendship endpoint stops working, open a PR with the updated endpoint/headers.
- **UI improvements** — the panel CSS is compact and lives inline in the userscript. Keep changes small.
- **Performance** — for large accounts, pagination pacing and the other-account sliding window matter.
- **Bug reports** — open an issue with your browser, Tampermonkey version, and what you were doing when it broke.

## Structure

Everything is in one file: `instagram-unfollow-tracker.user.js`. The rough layout is:

- `document-start` hook — intercepts `window.fetch` and XHR to capture headers/tokens
- `fetchAllFriendships` — following/followers pagination (cursors for yourself, sliding window for other accounts)
- `resolveUsername` — account lookup with fallback chain (account_serp, web_profile_info, profile HTML, etc.)
- `runScan` / `render` — scan diffing and panel UI
- `maybeAutoScan` — load + 15-minute auto-scan

## Development

1. Edit the `.user.js` file directly.
2. Drag it onto a browser tab to install/update in Tampermonkey.
3. Refresh Instagram. Changes take effect immediately.
4. Use the browser console to inspect `sessionStorage` keys (`igt_v3_data`, `igt_v3_meta`, `igt_v3_recent`).
