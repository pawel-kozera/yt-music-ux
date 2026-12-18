(() => {
  "use strict";

  const cardSelector = "ytmusic-two-row-item-renderer, ytmusic-responsive-list-item-renderer, " +
    "ytmusic-lockup-view-model, .ytm-ux-home-item";
  const visible = (node) => node?.getClientRects().length && !node.closest("[hidden], [aria-hidden=true]");

  function playlistFor(card) {
    for (const link of card.querySelectorAll('a[href*="/playlist?"], a[href*="/browse/VL"]')) {
      const url = new URL(link.href, location.origin);
      if (url.origin !== location.origin) continue;
      const id = url.pathname === "/playlist" ? url.searchParams.get("list") :
        url.pathname.match(/^\/browse\/VL([\w-]+)$/)?.[1];
      if (!/^(?:LM|[\w-]{4,120})$/.test(id || "") || /^OLAK/.test(id)) continue;
      const title = card.querySelector(".ytm-fr-title, .title, #title")?.textContent.trim() ||
        link.getAttribute("title") || link.getAttribute("aria-label") || "playlist";
      return { id, title };
    }
    return null;
  }

  function create({ rpc, friendly }) {
    const cards = new Map();
    const selected = new Set();
    let scope;
    let running;
    let result = "";
    let retainFeedback = false;
    const bar = document.createElement("div");
    bar.className = "ytm-ux-discovery-controls";
    const status = document.createElement("span");
    status.setAttribute("role", "status");
    const start = document.createElement("button");
    start.type = "button";
    start.className = "ytm-fr-btn primary";
    start.textContent = "Shuffle & play";
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "ytm-fr-btn outline";
    clear.textContent = "Clear selection";
    bar.append(status, start, clear);

    function update() {
      const count = selected.size;
      status.textContent = result || (count === 1 ? "1 playlist selected. Select one more." : `${count} playlists selected`);
      start.disabled = !!running || count < 2;
      clear.disabled = !!running;
      clear.hidden = !count;
      start.hidden = !count;
      bar.hidden = !count && !result;
      for (const { input, id } of cards.values()) {
        input.checked = selected.has(id);
        input.disabled = !!running;
      }
    }

    function reset() {
      selected.clear();
      result = "";
      retainFeedback = false;
      update();
    }

    clear.addEventListener("click", reset);
    start.addEventListener("click", async () => {
      if (running || selected.size < 2) return;
      const playlistIds = [...selected];
      const request = new AbortController();
      running = request;
      retainFeedback = false;
      result = "Loading playlists…";
      update();
      try {
        const { key: accountKey } = await rpc("account", {}, { signal: request.signal });
        const mix = await rpc("shufflePlaylists", { playlistIds, accountKey }, {
          signal: request.signal,
          onProgress: ({ current, total, done, starting }) => {
            if (starting) retainFeedback = true;
            result = starting ? "Starting the mix…" : `Loading playlist ${current} of ${total} · ${done} tracks`;
            update();
          },
        });
        selected.clear();
        result = mix.count === mix.requested ? `Playing a mix of ${mix.count} tracks` :
          `Playing ${mix.count} of ${mix.requested} tracks in the mix`;
      } catch (error) {
        if (!request.signal.aborted) result = friendly(error);
      } finally {
        if (running === request) running = null;
        update();
      }
    });

    function removeCard(card, entry) {
      entry.input.remove();
      card.classList.remove("ytm-ux-mix-card");
      cards.delete(card);
    }

    function sync({ artistSort, playlistShuffle, home }) {
      document.dispatchEvent(new CustomEvent("ytm-ux-sync-artist-songs", { detail: artistSort && !home }));
      const path = location.pathname;
      const library = path === "/library" || path === "/library/playlists" ||
        /^\/browse\/FEmusic_(?:liked_playlists|library_corpus_playlists)$/.test(path);
      const list = playlistShuffle ? (home?.querySelector('[data-home-section="playlists"] ul') ||
        (library ? Array.from(document.querySelectorAll("ytmusic-app ytmusic-browse-response")).find(visible) : null)) : null;
      const nextScope = list ? (home ? "home" : "library") : null;
      if (!playlistShuffle && running && !retainFeedback) running.abort();
      if (scope !== nextScope && !running && !retainFeedback) reset();
      if (nextScope && scope !== nextScope && retainFeedback && !running) retainFeedback = false;
      scope = nextScope;
      const found = new Set();
      let first;
      for (const card of list?.querySelectorAll(cardSelector) || []) {
        if (card.parentElement?.closest(cardSelector) || !visible(card)) continue;
        const playlist = playlistFor(card);
        if (!playlist) continue;
        found.add(card);
        first ||= card;
        const entry = cards.get(card);
        if (entry?.id === playlist.id && entry.input.parentElement === card) continue;
        if (entry) removeCard(card, entry);
        const input = document.createElement("input");
        input.type = "checkbox";
        input.className = "ytm-ux-mix-select";
        input.setAttribute("aria-label", `Select ${playlist.title} for shuffle`);
        input.addEventListener("click", (event) => event.stopPropagation());
        input.addEventListener("keydown", (event) => event.stopPropagation());
        input.addEventListener("change", () => {
          if (input.checked) selected.add(playlist.id);
          else selected.delete(playlist.id);
          result = "";
          retainFeedback = false;
          update();
        });
        card.classList.add("ytm-ux-mix-card");
        card.append(input);
        cards.set(card, { input, id: playlist.id });
      }
      for (const [card, entry] of cards) if (!found.has(card)) removeCard(card, entry);
      const anchor = home ? list : first?.closest("ytmusic-grid-renderer, ytmusic-shelf-renderer") || first?.parentElement;
      if (anchor && bar.nextElementSibling !== anchor) anchor.before(bar);
      else if (!anchor) bar.remove();
      update();
    }

    update();
    return { sync };
  }

  globalThis.YTMusicUXDiscovery = Object.freeze({ create });
})();
