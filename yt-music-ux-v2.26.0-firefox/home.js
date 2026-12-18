(() => {
  "use strict";
  const storage = (globalThis.browser ?? globalThis.chrome).storage;
  const sections = [
    ["playlists", "My playlists", "library", "Playlists"],
    ["releases", "Releases", "album", "All releases"],
    ["podcasts", "Podcasts", "podcasts", "All podcasts"],
    ["music", "Music", "music", "Library songs"],
  ];
  const empty = {
    playlists: "Save a playlist to see it here.",
    releases: "Follow artists to see their new releases here.",
    podcasts: "Save shows to your podcast library to see new episodes.",
    music: "Save songs to your library to see them here.",
  };

  function create({ rpc, withContentLock, getAccount, getReleasePreview, getPodcastCache, options, routeUrl, openRoute, icon, esc, friendly, toast, plainClick, playRelease, onItemsChanged }) {
    const previews = new Map();
    const records = new Map();
    const snapshots = new Map();
    const visibleCounts = new Map();
    let node, request, account, snapshotAccount;
    let pinned = new Set();
    const pinKey = (key) => "ytm_ux_home_pins:" + key;

    function action(kind) {
      if (kind === "releases" || kind === "podcasts") {
        if (options()[kind]) return { href: routeUrl(kind), route: kind };
        return kind === "releases" ? { href: "/library/artists", browse: "FEmusic_library_corpus_artists" } :
          { href: "/browse/FEmusic_library_non_music_audio_list", browse: "FEmusic_library_non_music_audio_list" };
      }
      return kind === "music" ? { href: "/library/songs", browse: "FEmusic_liked_videos" } :
        { href: "/library/playlists", browse: "FEmusic_liked_playlists" };
    }

    function destination(kind, item) {
      const id = item.videoId || item.id;
      if (kind === "playlists") return { href: `/playlist?list=${id}`, browse: `VL${id}`, type: "playlist" };
      if (kind === "releases") return { href: `/browse/${id}`, browse: id, type: "album" };
      if (kind === "podcasts" && item.detailId) return { href: `/browse/${item.detailId}`, browse: item.detailId, type: "episode" };
      return { href: `/watch?v=${id}`, video: id, type: kind === "podcasts" ? "podcast" : "music" };
    }

    function link(target) {
      return `href="${esc(target.href)}"${target.route ? ` data-home-route="${esc(target.route)}"` : ""}${target.browse ? ` data-home-browse="${esc(target.browse)}"` : ""}${target.video ? ` data-home-video="${esc(target.video)}"` : ""}${target.type ? ` data-home-type="${esc(target.type)}"` : ""}`;
    }

    function card(kind, item, glyph) {
      const image = item.thumbnail || item.image || "";
      const meta = kind === "releases" ? [item.artist, item.year].filter(Boolean).join(" · ") :
        kind === "music" ? item.artist : kind === "podcasts" ? item.show || item.metadata : "";
      const id = item.videoId || item.id;
      const isPinned = kind === "playlists" && pinned.has(id);
      return `<li class="ytm-ux-home-item">
        <a class="ytm-ux-home-card" ${link(destination(kind, item))}>
          <span class="ytm-ux-home-art">${image.startsWith("https://") ? `<img src="${esc(image)}" alt="" loading="lazy" decoding="async">` : icon(glyph)}</span>
          <span class="ytm-ux-home-card-text"><span class="ytm-fr-title" title="${esc(item.title)}">${esc(item.title)}</span>
          ${meta ? `<span class="ytm-fr-sub" title="${esc(meta)}">${esc(meta)}</span>` : ""}</span>
        </a>
        <div class="ytm-ux-home-card-tools">
          ${kind === "playlists" ? `<button type="button" class="ytm-fr-btn icon" data-home-pin="${esc(id)}" aria-pressed="${isPinned}" title="Pin playlist" aria-label="Pin ${esc(item.title)}">${icon("pin")}</button>` : ""}
          <button type="button" class="ytm-fr-btn icon" data-home-play="${esc(id)}" data-home-kind="${kind}" title="Play" aria-label="Play ${esc(item.title)}">${icon("play")}</button>
        </div>
      </li>`;
    }

    function batchSize(kind) {
      return kind === "podcasts" || kind === "music" ? 6 : 8;
    }

    function draw(kind) {
      const record = records.get(kind);
      const section = node.querySelector(`[data-home-section="${kind}"]`);
      const currentOptions = options();
      const target = action(kind);
      const limit = visibleCounts.get(kind) || batchSize(kind);
      const pool = record?.items || [];
      const items = (kind === "playlists" && pinned.size ?
        [...pool].sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id))) : pool).slice(0, limit);
      const glyph = sections.find(([key]) => key === kind)[2];
      const buttons = section.querySelector(".ytm-ux-home-actions");
      const label = kind === "releases" && !currentOptions.releases ? "Followed artists" :
        kind === "podcasts" && !currentOptions.podcasts ? "Podcast library" : sections.find(([key]) => key === kind)[3];
      const actions = `${kind === "music" ? '<a class="ytm-fr-btn outline" href="/playlist?list=LM" data-home-browse="VLLM" data-home-type="playlist">Liked music</a>' : ""}<a class="ytm-fr-btn outline" ${link(target)}>${label}</a>`;
      const before = previews.get(kind);
      if (before?.actions !== actions) buttons.innerHTML = actions;
      const markup = items.map((item) => card(kind, item, glyph)).join("");
      const list = section.querySelector("ul");
      if (before?.markup !== markup) {
        const previous = before?.markup;
        if (previous && markup.startsWith(previous)) {
          list.insertAdjacentHTML("beforeend", markup.slice(previous.length));
        } else {
          list.innerHTML = markup;
        }
        onItemsChanged();
      }
      list.hidden = !items.length;
      const controls = section.querySelector(".ytm-ux-home-pagination");
      const more = controls.querySelector("[data-home-more]");
      const less = controls.querySelector("[data-home-less]");
      more.hidden = items.length >= pool.length && !record?.continuation;
      more.disabled = !!record?.loadingMore;
      more.textContent = record?.loadingMore ? "Loading…" : "Show more";
      less.hidden = items.length <= batchSize(kind);
      controls.hidden = more.hidden && less.hidden;
      const note = section.querySelector("p");
      note.textContent = record?.note || (!items.length ? empty[kind] :
        kind === "music" && record?.source === "liked" ? "From Liked music" : "");
      note.hidden = !note.textContent;
      previews.set(kind, { actions, markup });
    }

    async function changeVisible(kind, expand, trigger) {
      const record = records.get(kind);
      if (!record || record.loadingMore) return;
      const limit = visibleCounts.get(kind) || batchSize(kind);
      if (!expand) {
        visibleCounts.delete(kind);
        draw(kind);
        trigger.parentElement.querySelector("[data-home-more]:not([hidden])")?.focus();
        return;
      }

      const pending = request;
      const currentCount = record.items?.length || 0;
      if (kind === "music" && currentCount <= limit && record.continuation && account && pending) {
        records.set(kind, { ...record, loadingMore: true, note: "" });
        draw(kind);
        try {
          const page = await rpc("homeMusic", {
            accountKey: account, source: record.source, continuation: record.continuation,
          }, { signal: pending.signal, timeout: 45000 });
          if (request !== pending || pending.signal.aborted) return;
          const byId = new Map((record.items || []).map((item) => [item.videoId, item]));
          for (const item of page.items) if (!byId.has(item.videoId)) byId.set(item.videoId, item);
          const usedContinuations = new Set(record.usedContinuations).add(record.continuation);
          const repeated = usedContinuations.has(page.continuation);
          const updated = {
            ...record, items: [...byId.values()], usedContinuations,
            continuation: repeated ? null : page.continuation,
            note: repeated ? "Couldn’t load any more songs. Open Library songs to continue." : "", at: Date.now(),
          };
          records.set(kind, updated);
          snapshots.set(kind, updated);
        } catch (error) {
          if (request !== pending || pending.signal.aborted) return;
          records.set(kind, { ...record, note: "Couldn’t load more songs. Try Show more again." });
          draw(kind);
          trigger.focus({ preventScroll: true });
          return;
        }
      }
      // Let another click fetch the next page if this one only contained duplicates.
      const available = records.get(kind)?.items?.length || 0;
      const next = Math.min(limit + batchSize(kind), available);
      if (next > limit) visibleCounts.set(kind, next);
      draw(kind);
      const section = trigger.closest("[data-home-section]");
      const newCard = next > limit && section?.querySelector("ul")?.children[limit]?.querySelector("a");
      if (newCard) newCard.focus({ preventScroll: true });
      else if (trigger.hidden) {
        const fallback = section?.querySelector("[data-home-less]:not([hidden])") ||
          section?.querySelector(".ytm-ux-home-actions a");
        fallback?.focus();
      }
      else trigger.focus({ preventScroll: true });
    }

    function releaseUpdated() {
      if (!node || node.hidden || !account || !options().releases) return;
      records.set("releases", getReleasePreview(account));
      draw("releases");
    }

    async function handleClick(event) {
      const pagination = event.target.closest("[data-home-more], [data-home-less]");
      if (pagination) {
        const kind = pagination.closest("[data-home-section]").dataset.homeSection;
        return changeVisible(kind, pagination.hasAttribute("data-home-more"), pagination);
      }
      const control = event.target.closest("button[data-home-play], button[data-home-pin], button[data-home-refresh]");
      if (control) {
        if (control.hasAttribute("data-home-refresh")) return load(true);
        control.disabled = true;
        try {
          const { homePin, homePlay, homeKind } = control.dataset;
          if (homePin && account) {
            const key = pinKey(account);
            const update = async () => {
              const pins = new Set((await storage.local.get(key))[key] || []);
              if (pins.has(homePin)) pins.delete(homePin);
              else pins.add(homePin);
              await storage.local.set({ [key]: Array.from(pins) });
              if (account && pinKey(account) === key) {
                pinned = pins;
                draw("playlists");
                const replacement = node.querySelector(`[data-home-pin="${CSS.escape(homePin)}"]`);
                replacement?.focus({ preventScroll: true });
              }
            };
            await withContentLock(key, update);
          } else if (homePlay) {
            if (homeKind === "playlists") await rpc("play", { playlistId: homePlay });
            if (homeKind === "releases") await playRelease(homePlay);
            if (homeKind === "podcasts") await rpc("playPodcast", { id: homePlay });
            if (homeKind === "music") await rpc("playHomeSong", { id: homePlay });
          }
        } catch (error) { toast(friendly(error)); }
        finally { control.disabled = false; }
        return;
      }
      if (!plainClick(event)) return;
      const anchor = event.target.closest("a[data-home-route], a[data-home-browse], a[data-home-video]");
      if (!anchor) return;
      if (anchor.dataset.homeRoute) return openRoute(event, anchor.dataset.homeRoute);
      event.preventDefault();
      const { homeBrowse, homeVideo, homeType } = anchor.dataset;
      try {
        if (homeBrowse) await rpc("navigate", { browseId: homeBrowse, type: homeType || "library" });
        else if (homeType === "podcast") await rpc("playPodcast", { id: homeVideo });
        else await rpc("playHomeSong", { id: homeVideo });
      } catch (error) { toast(friendly(error)); }
    }

    function mount(parent) {
      if (!node) {
        node = document.createElement("div");
        node.className = "ytm-fr-inner ytm-ux-home";
        node.hidden = true;
        node.innerHTML = `<header class="ytm-ux-home-title"><h1>Home</h1>
          <button type="button" class="ytm-fr-btn icon outline" data-home-refresh title="Refresh Home" aria-label="Refresh Home">${icon("refresh")}</button>
        </header>${sections.map(([kind, label]) =>
          `<section data-home-section="${kind}" aria-labelledby="ytm-ux-home-${kind}">
            <header class="ytm-ux-home-section-head"><h2 id="ytm-ux-home-${kind}">${label}</h2><div class="ytm-ux-home-actions"></div></header>
            <ul class="ytm-ux-home-items" id="ytm-ux-home-items-${kind}" hidden></ul><p role="status" hidden></p>
            <div class="ytm-ux-home-pagination" hidden>
              <button type="button" class="ytm-fr-btn outline" data-home-more aria-controls="ytm-ux-home-items-${kind}" aria-label="Show more in ${label}">Show more</button>
              <button type="button" class="ytm-fr-btn outline" data-home-less aria-controls="ytm-ux-home-items-${kind}" aria-label="Show less in ${label}">Show less</button>
            </div>
          </section>`).join("")}`;
        node.addEventListener("click", handleClick);
        parent.append(node);
      }
    }

    async function load(force = false) {
      request?.abort();
      const pending = new AbortController();
      request = pending;
      const opts = { signal: pending.signal, timeout: 45000 };
      account = null;
      pinned = new Set();
      const refresh = node.querySelector("[data-home-refresh]");
      refresh.disabled = true;
      const flags = options();
      for (const [kind] of sections) {
        const off = kind === "releases" && !flags.releases || kind === "podcasts" && !flags.podcasts;
        records.set(kind, { note: off ? "Browse this section in your library." : "Loading…" });
        draw(kind);
      }
      try {
        const key = await getAccount(pending.signal);
        pending.signal.throwIfAborted();
        account = key;
        if (!account) throw new Error("Sign in to see your library.");
        if (snapshotAccount !== account) {
          snapshots.clear();
          visibleCounts.clear();
          snapshotAccount = account;
        }
        const pins = (await storage.local.get(pinKey(account)))[pinKey(account)];
        pending.signal.throwIfAborted();
        pinned = new Set(pins || []);
        releaseUpdated();
        const params = { accountKey: account };
        const loadSection = async (kind, method) => {
          try {
            const snapshot = snapshots.get(kind);
            if (!force && snapshot && Date.now() - snapshot.at < 60 * 1000) {
              records.set(kind, snapshot);
              draw(kind);
              return;
            }
            if (kind === "podcasts") {
              const cached = await getPodcastCache(params.accountKey);
              pending.signal.throwIfAborted();
              if (cached?.items?.length) {
                records.set(kind, cached);
                draw(kind);
              }
              if (!force && cached?.at && !cached.incomplete && Date.now() - cached.at < 30 * 60000) {
                records.set(kind, cached);
                draw(kind);
                return;
              }
            }
            const result = await rpc(method, params, opts);
            pending.signal.throwIfAborted();
            const items = result.incomplete && !result.items.length ? records.get(kind)?.items : result.items;
            const record = {
              items, source: result.source, continuation: result.continuation,
              note: result.incomplete ? "Some items couldn’t load. Refresh Home to try again." : "", at: Date.now(),
            };
            records.set(kind, record);
            if (!result.incomplete) snapshots.set(kind, record);
          } catch (error) {
            if (pending.signal.aborted) return;
            records.set(kind, { ...records.get(kind), note: netMessage(error) });
          }
          draw(kind);
        };
        await Promise.all([
          loadSection("playlists", "playlists"),
          flags.podcasts ? loadSection("podcasts", "podcastEpisodes") : null,
          loadSection("music", "homeMusic"),
        ]);
      } catch (error) {
        if (pending.signal.aborted) return;
        for (const [kind] of sections) {
          if (records.get(kind)?.note !== "Loading…") continue;
          records.set(kind, { note: netMessage(error) });
          draw(kind);
        }
      } finally {
        if (request === pending) refresh.disabled = false;
      }
    }

    function netMessage(error) {
      const message = friendly(error);
      return /HTTP |timed out|failed to fetch/i.test(message) ?
        "YouTube Music couldn’t load this section. Open it in your library or refresh Home." : message;
    }

    function setOpen(open) {
      if (!node || node.hidden === !open) return;
      node.hidden = !open;
      if (open) return load();
      else {
        request?.abort();
        request = null;
        account = null;
      }
    }

    return { mount, setOpen, load, releaseUpdated };
  }

  globalThis.YTMusicUXHome = Object.freeze({ create });
})();
