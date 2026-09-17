// ==UserScript==
// @name         Instagram Unfollow Tracker
// @namespace    oryvo.igtracker
// @version      1.4
// @description  Tracks unfollowers via live Instagram API interception. Works from any page.
// @author       Sathvik Sridar (github.com/User319183) — built with Oryvo (oryvo.ai) by Covalence Systems Inc.
// @match        https://www.instagram.com/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
  "use strict";
  if (window.__igt_loaded) return;
  window.__igt_loaded = true;

  var sleep = function(ms) { return new Promise(function(r) { setTimeout(r, ms); }); };
  var LS_KEY = "igt_v3_data";
  var META_KEY = "igt_v3_meta";
  var RECENT_KEY = "igt_v3_recent";
  var COOLDOWN_MS = 10 * 60 * 1000;

  var currentTarget = { id: null, username: null, isPrivate: false, isFollowedByViewer: false };
  var apiMeta = loadMeta();
  var lastApiError = null;

  function loadData(userId) {
    var key = LS_KEY + "_" + (userId || getCookie("ds_user_id") || "unknown");
    try { return JSON.parse(sessionStorage.getItem(key)) || {}; } catch (_) { return {}; }
  }
  function saveData(userId, obj) {
    var key = LS_KEY + "_" + (userId || getCookie("ds_user_id") || "unknown");
    try { sessionStorage.setItem(key, JSON.stringify(obj)); } catch (_) {}
  }
  function loadMeta() {
    try { return JSON.parse(sessionStorage.getItem(META_KEY)) || {}; } catch (_) { return {}; }
  }
  function saveMeta(obj) {
    try { sessionStorage.setItem(META_KEY, JSON.stringify(obj)); } catch (_) {}
  }
  function loadRecent() {
    try { return JSON.parse(sessionStorage.getItem(RECENT_KEY)) || []; } catch (_) { return []; }
  }
  function saveRecent(list) {
    try { sessionStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 10))); } catch (_) {}
  }
  function addRecent(username, id) {
    var list = loadRecent();
    list = list.filter(function(r) { return r.username !== username; });
    list.unshift({ username: username, id: id, at: Date.now() });
    saveRecent(list);
  }

  function getCookie(name) {
    var m = document.cookie.match(new RegExp("(?:^|; )" + name.replace(/([.$?*|{}()\[\]\\\/+^])/g, "\\$1") + "=([^;]*)"));
    return m ? decodeURIComponent(m[1]) : null;
  }

  function parseResponseBody(resp) {
    return new Promise(function(resolve) {
      var clone = resp.clone();
      clone.text().then(function(text) {
        var json = null;
        try { json = JSON.parse(text); } catch (_) {}
        resolve({ text: text, json: json });
      }).catch(function() { resolve({ text: "", json: null }); });
    });
  }

  function extractErrorMessage(status, body) {
    if (body && body.message) return body.message;
    if (body && body.error && body.error.message) return body.error.message;
    if (body && body.status === "fail" && body.feedback_title) return body.feedback_title + " — " + (body.feedback_message || "");
    if (body && body.checkpoint_url) return "Instagram security checkpoint required.";
    if (body && body.login_required) return "Instagram requires login. Please refresh and log in.";
    if (status === 401) return "Unauthorized. Instagram may have expired your session.";
    if (status === 403) return "Forbidden. Instagram is blocking this request.";
    if (status === 404) return "Not found.";
    if (status === 429) return "Rate limited by Instagram. Wait a few minutes.";
    return "Instagram API error: " + status;
  }

  function getHeaders(extra) {
    var h = {
      "Accept": "*/*",
      "Accept-Language": "en-US,en;q=0.9",
      "X-IG-App-ID": "936619743392459",
      "X-Requested-With": "XMLHttpRequest",
      "X-CSRFToken": getCookie("csrftoken") || "",
      "X-ASBD-ID": "129477",
      "Referer": "https://www.instagram.com/",
      "sec-fetch-dest": "empty",
      "sec-fetch-mode": "cors",
      "sec-fetch-site": "same-origin"
    };
    if (apiMeta.wwwClaim) h["X-IG-WWW-Claim"] = apiMeta.wwwClaim;
    if (apiMeta.zeroNonce) h["X-Bloks-Version-Id"] = apiMeta.zeroNonce;
    if (extra) { for (var k in extra) { if (extra.hasOwnProperty(k)) h[k] = extra[k]; } }
    return h;
  }

  function sniffWwwClaimFromInit() {
    var claim = null;
    try {
      if (window.__initialData && window.__initialData.config && window.__initialData.config.www_claim) {
        claim = window.__initialData.config.www_claim;
      }
    } catch (_) {}
    if (!claim) {
      try {
        var sd = window._sharedData;
        if (sd && sd.config && sd.config.www_claim) claim = sd.config.www_claim;
      } catch (_) {}
    }
    if (!claim) {
      var scripts = document.querySelectorAll("script:not([src])");
      for (var i = 0; i < scripts.length; i++) {
        var text = scripts[i].textContent || "";
        var m = text.match(/"www_claim":"([^"]+)"/);
        if (m) { claim = m[1]; break; }
        m = text.match(/"x_ig_www_claim":"([^"]+)"/);
        if (m) { claim = m[1]; break; }
      }
    }
    if (claim && (!apiMeta.wwwClaim || apiMeta.wwwClaim !== claim)) {
      apiMeta.wwwClaim = claim;
      saveMeta(apiMeta);
    }
  }

  var _origFetch = window.fetch;
  window.fetch = function() {
    var args = Array.prototype.slice.call(arguments);
    var url = args[0];
    var opts = args[1] || {};

    // Capture WWW-Claim and any Bloks nonce from outgoing requests
    if (opts.headers) {
      var h = opts.headers;
      if (typeof h.get === "function") {
        var claim = h.get("X-IG-WWW-Claim") || h.get("x-ig-www-claim");
        if (claim) { apiMeta.wwwClaim = claim; saveMeta(apiMeta); }
        var bloks = h.get("X-Bloks-Version-Id") || h.get("x-bloks-version-id");
        if (bloks) { apiMeta.zeroNonce = bloks; saveMeta(apiMeta); }
      } else if (typeof h === "object") {
        for (var key in h) {
          if (key.toLowerCase() === "x-ig-www-claim") { apiMeta.wwwClaim = h[key]; saveMeta(apiMeta); }
          if (key.toLowerCase() === "x-bloks-version-id") { apiMeta.zeroNonce = h[key]; saveMeta(apiMeta); }
        }
      }
    }

    var urlStr = typeof url === "string" ? url : (url && url.href ? url.href : "");

    // Capture cursors and API patterns from Instagram's own calls
    if (urlStr.indexOf("/api/v1/friendships/") !== -1) {
      try {
        var u = new URL(urlStr, location.origin);
        if (u.searchParams.has("max_id")) {
          var cursor = u.searchParams.get("max_id");
          if (cursor) { apiMeta.lastCursor = cursor; saveMeta(apiMeta); }
        }
      } catch (_) {}
    }

    return _origFetch.apply(this, args);
  };

  async function apiGet(url, options) {
    var resp = await _origFetch(url, options);
    var body = await parseResponseBody(resp);
    if (!resp.ok) {
      throw new Error(extractErrorMessage(resp.status, body.json));
    }
    if (body.json && body.json.status === "fail") {
      throw new Error(extractErrorMessage(resp.status, body.json));
    }
    return { response: resp, body: body.json, text: body.text };
  }

  async function fetchFriendshipsPage(userId, listType, after) {
    var base = "https://www.instagram.com/api/v1/friendships/" + encodeURIComponent(userId) + "/" + listType + "/";
    var params = new URLSearchParams();
    params.set("count", "100");
    if (after) params.set("max_id", after);
    var url = base + "?" + params.toString();
    var result = await apiGet(url, {
      method: "GET",
      headers: getHeaders(),
      credentials: "include"
    });
    return result.body || {};
  }

  async function jitteredSleep(baseMs) {
    var jitter = Math.floor(Math.random() * baseMs * 0.5);
    await sleep(baseMs + jitter);
  }

  async function fetchAllFriendships(userId, listType, label, onProgress) {
    var all = [];
    var after = null;
    var hasNext = true;
    var page = 0;
    var maxPages = 500;
    while (hasNext && page < maxPages) {
      var body = await fetchFriendshipsPage(userId, listType, after);
      var users = (body.users || []);
      for (var i = 0; i < users.length; i++) {
        all.push(users[i].username || users[i].pk || "");
      }
      hasNext = !!body.next_max_id;
      after = body.next_max_id || null;
      page++;
      if (onProgress) onProgress(page, all.length, hasNext);
      if (hasNext) {
        var baseDelay = page <= 3 ? 600 : 1100;
        await jitteredSleep(baseDelay);
      }
    }
    return all;
  }

  async function searchUserFallback(username) {
    var url = "https://www.instagram.com/api/v1/web/search/topsearch/?query=" + encodeURIComponent(username) + "&count=1";
    var result = await apiGet(url, {
      method: "GET",
      headers: getHeaders(),
      credentials: "include"
    });
    var users = (result.body.users || []);
    for (var i = 0; i < users.length; i++) {
      var u = (users[i].user || users[i]);
      if ((u.username || "").toLowerCase() === username.toLowerCase()) {
        return {
          id: String(u.pk || u.id),
          username: u.username,
          isPrivate: !!u.is_private,
          isFollowedByViewer: false
        };
      }
    }
    throw new Error("User not found in search results.");
  }

  function extractJSONFromCall(html, funcName) {
    var idx = html.indexOf(funcName);
    if (idx === -1) return null;
    var parenIdx = html.indexOf('(', idx);
    if (parenIdx === -1) return null;
    var commaIdx = html.indexOf(',', parenIdx);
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
        if (ch === '\\') { i++; continue; }
        if (ch === stringChar) inString = false;
        continue;
      }
      if (ch === '"' || ch === "'") { inString = true; stringChar = ch; continue; }
      if (ch === '{' || ch === '[') depth++;
      if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    if (end === -1) return null;
    try { return JSON.parse(html.substring(start, end)); } catch (e) { return null; }
  }

  async function scrapeProfilePage(username) {
    var url = "https://www.instagram.com/" + username + "/";
    var resp = await _origFetch(url, {
      method: "GET",
      headers: {
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Referer": "https://www.instagram.com/",
        "sec-fetch-dest": "document",
        "sec-fetch-mode": "navigate",
        "sec-fetch-site": "same-origin"
      },
      credentials: "include"
    });
    if (resp.status === 404) throw new Error("User @" + username + " not found.");
    if (!resp.ok) throw new Error("Could not load profile page (" + resp.status + ")");
    var html = await resp.text();

    var userData = null;
    var uname = username.toLowerCase();

    var addData = extractJSONFromCall(html, 'window.__additionalDataLoaded');
    if (addData) {
      var user = ((((addData || {}).graphql || {}).user) || (((addData || {}).raw || {}).user));
      if (user && user.id && (user.username || "").toLowerCase() === uname) userData = user;
    }

    if (!userData) {
      var m1 = html.match(/window\._sharedData\s*=\s*({.+?});<\/script>/);
      if (m1) {
        try {
          var sd = JSON.parse(m1[1]);
          var user = (((((sd || {}).entry_data || {}).ProfilePage || [])[0] || {}).graphql || {}).user;
          if (user) userData = user;
        } catch (e) {}
      }
    }

    if (!userData) {
      var initData = extractJSONFromCall(html, 'window.__initialDataLoaded');
      if (initData) {
        var user = (((initData || {}).root || {}).graphql || {}).user;
        if (user) userData = user;
      }
    }

    if (!userData) {
      var ldScripts = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/gs) || [];
      for (var i = 0; i < ldScripts.length; i++) {
        try {
          var ld = JSON.parse(ldScripts[i].replace(/<script type="application\/ld\+json">|<\/script>/g, ""));
          if (ld && ld.mainEntityofPage) {
            var ent = ld.mainEntityofPage;
            if (ent.identifier) {
              if ((ent.name || "").toLowerCase() === uname || (ent.identifier.name || "").toLowerCase() === uname) {
                userData = { id: String(ent.identifier.value || ent.identifier), username: username };
                break;
              }
            }
          }
        } catch (e) {}
      }
    }

    if (!userData) {
      var scripts = html.match(/<script[^>]*>.*?<\/script>/gs) || [];
      for (var i = 0; i < scripts.length; i++) {
        var s = scripts[i].replace(/<script[^>]*>|<\/script>/g, "");
        if (s.indexOf('"username":"' + username + '"') !== -1 || s.indexOf('"username": "' + username + '"') !== -1 || s.indexOf('"username":"' + uname + '"') !== -1 || s.indexOf('"username": "' + uname + '"') !== -1) {
          var uMatch = s.match(/"user":\s*({(?:[^{}]|{[^{}]*})*})/);
          if (uMatch) {
            try { var u = JSON.parse(uMatch[1]); if (u.id) { userData = u; break; } } catch (e) {}
          }
          var rawMatch = s.match(new RegExp('"id":\s*"(\d+)"[^}]*"username":\s*"' + username.replace(/\./g, '\\\\.') + '"'));
          if (rawMatch) { userData = { id: rawMatch[1], username: username }; break; }
        }
      }
    }

    if (!userData) {
      var globalMatch = html.match(new RegExp('"id":\s*"(\d+)"[^}]*"username":\s*"' + username.replace(/\./g, '\\\\.') + '"'));
      if (globalMatch) userData = { id: globalMatch[1], username: username };
    }

    if (!userData || !userData.id) throw new Error("Could not extract user data from profile page.");

    return {
      id: String(userData.id),
      username: userData.username || username,
      isPrivate: !!userData.is_private,
      isFollowedByViewer: !!userData.followed_by_viewer
    };
  }

  async function resolveUsername(username) {
    if (!username || username.trim() === "") {
      var selfId = getCookie("ds_user_id");
      if (!selfId) throw new Error("Not logged in to Instagram.");
      return { id: selfId, username: "Your Account", isPrivate: false, isFollowedByViewer: true };
    }
    username = username.trim().toLowerCase().replace(/^@/, "");
    var url = "https://www.instagram.com/api/v1/users/web_profile_info/?username=" + encodeURIComponent(username);
    var resp = await _origFetch(url, {
      method: "GET",
      headers: getHeaders(),
      credentials: "include"
    });
    var body = await parseResponseBody(resp);
    if (resp.status === 404) throw new Error("User @" + username + " not found.");
    if (resp.status === 429 || resp.status === 403 || resp.status === 401) {
      try {
        return await searchUserFallback(username);
      } catch (e) {
        await sleep(1200);
        try {
          return await scrapeProfilePage(username);
        } catch (e2) {
          throw new Error("User lookup blocked (" + resp.status + "). " + e2.message);
        }
      }
    }
    if (!resp.ok) throw new Error("Error looking up @" + username + " (" + resp.status + ")");
    var json = body.json;
    if (!json) throw new Error("Invalid response from Instagram. Please refresh the page.");
    var user = (json.data || {}).user;
    if (!user) throw new Error("User @" + username + " not found.");
    return {
      id: user.id,
      username: user.username,
      isPrivate: !!user.is_private,
      isFollowedByViewer: !!user.followed_by_viewer
    };
  }

  function toast(msg) {
    var t = document.createElement("div");
    t.className = "igt-toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function() { t.style.opacity = "0"; t.style.transition = "opacity .4s"; }, 2800);
    setTimeout(function() { if (t.parentNode) t.parentNode.removeChild(t); }, 3200);
  }

  async function ensureApiReady() {
    sniffWwwClaimFromInit();
    if (!getCookie("ds_user_id")) throw new Error("Not logged in to Instagram.");
    if (!getCookie("csrftoken")) throw new Error("Instagram session cookie missing. Refresh the page.");
  }


  // ================================================================
  //  EXPORT HELPERS
  // ================================================================
  function copyToClipboard(text) {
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

  function downloadFile(content, filename, mime) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(function() {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }

  // ================================================================
  //  UI STYLES — clean dark theme
  // ================================================================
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
    "#igt-target-current{font-size:12px;color:#888;padding:4px 20px 0;}",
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
    ".igt-toast{position:fixed;top:20px;right:20px;z-index:1002;",
    "background:#1e1e1e;border:1px solid #333;color:#fff;padding:12px 16px;",
    "border-radius:14px;font-size:13px;font-weight:700;box-shadow:0 8px 32px rgba(0,0,0,.4);",
    "animation:igt-slide .4s ease;max-width:360px;}"
  ].join("\n");

  var domReady = new Promise(function(resolve) {
    if (document.readyState === "complete" || document.readyState === "interactive") {
      resolve();
    } else {
      document.addEventListener("DOMContentLoaded", resolve);
    }
  });

  domReady.then(function() {
    var styleEl = document.createElement("style");
    styleEl.textContent = css;
    document.head.appendChild(styleEl);

    var floatBtn = document.createElement("div");
    floatBtn.id = "igt-float";
    floatBtn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>';
    var badge = document.createElement("div");
    badge.id = "igt-badge";
    floatBtn.appendChild(badge);
    document.body.appendChild(floatBtn);

    var panel = document.createElement("div");
    panel.id = "igt-panel";
    panel.innerHTML = '<div id="igt-panel-header"><h2>Unfollow Tracker</h2><button id="igt-panel-close">&times;</button></div><div id="igt-target-bar"><input id="igt-target-input" type="text" placeholder="username (leave blank for yourself)" autocomplete="off" /><button id="igt-target-btn">Go</button><div id="igt-recent-dropdown"></div></div><div id="igt-target-current"></div><div id="igt-tabs"><button data-tab="overview" class="active">Overview</button><button data-tab="unfollowers">Unfollowers</button><button data-tab="fans">Fans</button><button data-tab="log">Activity</button></div><div id="igt-panel-body"></div>';
    document.body.appendChild(panel);

    var $body = document.getElementById("igt-panel-body");
    var targetInput = document.getElementById("igt-target-input");
    var targetBtn = document.getElementById("igt-target-btn");
    var targetCurrent = document.getElementById("igt-target-current");
    var recentDropdown = document.getElementById("igt-recent-dropdown");

    function buildRecentDropdown() {
      var list = loadRecent();
      if (!list.length) {
        recentDropdown.innerHTML = '';
        recentDropdown.classList.remove("visible");
        return;
      }
      var html = '';
      for (var i = 0; i < list.length; i++) {
        html += '<div class="igt-recent-item" data-user="' + list[i].username + '" data-id="' + list[i].id + '">@' + list[i].username + ' <span style="color:#888;font-size:11px;">' + new Date(list[i].at).toLocaleDateString() + '</span></div>';
      }
      recentDropdown.innerHTML = html;
      recentDropdown.classList.add("visible");
      document.querySelectorAll(".igt-recent-item").forEach(function(item) {
        item.onclick = function() {
          var username = item.getAttribute("data-user");
          var id = item.getAttribute("data-id");
          currentTarget.id = id;
          currentTarget.username = username;
          targetInput.value = username;
          targetCurrent.textContent = "Viewing: @" + username;
          recentDropdown.classList.remove("visible");
          render(loadData(id), "overview");
          toast("Switched to @" + username);
        };
      });
    }

    targetInput.addEventListener("focus", function() { buildRecentDropdown(); });
    targetInput.addEventListener("blur", function() { setTimeout(function() { recentDropdown.classList.remove("visible"); }, 200); });
    targetInput.addEventListener("keydown", function(e) { if (e.key === "Enter") targetBtn.click(); });

    targetBtn.onclick = async function() {
      var username = targetInput.value.trim();
      targetBtn.disabled = true;
      targetBtn.textContent = "...";
      try {
        var info = await resolveUsername(username);
        var selfId = getCookie("ds_user_id");
        if (info.isPrivate && info.id !== selfId) {
          toast("@" + info.username + " is private. Instagram restricts follower/following list access to the account owner, even if you follow them.");
          targetBtn.disabled = false;
          targetBtn.textContent = "Go";
          return;
        }
        currentTarget.id = info.id;
        currentTarget.username = info.username;
        currentTarget.isPrivate = info.isPrivate;
        currentTarget.isFollowedByViewer = info.isFollowedByViewer;
        targetCurrent.textContent = "Viewing: @" + info.username + (info.isPrivate ? " (private)" : "");
        addRecent(info.username, info.id);
        toast("Resolved @" + info.username + " — ready to scan");
        render(loadData(info.id), "overview");
      } catch (err) {
        toast(err.message);
      }
      targetBtn.disabled = false;
      targetBtn.textContent = "Go";
    };

    // ================================================================
    //  SCAN
    // ================================================================
    async function runScan(onProgress) {
      var userId = currentTarget.id;
      var targetUsername = currentTarget.username;
      var selfId = getCookie("ds_user_id");
      if (!userId) {
        if (!selfId) throw new Error("Not logged in to Instagram.");
        currentTarget.id = selfId;
        currentTarget.username = "Your Account";
        userId = selfId;
        targetUsername = "Your Account";
      }
      if (currentTarget.isPrivate && String(currentTarget.id) !== String(selfId)) {
        throw new Error("@" + targetUsername + " is a private account. Instagram restricts follower/following list access to the account owner, even if you follow them.");
      }

      await ensureApiReady();

      var following = await fetchAllFriendships(userId, "following", "Following", onProgress);
      await jitteredSleep(1200);
      var followers = await fetchAllFriendships(userId, "followers", "Followers", onProgress);

      var old = loadData(userId);
      var oldFollowers = old.followers || [];
      var oldNotFB = (old.following || []).filter(function(u) { return (old.followers || []).indexOf(u) === -1; });
      var unfollowedMe = oldFollowers.filter(function(u) { return followers.indexOf(u) === -1; });
      var log = old.log || [];

      for (var i = 0; i < unfollowedMe.length; i++) {
        if (old.scannedAt) {
          log.push({ msg: "@" + unfollowedMe[i] + " unfollowed @" + targetUsername, at: Date.now() });
          toast("@" + unfollowedMe[i] + " unfollowed @" + targetUsername);
          await sleep(300);
        }
      }

      var unfollowers = following.filter(function(u) { return followers.indexOf(u) === -1; });
      var newUnfollowers = unfollowers.filter(function(u) { return oldNotFB.indexOf(u) === -1; });
      var unfollowedMe = oldFollowers.filter(function(u) { return followers.indexOf(u) === -1; });
      var data = { following: following, followers: followers, priorNotFB: oldNotFB, oldFollowers: oldFollowers, unfollowers: unfollowers, newUnfollowers: newUnfollowers, unfollowedMe: unfollowedMe, scannedAt: Date.now(), log: log, targetUsername: targetUsername };
      saveData(userId, data);

      var newUnfollowers = data.newUnfollowers || [];
      if (newUnfollowers.length && targetUsername === "Your Account") {
        badge.textContent = newUnfollowers.length;
        badge.style.display = "flex";
      }
      return data;
    }


    // ================================================================
    //  RENDER
    // ================================================================
    function render(data, tab) {
      var following = data.following || [];
      var followers = data.followers || [];
      var notFB = following.filter(function(u) { return followers.indexOf(u) === -1; });
      var priorNotFB = data.priorNotFB || [];
      var unfollowers = following.filter(function(u) { return followers.indexOf(u) === -1; });
      var newUnfollowers = unfollowers.filter(function(u) { return priorNotFB.indexOf(u) === -1; });
      var oldFollowers = data.oldFollowers || [];
      var unfollowedMe = oldFollowers.filter(function(u) { return followers.indexOf(u) === -1; });
      var log = data.log || [];
      var targetUsername = data.targetUsername || currentTarget.username || "Your Account";

      var html = "";
      if (tab === "overview") {
        html += '<div class="igt-stat-row">';
        html += '<div class="igt-stat"><div class="igt-stat-val">' + following.length + '</div><div class="igt-stat-lbl">Following</div></div>';
        html += '<div class="igt-stat"><div class="igt-stat-val">' + followers.length + '</div><div class="igt-stat-lbl">Followers</div></div>';
        html += '<div class="igt-stat"><div class="igt-stat-val">' + notFB.length + '</div><div class="igt-stat-lbl">Unfollowers</div></div>';
        html += '</div>';
        html += '<div style="font-size:11px;color:#888;text-align:center;margin-bottom:10px;">@' + targetUsername + " — Last scan: " + (data.scannedAt ? new Date(data.scannedAt).toLocaleString() : "never") + '</div>';
        var selfId2 = getCookie("ds_user_id");
        if (targetUsername !== "Your Account" && String(currentTarget.id) !== String(selfId2)) {
          html += '<div style="font-size:11px;color:#aaa;text-align:center;margin-bottom:10px;">Unfollowers/Fans shown for @' + targetUsername + '</div>';
        }
        if (newUnfollowers.length) {
          html += '<div class="igt-section-title">New Unfollowers</div>';
          for (var n = 0; n < newUnfollowers.length; n++) {
            html += '<div class="igt-user-row"><a href="https://instagram.com/' + newUnfollowers[n] + '" target="_blank">@' + newUnfollowers[n] + '</a><span class="igt-user-tag">NEW</span></div>';
          }
        }
        html += '<div class="igt-scan-status" id="igt-scan-status"></div>';
        html += '<div class="igt-scan-progress" id="igt-scan-progress" style="display:none"><div class="igt-scan-progress-bar" id="igt-scan-bar"></div></div>';
        html += '<button id="igt-scan-btn">Scan Now</button>';
      } else if (tab === "unfollowers") {
        if (unfollowers.length) {
          html += '<div class="igt-section-title"><span>Unfollowers (' + unfollowers.length + ') — @' + targetUsername + '</span></div>';
          html += '<div class="igt-export-bar">';
          html += '<button class="igt-export-btn" id="igt-copy-unfollowers">Copy List</button>';
          html += '<button class="igt-export-btn" id="igt-csv-unfollowers">Export CSV</button>';
          html += '<button class="igt-export-btn" id="igt-txt-unfollowers">Export TXT</button>';
          html += '</div>';
          for (var j = 0; j < unfollowers.length; j++) {
            var isNew = newUnfollowers.indexOf(unfollowers[j]) >= 0;
            html += '<div class="igt-user-row"><a href="https://instagram.com/' + unfollowers[j] + '" target="_blank">@' + unfollowers[j] + '</a>' + (isNew ? '<span class="igt-user-tag">NEW</span>' : '') + '</div>';
          }
        } else {
          html += '<div class="igt-empty">Everyone you follow follows @' + targetUsername + ' back</div>';
        }
      } else if (tab === "fans") {
        var fans = [];
        for (var fanIdx = 0; fanIdx < followers.length; fanIdx++) {
          if (following.indexOf(followers[fanIdx]) === -1) fans.push(followers[fanIdx]);
        }
        if (fans.length) {
          html += '<div class="igt-section-title"><span>Fans (' + fans.length + ') — @' + targetUsername + '</span></div>';
          html += '<div class="igt-export-bar">';
          html += '<button class="igt-export-btn" id="igt-copy-fans">Copy List</button>';
          html += '<button class="igt-export-btn" id="igt-csv-fans">Export CSV</button>';
          html += '<button class="igt-export-btn" id="igt-txt-fans">Export TXT</button>';
          html += '</div>';
          for (var j = 0; j < fans.length; j++) {
            html += '<div class="igt-user-row"><a href="https://instagram.com/' + fans[j] + '" target="_blank">@' + fans[j] + '</a></div>';
          }
        } else {
          html += '<div class="igt-empty">No fans for @' + targetUsername + '</div>';
        }
      } else if (tab === "log") {
        if (log.length) {
          html += '<div class="igt-section-title">Recent Activity — @' + targetUsername + '</div>';
          var reversed = log.slice().reverse();
          for (var k = 0; k < reversed.length && k < 30; k++) {
            html += '<div class="igt-user-row"><span>' + reversed[k].msg + '</span><span style="font-size:11px;color:#888;">' + new Date(reversed[k].at).toLocaleString() + '</span></div>';
          }
        } else {
          html += '<div class="igt-empty">No activity yet</div>';
        }
      }
      $body.innerHTML = html;

      var copyBtn = $body.querySelector("#igt-copy-unfollowers");
      if (copyBtn) {
        copyBtn.onclick = function() {
          var text = unfollowers.map(function(u) { return "@" + u; }).join("\n");
          copyToClipboard(text);
        };
      }
      var csvBtn = $body.querySelector("#igt-csv-unfollowers");
      if (csvBtn) {
        csvBtn.onclick = function() {
          var csv = "Username,Link,Status\n";
          for (var i = 0; i < unfollowers.length; i++) {
            var isNew = newUnfollowers.indexOf(unfollowers[i]) >= 0;
            csv += unfollowers[i] + ",https://instagram.com/" + unfollowers[i] + "," + (isNew ? "NEW" : "") + "\n";
          }
          downloadFile(csv, "unfollowers_" + targetUsername + "_" + new Date().toISOString().slice(0,10) + ".csv", "text/csv");
          toast("CSV downloaded");
        };
      }
      var txtBtn = $body.querySelector("#igt-txt-unfollowers");
      if (txtBtn) {
        txtBtn.onclick = function() {
          var txt = "Unfollowers for @" + targetUsername + " (people you follow who don't follow back)\n";
          txt += "Scanned: " + (data.scannedAt ? new Date(data.scannedAt).toLocaleString() : "never") + "\n";
          txt += "Total: " + unfollowers.length + "\n\n";
          for (var i = 0; i < unfollowers.length; i++) {
            var isNew = newUnfollowers.indexOf(unfollowers[i]) >= 0;
            txt += (i + 1) + ". @" + unfollowers[i] + (isNew ? " [NEW]" : "") + "\n";
          }
          downloadFile(txt, "unfollowers_" + targetUsername + "_" + new Date().toISOString().slice(0,10) + ".txt", "text/plain");
          toast("TXT downloaded");
        };
      }

  

      var fans = [];
      for (var fanIdx2 = 0; fanIdx2 < followers.length; fanIdx2++) {
        if (following.indexOf(followers[fanIdx2]) === -1) fans.push(followers[fanIdx2]);
      }
      var fansCopyBtn = $body.querySelector("#igt-copy-fans");
      if (fansCopyBtn) {
        fansCopyBtn.onclick = function() {
          var text = fans.map(function(u) { return "@" + u; }).join("\n");
          copyToClipboard(text);
        };
      }
      var fansCsvBtn = $body.querySelector("#igt-csv-fans");
      if (fansCsvBtn) {
        fansCsvBtn.onclick = function() {
          var csv = "Username,Link\n";
          for (var i = 0; i < fans.length; i++) {
            csv += fans[i] + ",https://instagram.com/" + fans[i] + "\n";
          }
          downloadFile(csv, "fans_" + targetUsername + "_" + new Date().toISOString().slice(0,10) + ".csv", "text/csv");
          toast("CSV downloaded");
        };
      }
      var fansTxtBtn = $body.querySelector("#igt-txt-fans");
      if (fansTxtBtn) {
        fansTxtBtn.onclick = function() {
          var txt = "Fans of @" + targetUsername + " (follow you but you don't follow back)\n";
          txt += "Scanned: " + (data.scannedAt ? new Date(data.scannedAt).toLocaleString() : "never") + "\n";
          txt += "Total: " + fans.length + "\n\n";
          for (var i = 0; i < fans.length; i++) {
            txt += (i + 1) + ". @" + fans[i] + "\n";
          }
          downloadFile(txt, "fans_" + targetUsername + "_" + new Date().toISOString().slice(0,10) + ".txt", "text/plain");
          toast("TXT downloaded");
        };
      }
    var sb = $body.querySelector("#igt-scan-btn");
      if (sb) {
        sb.onclick = async function() {
          sb.disabled = true;
          sb.textContent = "Scanning...";

          var statusEl = document.getElementById("igt-scan-status");
          var progressEl = document.getElementById("igt-scan-progress");
          var barEl = document.getElementById("igt-scan-bar");
          if (progressEl) progressEl.style.display = "block";
          if (statusEl) statusEl.textContent = "Preparing...";

          var estimatedTotal = Math.max(200, Math.max(following.length, followers.length));
          var progress = 0;
          var tick = setInterval(function() {
            progress = Math.min(92, progress + 2.5);
            if (barEl) barEl.style.width = progress + "%";
          }, 500);

          function onProgress(page, count, hasNext) {
            var pct = Math.min(90, Math.round((count / estimatedTotal) * 100));
            if (progress < pct) progress = pct;
            if (statusEl) statusEl.textContent = "Loaded " + count + (hasNext ? "..." : " users");
            if (barEl) barEl.style.width = progress + "%";
          }

          try {
            var newData = await runScan(onProgress);
            clearInterval(tick);
            if (progressEl) progressEl.style.display = "none";
            if (statusEl) statusEl.textContent = "";
            sb.textContent = "Scan Now";
            sb.disabled = false;
            var activeTab = document.querySelector("#igt-tabs button.active");
            render(newData, activeTab ? activeTab.dataset.tab : "overview");
            toast("Done: " + newData.following.length + " following, " + newData.followers.length + " followers for @" + targetUsername);
          } catch (err) {
            clearInterval(tick);
            if (progressEl) progressEl.style.display = "none";
            if (statusEl) statusEl.textContent = "";
            sb.disabled = false;
            sb.textContent = "Scan Now";
            toast("Error: " + err.message);
          }
        };
      }

      document.querySelectorAll("#igt-tabs button").forEach(function(b) {
        b.onclick = function() {
          document.querySelectorAll("#igt-tabs button").forEach(function(bb) { bb.classList.remove("active"); });
          b.classList.add("active");
          render(data, b.dataset.tab);
        };
      });
    }

    // -- toggle --
    floatBtn.onclick = function() {
      var vis = panel.style.display === "flex";
      panel.style.display = vis ? "none" : "flex";
      if (!vis) {
        var selfId = getCookie("ds_user_id");
        var data = currentTarget.id ? loadData(currentTarget.id) : (selfId ? loadData(selfId) : {});
        render(data, "overview");
      }
    };
    document.getElementById("igt-panel-close").onclick = function() { panel.style.display = "none"; };

    // -- auto-scan --
    async function maybeAutoScan() {
      var selfId = getCookie("ds_user_id");
      if (!selfId) return;
      var oldData = loadData(selfId);
      if (oldData.scannedAt && Date.now() - oldData.scannedAt < COOLDOWN_MS) return;
      try {
        currentTarget.id = selfId;
        currentTarget.username = "Your Account";
        currentTarget.isPrivate = false;
        currentTarget.isFollowedByViewer = true;
        var newData = await runScan();
        var newUnfollowers = (newData.unfollowers || []).filter(function(u) { return (newData.priorNotFB || []).indexOf(u) === -1; });
        if (newUnfollowers.length) {
          badge.textContent = newUnfollowers.length;
          badge.style.display = "flex";
        }
      } catch (_) {}
    }

    // -- init --
    var selfId = getCookie("ds_user_id");
    if (selfId) {
      var initial = loadData(selfId);
      if (initial.following && initial.followers) {
        var initNotFB = initial.following.filter(function(u) { return initial.followers.indexOf(u) === -1; });
        var initNewUnfollowers = (initial.unfollowers || []).filter(function(u) { return (initial.priorNotFB || []).indexOf(u) === -1; });
        if (initNewUnfollowers.length) { badge.textContent = initNewUnfollowers.length; badge.style.display = "flex"; }
      }
    }

    setTimeout(function() {
      maybeAutoScan();
    }, 8000 + Math.random() * 4000);
  });
})();
