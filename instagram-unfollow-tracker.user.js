// ==UserScript==
// @name         Instagram Unfollow Tracker
// @namespace    instagram-unfollow-tracker
// @version      1.5
// @description  Tracks unfollowers via live Instagram API interception. Works from any page.
// @author       Sathvik Sridar (github.com/User319183)
// @match        https://www.instagram.com/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
    "use strict";
    if (window.__igt_loaded) return;
    window.__igt_loaded = true;

    var sleep = function (ms) {
        return new Promise(function (r) {
            setTimeout(r, ms);
        });
    };
    var LS_KEY = "igt_v3_data";
    var META_KEY = "igt_v3_meta";
    var RECENT_KEY = "igt_v3_recent";
    var COOLDOWN_MS = 10 * 60 * 1000;
    var AUTO_SCAN_MS = 15 * 60 * 1000;
    var MAX_LOG_ENTRIES = 500;

    var currentTarget = {
        id: null,
        username: null,
        isPrivate: false,
        isFollowedByViewer: false,
    };
    var apiMeta = loadMeta();
    var scanning = false;

    // storage helpers (sessionStorage, keyed by account id)
    function selfId() {
        return getCookie("ds_user_id");
    }

    function loadData(userId) {
        var key = LS_KEY + "_" + (userId || selfId() || "unknown");
        try {
            return JSON.parse(sessionStorage.getItem(key)) || {};
        } catch (_) {
            return {};
        }
    }
    function saveData(userId, obj) {
        var key = LS_KEY + "_" + (userId || selfId() || "unknown");
        try {
            sessionStorage.setItem(key, JSON.stringify(obj));
        } catch (_) {
            // probably out of space, trim the log and try once more
            try {
                if (obj && obj.log && obj.log.length > 50) {
                    obj.log = obj.log.slice(-50);
                    sessionStorage.setItem(key, JSON.stringify(obj));
                }
            } catch (_) { }
        }
    }
    function loadMeta() {
        try {
            return JSON.parse(sessionStorage.getItem(META_KEY)) || {};
        } catch (_) {
            return {};
        }
    }
    function saveMeta(obj) {
        try {
            sessionStorage.setItem(META_KEY, JSON.stringify(obj));
        } catch (_) { }
    }
    function loadRecent() {
        try {
            var list = JSON.parse(sessionStorage.getItem(RECENT_KEY)) || [];
            if (!Array.isArray(list)) return [];
            return list.filter(function (r) {
                return r && r.username && r.id;
            });
        } catch (_) {
            return [];
        }
    }
    function saveRecent(list) {
        try {
            sessionStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 10)));
        } catch (_) { }
    }
    function addRecent(username, id, isPrivate, isFollowedByViewer) {
        if (!username || !id || username === "Your Account") return;
        var list = loadRecent();
        list = list.filter(function (r) {
            return (
                String(r.username).toLowerCase() !== String(username).toLowerCase() &&
                String(r.id) !== String(id)
            );
        });
        list.unshift({
            username: username,
            id: String(id),
            isPrivate: !!isPrivate,
            isFollowedByViewer: !!isFollowedByViewer,
            at: Date.now(),
        });
        saveRecent(list);
    }

    function getCookie(name) {
        var m = document.cookie.match(
            new RegExp(
                "(?:^|; )" +
                name.replace(/([.$?*|{}()\[\]\\\/+^])/g, "\\$1") +
                "=([^;]*)",
            ),
        );
        return m ? decodeURIComponent(m[1]) : null;
    }

    // misc helpers
    function keyOf(u) {
        return String(u == null ? "" : u)
            .trim()
            .toLowerCase();
    }
    function toSet(list) {
        var s = {};
        for (var i = 0; i < list.length; i++) s[keyOf(list[i])] = true;
        return s;
    }
    function has(set, u) {
        return !!set[keyOf(u)];
    }
    function asStringList(arr) {
        if (!Array.isArray(arr)) return [];
        var seen = {};
        var out = [];
        for (var i = 0; i < arr.length; i++) {
            var v = arr[i];
            if (v === null || v === undefined) continue;
            v = String(v).trim();
            if (!v) continue;
            var k = v.toLowerCase();
            if (seen[k]) continue;
            seen[k] = true;
            out.push(v);
        }
        return out;
    }
    function escapeHtml(str) {
        return String(str == null ? "" : str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }
    function safeFilename(str) {
        return String(str || "account").replace(/[^a-z0-9._-]+/gi, "_");
    }
    function escapeRegExp(str) {
        return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    // api headers + watching instagram's own requests to grab tokens
    function parseResponseBody(resp) {
        return new Promise(function (resolve) {
            var clone = resp.clone();
            clone
                .text()
                .then(function (text) {
                    var json = null;
                    try {
                        json = JSON.parse(text);
                    } catch (_) { }
                    resolve({ text: text, json: json });
                })
                .catch(function () {
                    resolve({ text: "", json: null });
                });
        });
    }

    function extractErrorMessage(status, body) {
        if (body && body.message) return body.message;
        if (body && body.error && body.error.message) return body.error.message;
        if (body && body.status === "fail" && body.feedback_title) {
            return (
                body.feedback_title +
                (body.feedback_message ? " — " + body.feedback_message : "")
            );
        }
        if (body && body.checkpoint_url)
            return "Instagram security checkpoint required.";
        if (body && body.login_required)
            return "Instagram requires login. Please refresh and log in.";
        if (status === 401)
            return "Unauthorized. Instagram may have expired your session.";
        if (status === 403) return "Forbidden. Instagram is blocking this request.";
        if (status === 404) return "Not found.";
        if (status === 429) return "Rate limited by Instagram. Wait a few minutes.";
        if (status >= 500)
            return "Instagram server error (" + status + "). Try again shortly.";
        return "Instagram API error: " + status;
    }

    function recordMeta(key, value) {
        if (value === null || value === undefined) return;
        value = String(value).trim();
        if (!value) return;
        if (apiMeta[key] !== value) {
            apiMeta[key] = value;
            saveMeta(apiMeta);
        }
    }

    function captureHeaderPair(name, value) {
        try {
            if (!name || value === null || value === undefined) return;
            var n = String(name).toLowerCase();
            if (n === "x-ig-www-claim") recordMeta("wwwClaim", value);
            else if (n === "x-bloks-version-id") recordMeta("zeroNonce", value);
            else if (n === "x-asbd-id") recordMeta("asbdId", value);
        } catch (_) { }
    }

    function captureHeaders(headers) {
        try {
            if (!headers) return;
            if (typeof headers.get === "function") {
                captureHeaderPair("x-ig-www-claim", headers.get("X-IG-WWW-Claim"));
                captureHeaderPair(
                    "x-bloks-version-id",
                    headers.get("X-Bloks-Version-Id"),
                );
                captureHeaderPair("x-asbd-id", headers.get("X-ASBD-ID"));
            } else if (Array.isArray(headers)) {
                for (var i = 0; i < headers.length; i++) {
                    if (headers[i] && headers[i].length >= 2)
                        captureHeaderPair(headers[i][0], headers[i][1]);
                }
            } else if (typeof headers === "object") {
                for (var key in headers) {
                    if (Object.prototype.hasOwnProperty.call(headers, key))
                        captureHeaderPair(key, headers[key]);
                }
            }
        } catch (_) { }
    }

    function captureUrl(urlStr) {
        try {
            if (!urlStr) return;
            if (String(urlStr).indexOf("/api/v1/friendships/") !== -1) {
                var u = new URL(String(urlStr), location.origin);
                if (u.searchParams.has("max_id")) {
                    var cursor = u.searchParams.get("max_id");
                    if (cursor) recordMeta("lastCursor", cursor);
                }
            }
        } catch (_) { }
    }

    function getHeaders(extra) {
        var h = {
            Accept: "*/*",
            "Accept-Language": "en-US,en;q=0.9",
            "X-IG-App-ID": "936619743392459",
            "X-Requested-With": "XMLHttpRequest",
            "X-CSRFToken": getCookie("csrftoken") || "",
            "X-ASBD-ID": apiMeta.asbdId || "129477",
            "X-IG-WWW-Claim": apiMeta.wwwClaim || "0",
            Origin: "https://www.instagram.com",
            Referer: "https://www.instagram.com/",
            "sec-fetch-dest": "empty",
            "sec-fetch-mode": "cors",
            "sec-fetch-site": "same-origin",
        };
        if (apiMeta.zeroNonce) h["X-Bloks-Version-Id"] = apiMeta.zeroNonce;
        if (extra) {
            for (var k in extra) {
                if (Object.prototype.hasOwnProperty.call(extra, k)) h[k] = extra[k];
            }
        }
        return h;
    }

    function sniffWwwClaimFromInit() {
        var claim = null;
        try {
            if (
                window.__initialData &&
                window.__initialData.config &&
                window.__initialData.config.www_claim
            ) {
                claim = window.__initialData.config.www_claim;
            }
        } catch (_) { }
        if (!claim) {
            try {
                var sd = window._sharedData;
                if (sd && sd.config && sd.config.www_claim) claim = sd.config.www_claim;
            } catch (_) { }
        }
        if (!claim) {
            try {
                var scripts = document.querySelectorAll("script:not([src])");
                for (var i = 0; i < scripts.length; i++) {
                    var text = scripts[i].textContent || "";
                    var m = text.match(/"www_claim"\s*:\s*"([^"]+)"/);
                    if (m) {
                        claim = m[1];
                        break;
                    }
                    m = text.match(/"x_ig_www_claim"\s*:\s*"([^"]+)"/);
                    if (m) {
                        claim = m[1];
                        break;
                    }
                }
            } catch (_) { }
        }
        if (claim) recordMeta("wwwClaim", claim);
    }

    var _origFetch = window.fetch ? window.fetch.bind(window) : null;

    if (_origFetch) {
        window.fetch = function (input, init) {
            try {
                if (init && init.headers) captureHeaders(init.headers);
                if (input && typeof input === "object" && input.headers)
                    captureHeaders(input.headers);
                if (input && typeof input === "object" && input.url)
                    captureUrl(input.url);
                else if (typeof input === "string") captureUrl(input);
            } catch (_) { }
            return _origFetch.apply(this, arguments);
        };
    }

    // also watch xhr cause ig sometimes uses that instead of fetch
    try {
        if (window.XMLHttpRequest && window.XMLHttpRequest.prototype) {
            var _xhrOpen = window.XMLHttpRequest.prototype.open;
            var _xhrSetHeader = window.XMLHttpRequest.prototype.setRequestHeader;
            window.XMLHttpRequest.prototype.open = function (method, url) {
                try {
                    captureUrl(String(url));
                } catch (_) { }
                return _xhrOpen.apply(this, arguments);
            };
            window.XMLHttpRequest.prototype.setRequestHeader = function (
                name,
                value,
            ) {
                try {
                    captureHeaderPair(name, value);
                } catch (_) { }
                return _xhrSetHeader.apply(this, arguments);
            };
        }
    } catch (_) { }

    async function apiGet(url, options, opts) {
        opts = opts || {};
        var attempts = Math.max(1, (opts.retries || 0) + 1);
        var lastErr = null;
        for (var attempt = 0; attempt < attempts; attempt++) {
            var resp;
            try {
                resp = await _origFetch(url, options);
            } catch (netErr) {
                lastErr = new Error(
                    "Network error contacting Instagram: " +
                    (netErr && netErr.message ? netErr.message : "request failed"),
                );
                if (attempt < attempts - 1) {
                    await sleep(1500 * (attempt + 1));
                    continue;
                }
                throw lastErr;
            }
            var body = await parseResponseBody(resp);
            var isFail = !resp.ok || (body.json && body.json.status === "fail");
            if (isFail) {
                lastErr = new Error(extractErrorMessage(resp.status, body.json));
                var retryable =
                    resp.status === 429 || resp.status >= 500 || resp.status === 408;
                if (retryable && attempt < attempts - 1) {
                    var wait = 1500 * (attempt + 1) + Math.floor(Math.random() * 500);
                    try {
                        var ra =
                            resp.headers && resp.headers.get
                                ? parseInt(resp.headers.get("Retry-After"), 10)
                                : NaN;
                        if (!isNaN(ra) && ra > 0) wait = Math.min(ra * 1000, 15000);
                    } catch (_) { }
                    await sleep(wait);
                    continue;
                }
                throw lastErr;
            }
            return { response: resp, body: body.json, text: body.text };
        }
        throw lastErr || new Error("Request failed.");
    }

    // following/followers pagination
    async function fetchFriendshipsPage(userId, listType, after, extraParams) {
        var base =
            "https://www.instagram.com/api/v1/friendships/" +
            encodeURIComponent(userId) +
            "/" +
            listType +
            "/";
        var params = new URLSearchParams();
        params.set("count", "100");
        if (after) params.set("max_id", after);
        if (extraParams) {
            for (var k in extraParams) {
                if (Object.prototype.hasOwnProperty.call(extraParams, k)) {
                    params.set(k, extraParams[k]);
                }
            }
        }
        var url = base + "?" + params.toString();
        var result = await apiGet(
            url,
            {
                method: "GET",
                headers: getHeaders(),
                credentials: "include",
            },
            { retries: 2 },
        );
        var body = result.body;
        if (!body || typeof body !== "object") {
            throw new Error("Unexpected response from Instagram (not JSON).");
        }
        if (!Array.isArray(body.users)) {
            if (body.status === "fail" || body.message) {
                throw new Error(extractErrorMessage(result.response.status, body));
            }
            if (body.next_max_id !== undefined || body.status === "ok") {
                body.users = [];
            } else {
                throw new Error(
                    "Unexpected response from Instagram (missing users list).",
                );
            }
        }
        return body;
    }

    async function jitteredSleep(baseMs) {
        var jitter = Math.floor(Math.random() * baseMs * 0.5);
        await sleep(baseMs + jitter);
    }

    async function fetchAllFriendships(userId, listType, label, onProgress) {
        var all = [];
        var seen = {};
        var isSelfList = String(userId) === String(selfId());
        // your own lists use stable cursors, other people's lists use numeric
        // offsets and the order shifts a bit between requests. so plain paging
        // duplicates/skips people. slide an overlapping window and merge it
        // all so we don't miss anyone.
        var numericWindowMode = !isSelfList;
        var after = null;
        var offset = 0;
        var hasNext = true;
        var page = 0;
        var maxPages = 5000;
        var maxOffset = 50000;
        while (hasNext && page < maxPages) {
            var extra = numericWindowMode
                ? { search_surface: "follow_list_page" }
                : null;
            var cursor = numericWindowMode
                ? offset > 0
                    ? String(offset)
                    : null
                : after;
            var body = await fetchFriendshipsPage(
                userId,
                listType,
                cursor,
                extra,
            );
            var users = body.users || [];
            for (var i = 0; i < users.length; i++) {
                var u = users[i];
                if (!u) continue;
                var name = u.username || u.pk || u.id;
                if (name === null || name === undefined) continue;
                name = String(name).trim();
                if (!name) continue;
                var k = name.toLowerCase();
                if (seen[k]) continue;
                seen[k] = true;
                all.push(name);
            }
            var next = body.next_max_id;
            var nextStr = next === null || next === undefined ? "" : String(next);
            var more =
                body.has_more === undefined ? !!nextStr : !!body.has_more;
            if (numericWindowMode) {
                if (nextStr && !/^\d+$/.test(nextStr)) {
                    // got a real cursor back instead of a number, just follow it
                    numericWindowMode = false;
                    after = nextStr;
                    hasNext =
                        more && !!nextStr && nextStr !== String(cursor || "");
                } else {
                    var pageSize = Number(body.page_size) || users.length || 20;
                    var step = Math.max(1, Math.floor(pageSize / 2));
                    hasNext =
                        more &&
                        users.length > 0 &&
                        offset + step < maxOffset;
                    offset += step;
                }
            } else {
                hasNext =
                    more && !!nextStr && nextStr !== String(after || "");
                after = hasNext ? nextStr : null;
            }
            page++;
            if (onProgress) onProgress(page, all.length, hasNext, label);
            if (hasNext) {
                var baseDelay = page <= 3 ? 600 : 1100;
                await jitteredSleep(baseDelay);
            }
        }
        if (hasNext && page >= maxPages) {
            throw new Error(
                "Reached the scan limit while loading " +
                String(listType) +
                ". Showing the previous scan instead.",
            );
        }
        return all;
    }

    // username -> user id lookup
    function normalizeUser(user, fallbackUsername) {
        if (!user || typeof user !== "object") return null;
        var id =
            user.id !== undefined && user.id !== null
                ? user.id
                : user.pk !== undefined && user.pk !== null
                    ? user.pk
                    : user.fbid;
        if (id === undefined || id === null || id === "") return null;
        return {
            id: String(id),
            username: user.username || fallbackUsername,
            isPrivate: !!user.is_private,
            isFollowedByViewer: !!user.followed_by_viewer,
        };
    }

    async function lookupViaAccountSerp(username) {
        var url =
            "https://www.instagram.com/api/v1/fbsearch/account_serp/?query=" +
            encodeURIComponent(username);
        var result = await apiGet(url, {
            method: "GET",
            headers: getHeaders({
                Accept: "application/json",
                "X-Requested-With": "XMLHttpRequest",
                Referer:
                    "https://www.instagram.com/" + encodeURIComponent(username) + "/",
            }),
            credentials: "include",
        });
        var users = result.body && result.body.users;
        if (!Array.isArray(users))
            throw new Error("Account search returned no users list.");
        var target = username.toLowerCase();
        var match = null;
        for (var i = 0; i < users.length; i++) {
            var u = users[i] && (users[i].user || users[i]);
            if (!u) continue;
            if (String(u.username || "").toLowerCase() === target) {
                match = u;
                if (normalizeUser(u, username)) break;
            }
        }
        if (!match) throw new Error("No exact username match in account search.");
        var norm = normalizeUser(match, username);
        if (!norm) throw new Error("Account search returned no user id.");
        norm.isPrivate = !!match.is_private;
        norm.isFollowedByViewer = !!match.followed_by_viewer;
        return norm;
    }

    async function lookupViaWebProfile(username) {
        var url =
            "https://www.instagram.com/api/v1/users/web_profile_info/?username=" +
            encodeURIComponent(username);
        var resp = await _origFetch(url, {
            method: "GET",
            headers: getHeaders({
                Accept: "application/json",
                Referer:
                    "https://www.instagram.com/" + encodeURIComponent(username) + "/",
            }),
            credentials: "include",
        });
        var body = await parseResponseBody(resp);
        var json = body.json;
        if (!resp.ok) {
            var err = new Error(extractErrorMessage(resp.status, json));
            err.status = resp.status;
            throw err;
        }
        if (!json)
            throw new Error("web_profile_info returned a non-JSON response.");
        if (
            json.require_login ||
            (json.message && /login/i.test(String(json.message)))
        ) {
            throw new Error(json.message || "Instagram requires login.");
        }
        var user = json.data && json.data.user;
        if (!user) {
            // one empty/404 doesnt mean the user doesnt exist, keep trying
            // the other lookup methods
            var nf = new Error("web_profile_info returned no user.");
            nf.notFound = true;
            throw nf;
        }
        var norm = normalizeUser(user, username);
        if (!norm) {
            var nf2 = new Error("web_profile_info returned no user id.");
            nf2.notFound = true;
            throw nf2;
        }
        return norm;
    }

    async function searchUserFallback(username) {
        var url =
            "https://www.instagram.com/api/v1/web/search/topsearch/?context=blended&query=" +
            encodeURIComponent(username) +
            "&count=10&include_reel=false";
        var result = await apiGet(url, {
            method: "GET",
            headers: getHeaders({ Accept: "application/json" }),
            credentials: "include",
        });
        var users = (result.body && result.body.users) || [];
        if (!Array.isArray(users)) users = [];
        var target = username.toLowerCase();
        for (var i = 0; i < users.length; i++) {
            var u = users[i] && (users[i].user || users[i]);
            if (!u) continue;
            if (String(u.username || "").toLowerCase() === target) {
                var norm = normalizeUser(u, username);
                if (norm) {
                    norm.isFollowedByViewer = !!u.followed_by_viewer;
                    return norm;
                }
            }
        }
        var err = new Error("User @" + username + " not found in search results.");
        err.notFound = true;
        throw err;
    }

    async function lookupViaProfileJson(username) {
        var url =
            "https://www.instagram.com/" +
            encodeURIComponent(username) +
            "/?__a=1&__d=dis";
        var result = await apiGet(url, {
            method: "GET",
            headers: getHeaders({ Accept: "application/json" }),
            credentials: "include",
        });
        var json = result.body;
        var user =
            json &&
            ((json.graphql && json.graphql.user) ||
                (json.data && json.data.user) ||
                json.user);
        var norm = normalizeUser(user, username);
        if (
            !norm ||
            String(norm.username || "").toLowerCase() !== username.toLowerCase()
        ) {
            throw new Error("Profile lookup returned no user.");
        }
        return norm;
    }

    async function lookupViaUsernameInfo(username) {
        var urls = [
            "https://www.instagram.com/api/v1/users/" +
            encodeURIComponent(username) +
            "/usernameinfo/",
            "https://www.instagram.com/api/v1/users/" +
            encodeURIComponent(username) +
            "/info/",
        ];
        var lastErr = null;
        for (var i = 0; i < urls.length; i++) {
            try {
                var result = await apiGet(urls[i], {
                    method: "GET",
                    headers: getHeaders({ Accept: "application/json" }),
                    credentials: "include",
                });
                var body = result.body || {};
                var user = body.user || (body.data && body.data.user) || body;
                var norm = normalizeUser(user, username);
                if (
                    norm &&
                    String(norm.username || "").toLowerCase() === username.toLowerCase()
                )
                    return norm;
                lastErr = new Error("usernameinfo returned no user.");
            } catch (e) {
                lastErr = e;
            }
        }
        throw lastErr || new Error("usernameinfo lookup failed.");
    }

    async function lookupViaEmbedPage(username) {
        var url =
            "https://www.instagram.com/" + encodeURIComponent(username) + "/embed/";
        var resp = await _origFetch(url, {
            method: "GET",
            headers: {
                Accept:
                    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-US,en;q=0.9",
                Referer: "https://www.instagram.com/",
                "sec-fetch-dest": "iframe",
                "sec-fetch-mode": "navigate",
                "sec-fetch-site": "same-origin",
            },
            credentials: "include",
        });
        if (!resp.ok)
            throw new Error("Could not load profile embed (" + resp.status + ")");
        var html = await resp.text();
        var user = extractUserFromProfileHtml(html, username);
        if (!user)
            throw new Error("Could not extract user data from profile embed.");
        return user;
    }

    function extractJSONFromCall(html, funcName) {
        var idx = html.indexOf(funcName);
        if (idx === -1) return null;
        var parenIdx = html.indexOf("(", idx);
        if (parenIdx === -1) return null;
        var commaIdx = html.indexOf(",", parenIdx);
        if (commaIdx === -1) return null;
        var start = commaIdx + 1;
        while (start < html.length && /\s/.test(html[start])) start++;
        var depth = 0;
        var inString = false;
        var stringChar = null;
        var end = -1;
        for (var i = start; i < html.length; i++) {
            var ch = html[i];
            if (inString) {
                if (ch === "\\") {
                    i++;
                    continue;
                }
                if (ch === stringChar) inString = false;
                continue;
            }
            if (ch === '"' || ch === "'") {
                inString = true;
                stringChar = ch;
                continue;
            }
            if (ch === "{" || ch === "[") depth++;
            if (ch === "}" || ch === "]") {
                depth--;
                if (depth === 0) {
                    end = i + 1;
                    break;
                }
            }
        }
        if (end === -1) return null;
        try {
            return JSON.parse(html.substring(start, end));
        } catch (_) {
            return null;
        }
    }

    function findUserDeep(obj, uname, depth, budget) {
        if (!obj || typeof obj !== "object" || depth > 8 || budget.left <= 0)
            return null;
        budget.left--;
        if (
            !Array.isArray(obj) &&
            typeof obj.username === "string" &&
            obj.username.toLowerCase() === uname
        ) {
            var cand = normalizeUser(obj, obj.username);
            if (cand) return obj;
        }
        if (Array.isArray(obj)) {
            for (var i = 0; i < obj.length; i++) {
                var foundA = findUserDeep(obj[i], uname, depth + 1, budget);
                if (foundA) return foundA;
            }
        } else {
            var keys = Object.keys(obj);
            for (var k = 0; k < keys.length; k++) {
                var val = obj[keys[k]];
                if (!val || typeof val !== "object") continue;
                var foundB = findUserDeep(val, uname, depth + 1, budget);
                if (foundB) return foundB;
            }
        }
        return null;
    }

    function extractUserFromProfileHtml(html, username) {
        var uname = username.toLowerCase();
        var userData = null;

        // profile pages embed the id in props like "page_id":"profilePage_123",
        // this still works when the api lookup endpoints are blocked
        var pageIdMatch = html.match(/"page_id"\s*:\s*"profilePage_(\d+)"/);
        if (pageIdMatch) {
            var handleRe = new RegExp(
                "(?:@|&#0?64;|%40)" + escapeRegExp(username) + "(?![a-z0-9._])",
                "i",
            );
            if (
                handleRe.test(html) ||
                html.toLowerCase().indexOf('"username":"' + uname + '"') !== -1
            ) {
                userData = { id: pageIdMatch[1], username: username };
            }
        }
        if (!userData) {
            var propsIdMatch = html.match(
                /"__dr"\s*:\s*"PolarisProfilePostsTabRoot\.react"[\s\S]{0,600}?"props"\s*:\s*\{[^{}]*?"id"\s*:\s*"(\d+)"/,
            );
            if (propsIdMatch) {
                var handleRe2 = new RegExp(
                    "(?:@|&#0?64;|%40)" + escapeRegExp(username) + "(?![a-z0-9._])",
                    "i",
                );
                if (
                    handleRe2.test(html) ||
                    html.toLowerCase().indexOf('"username":"' + uname + '"') !== -1
                ) {
                    userData = { id: propsIdMatch[1], username: username };
                }
            }
        }

        var jsonScripts =
            !userData &&
            (html.match(
                /<script[^>]*type=["']application\/json["'][^>]*>[\s\S]*?<\/script>/gi,
            ) ||
                []);
        for (
            var js = 0;
            jsonScripts && js < jsonScripts.length && !userData;
            js++
        ) {
            try {
                var jsonInner = jsonScripts[js]
                    .replace(/^<script[^>]*>/i, "")
                    .replace(/<\/script>$/i, "")
                    .trim();
                if (!jsonInner) continue;
                var jsonBlob = JSON.parse(jsonInner);
                var deepUser = findUserDeep(jsonBlob, uname, 0, { left: 50000 });
                if (deepUser) userData = deepUser;
            } catch (_) { }
        }

        var addData = extractJSONFromCall(html, "window.__additionalDataLoaded");
        if (addData) {
            var user =
                ((addData || {}).graphql || {}).user ||
                ((addData || {}).raw || {}).user;
            if (
                user &&
                normalizeUser(user, username) &&
                String(user.username || "").toLowerCase() === uname
            )
                userData = user;
        }

        if (!userData) {
            var m1 = html.match(/window\._sharedData\s*=\s*({[\s\S]+?});<\/script>/);
            if (m1) {
                try {
                    var sd = JSON.parse(m1[1]);
                    var u1 = (
                        ((((sd || {}).entry_data || {}).ProfilePage || [])[0] || {})
                            .graphql || {}
                    ).user;
                    if (u1 && normalizeUser(u1, username)) userData = u1;
                } catch (_) { }
            }
        }

        if (!userData) {
            var initData = extractJSONFromCall(html, "window.__initialDataLoaded");
            if (initData) {
                var u2 =
                    ((initData || {}).root || {}).graphql &&
                    ((initData || {}).root || {}).graphql.user;
                if (u2 && normalizeUser(u2, username)) userData = u2;
            }
        }

        if (!userData) {
            var ldScripts =
                html.match(
                    /<script[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi,
                ) || [];
            for (var i = 0; i < ldScripts.length; i++) {
                try {
                    var inner = ldScripts[i]
                        .replace(/^<script[^>]*>/i, "")
                        .replace(/<\/script>$/i, "");
                    var ld = JSON.parse(inner);
                    var ent = ld && (ld.mainEntityofPage || ld.mainEntityOfPage);
                    var ident = ent && ent.identifier;
                    if (ent && ident) {
                        var identName = typeof ident === "object" ? ident.name : "";
                        var identValue = typeof ident === "object" ? ident.value : ident;
                        if (
                            identValue &&
                            (String(ent.name || "").toLowerCase() === uname ||
                                String(identName || "").toLowerCase() === uname)
                        ) {
                            userData = { id: String(identValue), username: username };
                            break;
                        }
                    }
                } catch (_) { }
            }
        }

        if (!userData) {
            var scripts = html.match(/<script[^>]*>[\s\S]*?<\/script>/gi) || [];
            var unameRe = escapeRegExp(username);
            var idField = "(?:id|pk|pk_id|user_id|profile_id)";
            var reUser = new RegExp(
                '"user"\\s*:\\s*\\{([^{}]*"username"\\s*:\\s*"' +
                unameRe +
                '"[^{}]*)\\}',
                "i",
            );
            var reUser2 = new RegExp(
                '"user"\\s*:\\s*\\{([^{}]*"id"\\s*:\\s*"?(\\d+)"?[^{}]*)\\}',
                "i",
            );
            for (var j = 0; j < scripts.length; j++) {
                var s = scripts[j]
                    .replace(/^<script[^>]*>/i, "")
                    .replace(/<\/script>$/i, "");
                if (
                    s.toLowerCase().indexOf('"username":"' + uname + '"') === -1 &&
                    s.toLowerCase().indexOf('"username": "' + uname + '"') === -1
                )
                    continue;
                var uMatch = s.match(reUser);
                if (uMatch) {
                    try {
                        var obj = JSON.parse("{" + uMatch[1] + "}");
                        if (
                            normalizeUser(obj, username) &&
                            String(obj.username || "").toLowerCase() === uname
                        ) {
                            userData = obj;
                            break;
                        }
                    } catch (_) { }
                }
                var uMatch2 = s.match(reUser2);
                if (uMatch2) {
                    try {
                        var obj2 = JSON.parse("{" + uMatch2[1] + "}");
                        if (
                            normalizeUser(obj2, username) &&
                            String(obj2.username || "").toLowerCase() === uname
                        ) {
                            userData = obj2;
                            break;
                        }
                    } catch (_) { }
                }
                var idBefore = s.match(
                    new RegExp(
                        '"' +
                        idField +
                        '"\\s*:\\s*"?(\\d+)"?[^{}]{0,500}"username"\\s*:\\s*"' +
                        unameRe +
                        '"',
                        "i",
                    ),
                );
                if (idBefore) {
                    userData = { id: idBefore[1], username: username };
                    break;
                }
                var nameBefore = s.match(
                    new RegExp(
                        '"username"\\s*:\\s*"' +
                        unameRe +
                        '"[^{}]{0,500}"' +
                        idField +
                        '"\\s*:\\s*"?(\\d+)"?',
                        "i",
                    ),
                );
                if (nameBefore) {
                    userData = { id: nameBefore[1], username: username };
                    break;
                }
            }
        }

        if (!userData) {
            var idFieldG = "(?:id|pk|pk_id|user_id|profile_id)";
            var gRe = new RegExp(
                '"' +
                idFieldG +
                '"\\s*:\\s*"?(\\d+)"?[^{}]{0,500}"username"\\s*:\\s*"' +
                escapeRegExp(username) +
                '"',
                "i",
            );
            var globalMatch = html.match(gRe);
            if (globalMatch) userData = { id: globalMatch[1], username: username };
        }

        if (!userData) return null;
        return normalizeUser(userData, username);
    }

    async function scrapeProfilePage(username) {
        var url = "https://www.instagram.com/" + encodeURIComponent(username) + "/";
        var resp = await _origFetch(url, {
            method: "GET",
            headers: {
                Accept:
                    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
                "Accept-Language": "en-US,en;q=0.9",
                Referer: "https://www.instagram.com/",
                "sec-fetch-dest": "document",
                "sec-fetch-mode": "navigate",
                "sec-fetch-site": "same-origin",
            },
            credentials: "include",
        });
        if (resp.status === 404) {
            var nf = new Error("User @" + username + " not found.");
            nf.notFound = true;
            throw nf;
        }
        if (!resp.ok)
            throw new Error("Could not load profile page (" + resp.status + ")");
        var html = await resp.text();
        var user = extractUserFromProfileHtml(html, username);
        if (!user)
            throw new Error("Could not extract user data from profile page.");
        return user;
    }

    async function resolveUsername(username) {
        if (!username || username.trim() === "") {
            var sid = selfId();
            if (!sid) throw new Error("Not logged in to Instagram.");
            return {
                id: String(sid),
                username: "Your Account",
                isPrivate: false,
                isFollowedByViewer: true,
            };
        }
        username = username.trim().toLowerCase().replace(/^@+/, "");
        if (!/^[a-z0-9._]+$/.test(username)) {
            throw new Error(
                "Invalid username. Use letters, numbers, periods and underscores only.",
            );
        }
        sniffWwwClaimFromInit();
        if (!selfId()) throw new Error("Not logged in to Instagram.");

        var errors = [];

        async function attempt(fn) {
            try {
                return await fn();
            } catch (e) {
                errors.push(e && e.message ? e.message : String(e));
                return null;
            }
        }

        var found = await attempt(function () {
            return lookupViaAccountSerp(username);
        });
        if (found) return found;
        found = await attempt(function () {
            return lookupViaWebProfile(username);
        });
        if (found) return found;
        await sleep(300);
        found = await attempt(function () {
            return scrapeProfilePage(username);
        });
        if (found) return found;
        found = await attempt(function () {
            return searchUserFallback(username);
        });
        if (found) return found;
        found = await attempt(function () {
            return lookupViaProfileJson(username);
        });
        if (found) return found;
        found = await attempt(function () {
            return lookupViaUsernameInfo(username);
        });
        if (found) return found;
        await sleep(300);
        found = await attempt(function () {
            return lookupViaEmbedPage(username);
        });
        if (found) return found;

        throw new Error(
            "Could not look up @" +
            username +
            " — Instagram did not return a profile. (" +
            (errors[errors.length - 1] || "unknown error") +
            ")",
        );
    }

    // toasts + export/download helpers
    function toast(msg) {
        if (!document.body) return;
        var root = document.getElementById("igt-toasts");
        if (!root) {
            root = document.createElement("div");
            root.id = "igt-toasts";
            document.body.appendChild(root);
        }
        var t = document.createElement("div");
        t.className = "igt-toast";
        t.textContent = String(msg);
        root.appendChild(t);
        while (root.children.length > 4) root.removeChild(root.firstChild);
        setTimeout(function () {
            t.style.opacity = "0";
            t.style.transition = "opacity .4s";
        }, 2800);
        setTimeout(function () {
            if (t.parentNode) t.parentNode.removeChild(t);
        }, 3200);
    }

    async function ensureApiReady() {
        sniffWwwClaimFromInit();
        if (!selfId()) throw new Error("Not logged in to Instagram.");
        if (!getCookie("csrftoken"))
            throw new Error("Instagram session cookie missing. Refresh the page.");
        if (!_origFetch) throw new Error("This browser does not support fetch.");
    }

    function copyToClipboard(text) {
        function fallback() {
            var ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            try {
                document.execCommand("copy");
                toast("Copied to clipboard");
            } catch (e) {
                toast("Copy failed");
            }
            document.body.removeChild(ta);
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard
                .writeText(text)
                .then(function () {
                    toast("Copied to clipboard");
                })
                .catch(fallback);
        } else {
            fallback();
        }
    }

    function downloadFile(content, filename, mime) {
        var blob = new Blob([content], { type: mime });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.style.display = "none";
        document.body.appendChild(a);
        a.click();
        setTimeout(function () {
            if (a.parentNode) a.parentNode.removeChild(a);
            URL.revokeObjectURL(url);
        }, 100);
    }

    // css for the floating button and panel
    var css = [
        "#igt-float{position:fixed;bottom:20px;right:20px;width:44px;height:44px;border-radius:50%;",
        "background:#1e1e1e;border:1px solid #333;box-shadow:0 4px 16px rgba(0,0,0,.4);",
        "z-index:1000;cursor:pointer;display:flex;align-items:center;justify-content:center;",
        "transition:transform .25s cubic-bezier(.34,1.56,.64,1),box-shadow .25s;user-select:none;}",
        "#igt-float:hover{transform:scale(1.1);box-shadow:0 6px 24px rgba(99,102,241,.25);border-color:#6366f1;}",
        "#igt-float svg{width:20px;height:20px;fill:#e0e0e0;}",
        "#igt-badge{position:absolute;top:-3px;right:-3px;min-width:18px;height:18px;background:#6366f1;",
        "border-radius:9px;color:#fff;font-size:10px;font-weight:800;display:none;align-items:center;",
        "justify-content:center;padding:0 5px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}",
        "#igt-panel{position:fixed;bottom:74px;right:20px;width:380px;max-height:520px;",
        "background:#121212;border:1px solid #2a2a2a;border-radius:18px;",
        "box-shadow:0 20px 60px rgba(0,0,0,.5);z-index:1001;overflow:hidden;",
        "display:none;flex-direction:column;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;",
        "font-size:13px;color:#e0e0e0;animation:igt-slide .35s cubic-bezier(.34,1.56,.64,1);user-select:none;}",
        "@keyframes igt-slide{from{opacity:0;transform:translateY(16px) scale(.95);}",
        "to{opacity:1;transform:translateY(0) scale(1);}}",
        "#igt-panel-header{display:flex;align-items:center;justify-content:space-between;",
        "padding:18px 20px 14px;border-bottom:1px solid #2a2a2a;}",
        "#igt-panel-header h2{font-size:17px;font-weight:800;margin:0;letter-spacing:-.3px;color:#fff;}",
        "#igt-panel-close{background:none;border:none;font-size:22px;cursor:pointer;color:#888;padding:0;line-height:1;}",
        "#igt-panel-close:hover{color:#fff;}",
        "#igt-target-bar{display:flex;gap:10px;padding:12px 20px;border-bottom:1px solid #2a2a2a;",
        "background:#1a1a1a;position:relative;}",
        "#igt-target-input{flex:1;border:1px solid #333;border-radius:10px;padding:9px 12px;",
        "font-size:13px;outline:none;font-family:inherit;background:#1e1e1e;color:#fff;",
        "transition:border-color .2s,box-shadow .2s;}",
        "#igt-target-input:focus{border-color:#6366f1;box-shadow:0 0 0 3px rgba(99,102,241,.15);}",
        "#igt-target-input::placeholder{color:#888;}",
        "#igt-target-btn{border:none;border-radius:10px;background:#6366f1;",
        "color:#fff;padding:9px 14px;font-size:12px;font-weight:700;cursor:pointer;transition:opacity .2s,transform .15s;}",
        "#igt-target-btn:hover{opacity:.9;transform:scale(1.02);}",
        "#igt-target-btn:disabled{opacity:.4;cursor:default;transform:none;}",
        "#igt-target-current{font-size:12px;color:#888;padding:6px 20px 8px;}",
        "#igt-recent-dropdown{position:absolute;top:calc(100% + 4px);left:20px;right:68px;max-height:220px;",
        "overflow-y:auto;background:#1e1e1e;border:1px solid #333;border-radius:12px;",
        "box-shadow:0 8px 24px rgba(0,0,0,.5);z-index:1003;display:none;}",
        "#igt-recent-dropdown.visible{display:block;}",
        ".igt-recent-item{padding:10px 14px;cursor:pointer;font-size:13px;color:#e0e0e0;",
        "border-bottom:1px solid #2a2a2a;transition:background .15s;}",
        ".igt-recent-item:hover{background:#2a2a2a;}",
        ".igt-recent-item:last-child{border-bottom:none;}",
        "#igt-tabs{display:flex;gap:0;padding:0 20px;border-bottom:1px solid #2a2a2a;}",
        "#igt-tabs button{background:none;border:none;padding:10px 14px;font-size:13px;font-weight:600;",
        "color:#888;cursor:pointer;border-bottom:2px solid transparent;transition:color .2s,border-color .2s;}",
        "#igt-tabs button:hover{color:#fff;}",
        "#igt-tabs button.active{color:#fff;border-bottom-color:#6366f1;}",
        "#igt-panel-body{overflow-y:auto;flex:1;padding:14px 20px;}",
        ".igt-stat-row{display:flex;gap:12px;margin-bottom:14px;}",
        ".igt-stat{flex:1;background:#1a1a1a;border-radius:14px;padding:14px;text-align:center;",
        "border:1px solid #2a2a2a;}",
        ".igt-stat-val{font-size:26px;font-weight:800;letter-spacing:-.5px;color:#fff;}",
        ".igt-stat-lbl{font-size:11px;color:#888;margin-top:3px;text-transform:uppercase;letter-spacing:.6px;font-weight:700;}",
        ".igt-section-title{display:flex;align-items:center;justify-content:space-between;font-size:12px;",
        "font-weight:800;color:#888;text-transform:uppercase;letter-spacing:.6px;margin:12px 0 8px;}",
        ".igt-export-bar{display:flex;gap:6px;margin-bottom:10px;}",
        ".igt-export-btn{border:1px solid #333;border-radius:8px;background:#1a1a1a;padding:6px 10px;",
        "font-size:11px;font-weight:700;color:#e0e0e0;cursor:pointer;transition:all .15s;}",
        ".igt-export-btn:hover{background:#2a2a2a;border-color:#6366f1;}",
        ".igt-user-row{display:flex;align-items:center;justify-content:space-between;padding:8px 10px;",
        "border-radius:10px;transition:background .15s;}",
        ".igt-user-row:hover{background:#1a1a1a;}",
        ".igt-user-row a{color:#e0e0e0;text-decoration:none;font-weight:600;font-size:13px;}",
        ".igt-user-row a:hover{color:#6366f1;}",
        ".igt-user-tag{font-size:11px;color:#fff;font-weight:700;background:#6366f1;",
        "padding:3px 8px;border-radius:6px;}",
        ".igt-scan-status{font-size:12px;color:#888;text-align:center;padding:8px 0;margin-bottom:6px;}",
        ".igt-scan-progress{height:4px;background:#2a2a2a;border-radius:2px;margin-bottom:12px;overflow:hidden;}",
        ".igt-scan-progress-bar{height:100%;width:0%;background:#6366f1;border-radius:2px;transition:width .3s;}",
        "#igt-scan-btn{width:100%;padding:12px;border:none;border-radius:12px;",
        "background:#6366f1;color:#fff;font-weight:800;font-size:14px;",
        "cursor:pointer;transition:opacity .2s,transform .15s;}",
        "#igt-scan-btn:hover{opacity:.9;transform:scale(1.01);}",
        "#igt-scan-btn:disabled{opacity:.4;transform:none;cursor:default;}",
        ".igt-empty{text-align:center;color:#888;padding:28px 0;font-size:13px;}",
        "#igt-toasts{position:fixed;top:20px;right:20px;z-index:1004;display:flex;flex-direction:column;",
        "gap:8px;align-items:flex-end;pointer-events:none;}",
        ".igt-toast{background:#1e1e1e;border:1px solid #333;color:#fff;padding:12px 16px;",
        "border-radius:14px;font-size:13px;font-weight:700;box-shadow:0 8px 32px rgba(0,0,0,.4);",
        "animation:igt-slide .4s ease;max-width:360px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}",
    ].join("\n");

    var domReady = new Promise(function (resolve) {
        if (
            document.readyState === "complete" ||
            document.readyState === "interactive"
        ) {
            resolve();
        } else {
            document.addEventListener("DOMContentLoaded", resolve);
        }
    });

    domReady.then(function () {
        var styleEl = document.createElement("style");
        styleEl.textContent = css;
        document.head.appendChild(styleEl);

        var floatBtn = document.createElement("div");
        floatBtn.id = "igt-float";
        floatBtn.innerHTML =
            '<svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>';
        var badge = document.createElement("div");
        badge.id = "igt-badge";
        floatBtn.appendChild(badge);
        document.body.appendChild(floatBtn);

        var panel = document.createElement("div");
        panel.id = "igt-panel";
        panel.innerHTML =
            '<div id="igt-panel-header"><h2>Unfollow Tracker</h2><button id="igt-panel-close">&times;</button></div><div id="igt-target-bar"><input id="igt-target-input" type="text" placeholder="username (leave blank for yourself)" autocomplete="off" /><button id="igt-target-btn">Go</button><div id="igt-recent-dropdown"></div></div><div id="igt-target-current"></div><div id="igt-tabs"><button data-tab="overview" class="active">Overview</button><button data-tab="unfollowers">Unfollowers</button><button data-tab="fans">Fans</button><button data-tab="log">Activity</button></div><div id="igt-panel-body"></div>';
        document.body.appendChild(panel);

        var $body = document.getElementById("igt-panel-body");
        var targetInput = document.getElementById("igt-target-input");
        var targetBtn = document.getElementById("igt-target-btn");
        var targetCurrent = document.getElementById("igt-target-current");
        var recentDropdown = document.getElementById("igt-recent-dropdown");

        function updateTargetLabel() {
            var self = selfId();
            if (!currentTarget.id) {
                targetCurrent.textContent = "";
                return;
            }
            if (String(currentTarget.id) === String(self)) {
                targetCurrent.textContent = "Viewing: your account";
            } else {
                targetCurrent.textContent =
                    "Viewing: @" +
                    currentTarget.username +
                    (currentTarget.isPrivate ? " (private)" : "");
            }
        }

        function setActiveTab(tab) {
            document.querySelectorAll("#igt-tabs button").forEach(function (bb) {
                bb.classList.toggle("active", bb.dataset.tab === tab);
            });
        }

        function activeTabName() {
            var active = document.querySelector("#igt-tabs button.active");
            return active ? active.dataset.tab : "overview";
        }

        function updateBadge(count) {
            if (!count) return;
            badge.textContent = String(count);
            badge.style.display = "flex";
        }

        function buildRecentDropdown() {
            var list = loadRecent();
            if (!list.length) {
                recentDropdown.innerHTML = "";
                recentDropdown.classList.remove("visible");
                return;
            }
            var html = "";
            for (var i = 0; i < list.length; i++) {
                html +=
                    '<div class="igt-recent-item" data-idx="' +
                    i +
                    '">@' +
                    escapeHtml(list[i].username) +
                    ' <span style="color:#888;font-size:11px;">' +
                    new Date(list[i].at).toLocaleDateString() +
                    "</span></div>";
            }
            recentDropdown.innerHTML = html;
            recentDropdown.classList.add("visible");
            recentDropdown
                .querySelectorAll(".igt-recent-item")
                .forEach(function (item) {
                    item.onclick = function () {
                        var idx = parseInt(item.getAttribute("data-idx"), 10);
                        var entry = list[idx];
                        if (!entry) return;
                        currentTarget.id = String(entry.id);
                        currentTarget.username = entry.username;
                        currentTarget.isPrivate = !!entry.isPrivate;
                        currentTarget.isFollowedByViewer = !!entry.isFollowedByViewer;
                        targetInput.value = entry.username;
                        recentDropdown.classList.remove("visible");
                        updateTargetLabel();
                        setActiveTab("overview");
                        render(loadData(entry.id), "overview");
                        toast("Switched to @" + entry.username);
                    };
                });
        }

        targetInput.addEventListener("focus", function () {
            buildRecentDropdown();
        });
        targetInput.addEventListener("blur", function () {
            setTimeout(function () {
                recentDropdown.classList.remove("visible");
            }, 200);
        });
        targetInput.addEventListener("keydown", function (e) {
            if (e.key === "Enter") targetBtn.click();
        });

        targetBtn.onclick = async function () {
            var username = targetInput.value.trim();
            targetBtn.disabled = true;
            targetBtn.textContent = "...";
            try {
                var info = await resolveUsername(username);
                var self = selfId();
                if (info.isPrivate && String(info.id) !== String(self)) {
                    toast(
                        "@" +
                        info.username +
                        " is private. Instagram restricts follower/following list access to the account owner, even if you follow them.",
                    );
                    return;
                }
                currentTarget.id = String(info.id);
                currentTarget.username = info.username;
                currentTarget.isPrivate = info.isPrivate;
                currentTarget.isFollowedByViewer = info.isFollowedByViewer;
                targetInput.value =
                    info.username === "Your Account" ? "" : info.username;
                if (username)
                    addRecent(
                        info.username,
                        info.id,
                        info.isPrivate,
                        info.isFollowedByViewer,
                    );
                updateTargetLabel();
                setActiveTab("overview");
                render(loadData(info.id), "overview");
                toast(
                    info.username === "Your Account"
                        ? "Viewing your account — ready to scan"
                        : "Resolved @" + info.username + " — ready to scan",
                );
            } catch (err) {
                toast(err && err.message ? err.message : "Lookup failed.");
            } finally {
                targetBtn.disabled = false;
                targetBtn.textContent = "Go";
            }
        };

        // scan logic
        async function runScan(opts) {
            opts = opts || {};
            var target = opts.target || {
                id: currentTarget.id,
                username: currentTarget.username,
                isPrivate: currentTarget.isPrivate,
                isFollowedByViewer: currentTarget.isFollowedByViewer,
            };
            var self = selfId();
            if (!target.id) {
                if (!self) throw new Error("Not logged in to Instagram.");
                target.id = String(self);
                target.username = "Your Account";
                target.isPrivate = false;
            }
            var isSelf = String(target.id) === String(self);
            if (target.isPrivate && !isSelf) {
                throw new Error(
                    "@" +
                    target.username +
                    " is a private account. Instagram restricts follower/following list access to the account owner, even if you follow them.",
                );
            }

            await ensureApiReady();

            var old = loadData(target.id);
            var oldFollowing = asStringList(old.following);
            var oldFollowers = asStringList(old.followers);
            var oldFollowersSet = toSet(oldFollowers);
            var oldNotFB = oldFollowing.filter(function (u) {
                return !has(oldFollowersSet, u);
            });
            var oldNotFBSet = toSet(oldNotFB);
            var hadBaseline = !!old.scannedAt;

            var onProgress = opts.onProgress || null;
            var following = await fetchAllFriendships(
                target.id,
                "following",
                "Following",
                onProgress
                    ? function (page, count, hasNext, label) {
                        onProgress(
                            page,
                            count,
                            hasNext,
                            label,
                            oldFollowing.length,
                            oldFollowers.length,
                        );
                    }
                    : null,
            );
            await jitteredSleep(1200);
            var followers = await fetchAllFriendships(
                target.id,
                "followers",
                "Followers",
                onProgress
                    ? function (page, count, hasNext, label) {
                        onProgress(
                            page,
                            count,
                            hasNext,
                            label,
                            oldFollowing.length,
                            oldFollowers.length,
                        );
                    }
                    : null,
            );

            var followingSet = toSet(following);
            var followersSet = toSet(followers);
            var unfollowers = following.filter(function (u) {
                return !has(followersSet, u);
            });
            var fans = followers.filter(function (u) {
                return !has(followingSet, u);
            });
            var newUnfollowers = hadBaseline
                ? unfollowers.filter(function (u) {
                    return !has(oldNotFBSet, u);
                })
                : [];
            var unfollowedMe = hadBaseline
                ? oldFollowers.filter(function (u) {
                    return !has(followersSet, u);
                })
                : [];

            var log = Array.isArray(old.log) ? old.log.slice() : [];
            if (unfollowedMe.length) {
                var now = Date.now();
                for (var i = 0; i < unfollowedMe.length; i++) {
                    log.push({
                        msg: isSelf
                            ? "@" + unfollowedMe[i] + " unfollowed you"
                            : "@" + unfollowedMe[i] + " unfollowed @" + target.username,
                        at: now + i,
                    });
                }
                if (log.length > MAX_LOG_ENTRIES) log = log.slice(-MAX_LOG_ENTRIES);
                var toastLimit = Math.min(3, unfollowedMe.length);
                for (var t = 0; t < toastLimit; t++) {
                    toast(
                        isSelf
                            ? "@" + unfollowedMe[t] + " unfollowed you"
                            : "@" + unfollowedMe[t] + " unfollowed @" + target.username,
                    );
                }
                if (unfollowedMe.length > toastLimit) {
                    toast(
                        "+" +
                        (unfollowedMe.length - toastLimit) +
                        " more unfollow event" +
                        (unfollowedMe.length - toastLimit === 1 ? "" : "s"),
                    );
                }
            } else if (log.length > MAX_LOG_ENTRIES) {
                log = log.slice(-MAX_LOG_ENTRIES);
            }

            var data = {
                targetId: String(target.id),
                targetUsername: target.username,
                isSelf: isSelf,
                following: following,
                followers: followers,
                priorNotFB: oldNotFB,
                oldFollowers: oldFollowers,
                unfollowers: unfollowers,
                newUnfollowers: newUnfollowers,
                fans: fans,
                unfollowedMe: unfollowedMe,
                scannedAt: Date.now(),
                log: log,
            };
            saveData(target.id, data);
            if (isSelf && newUnfollowers.length) updateBadge(newUnfollowers.length);
            return data;
        }

        async function performScan(opts) {
            if (scanning) throw new Error("A scan is already in progress.");
            scanning = true;
            try {
                return await runScan(opts);
            } finally {
                scanning = false;
            }
        }

        // ui rendering
        function render(data, tab) {
            data = data || {};
            var following = asStringList(data.following);
            var followers = asStringList(data.followers);
            var followingSet = toSet(following);
            var followersSet = toSet(followers);
            var unfollowers = following.filter(function (u) {
                return !has(followersSet, u);
            });
            var fans = followers.filter(function (u) {
                return !has(followingSet, u);
            });
            var newUnfollowers;
            if (Array.isArray(data.newUnfollowers)) {
                newUnfollowers = asStringList(data.newUnfollowers);
            } else {
                // old saved data from before 1.5, work out NEW from the last scan
                var priorSet = toSet(asStringList(data.priorNotFB));
                var hadBaselineLegacy =
                    !!data.scannedAt && Array.isArray(data.priorNotFB);
                newUnfollowers = hadBaselineLegacy
                    ? unfollowers.filter(function (u) {
                        return !has(priorSet, u);
                    })
                    : [];
            }
            var log = Array.isArray(data.log) ? data.log : [];
            var self = selfId();
            var targetId = data.targetId || currentTarget.id || self;
            var isSelf =
                typeof data.isSelf === "boolean"
                    ? data.isSelf
                    : String(targetId) === String(self);
            var targetUsername =
                data.targetUsername || currentTarget.username || "Your Account";
            var displayTarget = isSelf ? "your account" : "@" + targetUsername;
            var newSet = toSet(newUnfollowers);

            var html = "";
            if (tab === "overview") {
                html += '<div class="igt-stat-row">';
                html +=
                    '<div class="igt-stat"><div class="igt-stat-val">' +
                    following.length +
                    '</div><div class="igt-stat-lbl">Following</div></div>';
                html +=
                    '<div class="igt-stat"><div class="igt-stat-val">' +
                    followers.length +
                    '</div><div class="igt-stat-lbl">Followers</div></div>';
                html +=
                    '<div class="igt-stat"><div class="igt-stat-val">' +
                    unfollowers.length +
                    '</div><div class="igt-stat-lbl">Unfollowers</div></div>';
                html += "</div>";
                html +=
                    '<div style="font-size:11px;color:#888;text-align:center;margin-bottom:10px;">' +
                    escapeHtml(displayTarget) +
                    " — Last scan: " +
                    (data.scannedAt
                        ? new Date(data.scannedAt).toLocaleString()
                        : "never") +
                    "</div>";
                if (!isSelf) {
                    html +=
                        '<div style="font-size:11px;color:#aaa;text-align:center;margin-bottom:10px;">Unfollowers/Fans shown for @' +
                        escapeHtml(targetUsername) +
                        " (not your account)</div>";
                }
                if (newUnfollowers.length) {
                    html += '<div class="igt-section-title">New Unfollowers</div>';
                    for (var n = 0; n < newUnfollowers.length; n++) {
                        html +=
                            '<div class="igt-user-row"><a href="https://instagram.com/' +
                            encodeURIComponent(newUnfollowers[n]) +
                            '" target="_blank" rel="noopener">@' +
                            escapeHtml(newUnfollowers[n]) +
                            '</a><span class="igt-user-tag">NEW</span></div>';
                    }
                }
                html += '<div class="igt-scan-status" id="igt-scan-status"></div>';
                html +=
                    '<div class="igt-scan-progress" id="igt-scan-progress" style="display:none"><div class="igt-scan-progress-bar" id="igt-scan-bar"></div></div>';
                html +=
                    '<button id="igt-scan-btn"' +
                    (scanning ? " disabled" : "") +
                    ">" +
                    (scanning ? "Scanning..." : "Scan Now") +
                    "</button>";
            } else if (tab === "unfollowers") {
                if (unfollowers.length) {
                    html +=
                        '<div class="igt-section-title"><span>Unfollowers (' +
                        unfollowers.length +
                        ") — " +
                        escapeHtml(displayTarget) +
                        "</span></div>";
                    html += '<div class="igt-export-bar">';
                    html +=
                        '<button class="igt-export-btn" id="igt-copy-unfollowers">Copy List</button>';
                    html +=
                        '<button class="igt-export-btn" id="igt-csv-unfollowers">Export CSV</button>';
                    html +=
                        '<button class="igt-export-btn" id="igt-txt-unfollowers">Export TXT</button>';
                    html += "</div>";
                    for (var j = 0; j < unfollowers.length; j++) {
                        var isNew = has(newSet, unfollowers[j]);
                        html +=
                            '<div class="igt-user-row"><a href="https://instagram.com/' +
                            encodeURIComponent(unfollowers[j]) +
                            '" target="_blank" rel="noopener">@' +
                            escapeHtml(unfollowers[j]) +
                            "</a>" +
                            (isNew ? '<span class="igt-user-tag">NEW</span>' : "") +
                            "</div>";
                    }
                } else {
                    html +=
                        '<div class="igt-empty">No unfollowers found for ' +
                        escapeHtml(displayTarget) +
                        "</div>";
                }
            } else if (tab === "fans") {
                if (fans.length) {
                    html +=
                        '<div class="igt-section-title"><span>Fans (' +
                        fans.length +
                        ") — " +
                        escapeHtml(displayTarget) +
                        "</span></div>";
                    html += '<div class="igt-export-bar">';
                    html +=
                        '<button class="igt-export-btn" id="igt-copy-fans">Copy List</button>';
                    html +=
                        '<button class="igt-export-btn" id="igt-csv-fans">Export CSV</button>';
                    html +=
                        '<button class="igt-export-btn" id="igt-txt-fans">Export TXT</button>';
                    html += "</div>";
                    for (var f = 0; f < fans.length; f++) {
                        html +=
                            '<div class="igt-user-row"><a href="https://instagram.com/' +
                            encodeURIComponent(fans[f]) +
                            '" target="_blank" rel="noopener">@' +
                            escapeHtml(fans[f]) +
                            "</a></div>";
                    }
                } else {
                    html +=
                        '<div class="igt-empty">No fans for ' +
                        escapeHtml(displayTarget) +
                        "</div>";
                }
            } else if (tab === "log") {
                if (log.length) {
                    html +=
                        '<div class="igt-section-title">Recent Activity — ' +
                        escapeHtml(displayTarget) +
                        "</div>";
                    var reversed = log.slice().reverse();
                    for (var k = 0; k < reversed.length && k < 30; k++) {
                        var entry = reversed[k];
                        if (!entry) continue;
                        html +=
                            '<div class="igt-user-row"><span>' +
                            escapeHtml(entry.msg) +
                            '</span><span style="font-size:11px;color:#888;">' +
                            new Date(entry.at).toLocaleString() +
                            "</span></div>";
                    }
                } else {
                    html += '<div class="igt-empty">No activity yet</div>';
                }
            }
            $body.innerHTML = html;

            var safeName = safeFilename(targetUsername);
            var dateStamp = new Date().toISOString().slice(0, 10);

            var copyBtn = $body.querySelector("#igt-copy-unfollowers");
            if (copyBtn) {
                copyBtn.onclick = function () {
                    copyToClipboard(
                        unfollowers
                            .map(function (u) {
                                return "@" + u;
                            })
                            .join("\n"),
                    );
                };
            }
            var csvBtn = $body.querySelector("#igt-csv-unfollowers");
            if (csvBtn) {
                csvBtn.onclick = function () {
                    var csv = "Username,Link,Status\n";
                    for (var i = 0; i < unfollowers.length; i++) {
                        csv +=
                            unfollowers[i] +
                            ",https://instagram.com/" +
                            encodeURIComponent(unfollowers[i]) +
                            "," +
                            (has(newSet, unfollowers[i]) ? "NEW" : "") +
                            "\n";
                    }
                    downloadFile(
                        csv,
                        "unfollowers_" + safeName + "_" + dateStamp + ".csv",
                        "text/csv",
                    );
                    toast("CSV downloaded");
                };
            }
            var txtBtn = $body.querySelector("#igt-txt-unfollowers");
            if (txtBtn) {
                txtBtn.onclick = function () {
                    var desc = isSelf
                        ? "people you follow who don't follow you back"
                        : "people @" + targetUsername + " follows who don't follow back";
                    var txt =
                        "Unfollowers for " +
                        (isSelf ? "your account" : "@" + targetUsername) +
                        " (" +
                        desc +
                        ")\n";
                    txt +=
                        "Scanned: " +
                        (data.scannedAt
                            ? new Date(data.scannedAt).toLocaleString()
                            : "never") +
                        "\n";
                    txt += "Total: " + unfollowers.length + "\n\n";
                    for (var i = 0; i < unfollowers.length; i++) {
                        txt +=
                            i +
                            1 +
                            ". @" +
                            unfollowers[i] +
                            (has(newSet, unfollowers[i]) ? " [NEW]" : "") +
                            "\n";
                    }
                    downloadFile(
                        txt,
                        "unfollowers_" + safeName + "_" + dateStamp + ".txt",
                        "text/plain",
                    );
                    toast("TXT downloaded");
                };
            }

            var fansCopyBtn = $body.querySelector("#igt-copy-fans");
            if (fansCopyBtn) {
                fansCopyBtn.onclick = function () {
                    copyToClipboard(
                        fans
                            .map(function (u) {
                                return "@" + u;
                            })
                            .join("\n"),
                    );
                };
            }
            var fansCsvBtn = $body.querySelector("#igt-csv-fans");
            if (fansCsvBtn) {
                fansCsvBtn.onclick = function () {
                    var csv = "Username,Link\n";
                    for (var i = 0; i < fans.length; i++) {
                        csv +=
                            fans[i] +
                            ",https://instagram.com/" +
                            encodeURIComponent(fans[i]) +
                            "\n";
                    }
                    downloadFile(
                        csv,
                        "fans_" + safeName + "_" + dateStamp + ".csv",
                        "text/csv",
                    );
                    toast("CSV downloaded");
                };
            }
            var fansTxtBtn = $body.querySelector("#igt-txt-fans");
            if (fansTxtBtn) {
                fansTxtBtn.onclick = function () {
                    var desc = isSelf
                        ? "people who follow you but you don't follow back"
                        : "people who follow @" +
                        targetUsername +
                        " but they don't follow back";
                    var txt =
                        "Fans of " +
                        (isSelf ? "your account" : "@" + targetUsername) +
                        " (" +
                        desc +
                        ")\n";
                    txt +=
                        "Scanned: " +
                        (data.scannedAt
                            ? new Date(data.scannedAt).toLocaleString()
                            : "never") +
                        "\n";
                    txt += "Total: " + fans.length + "\n\n";
                    for (var i = 0; i < fans.length; i++) {
                        txt += i + 1 + ". @" + fans[i] + "\n";
                    }
                    downloadFile(
                        txt,
                        "fans_" + safeName + "_" + dateStamp + ".txt",
                        "text/plain",
                    );
                    toast("TXT downloaded");
                };
            }

            var sb = $body.querySelector("#igt-scan-btn");
            if (sb) {
                sb.onclick = async function () {
                    var scanTarget = {
                        id: currentTarget.id,
                        username: currentTarget.username,
                        isPrivate: currentTarget.isPrivate,
                        isFollowedByViewer: currentTarget.isFollowedByViewer,
                    };
                    sb.disabled = true;
                    sb.textContent = "Scanning...";

                    var statusEl = document.getElementById("igt-scan-status");
                    var progressEl = document.getElementById("igt-scan-progress");
                    var barEl = document.getElementById("igt-scan-bar");
                    if (progressEl) progressEl.style.display = "block";
                    if (statusEl) statusEl.textContent = "Preparing...";

                    var progress = 0;
                    var curLabel = "";
                    var tick = setInterval(function () {
                        progress = Math.min(88, progress + 1.5);
                        if (barEl) barEl.style.width = progress + "%";
                    }, 500);

                    function onProgress(
                        page,
                        count,
                        hasNext,
                        label,
                        estFollowing,
                        estFollowers,
                    ) {
                        var isFollowersStage = label === "Followers";
                        var base = isFollowersStage ? 50 : 0;
                        var est = Math.max(
                            isFollowersStage ? estFollowers : estFollowing,
                            100,
                        );
                        var stagePct = Math.min(44, Math.round((count / est) * 44));
                        var pct = base + stagePct;
                        if (curLabel !== label) {
                            curLabel = label;
                            if (progress < base) progress = base;
                        }
                        if (progress < pct) progress = pct;
                        if (statusEl)
                            statusEl.textContent =
                                (isFollowersStage
                                    ? "Loading followers: "
                                    : "Loading following: ") +
                                count +
                                (hasNext ? "..." : " loaded");
                        if (barEl) barEl.style.width = progress + "%";
                    }

                    try {
                        var newData = await performScan({
                            target: scanTarget,
                            onProgress: onProgress,
                        });
                        clearInterval(tick);
                        if (barEl) barEl.style.width = "100%";
                        if (statusEl) statusEl.textContent = "";
                        var stillViewingSame =
                            String(currentTarget.id) === String(newData.targetId);
                        if (stillViewingSame) {
                            render(newData, activeTabName());
                        } else if (panel.style.display === "flex") {
                            render(loadData(currentTarget.id), activeTabName());
                        } else {
                            sb.disabled = false;
                            sb.textContent = "Scan Now";
                        }
                        toast(
                            "Done: " +
                            newData.following.length +
                            " following, " +
                            newData.followers.length +
                            " followers for " +
                            (newData.isSelf
                                ? "your account"
                                : "@" + newData.targetUsername),
                        );
                    } catch (err) {
                        clearInterval(tick);
                        if (progressEl) progressEl.style.display = "none";
                        if (statusEl) statusEl.textContent = "";
                        sb.disabled = false;
                        sb.textContent = "Scan Now";
                        toast(
                            "Error: " + (err && err.message ? err.message : "Scan failed."),
                        );
                    }
                };
            }

            document.querySelectorAll("#igt-tabs button").forEach(function (b) {
                b.onclick = function () {
                    setActiveTab(b.dataset.tab);
                    render(data, b.dataset.tab);
                };
            });
        }

        // open/close the panel
        floatBtn.onclick = function () {
            var vis = panel.style.display === "flex";
            panel.style.display = vis ? "none" : "flex";
            if (!vis) {
                var targetId = currentTarget.id || selfId();
                var data = targetId ? loadData(targetId) : {};
                updateTargetLabel();
                setActiveTab("overview");
                render(data, "overview");
            }
        };
        document.getElementById("igt-panel-close").onclick = function () {
            panel.style.display = "none";
        };

        // auto scan for your own account
        async function maybeAutoScan() {
            if (scanning) return;
            var self = selfId();
            if (!self) return;
            var oldData = loadData(self);
            if (oldData.scannedAt && Date.now() - oldData.scannedAt < COOLDOWN_MS)
                return;
            try {
                var newData = await performScan({
                    target: {
                        id: String(self),
                        username: "Your Account",
                        isPrivate: false,
                        isFollowedByViewer: true,
                    },
                });
                if (
                    newData.isSelf &&
                    newData.newUnfollowers &&
                    newData.newUnfollowers.length
                ) {
                    updateBadge(newData.newUnfollowers.length);
                }
                if (
                    panel.style.display === "flex" &&
                    String(currentTarget.id) === String(self)
                ) {
                    render(newData, activeTabName());
                }
            } catch (_) { }
        }

        // startup
        var self = selfId();
        if (self) {
            currentTarget.id = String(self);
            currentTarget.username = "Your Account";
            currentTarget.isPrivate = false;
            currentTarget.isFollowedByViewer = true;
            updateTargetLabel();
            var initial = loadData(self);
            if (initial.following && initial.followers) {
                var initUnfollowers = Array.isArray(initial.newUnfollowers)
                    ? asStringList(initial.newUnfollowers)
                    : [];
                if (initUnfollowers.length) updateBadge(initUnfollowers.length);
            }
        }

        setTimeout(
            function () {
                maybeAutoScan();
            },
            8000 + Math.random() * 4000,
        );
        setInterval(function () {
            maybeAutoScan();
        }, AUTO_SCAN_MS);
    });
})();
