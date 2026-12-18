(() => {
  "use strict";
  const rowSelector = "ytmusic-responsive-list-item-renderer";
  const badgeClass = "ytm-ux-track-year";
  const albumPath = /^\/browse\/(MPRE[\w-]+)$/;

  function supportedPage(url) {
    return ["/playlist", "/search", "/library/songs", "/browse/FEmusic_library_corpus_track_songs"]
      .includes(url.pathname) || /^\/browse\/VL[\w-]+$/.test(url.pathname);
  }

  function albumTarget(row) {
    const title = row.querySelector("yt-formatted-string.title, .title.flex-column, .title");
    const tracks = row.closest("ytmusic-playlist-shelf-renderer");
    // Album search results link their title directly to an album.
    if (!title && !tracks) return null;
    if (title?.matches('a[href*="/browse/MPRE"]') || title?.querySelector('a[href*="/browse/MPRE"]')) return null;
    const albums = new Map();
    for (const link of row.querySelectorAll('a[href*="/browse/MPRE"]')) {
      if (title?.contains(link)) continue;
      const href = link.getAttribute("href");
      if (!URL.canParse(href, location.origin)) continue;
      const url = new URL(href, location.origin);
      const id = url.origin === location.origin && url.pathname.match(albumPath)?.[1];
      if (id) albums.set(id, link);
    }
    if (albums.size > 1) return null;
    let id = albums.keys().next().value;
    if (!id) {
      row.dispatchEvent(new Event("ytm-ux-read-track-album", { bubbles: true }));
      if (row.hasAttribute("data-ytm-ux-album-ambiguous")) return null;
      id = row.getAttribute("data-ytm-ux-track-album");
    }
    if (!id || !/^MPRE[\w-]+$/.test(id)) return null;
    const anchor = title?.querySelector('a[href*="/watch"]') || title || albums.get(id);
    return anchor ? { anchor, id } : null;
  }

  function create({ rpc }) {
    const observed = new Set();
    const visible = new Set();
    const labels = new Map();
    const cache = new Map();
    const pending = new Map();
    let path = "";
    let timer = null;

    const watcher = new IntersectionObserver((entries) => {
      if (!path) return;
      for (const entry of entries) {
        if (entry.isIntersecting && observed.has(entry.target)) visible.add(entry.target);
        else {
          visible.delete(entry.target);
          removeLabel(entry.target);
        }
      }
      render();
    });

    function removeLabel(row) {
      labels.get(row)?.element.remove();
      labels.delete(row);
    }

    function reset() {
      clearTimeout(timer);
      timer = null;
      watcher.disconnect();
      observed.clear();
      visible.clear();
      for (const row of labels.keys()) removeLabel(row);
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    }

    function fetchYear(id) {
      const controller = new AbortController();
      pending.set(id, controller);
      const store = (year, ttl) => {
        if (controller.signal.aborted) return;
        cache.set(id, { year, expires: Date.now() + ttl });
        if (cache.size > 600) cache.delete(cache.keys().next().value);
      };
      rpc("albumYear", { id }, { signal: controller.signal, timeout: 45000 })
        .then((year) => store(year, year ? 86400000 : 3600000),
          () => store(null, 60000))
        .finally(() => {
          if (pending.get(id) !== controller) return;
          pending.delete(id);
          render();
        });
    }

    function render() {
      if (!path) return;
      for (const row of visible) {
        if (!row.isConnected) continue;
        const target = albumTarget(row);
        if (!target) {
          removeLabel(row);
          continue;
        }
        const { anchor, id } = target;
        const saved = cache.get(id);
        if (!saved || saved.expires < Date.now()) {
          removeLabel(row);
          if (pending.size < 2 && !pending.has(id)) fetchYear(id);
          continue;
        }
        if (!saved.year) {
          removeLabel(row);
          continue;
        }
        const current = labels.get(row);
        if (current?.anchor === anchor && current.id === id && current.element.isConnected &&
            current.year === saved.year) continue;
        removeLabel(row);
        const element = document.createElement("time");
        element.className = badgeClass;
        element.dateTime = String(saved.year);
        element.textContent = String(saved.year);
        element.title = `Album release year: ${saved.year}`;
        anchor.after(element);
        labels.set(row, { element, anchor, id, year: saved.year });
      }
    }

    function discover() {
      timer = null;
      if (!path) return;
      const app = document.querySelector("ytmusic-app");
      const rows = new Set(app?.querySelectorAll(
        `ytmusic-browse-response ${rowSelector}, ytmusic-search-page ${rowSelector}`
      ) || []);
      for (const row of observed) {
        if (rows.has(row)) continue;
        watcher.unobserve(row);
        observed.delete(row);
        visible.delete(row);
        removeLabel(row);
      }
      for (const row of rows) {
        if (observed.has(row)) continue;
        observed.add(row);
        watcher.observe(row);
      }
      render();
    }

    function sync(enabled) {
      const url = new URL(location.href);
      const next = enabled && supportedPage(url) ? url.pathname + url.search : "";
      if (next !== path) {
        reset();
        path = next;
      }
      if (path && timer === null) timer = setTimeout(discover, 120);
    }

    return { sync };
  }

  globalThis.YTMusicUXReleaseYears = Object.freeze({ create });
})();
