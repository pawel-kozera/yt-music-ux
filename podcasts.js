(() => {
  "use strict";
  const prefix = "ytm_ux_podcasts:";
  const refreshAge = 30 * 60 * 1000;
  const normalise = (value) => String(value || "").normalize("NFKD")
    .replace(/\p{M}/gu, "").toLocaleLowerCase();
  const showKey = (episode) => episode.showId || episode.show || "";
  const episodeUrl = (episode) => episode.detailId ? `/browse/${episode.detailId}` : `/watch?v=${episode.id}`;

  function stateOf(episode, saved) {
    if (typeof saved?.played === "boolean") return saved.played ? "played" : "unplayed";
    if (episode.progress === 100) return "played";
    return episode.progress > 0 || saved?.started ? "progress" : "unplayed";
  }

  function filtered(items, marks, { query, show, state, order, hidePlayed, combined }) {
    const words = normalise(query).trim().split(/\s+/).filter(Boolean);
    const results = items.filter((item) => {
      if (show && showKey(item) !== show) return false;
      if (hidePlayed && stateOf(item, marks[item.id]) === "played") return false;
      if (state === "saved" && !marks[item.id]?.saved) return false;
      if (state !== "all" && state !== "saved" && stateOf(item, marks[item.id]) !== state) return false;
      const text = normalise(item.title + " " + item.show);
      return words.every((word) => text.includes(word));
    });
    if (order === "oldest" && !combined) results.reverse();
    if ((order === "oldest" || order === "latest") && (combined || results.every((item) => item.publishedDay))) {
      results.sort((a, b) => {
        if (!a.publishedDay || !b.publishedDay) return Number(Boolean(b.publishedDay)) - Number(Boolean(a.publishedDay));
        return order === "oldest" ? a.publishedDay.localeCompare(b.publishedDay) :
          b.publishedDay.localeCompare(a.publishedDay);
      });
    }
    if (order === "title") results.sort((a, b) => a.title.localeCompare(b.title));
    if (order === "shortest") results.sort((a, b) => (a.duration || Infinity) - (b.duration || Infinity));
    return results;
  }

  function uniqueEpisodes(...groups) {
    const episodes = new Map();
    for (const group of groups) {
      for (const episode of group) {
        if (episode?.id && !episodes.has(episode.id)) episodes.set(episode.id, episode);
      }
    }
    return Array.from(episodes.values());
  }

  function create({ rpc, icon, esc, friendly, toast, copyText, native = false, onReady }) {
    let node, controller, key, menuOpen, renderedShows, renderedRows;
    let cache = {}, open = false, busy = false, issue = "", limit = 40, chosenShow = "";
    let showId = null, scope = "recent", loaded, progressText = "";
    let showIndex = new Map(), showIndexAccount, showIndexAt = 0, view = native ? "list" : "covers";
    const requestedShow = () => !native && scope === "recent" && /^MPSP[\w-]+$/.test(chosenShow) ? chosenShow : null;
    const target = () => native ? showId : scope === "followed" ? "followed" : requestedShow();
    const q = (selector) => node.querySelector(selector);
    const entries = () => {
      const tracked = Object.values(cache.marks || {})
        .filter((mark) => mark.saved || typeof mark.played === "boolean" || mark.started)
        .map((mark) => mark.episode);
      const recent = cache.items || [];
      const byId = new Map(recent.map((item) => [item.id, item]));
      const catalogue = key && loaded?.key === key && loaded.target === target() ? loaded.items.map((item) => {
        const prior = byId.get(item.id);
        return prior?.progress > item.progress ? { ...item, progress: prior.progress } : item;
      }) : [];
      if (native || requestedShow()) {
        const id = native ? showId : requestedShow();
        return uniqueEpisodes(catalogue, tracked.filter((item) => item?.showId === id),
          recent.filter((item) => item.showId === id));
      }
      return scope === "followed" ? uniqueEpisodes(catalogue, tracked) : uniqueEpisodes(recent, tracked);
    };

    function mount(host) {
      if (!node) {
        node = document.createElement("div");
        node.className = native ? "ytm-ux-podcasts ytm-ux-native-podcasts" : "ytm-fr-inner ytm-ux-podcasts";
        node.dataset.uxPodcasts = "";
        node.innerHTML = `
          <div class="ytm-fr-head">
            <div>${native ? "" : "<h1>Podcasts</h1>"}<div class="ytm-fr-meta" data-status role="status"></div></div>
            <div class="ytm-fr-head-actions">
              ${native ? "" : '<a href="/browse/FEmusic_library_non_music_audio_list" class="ytm-fr-btn outline">Podcast library</a>'}
              <button class="ytm-fr-btn icon outline" data-podcast="refresh" type="button" title="Refresh episodes" aria-label="Refresh episodes">${icon("refresh")}</button>
            </div>
          </div>
          ${native ? "" : `<div class="ytm-ux-podcast-views" aria-label="Podcast views">
            <button class="ytm-fr-chip" type="button" data-podcast="recent" aria-pressed="true">New episodes</button>
            <button class="ytm-fr-chip" type="button" data-podcast="unplayed-all" aria-pressed="false">All unplayed</button>
            <button class="ytm-fr-chip" type="button" data-podcast="progress-view" aria-pressed="false">In progress</button>
            <button class="ytm-fr-chip" type="button" data-podcast="saved-view" aria-pressed="false">Saved</button>
          </div>`}
          <div class="ytm-ux-podcast-tools">
            <label class="ytm-fr-search">${icon("search")}<input type="search" placeholder="Search episodes" aria-label="Search episodes"></label>
            <label class="ytm-fr-range"${native ? " hidden" : ""}><select aria-label="Podcast show" data-show><option value="">All shows</option></select></label>
            <label class="ytm-fr-range"><select aria-label="Listening status" data-state>
              <option value="all">All episodes</option><option value="unplayed">Unplayed</option>
              <option value="progress">In progress</option><option value="played">Played</option><option value="saved">Saved</option>
            </select></label>
            <label class="ytm-fr-range"><select aria-label="Sort episodes" data-sort>
              <option value="latest">Newest first</option><option value="oldest">Oldest first</option>
              <option value="title">Title A–Z</option><option value="shortest">Shortest first</option>
            </select></label>
            ${native ? "" : `<label class="ytm-fr-range"><select aria-label="Episode layout" data-view>
              <option value="covers">Covers</option><option value="list">List</option>
            </select></label>`}
            <label class="ytm-ux-podcast-hide"><input type="checkbox" data-hide-played>Hide played</label>
          </div>
          <p class="ytm-ux-podcast-note" data-note role="status" hidden></p>
          <ul class="ytm-ux-podcast-list"></ul>
          <button class="ytm-fr-btn" type="button" data-podcast="more" hidden>Show more</button>`;
        if (!native) chrome.storage.local.get("ytm_ux_podcast_view").then((data) => {
          if (data.ytm_ux_podcast_view === "list") view = "list";
          if (q("[data-view]")) q("[data-view]").value = view;
          render();
        }).catch(() => {});
        node.addEventListener("input", (event) => {
          if (event.target.matches('input[type="search"]')) { limit = 40; render(); }
        });
        node.addEventListener("change", (event) => {
          if (!event.target.matches("select, [data-hide-played]")) return;
          if (event.target.hasAttribute("data-hide-played") && event.target.checked &&
              q("[data-state]").value === "played") q("[data-state]").value = "all";
          if (event.target === q("[data-state]") && event.target.value === "played") {
            q("[data-hide-played]").checked = false;
          }
          if (event.target.hasAttribute("data-view")) {
            view = event.target.value;
            chrome.storage.local.set({ ytm_ux_podcast_view: view }).catch(() => {});
          }
          const previousShow = requestedShow();
          if (event.target.hasAttribute("data-show")) chosenShow = event.target.value;
          limit = 40;
          if (previousShow !== requestedShow()) {
            stopRead();
            refresh();
          } else render();
        });
        node.addEventListener("click", handleClick);
        node.addEventListener("toggle", (event) => {
          const details = event.target;
          if (!details.matches("details")) return;
          if (details.open) {
            if (menuOpen && menuOpen !== details) menuOpen.open = false;
            const panel = details.querySelector(".ytm-ux-podcast-actions");
            details.classList.remove("opens-up");
            if (panel.getBoundingClientRect().bottom > innerHeight &&
                details.getBoundingClientRect().top > panel.offsetHeight) details.classList.add("opens-up");
            menuOpen = details;
          } else if (menuOpen === details) menuOpen = null;
        }, true);
        document.addEventListener("click", (event) => {
          if (menuOpen && !menuOpen.contains(event.target)) menuOpen.open = false;
        });
        node.addEventListener("keydown", (event) => {
          if (event.key === "Escape" && menuOpen?.contains(event.target)) {
            menuOpen.open = false;
            menuOpen.querySelector("summary").focus();
          }
        });
      }
      if (node.parentElement !== host) host.append(node);
      return node;
    }

    function row(item, marks) {
      const state = stateOf(item, marks);
      const show = item.show || showIndex.get(item.showId) || "";
      const label = state === "played" ? "Played" : state === "progress" ? "In progress" : "Unplayed";
      const action = (name, caption, glyph) => `<button type="button" class="ytm-fr-btn" data-podcast="${name}">${icon(glyph)}${caption}</button>`;
      return `
        <li class="ytm-ux-podcast-episode" data-episode="${esc(item.id)}">
          <div class="ytm-ux-podcast-art">
            ${item.image ? `<img src="${esc(item.image)}" alt="" loading="lazy">` : icon("podcasts")}
            <button class="ytm-fr-btn icon" type="button" data-podcast="play" title="Play" aria-label="Play ${esc(item.title)}">${icon("play")}</button>
          </div>
          <div class="ytm-ux-podcast-text">
            <a href="${esc(episodeUrl(item))}" class="ytm-fr-title">${esc(item.title)}</a>
            <span>${[native ? "" : show, item.metadata].filter(Boolean).map(esc).join(" · ")}</span>
          </div>
          <div class="ytm-ux-podcast-badges">
            ${state === "unplayed" && view === "covers" ? "" : `<span class="ytm-ux-podcast-state" data-status-kind="${state}"${state === "unplayed" ? ' title="No completed playback recorded here"' : ""}>${state === "played" ? icon("check") : ""}${label}</span>`}
            ${marks?.saved ? '<span class="ytm-ux-podcast-state">Saved</span>' : ""}
          </div>
          <details class="ytm-ux-podcast-menu">
            <summary class="ytm-fr-btn icon" title="Episode actions" aria-label="Actions for ${esc(item.title)}">${icon("more")}</summary>
            <div class="ytm-ux-podcast-actions">
              ${action("next", "Play next", "playNext")}
              ${action("queue", "Add to queue", "queue")}
              ${action("save", marks?.saved ? "Remove from saved" : "Save for later", marks?.saved ? "librarySaved" : "library")}
              ${action("played", state === "played" ? "Mark unplayed" : "Mark played", "check")}
              ${!native && item.showId ? `<a class="ytm-fr-btn" href="/browse/${esc(item.showId)}">${icon("podcasts")}Open show</a>` : ""}
              <a class="ytm-fr-btn" href="${esc(episodeUrl(item))}">${icon("info")}Episode details</a>
              ${item.detailId ? action("share", "Copy episode link", "share") : ""}
            </div>
          </details>
        </li>`;
    }

    function render() {
      if (!open) return;
      const all = entries();
      const select = q("[data-show]");
      const selected = chosenShow;
      const shows = new Map(key && showIndexAccount === key ? showIndex : []);
      for (const item of all) if (item.show && !shows.has(showKey(item))) shows.set(showKey(item), item.show);
      const options = '<option value="">All shows</option>' + Array.from(shows)
        .sort((a, b) => a[1].localeCompare(b[1]))
        .map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("");
      if (renderedShows !== options) {
        renderedShows = options;
        select.innerHTML = options;
        if (shows.has(selected)) select.value = selected;
      }
      const marks = cache.marks || {};
      const state = q("[data-state]").value;
      const results = filtered(all.map((item) => item.show || !showIndex.has(item.showId) ?
        item : { ...item, show: showIndex.get(item.showId) }), marks, { query: q('input[type="search"]').value, show: select.value,
        state, order: q("[data-sort]").value, hidePlayed: q("[data-hide-played]").checked, combined: scope === "followed" });
      q("[data-status]").textContent = busy ? progressText || "Checking for episodes…" :
        `${results.length} episode${results.length === 1 ? "" : "s"}` +
        (!native && showIndexAccount === key && showIndex.size ? ` · ${showIndex.size} followed show${showIndex.size === 1 ? "" : "s"}` : "");
      q('[data-podcast="recent"]')?.setAttribute("aria-pressed", String(scope === "recent" && state === "all" && !requestedShow()));
      q('[data-podcast="unplayed-all"]')?.setAttribute("aria-pressed", String(scope === "followed" && state === "unplayed" && !chosenShow));
      q('[data-podcast="progress-view"]')?.setAttribute("aria-pressed", String(scope === "recent" && state === "progress"));
      q('[data-podcast="saved-view"]')?.setAttribute("aria-pressed", String(scope === "recent" && state === "saved"));
      q('[data-podcast="refresh"]').disabled = busy;
      const note = q("[data-note]");
      const partial = target() ? loaded?.incomplete : cache.incomplete;
      const sort = q("[data-sort]").value;
      const missingDates = scope === "followed" && ["latest", "oldest"].includes(sort) &&
        results.some((item) => !item.publishedDay);
      const notice = issue || (partial ? (native ?
        "Some episodes couldn’t be checked. The original list is still below." :
        "Some episodes couldn’t be loaded. Refresh to retry.") :
        missingDates ? "Episodes without a confirmed date follow the dated episodes." : "");
      note.hidden = !notice;
      note.textContent = notice;
      const list = q("ul");
      list.classList.toggle("covers", !native && view === "covers" && results.length > 0);
      const active = document.activeElement?.closest("[data-episode]");
      const id = active?.dataset.episode;
      const action = document.activeElement?.dataset.podcast;
      const markup = results.length ? results.slice(0, limit).map((item) => row(item, marks[item.id])).join("") :
        `<li class="ytm-fr-empty">${busy ? "Loading episodes…" : all.length ? "No episodes match these filters." :
          issue ? "Refresh to try again." : native ? "No episodes were returned for this show." :
            "New episodes appear here when you save podcasts to your YouTube Music library."}</li>`;
      if (renderedRows !== markup) {
        renderedRows = markup;
        menuOpen = null;
        list.innerHTML = markup;
        if (id && action && action !== "play") {
          const control = list.querySelector(`[data-episode="${CSS.escape(id)}"] summary`);
          (control || q("[data-state]")).focus({ preventScroll: true });
        }
      }
      q('[data-podcast="more"]').hidden = results.length <= limit;
      onReady?.(Boolean(loaded?.items.length && loaded.target === showId && loaded.key === key && !loaded.incomplete));
    }

    async function refresh(force = false) {
      if (!open || controller) return;
      const request = new AbortController();
      let showRead;
      controller = request;
      busy = true;
      issue = "";
      progressText = "";
      render();
      try {
        const { key: account } = await rpc("account", {}, { signal: request.signal, timeout: 5000 });
        request.signal.throwIfAborted();
        if (!account) {
          key = null;
          cache = {};
          throw new Error("Sign in to YouTube Music to see your podcasts.");
        }
        const next = prefix + account;
        if (key !== next) {
          if (loaded?.key !== next) loaded = null;
          const stored = await chrome.storage.local.get(next);
          request.signal.throwIfAborted();
          key = next;
          cache = stored[next] || {};
          render();
        }
        if (!native && (force || showIndexAccount !== next || Date.now() - showIndexAt > refreshAge)) {
          if (showIndexAccount !== next) showIndex = new Map();
          showRead = rpc("podcastShows", { accountKey: account }, { signal: request.signal, timeout: 30000 })
            .then((result) => {
              if (request.signal.aborted || next !== key) return;
              showIndexAccount = next;
              showIndexAt = result.incomplete ? 0 : Date.now();
              showIndex = new Map(result.items.filter((item) => item.title).map(({ id, title }) => [id, title]));
              render();
            }).catch(() => {});
        }
        const destination = target();
        if (destination) {
          if (!force && loaded?.target === destination && !loaded.incomplete && Date.now() - loaded.at < refreshAge) return;
          const result = await rpc(destination === "followed" ? "followedPodcastEpisodes" : "podcastShow",
            { accountKey: account, showId: destination }, {
              signal: request.signal, timeout: 90000,
              onProgress: ({ done, checked, total }) => {
                progressText = total ? `Checking followed shows · ${checked} of ${total}` :
                  done ? `Reading episodes · ${done}` : "";
                q("[data-status]").textContent = progressText || "Checking for episodes…";
              },
            });
          request.signal.throwIfAborted();
          const previous = loaded?.key === next && loaded.target === destination ? loaded.items : [];
          loaded = { ...result, target: destination, key: next, at: Date.now(),
            items: result.incomplete ? uniqueEpisodes(result.items, previous) : result.items,
          };
          return;
        }
        if (!force && cache.at && Date.now() - cache.at < (cache.incomplete ? 60000 : refreshAge)) return;
        const result = await rpc("podcastEpisodes", { accountKey: account }, { signal: request.signal, timeout: 45000 });
        request.signal.throwIfAborted();
        await write(next, (previous) => ({
          ...previous,
          items: result.incomplete ? uniqueEpisodes(result.items, previous.items || []).slice(0, 250) : result.items,
          incomplete: result.incomplete, at: Date.now(),
        }), request.signal);
      } catch (error) {
        if (!request.signal.aborted) {
          if (!key) cache = {};
          issue = /HTTP |timed out|failed to fetch/i.test(friendly(error)) ?
            "YouTube Music couldn’t load these episodes. Refresh to try again." : friendly(error);
        }
      } finally {
        if (showRead) await showRead;
        if (controller === request) {
          controller = null;
          busy = false;
          render();
        }
      }
    }

    async function write(target, update, signal) {
      const save = async () => {
        const previous = (await chrome.storage.local.get(target))[target] || {};
        signal?.throwIfAborted();
        const next = update(previous);
        await chrome.storage.local.set({ [target]: next });
        if (key === target) cache = next;
      };
      if (navigator.locks) await navigator.locks.request(target, save);
      else await save();
    }

    async function mark(item, property, value) {
      const target = key;
      if (!target) return;
      const { key: account } = await rpc("account", {}, { timeout: 5000 });
      if (target !== prefix + account || key !== target) throw new Error("The YouTube Music account changed. Refresh Podcasts.");
      await write(target, (previous) => ({ ...previous,
        marks: { ...previous.marks, [item.id]: { ...previous.marks?.[item.id], [property]: value, episode: item } },
      }));
      render();
    }

    async function handleClick(event) {
      const button = event.target.closest("button[data-podcast]");
      if (!button) return;
      const action = button.dataset.podcast;
      if (action === "refresh") return refresh(true);
      const views = { recent: "all", "unplayed-all": "unplayed", "progress-view": "progress", "saved-view": "saved" };
      if (Object.hasOwn(views, action)) {
        const next = action === "unplayed-all" ? "followed" : "recent";
        const change = scope !== next || Boolean(requestedShow());
        if (change) stopRead();
        scope = next;
        q('input[type="search"]').value = "";
        q("[data-show]").value = chosenShow = "";
        q("[data-hide-played]").checked = false;
        q("[data-state]").value = views[action];
        q("[data-sort]").value = "latest";
        limit = 40;
        render();
        if (change || (next === "followed" && loaded?.target !== "followed")) refresh();
        return;
      }
      if (action === "more") { limit += 40; return render(); }
      const episode = entries().find((item) => item.id === button.closest("[data-episode]")?.dataset.episode);
      if (!episode) return;
      const flags = cache.marks?.[episode.id];
      button.disabled = true;
      try {
        if (action === "save") {
          const value = !flags?.saved;
          await mark(episode, "saved", value);
          toast(value ? "Saved for later in Podcasts" : "Removed from saved episodes");
        } else if (action === "played") {
          const value = stateOf(episode, flags) !== "played";
          await mark(episode, "played", value);
          toast(value ? "Marked played" : "Marked unplayed");
        } else if (action === "play") {
          await rpc("playPodcast", { id: episode.id });
        } else if (action === "next" || action === "queue") {
          const result = await rpc("queueAdd", { videoIds: [episode.id], mode: action }, { timeout: 45000 });
          if (!result.added) throw new Error("YouTube Music couldn’t queue this episode.");
          toast(action === "next" ? "Episode set to play next" : "Episode added to queue");
        } else if (action === "share") {
          await copyText(location.origin + episodeUrl(episode));
          toast("Episode link copied");
        }
        const menu = button.closest("details");
        if (menu?.open) {
          menu.open = false;
          menu.querySelector("summary").focus({ preventScroll: true });
        }
      } catch (error) {
        toast(friendly(error));
      } finally {
        button.disabled = false;
      }
    }

    function stopRead() {
      controller?.abort();
      controller = null;
      busy = false;
      issue = "";
      progressText = "";
    }

    function setOpen(visible, nextShow = null) {
      if (!node || (visible === open && (!visible || showId === nextShow))) return;
      stopRead();
      if (visible && showId !== nextShow) {
        if (native) loaded = null;
        showId = nextShow;
        q('input[type="search"]').value = "";
        q("[data-state]").value = "all";
        q("[data-sort]").value = "latest";
        q("[data-hide-played]").checked = false;
        limit = 40;
      }
      open = visible;
      node.hidden = !visible;
      if (visible) {
        key = null;
        cache = {};
        refresh();
      } else if (menuOpen) menuOpen.open = false;
    }

    function trackPlayback(id, ended) {
      const episode = entries().find((item) => item.id === id);
      if (!episode || !key) return false;
      const existing = cache.marks?.[id];
      const state = stateOf(episode, existing);
      if (ended && state !== "played") mark(episode, "played", true).catch(() => {});
      else if (!ended && state === "unplayed" && existing?.played !== false) {
        mark(episode, "started", true).catch(() => {});
      }
      return true;
    }

    function storageChanged(changes) {
      if (!key || !changes[key]) return;
      cache = changes[key].newValue || {};
      render();
    }

    return { mount, setOpen, refresh, trackPlayback, storageChanged };
  }

  globalThis.YTMusicUXPodcasts = Object.freeze({ create, stateOf, filtered, uniqueEpisodes });
})();
