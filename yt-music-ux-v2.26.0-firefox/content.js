// UI layer (isolated world). Talks to injected.js (page world) over postMessage RPC.
(function () {
  "use strict";
  const storage = (globalThis.browser ?? globalThis.chrome).storage;
  if (window.__ytmFrUi) return;
  window.__ytmFrUi = true;

  const ORIGIN = location.origin;
  const preferenceStore = YTMusicUXPreferences;
  let preferences = preferenceStore.defaults;
  let preferencesReady = false;
  let activeScan;
  const ICONS = window.YTMFR_ICONS || {};
  const CACHE_KEY = "ytm_fr_v3:";
  const ROUTE_HASH = "#ytm-fr";
  const ROUTE_PARAM = "ytm-fr";
  const VIEW_KEY = "ytmFollowedReleases";
  const DAY_MS = 24 * 60 * 60 * 1000;
  const RETRY_MS = 6 * 60 * 60 * 1000;
  let refreshTimer;
  let loadingAccount;
  const MAX_PLAY = 40; // releases used by Play all / Shuffle
  const MAX_SAVE = 60; // releases used by Save as playlist

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  const icon = (name, cls = "") =>
    `<svg class="ytm-fr-svg ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="${ICONS[name] || ""}"/></svg>`;

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function shuffleArr(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function ago(ts) {
    if (!ts) return "never";
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} h ago`;
    return `${Math.round(h / 24)} d ago`;
  }

  async function storeGet(keys) {
    try {
      return await storage.local.get(keys);
    } catch (e) {
      return {};
    }
  }
  async function storeSet(obj) {
    try {
      await storage.local.set(obj);
    } catch (e) {}
  }

  function friendly(e) {
    const m = String((e && e.message) || e || "");
    if (m === "queue_unavailable")
      return "YouTube Music’s queue is unavailable. Open Up next and try again.";
    if (m === "queue_empty") return "Play a track first, then try the queue action again.";
    return (e?.name && e.name !== "Error") || !m || /^(?:HTTP \d{3}|Permission denied|Not allowed to define cross-origin|Could not establish connection|Extension context invalidated|The message port closed|Failed to fetch)/i.test(m)
      ? "Couldn’t complete this action. Try again." : m;
  }

  /* ------------------------------------------------------------------ */
  /* RPC to page world                                                   */
  /* ------------------------------------------------------------------ */

  let rpcSeq = 0;
  const pending = new Map();

  function rpc(method, params = {}, opts = {}) {
    const timeout = opts.timeout || 120000;
    return new Promise((resolve, reject) => {
      const id = ++rpcSeq;
      const signal = opts.signal;
      if (signal?.aborted) return reject(signal.reason);
      const entry = { resolve, reject, onProgress: opts.onProgress, timer: null };
      const cancel = () => {
        entry.finish();
        window.postMessage({ ytmFr: "cancel", id }, ORIGIN);
        reject(signal.reason);
      };
      entry.finish = () => {
        clearTimeout(entry.timer);
        signal?.removeEventListener("abort", cancel);
        pending.delete(id);
      };
      signal?.addEventListener("abort", cancel, { once: true });
      entry.arm = () => {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          entry.finish();
          if (signal) window.postMessage({ ytmFr: "cancel", id }, ORIGIN);
          reject(new Error("YouTube Music took too long to respond. Reload the tab and try again."));
        }, timeout);
      };
      entry.arm();
      pending.set(id, entry);
      window.postMessage({ ytmFr: "req", id, method, params }, ORIGIN);
    });
  }

  window.addEventListener("message", (event) => {
    const d = event.data;
    if (event.source !== window || event.origin !== ORIGIN || !d) return;
    if (d.ytmFr === "progress") {
      const p = pending.get(d.id);
      if (p) {
        p.arm();
        if (p.onProgress) p.onProgress(d);
      }
    } else if (d.ytmFr === "res") {
      const p = pending.get(d.id);
      if (!p) return;
      p.finish();
      if (d.error) p.reject(new Error(d.error));
      else p.resolve(d.result);
    }
  });

  async function withContentLock(name, task, { ifAvailable = false, signal } = {}) {
    const lease = crypto.randomUUID();
    try {
      const { acquired } = await rpc("acquireContentLock", { name, lease, ifAvailable }, { signal });
      signal?.throwIfAborted();
      return await task(acquired);
    } finally {
      window.postMessage({ ytmFr: "releaseContentLock", lease }, ORIGIN);
    }
  }

  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */

  const state = {
    releases: [],
    artists: [],
    listIssue: "",
    dates: {},
    range: "any",
    dating: false,
    timestamp: 0,
    lastAttempt: 0,
    lastComplete: 0,
    firstSeen: {},
    hadScan: false,
    hidden: new Set(),
    filter: "all",
    scanning: false,
    loaded: false,
    error: "",
  };

  const detailsCache = new Map(); // release id -> Promise<details>
  const detailsDone = new Map(); // release id -> details
  let accountKey = null;
  let accountReady = false;
  let dateRun = 0;
  let playlistsCache = null;
  let busyCount = 0;

  const relById = (id) => state.releases.find((r) => r.id === id);

  function getDetails(rel) {
    let p = detailsCache.get(rel.id);
    if (!p) {
      const key = accountKey;
      p = rpc("album", { id: rel.id, accountKey: key }, { timeout: 90000 })
        .then((d) => {
          if (key !== accountKey) throw new Error("The YouTube Music account changed.");
          detailsDone.set(rel.id, d);
          return d;
        })
        .catch((e) => {
          if (detailsCache.get(rel.id) === p) detailsCache.delete(rel.id);
          throw e;
        });
      detailsCache.set(rel.id, p);
    }
    return p;
  }

  function matchFilter(r, f) {
    switch (f) {
      case "albums":
        return r.kind === "album";
      case "singles":
        return r.kind === "single" || r.kind === "ep";
      default:
        return true;
    }
  }

  const visibleReleases = () =>
    state.releases.filter((r) => !state.hidden.has(r.id) &&
      matchFilter(r, state.filter) && matchRange(r));

  function releaseDate(r) {
    const date = state.dates[r.id]?.date;
    return date && (!r.year || Number(date.slice(0, 4)) === r.year) ? date : null;
  }

  function matchRange(r) {
    if (state.range === "any") return true;
    if (state.range === "year") return r.year === new Date().getFullYear();
    const date = releaseDate(r);
    if (!date) return false;
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(),
      today.getDate() - Number(state.range) + 1);
    const day = (value) => [
      value.getFullYear(), String(value.getMonth() + 1).padStart(2, "0"),
      String(value.getDate()).padStart(2, "0"),
    ].join("-");
    return date >= day(start) && date <= day(today);
  }

  const exactRange = () => state.range !== "any" && state.range !== "year";

  function typeLabel(r) {
    if (r.kind === "single") return "Single";
    if (r.kind === "ep") return "EP";
    if (r.kind === "album") return "Album";
    const part = (r.subtitle || "")
      .split("•")
      .map((s) => s.trim())
      .find((s) => s && !/^\d{4}$/.test(s));
    return part || "Release";
  }

  function sortReleases(list, firstSeen) {
    return list.slice().sort(
      (a, b) =>
        b.year - a.year ||
        (releaseDate(b) || "").localeCompare(releaseDate(a) || "") ||
        (firstSeen[b.id] || 0) - (firstSeen[a.id] || 0) ||
        a.shelfOrder - b.shelfOrder ||
        a.artist.localeCompare(b.artist)
    );
  }

  /* ------------------------------------------------------------------ */
  /* Page DOM                                                            */
  /* ------------------------------------------------------------------ */

  let page = null;
  let pageOpen = false;
  let activeSurface = null;
  let extensionTitle = "";
  let viewId = null;
  const views = new Map();
  let scrollTimer;
  let scrollOwner;
  let restoreFrame;
  let restoring = false;
  let nativePages = [];
  let nativeTitle = document.title;
  let visibleExpandedGuide;
  let visibleMiniGuide;
  let artistsDialog;
  let toastEl;
  let menuEl = null;
  let menuState = null;
  let renderedToolbar;
  let renderedChips;
  let renderedWarning;
  let renderedGrid;
  let toastTimer = null;

  const surfaceTitles = { home: "Home", releases: "Releases", podcasts: "Podcasts" };
  const home = YTMusicUXHome.create({ rpc, withContentLock, icon, esc, friendly, toast, plainClick,
    onItemsChanged: schedule,
    options: () => ({ releases: preferences.followedReleases, podcasts: preferences.podcasts }),
    routeUrl: feedUrl, openRoute,
    playRelease: (id) => {
      const release = relById(id);
      if (!release) throw new Error("Refresh Releases to play this item.");
      return playRelease(release);
    },
    getAccount: async (signal) => {
      await readAccount();
      signal.throwIfAborted();
      return accountKey;
    },
    getReleasePreview: (key) => {
      if (key !== accountKey) return {};
      const now = new Date();
      const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"),
        String(now.getDate()).padStart(2, "0")].join("-");
      const available = (release) => !state.hidden.has(release.id) &&
        (!release.year || release.year <= now.getFullYear()) && (!releaseDate(release) || releaseDate(release) <= today);
      const items = state.releases.filter(available);
      const note = state.scanning ? "Checking followed artists…" :
        items.length ? "" : state.error ? friendly(state.error) : state.timestamp ? "" : "Open Releases to check followed artists.";
      return { items, note };
    },
    getPodcastCache: async (key) => {
      const name = "ytm_ux_podcasts:" + key;
      return (await storeGet(name))[name];
    },
  });

  const podcastUi = { rpc, withContentLock, icon, esc, friendly, toast, copyText };
  const podcasts = YTMusicUXPodcasts.create(podcastUi);
  let nativePodcastPanel, nativePodcastShelf, nativePodcastShow;
  let nativeEpisodesReady = false;
  const nativePodcasts = YTMusicUXPodcasts.create({ ...podcastUi, native: true, onReady(ready) {
    nativeEpisodesReady = ready;
    syncNativePodcastShelf();
  } });

  function syncNativePodcastShelf() {
    nativePodcastShelf?.classList.toggle("ytm-ux-native-episodes-hidden",
      Boolean(nativePodcastPanel?.open && nativeEpisodesReady));
  }

  function syncNativePodcastPage() {
    const url = new URL(location.href);
    const id = preferencesReady && preferences.podcasts && !surfaceRoute() ?
      url.pathname.match(/^\/browse\/(MPSP[\w-]+)\/?$/)?.[1] : null;
    if (!id || nativePodcastShow !== id) {
      nativePodcasts.setOpen(false);
      if (nativePodcastPanel) {
        nativePodcastPanel.open = false;
        nativePodcastPanel.remove();
      }
      nativeEpisodesReady = false;
      syncNativePodcastShelf();
      nativePodcastShelf = null;
      nativePodcastShow = id;
    }
    if (!id) return;

    const app = document.querySelector("ytmusic-app");
    const row = "ytmusic-multi-row-list-item-renderer, ytmusic-podcast-episode-renderer, ytmusic-episode-list-item-renderer";
    const browse = Array.from(app?.querySelectorAll("ytmusic-browse-response") || []).find((candidate) =>
      candidate.getClientRects().length && !candidate.closest("[hidden], [aria-hidden=true]") && candidate.querySelector(row));
    if (!browse) return;
    const shelf = browse.querySelector(row)?.closest("ytmusic-shelf-renderer, ytmusic-music-shelf-renderer, ytmusic-playlist-shelf-renderer");
    if (!shelf) return;
    if (nativePodcastShelf !== shelf) {
      nativePodcastShelf?.classList.remove("ytm-ux-native-episodes-hidden");
      nativePodcastShelf = shelf;
    }
    if (!nativePodcastPanel) {
      nativePodcastPanel = document.createElement("details");
      nativePodcastPanel.className = "ytm-ux-podcast-panel";
      nativePodcastPanel.innerHTML = `<summary class="ytm-fr-btn">${icon("podcasts")}Episode filters</summary>`;
      nativePodcastPanel.addEventListener("toggle", () => {
        nativePodcasts.setOpen(nativePodcastPanel.open, nativePodcastShow);
        syncNativePodcastShelf();
      });
    }
    nativePodcasts.mount(nativePodcastPanel);
    if (nativePodcastPanel.nextElementSibling !== shelf) shelf.before(nativePodcastPanel);
    syncNativePodcastShelf();
  }

  function trackEpisode(event) {
    const id = event.detail;
    if (!preferences.podcasts || !/^[\w-]{11}$/.test(id || "")) return;
    const ended = event.type === "ytm-ux-episode-ended";
    if (!nativePodcasts.trackPlayback(id, ended)) podcasts.trackPlayback(id, ended);
  }
  document.addEventListener("ytm-ux-episode-ended", trackEpisode);
  document.addEventListener("ytm-ux-episode-progress", trackEpisode);

  function ensurePage() {
    if (page) return page;
    page = document.createElement("section");
    page.id = "ytm-fr-page";
    page.setAttribute("aria-label", "Releases");
    page.tabIndex = -1;
    page.innerHTML = `
        <div class="ytm-fr-inner">
          <div class="ytm-fr-head">
            <div class="ytm-fr-meta" id="ytm-fr-meta" role="status"></div>
            <div class="ytm-fr-head-actions">
              <button class="ytm-fr-btn outline" data-act="artists">${icon("artist")}<span>Followed artists</span></button>
              <button class="ytm-fr-btn icon outline" data-act="refresh" title="Refresh now" aria-label="Refresh releases now">${icon("refresh")}</button>
            </div>
          </div>
          <div class="ytm-fr-toolbar" id="ytm-fr-toolbar"></div>
          <div class="ytm-fr-filters">
            <div class="ytm-fr-chips" id="ytm-fr-chips" aria-label="Release type"></div>
            <label class="ytm-fr-range">${icon("calendar")}
              <select aria-label="Release date range" id="ytm-fr-range">
                <option value="any">Any date</option><option value="year">This year</option>
                <option value="30">Last 30 days</option><option value="90">Last 90 days</option>
              </select>
            </label>
          </div>
          <div class="ytm-fr-progress" id="ytm-fr-progress" hidden>
            <div class="ytm-fr-progress-text" id="ytm-fr-progress-text" role="status"></div>
            <div class="ytm-fr-progress-bar"><div id="ytm-fr-progress-fill"></div></div>
          </div>
          <div id="ytm-fr-error" class="ytm-fr-error" role="status" hidden></div>
          <div id="ytm-fr-date-note" class="ytm-fr-date-note" role="status" hidden></div>
          <div id="ytm-fr-content"></div>
        </div>
    `;

    page.addEventListener("click", onPageClick);
    page.addEventListener("contextmenu", onContextMenu);
    page.querySelector("#ytm-fr-range").addEventListener("change", (event) => {
      state.range = event.target.value;
      rememberView();
      saveView();
      render();
      enrichDates();
    });
    return page;
  }

  function setActive(on) {
    for (const el of document.querySelectorAll("[data-ytm-fr-entry]")) {
      const selected = on && el.dataset.ytmFrEntry === activeSurface;
      el.classList.toggle("active", selected);
      if (selected) el.setAttribute("aria-current", "page");
      else el.removeAttribute("aria-current");
    }
    document.body.classList.toggle("ytm-fr-open", on && activeSurface !== "home");
  }

  function scrollContainer(el) {
    let candidate;
    for (let root = el; root && root !== document.body; root = root.parentElement) {
      if (!["auto", "scroll"].includes(getComputedStyle(root).overflowY)) continue;
      if (root.scrollHeight > root.clientHeight) return root;
      candidate ||= root;
    }
    const documentScroll = document.scrollingElement;
    if (documentScroll && documentScroll.scrollHeight > documentScroll.clientHeight) return documentScroll;
    return candidate || documentScroll;
  }

  function mountPage() {
    const app = document.querySelector("ytmusic-app");
    if (!app) return;
    const layout = app.querySelector("ytmusic-app-layout");
    const manager = app.querySelector("ytmusic-page-manager");
    const pages = ["#browse-page", "#search-page", "ytmusic-browse-response", "ytmusic-search-page"];
    const slot = layout?.querySelector('[slot="content"]') ||
      app.querySelector('[slot="content"], #content.ytmusic-app');
    const native = (slot || layout || app).querySelector(pages.join(","));
    const host = manager?.parentElement || slot || native?.parentElement;
    if (!host) return;
    const nextNative = manager ? [manager] : Array.from(host.children).filter((el) =>
      el.matches(pages.join(",")) || el === native
    );
    for (const el of nativePages) {
      if (!nextNative.includes(el)) el.classList.remove("ytm-fr-native-hidden");
    }
    nativePages = nextNative;
    for (const el of nativePages) el.classList.add("ytm-fr-native-hidden");
    if (page.parentElement !== host) host.append(page);
    const title = `${surfaceTitles[activeSurface]} - YouTube Music`;
    if (document.title !== extensionTitle) nativeTitle = document.title;
    extensionTitle = title;
    if (document.title !== title) document.title = title;
    scrollOwner = scrollContainer(host);
    fitPage();
  }

  function fitPage() {
    if (!pageOpen || !page?.isConnected) return;
    const edge = Math.max(visibleMiniGuide?.getBoundingClientRect().right || 0,
      visibleExpandedGuide?.getBoundingClientRect().right || 0);
    const ownInset = parseFloat(page.style.getPropertyValue("--fr-guide-inset")) || 0;
    const contentLeft = page.getBoundingClientRect().left - ownInset;
    const inset = window.innerWidth >= 640 ? Math.max(0, Math.ceil(edge - contentLeft)) : 0;
    if (inset !== ownInset) page.style.setProperty("--fr-guide-inset", inset + "px");
    const nav = document.querySelector("ytmusic-nav-bar");
    const viewTop = page.getBoundingClientRect().top + (scrollOwner?.scrollTop || 0);
    const headerInset = Math.max(0, Math.ceil((nav?.getBoundingClientRect().bottom || 0) - viewTop));
    if (page.style.getPropertyValue("--fr-header-inset") !== headerInset + "px") {
      page.style.setProperty("--fr-header-inset", headerInset + "px");
    }
  }

  function viewportTop() {
    return scrollOwner === document.scrollingElement ? 0 : scrollOwner?.getBoundingClientRect().top || 0;
  }

  function rememberView() {
    if (!pageOpen || !viewId || restoring || !scrollOwner) return;
    const top = viewportTop();
    const gridLeft = page.querySelector(".ytm-fr-grid")?.getBoundingClientRect().left || 0;
    const clipTop = Math.max(top, document.querySelector("ytmusic-nav-bar")?.getBoundingClientRect().bottom || 0);
    const x = Math.min(window.innerWidth - 1, Math.max(0, gridLeft + 24));
    let anchor;
    if (scrollOwner.scrollTop > 0) {
      for (const y of [clipTop + 12, clipTop + 40, clipTop + 72]) {
        anchor = document.elementsFromPoint(x, y)
          .map((el) => el.closest(".ytm-fr-card[data-id]")).find((el) => el && page.contains(el));
        if (anchor) break;
      }
    }
    views.set(viewId, {
      id: viewId, kind: activeSurface, filter: state.filter, range: state.range, scroll: scrollOwner.scrollTop,
      anchor: anchor?.dataset.id, offset: anchor ? anchor.getBoundingClientRect().top - top : 0,
    });
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(saveView, 100);
  }

  function saveView() {
    const view = views.get(viewId);
    if (view && surfaceRoute() && history.state?.[VIEW_KEY]?.id === viewId) {
      history.replaceState({ ...history.state, [VIEW_KEY]: view }, "");
    }
  }

  function restoreView(view) {
    if (!pageOpen || view?.id !== viewId) return;
    restoring = true;
    cancelAnimationFrame(restoreFrame);
    restoreFrame = requestAnimationFrame(() => {
      if (!pageOpen || view.id !== viewId) return;
      if (page.parentElement) scrollOwner = scrollContainer(page.parentElement);
      if (!scrollOwner) {
        restoring = false;
        return;
      }
      const anchor = view.anchor && page.querySelector(`[data-id="${CSS.escape(view.anchor)}"]`);
      scrollOwner.scrollTop = anchor
        ? scrollOwner.scrollTop + anchor.getBoundingClientRect().top - viewportTop() - view.offset
        : view.scroll || 0;
      restoreFrame = requestAnimationFrame(() => { restoring = false; });
    });
  }

  function surfaceRoute() {
    const url = new URL(location.href);
    const value = url.searchParams.get(ROUTE_PARAM);
    if (url.hash === "#ytm-podcasts" || value === "podcasts") return "podcasts";
    if (url.hash === ROUTE_HASH || value === "1") return "releases";
    if (preferences.alternativeHome && ["/", "/browse/FEmusic_home"].includes(url.pathname)) return "home";
    return null;
  }

  function feedRoute() {
    return surfaceRoute() === "releases";
  }

  function feedUrl(kind = "releases") {
    const url = new URL(location.href);
    if (kind === "home") return url.href;
    url.searchParams.set(ROUTE_PARAM, kind === "podcasts" ? "podcasts" : "1");
    url.hash = kind === "podcasts" ? "#ytm-podcasts" : ROUTE_HASH;
    return url.href;
  }

  function newView(kind) {
    return { id: crypto.randomUUID(), kind, filter: "all", range: "any", scroll: 0 };
  }

  function openRoute(e, kind = "releases") {
    if (e && !plainClick(e)) return;
    e?.preventDefault();
    const entering = surfaceRoute() !== kind;
    if (entering) {
      rememberView();
      saveView();
      history.pushState({ [VIEW_KEY]: newView(kind) }, "", feedUrl(kind));
    }
    syncRoute();
    if (entering) page?.focus({ preventScroll: true });
  }

  function syncRoute() {
    const route = surfaceRoute();
    if (!preferencesReady || !route ||
        route === "podcasts" && !preferences.podcasts ||
        route === "releases" && !preferences.followedReleases) {
      if (pageOpen) hidePage();
      return;
    }
    if (pageOpen && activeSurface !== route) hidePage();
    let view = history.state?.[VIEW_KEY];
    if (!view?.id || (view.kind || "releases") !== route) {
      view = newView(route);
      history.replaceState({ ...history.state, [VIEW_KEY]: view }, "", feedUrl(route));
      if (pageOpen && viewId === view.id) return;
    }
    if (pageOpen && viewId === view.id) {
      mountPage();
      return;
    }
    view = views.get(view.id) || view;
    viewId = view.id;
    state.filter = ["all", "albums", "singles"].includes(view.filter) ? view.filter : "all";
    state.range = ["any", "year", "30", "90"].includes(view.range) ? view.range : "any";
    ensurePage();
    activeSurface = route;
    pageOpen = true;
    page.setAttribute("aria-label", surfaceTitles[route]);
    page.querySelector(".ytm-fr-inner").hidden = route !== "releases";
    if (route === "home") home.mount(page);
    const homeReady = home.setOpen(route === "home");
    if (route === "podcasts") podcasts.mount(page);
    podcasts.setOpen(route === "podcasts");
    mountPage();
    page.classList.add("open");
    setActive(true);
    // A Back navigation can leave the full player above the browse surface.
    // Collapse it once when entering the feed. The mini-player keeps playing.
    if (route !== "home") {
      document.querySelector("ytmusic-player-bar[player-page-open] .toggle-player-page-button")?.click();
    }
    if (route !== "releases") {
      restoreView(view);
      if (route === "home") {
        checkBackgroundRefresh();
        if (view.scroll > 0) homeReady?.then(() => {
          if (activeSurface === "home" && view.id === viewId && scrollOwner?.scrollTop === 0) restoreView(view);
        });
      }
      return;
    }
    if (state.loaded) {
      render();
      restoreView(view);
      readAccount().then((changed) => {
        if (!pageOpen || viewId !== view.id) return;
        if (changed) render();
        refreshIfStale();
        enrichDates();
      }).catch((e) => { state.error = friendly(e); render(); });
    } else {
      restoring = true;
      boot().finally(() => {
        const activeView = history.state?.[VIEW_KEY];
        if (activeSurface === "releases" && activeView) restoreView(views.get(activeView.id) || activeView);
        enrichDates();
      });
    }
  }

  function hidePage() {
    pageOpen = false;
    activeSurface = null;
    home.setOpen(false);
    podcasts.setOpen(false);
    restoring = false;
    cancelAnimationFrame(restoreFrame);
    closeMenu();
    artistsDialog?.close();
    page?.classList.remove("open");
    for (const native of nativePages) native.classList.remove("ytm-fr-native-hidden");
    nativePages = [];
    if (document.title === extensionTitle) document.title = nativeTitle;
    extensionTitle = "";
    setActive(false);
  }

  /* ------------------------------------------------------------------ */
  /* Rendering                                                           */
  /* ------------------------------------------------------------------ */

  function cardHtml(r) {
    return `
      <div class="ytm-fr-card" data-id="${esc(r.id)}">
        <div class="ytm-fr-thumb">
          ${r.thumbnail ? `<img src="${esc(r.thumbnail)}" alt="" loading="lazy" draggable="false" />` : `<span class="ytm-fr-art-fallback">${icon("album", "big")}</span>`}
          <div class="ytm-fr-thumb-overlay" data-act="open">
            <button class="ytm-fr-play" data-act="play" aria-label="Play ${esc(r.title)}" title="Play">${icon("play")}<span class="ytm-fr-spin"></span></button>
            <button class="ytm-fr-more" data-act="menu" aria-label="Actions for ${esc(r.title)}" aria-haspopup="true" title="More actions">${icon("more")}</button>
          </div>
        </div>
        <a class="ytm-fr-title" data-act="open" href="${ORIGIN}/browse/${esc(r.id)}" title="${esc(r.title)}">${esc(r.title)}</a>
        <div class="ytm-fr-sub">
          <span>${esc(typeLabel(r))}</span><span class="ytm-fr-dot">•</span><a data-act="artist" href="${ORIGIN}/channel/${esc(r.artistId)}" title="${esc(r.artist)}">${esc(r.artist)}</a>${
            releaseDate(r)
              ? `<span class="ytm-fr-dot">•</span><time datetime="${releaseDate(r)}">${new Date(releaseDate(r) + "T12:00:00").toLocaleDateString(undefined, { dateStyle: "medium" })}</time>`
              : r.year ? `<span class="ytm-fr-dot">•</span><span>${r.year}</span>` : ""
          }
        </div>
      </div>`;
  }

  function skeletonHtml() {
    return `<div class="ytm-fr-shelf"><div class="ytm-fr-shelf-title skeleton"></div><div class="ytm-fr-grid">${Array(12)
      .fill(
        `<div class="ytm-fr-card"><div class="ytm-fr-thumb skeleton"></div><div class="ytm-fr-line skeleton"></div><div class="ytm-fr-line short skeleton"></div></div>`
      )
      .join("")}</div></div>`;
  }

  function render() {
    if (activeSurface === "home") home.releaseUpdated();
    if (!pageOpen || activeSurface !== "releases" || !page) return;
    const q = (id) => page.querySelector(id);

    const live = state.releases.filter((r) => !state.hidden.has(r.id));
    const failed = state.artists.filter((a) => a.status !== "checked").length;
    const lastChecked = state.lastAttempt || state.timestamp;
    q("#ytm-fr-meta").textContent = state.timestamp
      ? `${live.length} ${live.length === 1 ? "release" : "releases"} · Last checked ${ago(lastChecked)}` +
        (state.scanning ? " · Refreshing…" : "")
      : state.scanning || !state.loaded ? "Loading followed artists…" : "";
    const refresh = q('[data-act="refresh"]');
    refresh.disabled = state.scanning;
    refresh.classList.toggle("spinning", state.scanning);
    q('[data-act="artists"]').disabled = !state.timestamp && !state.artists.length && !state.listIssue;

    const inRange = live.filter((r) => matchRange(r));
    const visible = inRange.filter((r) => matchFilter(r, state.filter));
    const bulkDisabled = !visible.length || busyCount ? "disabled" : "";
    const toolbar = `
      <button class="ytm-fr-btn primary" data-act="playall" ${bulkDisabled}>${icon("play")}<span>${visible.length > MAX_PLAY ? `Play first ${MAX_PLAY}` : "Play all"}</span></button>
      <button class="ytm-fr-btn" data-act="shuffleall" ${bulkDisabled}>${icon("shuffle")}<span>${visible.length > MAX_PLAY ? `Shuffle first ${MAX_PLAY}` : "Shuffle"}</span></button>
      <button class="ytm-fr-btn" data-act="saveplaylist" ${bulkDisabled}>${icon("playlistAdd")}<span>${visible.length > MAX_SAVE ? `Save first ${MAX_SAVE}` : "Save as playlist"}</span></button>
      ${state.hidden.size ? `<button class="ytm-fr-btn ytm-fr-unhide" data-act="unhide">${icon("hide")}<span>Show ${state.hidden.size} hidden</span></button>` : ""}
    `;
    if (renderedToolbar !== toolbar) {
      renderedToolbar = toolbar;
      const focusedAction = document.activeElement?.dataset.act;
      const focused = q("#ytm-fr-toolbar").contains(document.activeElement);
      q("#ytm-fr-toolbar").innerHTML = toolbar;
      if (focused && focusedAction) q(`#ytm-fr-toolbar [data-act="${focusedAction}"]`)?.focus({ preventScroll: true });
    }

    const chips = [
      ["all", "All", ""],
      ["albums", "Albums", "album"],
      ["singles", "Singles & EPs", "music"],
    ];
    const chipMarkup = chips.map(([key, label, glyph]) => {
      const n = inRange.filter((r) => matchFilter(r, key)).length;
      return `<button class="ytm-fr-chip" aria-pressed="${state.filter === key}" data-act="filter" data-filter="${key}">${glyph ? icon(glyph) : ""}${label}<span class="ytm-fr-chip-n">${n}</span></button>`;
    }).join("");
    if (renderedChips !== chipMarkup) {
      renderedChips = chipMarkup;
      const selectedChip = document.activeElement?.dataset.filter;
      q("#ytm-fr-chips").innerHTML = chipMarkup;
      if (["all", "albums", "singles"].includes(selectedChip)) {
        q(`[data-filter="${selectedChip}"]`)?.focus({ preventScroll: true });
      }
    }
    q("#ytm-fr-range").value = state.range;

    const err = q("#ytm-fr-error");
    const warning = state.error ? friendly(state.error) : (state.listIssue ? "Some followed artists couldn’t be loaded." :
      failed ? `${failed} artist${failed === 1 ? "" : "s"} couldn’t be checked. Earlier results are kept.` : "");
    err.hidden = !warning;
    const warningMarkup = warning ? `${icon("info")}<span>${esc(warning)}</span>${state.error
      ? '<button class="ytm-fr-btn" data-act="refresh">Try again</button>'
      : '<button class="ytm-fr-btn" data-act="artists">View details</button>'}` : "";
    if (renderedWarning !== warningMarkup) {
      renderedWarning = warningMarkup;
      err.innerHTML = warningMarkup;
    }

    const undated = exactRange() ?
      live.filter((r) => matchFilter(r, state.filter) && !releaseDate(r)).length : 0;
    const dateNote = q("#ytm-fr-date-note");
    dateNote.hidden = !exactRange() || (!undated && !state.dating);
    dateNote.textContent = state.dating ? "Checking release dates…" :
      `${undated} release${undated === 1 ? " has" : "s have"} no full date. Choose Any date to include them.`;
    updateArtistsDialog();

    // content
    const content = q("#ytm-fr-content");
    if (!state.releases.length && (state.scanning || !state.loaded)) {
      if (renderedGrid !== "loading") content.innerHTML = skeletonHtml();
      renderedGrid = "loading";
      return;
    }

    const list = visible;
    if (!list.length) {
      const msg = !state.releases.length
        ? state.error
          ? ""
          : !state.timestamp ? "Use Refresh releases to check your followed artists."
          : !state.artists.length && !state.listIssue ? "No followed artists found."
            : "No recent releases found from your followed artists."
        : exactRange()
        ? "No releases with a date in this range."
        : "No releases in this category.";
      if (renderedGrid !== msg) {
        if (menuState) closeMenu();
        content.innerHTML = msg
          ? `<div class="ytm-fr-empty">${icon("music", "big")}<div>${esc(msg)}</div></div>`
          : "";
        renderedGrid = msg;
      }
      return;
    }

    const previous = renderedGrid;
    if (previous?.releases === state.releases && previous.filter === state.filter &&
        previous.range === state.range && previous.list.length === list.length &&
        list.every((r, index) => previous.list[index] === r)) return;

    const focused = document.activeElement?.closest(".ytm-fr-card");
    const focusId = focused?.dataset.id;
    const action = document.activeElement?.dataset.act;
    if (menuState) closeMenu();
    renderedGrid = { releases: state.releases, filter: state.filter, range: state.range, list };
    const groups = [];
    const byYear = new Map();
    for (const r of list) {
      if (!byYear.has(r.year)) byYear.set(r.year, []);
      byYear.get(r.year).push(r);
    }
    for (const [year, items] of byYear) {
      groups.push({ title: year ? String(year) : "Other releases", sub: "", items });
    }

    content.innerHTML = groups
      .map(
        (g) => `
        <section class="ytm-fr-shelf">
          <div class="ytm-fr-shelf-head">
            <h2 class="ytm-fr-shelf-title">${esc(g.title)}</h2>
            ${g.sub ? `<div class="ytm-fr-shelf-sub">${esc(g.sub)}</div>` : ""}
          </div>
          <div class="ytm-fr-grid">${g.items.map(cardHtml).join("")}</div>
        </section>`
      )
      .join("");
    if (focusId && action) {
      content.querySelector(`[data-id="${CSS.escape(focusId)}"] [data-act="${CSS.escape(action)}"]`)
        ?.focus({ preventScroll: true });
    }
  }

  /* ----- busy / progress ----- */

  function setProgress(text, done, total) {
    if (!page) return;
    const box = page.querySelector("#ytm-fr-progress");
    box.hidden = false;
    page.querySelector("#ytm-fr-progress-text").textContent = text;
    const fill = page.querySelector("#ytm-fr-progress-fill");
    fill.style.width = total ? Math.min(100, Math.round((done / total) * 100)) + "%" : "8%";
    fill.classList.toggle("indeterminate", !total);
  }
  function clearProgress() {
    if (!page) return;
    page.querySelector("#ytm-fr-progress").hidden = true;
  }

  /* ----- toast ----- */

  function toast(msg, action) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.className = "ytm-fr-toast";
      toastEl.setAttribute("role", "status");
      document.body.append(toastEl);
    }
    const el = toastEl;
    el.innerHTML = `<span>${esc(msg)}</span>${
      action ? `<button class="ytm-fr-toast-btn">${esc(action.label)}</button>` : ""
    }`;
    if (action) {
      el.querySelector("button").onclick = () => {
        el.classList.remove("show");
        action.onClick();
      };
    }
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), action ? 7000 : 3500);
  }

  /* ----- text dialog ----- */

  function askText({ title, value, confirm, message }) {
    return new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.className = "ytm-fr-dialog";
      dialog.setAttribute("aria-label", title);
      dialog.innerHTML = `
        <form method="dialog">
          <h3>${esc(title)}</h3>
          ${message ? `<p>${esc(message)}</p>` : ""}
          ${value === undefined ? "" : `<input type="text" aria-label="Playlist name" maxlength="150"
            value="${esc(value)}" autofocus required>`}
          <div class="ytm-fr-dialog-actions">
            <button class="ytm-fr-btn" type="submit" formnovalidate value="cancel">Cancel</button>
            <button class="ytm-fr-btn primary" type="submit" value="ok">${esc(confirm)}</button>
          </div>
        </form>`;
      document.body.append(dialog);
      dialog.showModal();
      dialog.querySelector("input")?.select();
      dialog.addEventListener("close", () => {
        const input = dialog.querySelector("input");
        const result = dialog.returnValue === "ok" ? (input ? input.value.trim() || null : true) : null;
        dialog.remove();
        resolve(result);
      }, { once: true });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Data: load cache, scan                                              */
  /* ------------------------------------------------------------------ */

  function applyCachedScan(cached = {}) {
    state.artists = cached.artists || [];
    state.firstSeen = cached.firstSeen || {};
    state.hadScan = !!cached.hadScan;
    state.timestamp = cached.timestamp || 0;
    state.lastAttempt = cached.lastAttempt ?? state.timestamp;
    state.listIssue = cached.listIssue || "";
    state.error = cached.scanError || "";
    const complete = !state.listIssue && state.artists.every((artist) => artist.status === "checked");
    state.lastComplete = cached.lastComplete ?? (complete ? state.timestamp : 0);
    state.releases = sortReleases(collectReleases(state.artists), state.firstSeen);
  }

  function readAccount() {
    if (loadingAccount) return loadingAccount;
    loadingAccount = (async () => {
      const { key } = await rpc("account", {}, { timeout: 5000 });
      if (accountReady && key === accountKey) return false;
      const storageKey = key && CACHE_KEY + key;
      const cached = storageKey ? (await storeGet([storageKey]))[storageKey] : undefined;
      accountKey = key;
      accountReady = true;
      dateRun++;
      detailsCache.clear();
      detailsDone.clear();
      playlistsCache = null;
      state.hidden = new Set(cached?.hidden || []);
      state.dates = cached?.dates || {};
      state.dating = false;
      state.error = "";
      applyCachedScan(cached);
      return true;
    })().finally(() => { loadingAccount = null; });
    return loadingAccount;
  }

  async function updateAccountCache(update) {
    if (!accountKey) return;
    const storageKey = CACHE_KEY + accountKey;
    await withContentLock(storageKey, async () => {
      const current = (await storeGet([storageKey]))[storageKey] || {};
      await storeSet({ [storageKey]: { ...current, ...update(current) } });
    });
  }

  function persistScan() {
    const values = {
      artists: state.artists, firstSeen: state.firstSeen, hadScan: state.hadScan,
      timestamp: state.timestamp, listIssue: state.listIssue,
      lastAttempt: state.lastAttempt, lastComplete: state.lastComplete, scanError: state.error,
    };
    return updateAccountCache(() => values);
  }

  async function saveHidden(update) {
    if (!accountKey) {
      update(state.hidden);
      return;
    }
    const key = accountKey;
    await updateAccountCache((cached) => {
      const hidden = new Set(cached.hidden || []);
      update(hidden);
      if (key === accountKey) state.hidden = hidden;
      return { hidden: Array.from(hidden) };
    });
  }

  function collectReleases(artists) {
    const unique = new Map();
    for (const artist of artists) {
      for (const r of artist.releases) {
        const previous = unique.get(r.id);
        if (!previous || (previous.kind === "other" && r.kind !== "other")) unique.set(r.id, r);
      }
    }
    return Array.from(unique.values());
  }

  function mergeScan(result, targeted) {
    const previous = new Map(state.artists.map((artist) => [artist.browseId, artist]));
    const merged = targeted || result.listIssue ? new Map(previous) : new Map();
    for (const artist of result.artists) {
      if (artist.status !== "checked") {
        const releases = new Map(
          (previous.get(artist.browseId)?.releases || []).map((r) => [r.id, r])
        );
        for (const r of artist.releases) releases.set(r.id, r);
        artist.releases = Array.from(releases.values());
      }
      merged.set(artist.browseId, artist);
    }
    state.artists = Array.from(merged.values()).sort((a, b) =>
      a.name.localeCompare(b.name) || a.browseId.localeCompare(b.browseId)
    );
    const releases = collectReleases(state.artists);
    for (const r of releases) {
      if (!Object.hasOwn(state.firstSeen, r.id)) {
        state.firstSeen[r.id] = state.hadScan ? result.timestamp : 0;
      }
    }
    state.releases = sortReleases(releases, state.firstSeen);
    if (!targeted) {
      state.timestamp = result.timestamp;
      state.listIssue = result.listIssue;
    }
    if (!state.listIssue && state.artists.every((artist) => artist.status === "checked")) {
      state.hadScan = true;
      state.lastComplete = state.timestamp;
    }
  }

  async function boot() {
    try {
      await readAccount();
    } catch (e) {
      state.error = friendly(e);
    } finally {
      state.loaded = true;
      render();
    }
    refreshIfStale();
  }

  function refreshDue(now = Date.now()) {
    if (!preferences.followedReleases || !preferences.autoRefresh || !accountReady) return false;
    if (!state.timestamp && !feedRoute() && !(surfaceRoute() === "home" && accountKey)) return false;
    const cadence = preferences.refreshInterval === "weekly" ? 7 * DAY_MS : DAY_MS;
    return (!state.lastComplete || now - state.lastComplete >= cadence) &&
      (!state.lastAttempt || now - state.lastAttempt >= RETRY_MS);
  }

  function refreshIfStale() {
    if (refreshDue()) scan(false, true);
  }

  async function checkBackgroundRefresh() {
    if (!preferences.followedReleases || !preferences.autoRefresh || state.scanning) return;
    try {
      const changed = await readAccount();
      if (changed && pageOpen) render();
      refreshIfStale();
    } catch {
      // The player may not have a session yet. Try again when the tab becomes active.
    }
  }

  function syncRefreshTimer() {
    if (preferences.followedReleases && preferences.autoRefresh) {
      if (!refreshTimer) refreshTimer = setInterval(checkBackgroundRefresh, 15 * 60 * 1000);
      checkBackgroundRefresh();
    } else {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }

  async function scan(retryFailed = false, automatic = false) {
    if (state.scanning || !preferences.followedReleases) return;
    const controller = new AbortController();
    activeScan = controller;
    state.scanning = true;
    state.error = "";
    render();
    try {
      const previousKey = accountKey;
      await readAccount();
      controller.signal.throwIfAborted();
      const key = accountKey;
      const storageKey = key && CACHE_KEY + key;
      const run = async (lock) => {
        if (!lock) {
          if (!automatic) toast("Releases is already refreshing in another tab.");
          return;
        }
        if (storageKey) {
          const cached = (await storeGet([storageKey]))[storageKey];
          if (cached && (cached.lastAttempt ?? cached.timestamp) > state.lastAttempt) applyCachedScan(cached);
        }
        controller.signal.throwIfAborted();
        if (key !== accountKey || (automatic && !refreshDue())) return;
        const failures = state.artists.filter((artist) => artist.status !== "checked");
        const targeted = retryFailed && previousKey === key && failures.length > 0;
        setProgress("Loading followed artists…", 0, 0);
        const scanControl = controller.signal;
        try {
          const result = await rpc("scan", {
            accountKey: key,
            artists: targeted ? failures.map(({ name, browseId }) => ({ name, browseId })) : undefined,
          }, {
            timeout: 120000,
            signal: scanControl,
            onProgress: (p) => setProgress(p.text, p.done, p.total),
          });
          scanControl.throwIfAborted();
          if (key !== accountKey) return;
          mergeScan(result, targeted);
        } catch (error) {
          if (scanControl.aborted) throw error;
          if (key !== accountKey) return;
          state.error = friendly(error);
        }
        state.lastAttempt = Date.now();
        await persistScan();
      };
      if (key) await withContentLock(`ytm-ux-release-scan:${key}`, run, { ifAvailable: true, signal: controller.signal });
      else await run(true);
    } catch (e) {
      if (!controller.signal.aborted) state.error = friendly(e);
    } finally {
      activeScan = null;
      state.scanning = false;
      clearProgress();
      render();
      enrichDates();
    }
  }

  async function enrichDates() {
    if (activeSurface !== "releases" || !exactRange() || !accountReady || state.scanning || state.dating) return;
    const year = new Date().getFullYear();
    const queue = state.releases.filter((r) => !state.hidden.has(r.id) &&
      (!r.year || r.year >= year - 1) && !releaseDate(r) &&
      Date.now() - (state.dates[r.id]?.checked || 0) > 7 * 86400000);
    if (!queue.length) return;
    const run = ++dateRun;
    state.dating = true;
    render();
    async function worker() {
      while (queue.length && activeSurface === "releases" && exactRange() && run === dateRun && !state.scanning) {
        const r = queue.shift();
        try {
          const { releaseDate: date } = await getDetails(r);
          if (run !== dateRun) return;
          const parsed = date && new Date(date + "T00:00:00Z");
          const valid = parsed && !Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === date;
          state.dates[r.id] = { date: valid ? date : null, checked: Date.now() };
        } catch (err) {
          if (/429|retry later/i.test(friendly(err))) queue.length = 0;
        }
      }
    }
    await Promise.all([worker(), worker()]);
    if (run !== dateRun) return;
    state.dating = false;
    state.releases = sortReleases(state.releases, state.firstSeen);
    const dates = state.dates;
    await updateAccountCache((cached) => {
      const merged = { ...cached.dates };
      for (const [id, item] of Object.entries(dates)) {
        if (!merged[id] || item.checked >= merged[id].checked) merged[id] = item;
      }
      return { dates: merged };
    });
    render();
  }

  function openArtists() {
    if (!artistsDialog) {
      artistsDialog = document.createElement("dialog");
      artistsDialog.className = "ytm-fr-artists-dialog";
      artistsDialog.setAttribute("aria-labelledby", "ytm-fr-artists-title");
      artistsDialog.innerHTML = `
        <header class="ytm-fr-dialog-head">
          <h2 id="ytm-fr-artists-title">Followed artists</h2>
          <button class="ytm-fr-btn icon" data-action="close" aria-label="Close">${icon("close")}</button>
        </header>
        <div class="ytm-fr-artists-tools">
          <label class="ytm-fr-search">${icon("search")}
            <input type="search" placeholder="Find an artist" aria-label="Find an artist" autofocus>
          </label>
          <button class="ytm-fr-btn" data-action="retry">${icon("refresh")}<span>Retry missed artists</span></button>
        </div>
        <p class="ytm-fr-artists-summary" role="status"></p>
        <ul class="ytm-fr-artists-list"></ul>`;
      document.body.append(artistsDialog);
      let trigger;
      artistsDialog.addEventListener("close", () => {
        if (pageOpen) (trigger?.isConnected ? trigger : page.querySelector('[data-act="artists"]'))
          ?.focus({ preventScroll: true });
      });
      artistsDialog.addEventListener("input", updateArtistsDialog);
      artistsDialog.addEventListener("click", (e) => {
        if (e.target === artistsDialog || e.target.closest('[data-action="close"]')) artistsDialog.close();
        if (e.target.closest('[data-action="retry"]')) scan(!state.listIssue);
      });
      artistsDialog.addEventListener("beforetoggle", (e) => {
        if (e.newState === "open") trigger = document.activeElement;
      });
    }
    if (artistsDialog.open) return;
    artistsDialog.querySelector("input").value = "";
    artistsDialog.showModal();
    updateArtistsDialog();
  }

  function updateArtistsDialog() {
    if (!artistsDialog?.open) return;
    const q = (sel) => artistsDialog.querySelector(sel);
    const search = q("input").value.trim().toLocaleLowerCase();
    const failed = state.artists.filter((artist) => artist.status !== "checked").length;
    const retry = q('[data-action="retry"]');
    retry.disabled = state.scanning || (!failed && !state.listIssue);
    retry.querySelector("span").textContent = state.listIssue ? "Check all artists" : "Retry missed artists";
    q(".ytm-fr-artists-summary").textContent = state.scanning ? "Checking artists…" :
      state.listIssue ? "Some followed artists couldn’t be loaded." :
      `${state.artists.length} followed · ${failed} need another check`;
    const results = state.artists.filter((a) => a.name.toLocaleLowerCase().includes(search));
    q("ul").innerHTML = results.map((a) => {
      const label = a.status === "failed" ? "Couldn’t load releases" : a.status === "partial" ?
        "Some releases couldn’t be loaded" : a.releases.length ? `${a.releases.length} recent releases` : "No recent releases";
      return `<li><span class="ytm-fr-artist-icon">${icon("artist")}</span>
        <div><strong>${esc(a.name)}</strong><small>${esc(label)}</small></div>
        <span class="ytm-fr-artist-state ${a.status === "checked" ? "" : "warning"}">${icon(a.status === "checked" ? "check" : "info")}</span>
      </li>`;
    }).join("") || `<li>${search ? "No matching artists." : "No followed artists found."}</li>`;
  }

  /* ------------------------------------------------------------------ */
  /* Actions                                                             */
  /* ------------------------------------------------------------------ */

  async function run(fn) {
    try {
      await fn();
    } catch (e) {
      console.warn("[YT Music UX]", e);
      toast(friendly(e));
    }
  }

  async function playRelease(rel, { shuffle = false, radio = false } = {}) {
    const d = await getDetails(rel);
    if (!d.tracks.length) throw new Error("No playable tracks found for this release.");
    await rpc("play", {
      playlistId: d.playlistId,
      videoId: d.tracks[0].videoId,
      shuffle,
      radio,
    });
  }

  async function queueRelease(rel, mode) {
    const d = await getDetails(rel);
    const ids = d.tracks.map((t) => t.videoId);
    if (!ids.length) throw new Error("No playable tracks found for this release.");
    const result = await rpc("queueAdd", { videoIds: ids, mode }, { timeout: 45000 });
    const count = `${result.added} track${result.added === 1 ? "" : "s"}`;
    const extra = result.added < result.requested ? ` (${result.requested - result.added} unavailable)` : "";
    toast(`${mode === "next" ? "Up next" : "Added to queue"} · ${count}${extra}`);
  }

  async function toggleLibrary(rel) {
    const expectedAccount = accountKey;
    const d = await getDetails(rel);
    const add = d.saved !== true;
    await rpc("setLibrary", { playlistId: d.playlistId, add, expectedAccount }, { timeout: 30000 });
    d.saved = add;
    toast(add ? "Saved to library" : "Removed from library");
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;opacity:0";
      const focused = document.activeElement;
      (focused?.closest("dialog[open]") || document.body).appendChild(ta);
      try {
        ta.select();
        if (!document.execCommand("copy")) throw new Error("Couldn’t copy the link.");
      } finally {
        ta.remove();
        focused?.focus({ preventScroll: true });
      }
    }
  }

  async function shareRelease(rel) {
    let url = `${ORIGIN}/browse/${rel.id}`;
    try {
      const d = await getDetails(rel);
      if (d.playlistId) url = `${ORIGIN}/playlist?list=${d.playlistId}`;
    } catch (e) {}
    await copyText(url);
    toast("Link copied");
  }

  async function hideRelease(rel) {
    await saveHidden((hidden) => hidden.add(rel.id));
    render();
    toast("Hidden from this list", {
      label: "Undo",
      onClick: async () => {
        await saveHidden((hidden) => hidden.delete(rel.id));
        render();
      },
    });
  }

  async function unhideAll() {
    await saveHidden((hidden) => hidden.clear());
    render();
  }

  function getPlaylists(onProgress) {
    if (playlistsCache?.expires > Date.now()) return playlistsCache.request;
    const request = rpc("playlists", { accountKey }, { timeout: 60000, onProgress });
    const cache = { request, expires: Infinity };
    playlistsCache = cache;
    const forget = () => { if (playlistsCache === cache) playlistsCache = null; };
    request.then((result) => {
      if (result.incomplete) forget();
      else cache.expires = Date.now() + 60000;
    }, forget);
    return request;
  }

  async function addReleaseToPlaylist(rel, pl) {
    const expectedAccount = accountKey;
    const d = await getDetails(rel);
    const videoIds = d.tracks.map((t) => t.videoId);
    if (!videoIds.length) throw new Error("No playable tracks found for this release.");
    await rpc("addToPlaylist", { playlistId: pl.id, videoIds, expectedAccount }, { timeout: 30000 });
    toast(`Added to ${pl.title}`);
  }

  async function newPlaylistFromRelease(rel) {
    const title = await askText({ title: "New playlist", value: rel.title, confirm: "Create" });
    if (!title) return;
    const d = await getDetails(rel);
    const res = await rpc("createPlaylist", { title, videoIds: d.tracks.map((t) => t.videoId) }, { timeout: 60000 });
    playlistsCache = null;
    toast(`Created “${title}”`, {
      label: "Open",
      onClick: () => rpc("navigate", { type: "playlist", browseId: "VL" + res.playlistId }),
    });
  }

  /* ----- release playlist (bulk) ----- */

  async function gatherDetails(rels, label) {
    const out = [];
    const queue = rels.slice();
    let done = 0;
    setProgress(`${label}: 0 / ${rels.length}`, 0, rels.length);
    async function worker() {
      while (queue.length) {
        const r = queue.shift();
        try {
          out.push({ r, d: await getDetails(r) });
        } catch (e) {}
        done++;
        setProgress(`${label}: ${done} / ${rels.length}`, done, rels.length);
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    out.sort((a, b) => rels.indexOf(a.r) - rels.indexOf(b.r));
    return out;
  }

  const uniqueIds = (items) => {
    const seen = new Set();
    const ids = [];
    for (const it of items) {
      for (const t of it.d.tracks) {
        if (!seen.has(t.videoId)) {
          seen.add(t.videoId);
          ids.push(t.videoId);
        }
      }
    }
    return ids;
  };

  const defaultPlaylistTitle = () =>
    `New releases · ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;

  async function savePlaylist() {
    if (busyCount) return;
    busyCount++;
    try {
      const list = visibleReleases().slice(0, MAX_SAVE);
      if (!list.length) return toast("Nothing to save yet");
      const items = (await gatherDetails(list, "Loading tracks")).filter((x) => x.d.tracks.length);
      clearProgress();
      if (!items.length) throw new Error("No playable tracks found.");
      const ids = uniqueIds(items);
      const title = await askText({
        title: "Save new releases as playlist",
        value: defaultPlaylistTitle(),
        confirm: "Save",
        message: `${items.length} of ${list.length} selected releases · ${ids.length} tracks.`,
      });
      if (!title) return;
      setProgress("Creating playlist…", 0, 0);
      const res = await rpc("createPlaylist", { title, videoIds: ids }, { timeout: 60000 });
      playlistsCache = null;
      toast(`Saved “${title}” · ${ids.length} tracks`, {
        label: "Open",
        onClick: () => rpc("navigate", { type: "playlist", browseId: "VL" + res.playlistId }),
      });
    } finally {
      busyCount--;
      clearProgress();
    }
  }

  async function playAll(shuffle) {
    if (busyCount) return;
    busyCount++;
    try {
      const list = visibleReleases().slice(0, MAX_PLAY);
      if (!list.length) return toast("Nothing to play yet");
      let items = (await gatherDetails(list, "Loading tracks")).filter((x) => x.d.tracks.length);
      clearProgress();
      if (!items.length) throw new Error("No playable tracks found.");
      if (items.length < list.length && !await askText({
        title: "Some releases are unavailable",
        message: `Play ${items.length} of ${list.length} selected releases?`,
        confirm: "Play available",
      })) return;
      if (shuffle) items = shuffleArr(items);

      const first = items[0];
      const firstIds = first.d.tracks.map((t) => t.videoId);
      const seen = new Set(firstIds);
      let rest = [];
      for (const it of items.slice(1)) {
        for (const t of it.d.tracks) {
          if (!seen.has(t.videoId)) {
            seen.add(t.videoId);
            rest.push(t.videoId);
          }
        }
      }
      if (shuffle) rest = shuffleArr(rest);

      const supported = rest.length ? await rpc("queueSupported") : true;
      if (!supported) {
        const ids = uniqueIds(items);
        const title = await askText({
          title: "Play from a private playlist",
          value: defaultPlaylistTitle(),
          message: `Create a private playlist with ${ids.length} tracks to play them together?`,
          confirm: "Create and play",
        });
        if (!title) return;
        const res = await rpc("createPlaylist", { title, videoIds: ids }, { timeout: 60000 });
        playlistsCache = null;
        await rpc("play", { playlistId: res.playlistId, shuffle });
        toast(`Playing “${title}” · ${ids.length} tracks`);
        return;
      }

      await rpc("play", {
        playlistId: first.d.playlistId,
        videoId: firstIds[0],
        shuffle,
      });
      if (rest.length) {
        try {
          const queued = await rpc("queueAdd", { videoIds: rest, mode: "end", waitFor: firstIds }, { timeout: 60000 });
          if (queued.added < queued.requested) {
            toast(`Started playing · ${queued.requested - queued.added} tracks couldn’t be added to Up next`);
            return;
          }
        } catch (e) {
          toast(`Started playing the first release. Check Up next for the remaining tracks.`);
          return;
        }
      }
      toast(`Playing ${items.length} release${items.length === 1 ? "" : "s"}`);
    } finally {
      busyCount--;
      clearProgress();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Context menu                                                        */
  /* ------------------------------------------------------------------ */

  function menuMainItems(rel) {
    const d = detailsDone.get(rel.id);
    const saved = d && d.saved === true;
    return [
      { m: "play", i: "play", t: "Play" },
      { m: "shuffle", i: "shuffle", t: "Shuffle play" },
      { m: "radio", i: "radio", t: "Start radio" },
      "sep",
      { m: "next", i: "playNext", t: "Play next" },
      { m: "queue", i: "queue", t: "Add to queue" },
      "sep",
      {
        m: "library",
        i: saved ? "librarySaved" : "library",
        t: saved ? "Remove from library" : "Save to library",
        id: "ytm-fr-menu-library",
      },
      { m: "playlist", i: "playlistAdd", t: "Add to playlist", chev: true },
      "sep",
      { m: "album", i: "album", t: "Go to album" },
      { m: "artist", i: "artist", t: "Go to artist" },
      { m: "share", i: "share", t: "Share" },
      { m: "hide", i: "hide", t: "Hide this release" },
    ];
  }

  function itemHtml(it) {
    if (it === "sep") return `<div class="ytm-fr-menu-sep"></div>`;
    return `<button class="ytm-fr-menu-item" data-m="${it.m}" ${it.id ? `id="${it.id}"` : ""}>
      ${icon(it.i)}<span>${esc(it.t)}</span>${it.chev ? icon("chevronRight", "chev") : ""}
    </button>`;
  }

  function ensureMenu() {
    if (menuEl) return menuEl;
    menuEl = document.createElement("div");
    menuEl.id = "ytm-fr-menu";
    menuEl.addEventListener("click", onMenuClick);
    menuEl.addEventListener("contextmenu", (e) => e.preventDefault());
    document.body.appendChild(menuEl);
    return menuEl;
  }

  function placeMenu(x, y) {
    const r = menuEl.getBoundingClientRect();
    const nx = Math.max(8, Math.min(x, window.innerWidth - r.width - 8));
    const ny = Math.max(8, Math.min(y, window.innerHeight - r.height - 8));
    menuEl.style.left = nx + "px";
    menuEl.style.top = ny + "px";
  }

  function openMenu(rel, x, y) {
    ensureMenu();
    menuState = { rel, x, y, trigger: document.activeElement };
    menuEl.innerHTML = menuMainItems(rel).map(itemHtml).join("");
    menuEl.classList.add("open");
    placeMenu(x, y);
    menuEl.querySelector("button")?.focus({ preventScroll: true });

    // Learn the real library state in the background and update the label
    getDetails(rel)
      .then((d) => {
        if (!menuState || menuState.rel !== rel) return;
        const el = menuEl.querySelector("#ytm-fr-menu-library");
        if (!el) return;
        const saved = d.saved === true;
        el.innerHTML = `${icon(saved ? "librarySaved" : "library")}<span>${saved ? "Remove from library" : "Save to library"}</span>`;
      })
      .catch(() => {});
  }

  function closeMenu(restoreFocus = false) {
    if (restoreFocus) menuState?.trigger?.focus({ preventScroll: true });
    if (menuEl) menuEl.classList.remove("open");
    menuState = null;
  }

  function playlistSearchKey(value) {
    return value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase().trim();
  }

  function matchingPlaylists(items, query) {
    const words = playlistSearchKey(query).split(/\s+/).filter(Boolean);
    if (!words.length) return items;
    return items.filter((playlist) => {
      const title = playlistSearchKey(playlist.title);
      return words.every((word) => title.includes(word));
    });
  }

  async function showPlaylistPicker(rel) {
    const currentMenu = menuState;
    currentMenu.picker = true;
    menuEl.innerHTML = `
      <button class="ytm-fr-menu-item head" data-m="back">${icon("back")}<span>Add to playlist</span></button>
      ${preferences.playlistSearch ? `<label class="ytm-fr-playlist-search">${icon("search")}
        <input type="search" aria-label="Search playlists" placeholder="Search playlists" autocomplete="off">
      </label>` : ""}
      <div class="ytm-fr-menu-sep"></div>
      <button class="ytm-fr-menu-item" data-m="newpl">${icon("plus")}<span>New playlist</span></button>
      <div class="ytm-fr-menu-note ytm-fr-picker-status" role="status">Loading playlists…</div>
      <div class="ytm-fr-menu-list" id="ytm-fr-pl-list"></div>`;
    const input = menuEl.querySelector('input[type="search"]');
    const status = menuEl.querySelector(".ytm-fr-picker-status");
    const list = menuEl.querySelector("#ytm-fr-pl-list");
    placeMenu(currentMenu.x, currentMenu.y);
    (input || menuEl.querySelector("button"))?.focus({ preventScroll: true });
    try {
      const data = await getPlaylists(({ done }) => {
        if (menuState === currentMenu && done) status.textContent = `Loading playlists… ${done} found`;
      });
      if (menuState !== currentMenu || !status.isConnected) return;
      function renderMatches() {
        const results = matchingPlaylists(data.items, input?.value || "");
        const coverage = data.incomplete ? " Some playlists couldn’t be loaded." : "";
        const summary = !results.length ? (input?.value.trim() ? "No matching playlists." : "No playlists found.")
          : `${results.length} playlist${results.length === 1 ? "" : "s"}`;
        status.textContent = summary + coverage;
        list.innerHTML = results.map((playlist) =>
          `<button class="ytm-fr-menu-item pl" data-m="pl" data-pid="${esc(playlist.id)}" data-ptitle="${esc(playlist.title)}">
            ${playlist.thumbnail ? `<img src="${esc(playlist.thumbnail)}" alt="" loading="lazy">` : `<span class="ytm-fr-pl-ph">${icon("music")}</span>`}
            <span>${esc(playlist.title)}</span></button>`).join("");
        list.scrollTop = 0;
        placeMenu(currentMenu.x, currentMenu.y);
      }
      input?.addEventListener("input", renderMatches);
      renderMatches();
    } catch (e) {
      if (menuState === currentMenu && status.isConnected) status.textContent = friendly(e);
    }
  }

  function onMenuClick(e) {
    const it = e.target.closest("[data-m]");
    if (!it || !menuState) return;
    const rel = menuState.rel;
    const act = it.dataset.m;

    if (act === "playlist") return showPlaylistPicker(rel);
    if (act === "back") return openMenu(rel, menuState.x, menuState.y);

    const pid = it.dataset.pid;
    const ptitle = it.dataset.ptitle;
    closeMenu(true);

    run(async () => {
      switch (act) {
        case "play":
          return playRelease(rel);
        case "shuffle":
          return playRelease(rel, { shuffle: true });
        case "radio":
          return playRelease(rel, { radio: true });
        case "next":
          return queueRelease(rel, "next");
        case "queue":
          return queueRelease(rel, "end");
        case "library":
          return toggleLibrary(rel);
        case "pl":
          return addReleaseToPlaylist(rel, { id: pid, title: ptitle });
        case "newpl":
          return newPlaylistFromRelease(rel);
        case "album":
          return rpc("navigate", { type: "album", browseId: rel.id });
        case "artist":
          return rpc("navigate", { type: "artist", browseId: rel.artistId });
        case "share":
          return shareRelease(rel);
        case "hide":
          return hideRelease(rel);
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Page events                                                         */
  /* ------------------------------------------------------------------ */

  function plainClick(e) {
    return e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
  }

  function onPageClick(e) {
    const t = e.target.closest("[data-act]");
    if (!t || !page.contains(t)) return;
    const act = t.dataset.act;
    const card = t.closest(".ytm-fr-card");
    const rel = card ? relById(card.dataset.id) : null;

    if ((act === "open" || act === "artist") && !plainClick(e)) return; // let the browser handle new-tab clicks
    if (act !== "filter") e.preventDefault();

    switch (act) {
      case "play":
        if (!rel || t.classList.contains("loading")) return;
        t.classList.add("loading");
        run(() => playRelease(rel)).finally(() => t.classList.remove("loading"));
        break;
      case "menu": {
        if (!rel) return;
        const r = t.getBoundingClientRect();
        openMenu(rel, r.left, r.bottom + 4);
        e.stopPropagation();
        break;
      }
      case "open":
        if (rel) run(() => rpc("navigate", { type: "album", browseId: rel.id }));
        break;
      case "artist":
        if (rel) run(() => rpc("navigate", { type: "artist", browseId: rel.artistId }));
        break;
      case "filter":
        state.filter = t.dataset.filter;
        rememberView();
        saveView();
        render();
        break;
      case "artists":
        openArtists();
        break;
      case "refresh":
        scan();
        break;
      case "playall":
        run(() => playAll(false));
        break;
      case "shuffleall":
        run(() => playAll(true));
        break;
      case "saveplaylist":
        run(savePlaylist);
        break;
      case "unhide":
        unhideAll();
        break;
    }
  }

  function onContextMenu(e) {
    const card = e.target.closest(".ytm-fr-card");
    if (!card) return;
    const rel = relById(card.dataset.id);
    if (!rel) return;
    e.preventDefault();
    openMenu(rel, e.clientX, e.clientY);
  }

  document.addEventListener("click", (e) => {
    const t = e.target;
    if (menuEl?.classList.contains("open") && !t.closest("#ytm-fr-menu, [data-act='menu']")) {
      closeMenu();
    }
    if (pageOpen && !t.closest("#ytm-fr-page, #ytm-fr-menu")) {
      rememberView();
      saveView();
      if (t.closest("ytmusic-guide-entry-renderer, ytmusic-mini-guide-entry-renderer, ytmusic-nav-bar a") &&
          !t.closest("[data-ytm-fr-entry]") && plainClick(e)) {
        document.dispatchEvent(new Event("ytm-fr-native-navigation"));
      }
    }
  }, true);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenu(true);
    if (e.target.matches?.(".ytm-fr-playlist-search input")) {
      if (e.key === "ArrowDown") {
        const first = menuEl.querySelector('[data-m="pl"]') || menuEl.querySelector('[data-m="newpl"]');
        if (first) {
          e.preventDefault();
          first.focus();
        }
      }
      return;
    }
    if (menuEl?.contains(document.activeElement) && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
      const items = Array.from(menuEl.querySelectorAll("button:not(:disabled)"));
      if (!items.length) return;
      e.preventDefault();
      const index = items.indexOf(document.activeElement);
      const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 :
        (index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    }
  });
  window.addEventListener("resize", () => {
    schedule();
    closeMenu();
  });
  window.addEventListener("blur", closeMenu);
  document.addEventListener(
    "scroll",
    (e) => {
      if (e.target === scrollOwner || (e.target === document && scrollOwner === document.scrollingElement)) {
        rememberView();
      }
      if (menuEl?.classList.contains("open") && !e.target.closest?.("#ytm-fr-menu")) closeMenu();
    },
    true
  );

  document.addEventListener("yt-navigate-start", () => { rememberView(); saveView(); });
  document.addEventListener("yt-navigate-finish", syncRoute);
  document.addEventListener("ytm-fr-history-return", syncRoute);
  window.addEventListener("popstate", syncRoute);
  window.addEventListener("hashchange", syncRoute);
  window.addEventListener("pagehide", saveView);
  window.navigation?.addEventListener("currententrychange", () => {
    if (surfaceRoute() !== activeSurface) syncRoute();
  });

  /* ------------------------------------------------------------------ */
  /* Entry points: sidebar, mini sidebar, floating fallback              */
  /* ------------------------------------------------------------------ */

  function makeEntry(id, className, kind, showLabel = true) {
    const label = kind === "podcasts" ? "Podcasts" : "Releases";
    const el = document.createElement("a");
    el.id = id;
    el.className = className;
    el.dataset.ytmFrEntry = kind;
    el.href = feedUrl(kind);
    el.title = label;
    el.setAttribute("aria-label", label);
    el.innerHTML = `${icon(kind === "podcasts" ? "podcasts" : "album", "ytm-fr-nav-icon")}${showLabel
      ? `<span class="ytm-fr-nav-label">${label}</span>` : ""}`;
    el.addEventListener("click", (event) => {
      if (!plainClick(event)) return;
      event.stopPropagation();
      openRoute(event, kind);
    });
    return el;
  }

  function visibleRail(el) {
    if (!el?.getClientRects().length) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 12 || r.height < 12 || r.right < 12 || r.top >= window.innerHeight) return false;
    // An off-canvas drawer can retain dimensions while its children are clipped.
    const stack = document.elementsFromPoint(
      Math.min(window.innerWidth - 1, Math.max(1, r.right - Math.min(r.width / 2, 20))),
      Math.min(window.innerHeight - 1, Math.max(1, r.top + Math.min(r.height / 2, 20))),
    );
    return stack.some((item) => item === el || el.contains(item));
  }

  function nativeParts(entry, iconSel = "yt-icon") {
    return {
      item: entry?.querySelector("tp-yt-paper-item, a") || entry,
      glyph: entry?.querySelector(iconSel),
      label: entry?.querySelector(".title, yt-formatted-string"),
    };
  }

  function alignEntry(el, native, compact) {
    if (!el || !native) return;
    const { item, glyph, label } = nativeParts(native);
    const row = item?.getBoundingClientRect();
    const iconRect = glyph?.getBoundingClientRect();
    const labelRect = label?.getBoundingClientRect();
    const parent = el.parentElement?.getBoundingClientRect();
    if (!row?.width || !iconRect?.width || !parent?.width) return;
    const values = {
      "--fr-entry-height": row.height,
      "--fr-entry-icon": Math.min(28, iconRect.width),
      "--fr-entry-offset": compact ? iconRect.top - row.top : iconRect.left - row.left,
      "--fr-entry-gap": compact ? labelRect?.top - iconRect.bottom : labelRect?.left - iconRect.right,
      "--fr-entry-font": label ? parseFloat(getComputedStyle(label).fontSize) : 0,
      "--fr-entry-start": row.left - parent.left,
      "--fr-entry-end": parent.right - row.right,
    };
    for (const [key, val] of Object.entries(values)) {
      if (!Number.isFinite(val) || val < 0 || (key === "--fr-entry-font" && val < 8)) continue;
      const next = Math.round(val) + "px";
      if (el.style.getPropertyValue(key) !== next) el.style.setProperty(key, next);
    }
  }

  const measured = new Set();
  const railResize = new ResizeObserver(schedule);
  function watchSize(nodes) {
    for (const node of measured) {
      if (!nodes.includes(node)) {
        railResize.unobserve(node);
        measured.delete(node);
      }
    }
    for (const node of nodes) {
      if (!node || measured.has(node)) continue;
      measured.add(node);
      railResize.observe(node);
    }
  }

  function ensureEntries() {
    if (!preferencesReady || !(preferences.followedReleases || preferences.podcasts)) {
      for (const entry of document.querySelectorAll("[data-ytm-fr-entry]")) entry.remove();
      watchSize([]);
      return;
    }
    const app = document.querySelector("ytmusic-app");
    if (!app) return;
    const guide = app.querySelector("ytmusic-guide-renderer");
    const mini = app.querySelector("ytmusic-mini-guide-renderer");
    const miniHost = mini || app.querySelector("#mini-guide");
    const fullEntry = Array.from(guide?.querySelectorAll("ytmusic-guide-entry-renderer") || [])
      .find((entry) => entry.getClientRects().length) || guide?.querySelector("ytmusic-guide-entry-renderer");
    const miniEntry = Array.from(miniHost?.querySelectorAll("ytmusic-mini-guide-entry-renderer, ytmusic-guide-entry-renderer") || [])
      .find((entry) => entry.getClientRects().length);
    const fullHost = fullEntry?.parentElement || guide?.querySelector("ytmusic-guide-section-renderer #items");
    const compactHost = miniEntry?.parentElement || mini?.querySelector("#items") || mini;
    const nav = app.querySelector("ytmusic-nav-bar");
    const toolbar = nav?.querySelector("#left-content, .left-content");
    watchSize([guide, miniHost, app.querySelector("ytmusic-app-layout"), toolbar]);
    visibleExpandedGuide = visibleRail(guide) ? guide : null;
    visibleMiniGuide = visibleRail(miniHost) ? miniHost : null;

    for (const [kind, prefix, enabled] of [
      ["releases", "ytm-fr", preferences.followedReleases],
      ["podcasts", "ytm-ux-podcasts", preferences.podcasts],
    ]) {
      const mounts = [
        [prefix + "-sidebar-btn", fullHost, "ytm-fr-nav-item", fullEntry, false],
        [prefix + "-mini-btn", compactHost, "ytm-fr-mini-item", miniEntry, true],
        [prefix + "-fab", visibleExpandedGuide && fullHost || visibleMiniGuide && compactHost ? null :
          toolbar || document.body, "ytm-fr-header-entry", null, false],
      ];
      for (const [id, host, className, native, compact] of mounts) {
        let entry = document.getElementById(id);
        if (!enabled || !host) {
          entry?.remove();
          continue;
        }
        entry ||= makeEntry(id, className, kind, className !== "ytm-fr-header-entry");
        if (entry.parentElement !== host) host.append(entry);
        entry.classList.toggle("fixed", host === document.body);
        if (entry.href !== feedUrl(kind)) entry.href = feedUrl(kind);
        alignEntry(entry, native, compact);
      }
    }
    setActive(pageOpen);
    fitPage();
  }

  let shuffleQueueButton;
  let shufflingQueue = false;

  function syncQueueShuffle() {
    const header = preferencesReady && preferences.queueShuffle ?
      Array.from(document.querySelectorAll("ytmusic-queue-header-renderer"))
        .find((element) => element.getClientRects().length) : null;
    const controls = header?.querySelector("#buttons") || header;
    if (!controls) {
      shuffleQueueButton?.remove();
      return;
    }
    if (!shuffleQueueButton) {
      shuffleQueueButton = document.createElement("button");
      shuffleQueueButton.type = "button";
      shuffleQueueButton.className = "ytm-fr-btn icon ytm-ux-queue-shuffle";
      shuffleQueueButton.setAttribute("aria-label", "Shuffle Up next");
      shuffleQueueButton.title = "Shuffle Up next";
      shuffleQueueButton.innerHTML = icon("shuffle");
      shuffleQueueButton.addEventListener("click", async (event) => {
        event.stopPropagation();
        if (shufflingQueue) return;
        shufflingQueue = true;
        shuffleQueueButton.disabled = true;
        try {
          const result = await rpc("shuffleQueue", {}, { timeout: 45000 });
          toast(result.changed ? `Shuffled ${result.count} upcoming tracks` : "Up next is already in that order.");
        } catch (error) {
          toast(friendly(error));
        } finally {
          shufflingQueue = false;
          shuffleQueueButton.disabled = false;
        }
      });
    }
    if (shuffleQueueButton.parentElement !== controls) controls.prepend(shuffleQueueButton);
  }

  const releaseYears = YTMusicUXReleaseYears.create({ rpc });
  const playlistReview = YTMusicUXPlaylistReview.create({ rpc, icon, friendly });
  const discovery = YTMusicUXDiscovery.create({ rpc, friendly });
  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (preferences.hideExplore || preferences.hideUpgrade) {
        document.dispatchEvent(new Event("ytm-ux-sync-navigation"));
      }
      ensureEntries();
      syncRoute();
      syncQueueShuffle();
      if (preferencesReady &&
          (preferences.centrePlayback || preferences.alwaysShowVolume || preferences.nowPlayingPosition !== "default")) {
        document.dispatchEvent(new Event("ytm-ux-resolve-player-layout"));
      }
      syncNativePodcastPage();
      releaseYears.sync(preferencesReady && preferences.trackYears && !surfaceRoute());
      playlistReview.sync(preferencesReady && preferences.playlistReview && !surfaceRoute(),
        preferences.playlistVersions, preferences.playlistReplace);
      const nativeSurface = !pageOpen || activeSurface === "home";
      discovery.sync({
        artistSort: preferencesReady && nativeSurface && preferences.artistSort,
        playlistShuffle: preferencesReady && nativeSurface && preferences.playlistShuffle,
        home: activeSurface === "home" ? page : null,
      });
    });
  }

  const chromeSelector = "ytmusic-app, ytmusic-app-layout, ytmusic-guide-renderer, " +
    "ytmusic-mini-guide-renderer, tp-yt-app-drawer, #mini-guide, #guide-wrapper, ytmusic-nav-bar";
  const extensionUi = "#ytm-fr-page, #ytm-fr-menu, .ytm-fr-dialog, .ytm-fr-artists-dialog, " +
    ".ytm-fr-toast, [data-ytm-fr-entry], .ytm-ux-review-trigger, .ytm-ux-review-inline, " +
    ".ytm-ux-track-year, .ytm-ux-queue-shuffle, .ytm-ux-podcast-panel, .ytm-ux-player-volume, .ytm-ux-discovery-controls, .ytm-ux-mix-select";
  const belongsToExtension = (node) => Boolean(
    (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest(extensionUi)
  );
  new MutationObserver((records) => {
    if (records.some(({ type, target, addedNodes, removedNodes }) => {
      if (belongsToExtension(target)) return false;
      if (type === "childList") {
        return [...addedNodes, ...removedNodes].some((node) => !belongsToExtension(node));
      }
      return target.matches?.(chromeSelector) || (target.parentElement || target).closest?.(
        "ytmusic-guide-renderer, ytmusic-mini-guide-renderer, ytmusic-nav-bar");
    })) schedule();
  }).observe(document.body, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["class", "style", "opened", "hidden", "aria-expanded", "collapsed", "is-guide-open",
      "mini-guide-visible", "guide-collapsed", "show-mini-guide", "drawer-open",
      "guide-persistent-and-visible", "show-guide", "has-mini-guide", "href", "aria-label", "icon"],
  });
  document.addEventListener("transitionend", (event) => {
    if (event.target.matches?.(chromeSelector)) schedule();
  }, true);
  document.addEventListener("yt-navigate-finish", schedule);
  document.addEventListener("ytm-fr-history-return", schedule);
  window.addEventListener("popstate", schedule);
  window.addEventListener("hashchange", schedule);
  window.navigation?.addEventListener("currententrychange", schedule);
  document.addEventListener("click", (event) => {
    if (event.target.closest?.("ytmusic-nav-bar #guide-button, ytmusic-nav-bar #menu-button")) schedule();
  }, true);
  function applyPreferences(value) {
    const before = preferences;
    preferences = preferenceStore.read(value);
    preferencesReady = true;
    document.dispatchEvent(new CustomEvent("ytm-ux-volume-level", { detail: preferences.volumeLevel }));
    document.dispatchEvent(new CustomEvent("ytm-ux-crossfade", {
      detail: preferences.crossfade ? Number(preferences.crossfadeSeconds) : 0,
    }));
    document.dispatchEvent(new CustomEvent("ytm-ux-player-layout", { detail: JSON.stringify({
      centre: preferences.centrePlayback, track: preferences.nowPlayingPosition, volume: preferences.alwaysShowVolume,
    }) }));
    document.body.toggleAttribute("data-ytm-ux-hide-miniplayer", preferences.hideMiniPlayer);
    document.body.toggleAttribute("data-ytm-ux-static-artwork", preferences.staticArtwork);
    document.body.toggleAttribute("data-ytm-ux-hide-explore", preferences.hideExplore);
    document.body.toggleAttribute("data-ytm-ux-hide-upgrade", preferences.hideUpgrade);
    document.body.toggleAttribute("data-ytm-ux-hide-cast", preferences.hideCast);
    document.dispatchEvent(new CustomEvent("ytm-fr-route-enabled", {
      detail: JSON.stringify({ releases: preferences.followedReleases, podcasts: preferences.podcasts }),
    }));
    if (surfaceRoute() === "podcasts" && !preferences.podcasts) {
      hidePage();
      const url = new URL(location.href);
      url.searchParams.delete(ROUTE_PARAM);
      if (url.hash === "#ytm-podcasts") url.hash = "";
      const { [VIEW_KEY]: view, ...hostState } = history.state || {};
      history.replaceState(hostState, "", url);
    }
    if (!preferences.followedReleases) {
      saveView();
      activeScan?.abort();
      dateRun++;
      state.dating = false;
      if (activeSurface === "releases") hidePage();
      if (feedRoute()) {
        const url = new URL(location.href);
        url.searchParams.delete(ROUTE_PARAM);
        if (url.hash === ROUTE_HASH) url.hash = "";
        const { [VIEW_KEY]: view, ...hostState } = history.state || {};
        history.replaceState(hostState, "", url);
      }
    } else if (before.playlistSearch !== preferences.playlistSearch && menuState?.picker) {
      showPlaylistPicker(menuState.rel);
    }
    if (activeSurface === "home" && (before.podcasts !== preferences.podcasts ||
        before.followedReleases !== preferences.followedReleases)) home.load();
    syncRefreshTimer();
    schedule();
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && preferencesReady) {
      checkBackgroundRefresh();
      if (activeSurface === "podcasts") podcasts.refresh();
    }
  });
  window.addEventListener("focus", () => { if (preferencesReady) checkBackgroundRefresh(); });

  // Storage changes are applied across open tabs without reloading YouTube Music.
  storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    podcasts.storageChanged(changes);
    nativePodcasts.storageChanged(changes);
    if (changes[preferenceStore.key]) applyPreferences(changes[preferenceStore.key].newValue);
    const incoming = accountKey && changes[CACHE_KEY + accountKey]?.newValue;
    if (incoming) {
      if ((incoming.lastAttempt ?? incoming.timestamp) > state.lastAttempt) applyCachedScan(incoming);
      const hidden = incoming.hidden || [];
      if (state.hidden.size !== hidden.length || hidden.some((id) => !state.hidden.has(id))) {
        state.hidden = new Set(hidden);
      }
      render();
    }
  });
  storeGet(preferenceStore.key).then((result) => {
    if (!preferencesReady) applyPreferences(result[preferenceStore.key]);
  });
})();
