// Runs in the page's MAIN world so it can use ytcfg, YTM's own session and the player queue.
// The UI (content.js) talks to this file through window.postMessage RPC.
(function () {
  if (window.__ytmFrLoaded) return;
  window.__ytmFrLoaded = true;

  const ORIGIN = location.origin; // https://music.youtube.com
  const SHUFFLE_PARAMS = "wAEB8gECKAE%3D";
  const RADIO_PARAMS = "wAEB";

  // This entry belongs to the extension. Keep the host router from
  // interpreting it as a request to reopen the page beneath the feed.
  const routeHash = "#ytm-fr";
  const routeParam = "ytm-fr";
  const pushState = history.pushState.bind(history);
  const replaceState = history.replaceState.bind(history);
  function extensionRoute(url) {
    if (url.hash === "#ytm-podcasts" || url.searchParams.get(routeParam) === "podcasts") return "podcasts";
    return url.hash === routeHash || url.searchParams.get(routeParam) === "1" ? "releases" : null;
  }

  let routes = { releases: true, podcasts: true };
  document.addEventListener("ytm-fr-route-enabled", ({ detail }) => {
    routes = detail && typeof detail === "object" ? detail : { releases: detail === true, podcasts: false };
  });
  let nativeNavigationUntil = 0;
  document.addEventListener("ytm-fr-native-navigation", () => {
    nativeNavigationUntil = Date.now() + 2500;
  });

  function keepFeedEntry(state, unused, url, method) {
    const current = new URL(location.href);
    const route = extensionRoute(current);
    if (!routes[route]) return method(state, unused, url);
    const destination = url == null ? current : new URL(url, current);
    if (destination.origin !== ORIGIN) return method(state, unused, url);
    const view = state?.ytmFollowedReleases || history.state?.ytmFollowedReleases;
    const nextRoute = extensionRoute(destination);
    if (nextRoute) {
      const commit = destination.href === current.href && !state?.ytmFollowedReleases ? replaceState : method;
      return commit(nextRoute === route ? { ...state, ytmFollowedReleases: view } : state, unused, url);
    }

    current.searchParams.delete(routeParam);
    const sameBackingPage = current.pathname === destination.pathname &&
      current.search === destination.search && !destination.hash;
    if (sameBackingPage && Date.now() > nativeNavigationUntil) {
      destination.searchParams.set(routeParam, route === "podcasts" ? "podcasts" : "1");
      destination.hash = route === "podcasts" ? "#ytm-podcasts" : routeHash;
      return replaceState({ ...state, ytmFollowedReleases: view }, unused, destination);
    }
    nativeNavigationUntil = 0;
    // Native destinations always get a new entry so Back can return to the feed.
    return pushState(state, unused, destination);
  }

  history.replaceState = (state, unused, url) => keepFeedEntry(state, unused, url, replaceState);
  history.pushState = (state, unused, url) => keepFeedEntry(state, unused, url, pushState);

  window.addEventListener("popstate", (event) => {
    if (!routes[extensionRoute(new URL(location.href))]) return;
    nativeNavigationUntil = 0;
    event.stopImmediatePropagation();
    document.dispatchEvent(new Event("ytm-fr-history-return"));
  }, true);

  /* ------------------------------------------------------------------ */
  /* Session / API helpers                                               */
  /* ------------------------------------------------------------------ */

  function cfgGet(key) {
    try {
      if (window.ytcfg) {
        if (typeof window.ytcfg.get === "function") {
          const v = window.ytcfg.get(key);
          if (v !== undefined) return v;
        }
        return window.ytcfg.data_ ? window.ytcfg.data_[key] : undefined;
      }
    } catch (e) {}
    return undefined;
  }

  async function sha1(str) {
    const buf = new TextEncoder().encode(str);
    const hash = await crypto.subtle.digest("SHA-1", buf);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  function getCookie(name) {
    const m = document.cookie.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
    return m ? m[1] : null;
  }

  async function buildAuthHeader() {
    const sapisid = getCookie("SAPISID") || getCookie("__Secure-3PAPISID");
    if (!sapisid) return null;
    const ts = Math.floor(Date.now() / 1000);
    const parts = [`SAPISIDHASH ${ts}_${await sha1(`${ts} ${sapisid} ${ORIGIN}`)}`];
    const s1 = getCookie("__Secure-1PAPISID");
    const s3 = getCookie("__Secure-3PAPISID");
    if (s1) parts.push(`SAPISID1PHASH ${ts}_${await sha1(`${ts} ${s1} ${ORIGIN}`)}`);
    if (s3) parts.push(`SAPISID3PHASH ${ts}_${await sha1(`${ts} ${s3} ${ORIGIN}`)}`);
    return parts.join(" ");
  }

  async function api(endpoint, payload, signal, expectedAccount) {
    const context = cfgGet("INNERTUBE_CONTEXT");
    if (!context) {
      throw new Error("Could not read YouTube Music session config. Try refreshing the page.");
    }
    const auth = await buildAuthHeader();
    if (!auth) throw new Error("Not logged into YouTube Music.");

    const apiKey = cfgGet("INNERTUBE_API_KEY");
    const url = new URL(`/youtubei/v1/${endpoint}?prettyPrint=false`, ORIGIN);
    if (apiKey) url.searchParams.set("key", apiKey);
    if (endpoint === "browse" && payload.continuation) {
      url.searchParams.set("continuation", payload.continuation);
      url.searchParams.set("ctoken", payload.continuation);
    }

    const headers = {
      "Content-Type": "application/json",
      Authorization: auth,
      "X-Origin": ORIGIN,
      "X-Goog-AuthUser": String(cfgGet("SESSION_INDEX") ?? 0),
      "X-Youtube-Client-Name": String(cfgGet("INNERTUBE_CONTEXT_CLIENT_NAME") || 67),
    };
    const ver = cfgGet("INNERTUBE_CONTEXT_CLIENT_VERSION");
    if (ver) headers["X-Youtube-Client-Version"] = ver;

    if (expectedAccount !== undefined && (await account()).key !== expectedAccount) {
      throw new Error("The YouTube Music account changed.");
    }
    const res = await fetch(url, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({ context, ...payload }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const retryAfter = res.headers.get("Retry-After");
      throw Object.assign(new Error(`HTTP ${res.status} (${endpoint})`), {
        status: res.status,
        retryAfter: retryAfter ? (Number.isFinite(Number(retryAfter))
          ? Number(retryAfter) * 1000
          : Date.parse(retryAfter) - Date.now()) : 0,
      });
    }
    return res.json();
  }

  let activeBrowses = 0;
  let cooldownUntil = 0;
  const browseWaiters = [];

  async function browse(payload, signal, expectedAccount) {
    if (activeBrowses >= 3) await new Promise((resolve) => browseWaiters.push(resolve));
    else activeBrowses++;
    try {
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted();
        while (cooldownUntil > Date.now()) {
          const wait = cooldownUntil - Date.now();
          if (wait > 30000) throw new Error("YouTube Music asked us to retry later (HTTP 429).");
          await sleep(wait);
          signal?.throwIfAborted();
        }
        try {
          return await api("browse", payload, signal, expectedAccount);
        } catch (err) {
          const transient = [429, 500, 502, 503, 504].includes(err.status) ||
            ["TypeError", "TimeoutError"].includes(err.name);
          const backoff = 750 * 2 ** attempt + Math.random() * 250;
          const wait = Math.max(backoff, err.retryAfter || 0);
          if (err.status === 429 || err.retryAfter > 0) {
            cooldownUntil = Math.max(cooldownUntil, Date.now() + wait);
          }
          if (!transient || attempt >= 2 || wait > 30000) throw err;
          if (err.status !== 429 && !err.retryAfter) await sleep(wait);
        }
      }
    } finally {
      const next = browseWaiters.shift();
      if (next) next();
      else activeBrowses--;
    }
  }

  async function account() {
    const identity = cfgGet("DELEGATED_SESSION_ID") || cfgGet("DATASYNC_ID");
    return {
      key: typeof identity === "string" && identity
        ? await sha1(`${identity}|${cfgGet("SESSION_INDEX") ?? 0}`) : null,
    };
  }

  function findAllByKey(obj, targetKey, results = []) {
    if (!obj || typeof obj !== "object") return results;
    if (Object.prototype.hasOwnProperty.call(obj, targetKey)) results.push(obj[targetKey]);
    for (const key of Object.keys(obj)) findAllByKey(obj[key], targetKey, results);
    return results;
  }

  function nextToken(data) {
    const old = findAllByKey(data, "nextContinuationData")[0];
    if (old && old.continuation) return old.continuation;
    const continuation = findAllByKey(data, "continuationItemRenderer")[0];
    const neu = findAllByKey(continuation || data, "continuationCommand")[0];
    if (neu && neu.token) return neu.token;
    return null;
  }

  const runsText = (runs) => (runs ? runs.map((r) => r.text).join("") : "");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const chunk = (arr, n) => {
    const out = [];
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  };

  /* ------------------------------------------------------------------ */
  /* Scan: followed artists -> recent releases                           */
  /* ------------------------------------------------------------------ */

  async function fetchSubscribedArtists(request = browse) {
    const artists = new Map();
    const data = await request({ browseId: "FEmusic_library_corpus_artists" });

    const extract = (node) => {
      for (const item of findAllByKey(node, "musicResponsiveListItemRenderer")) {
        const browseId = item.navigationEndpoint?.browseEndpoint?.browseId;
        if (!browseId || !(browseId.startsWith("UC") || browseId.startsWith("MPLA"))) continue;
        const name =
          runsText(item.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs) ||
          "Unknown Artist";
        artists.set(browseId, { browseId, name });
      }
    };

    const recognised = ["musicShelfRenderer", "musicShelfContinuation", "gridRenderer",
      "musicResponsiveListItemRenderer", "musicMessageRenderer", "messageRenderer"]
      .some((key) => findAllByKey(data, key).length);
    if (!recognised) throw new Error("Could not read the followed artists list.");

    let listIssue = "";
    try {
      await readPages(data, extract, request, { browseId: "FEmusic_library_corpus_artists" });
    } catch (err) {
      if (!artists.size) throw err;
      listIssue = err.message;
    }
    return { artists: Array.from(artists.values()), listIssue };
  }

  async function readPages(data, extract, request, origin = {}) {
    const seen = new Set();
    while (true) {
      extract(data);
      const token = nextToken(data);
      if (!token) return;
      if (seen.has(token) || seen.size >= 100) throw new Error("Pagination stopped early.");
      seen.add(token);
      data = await request({ ...origin, continuation: token });
      const recognised = ["continuationContents", "onResponseReceivedActions", "onResponseReceivedEndpoints"]
        .some((key) => findAllByKey(data, key).length);
      if (!recognised) throw new Error("Could not read the next page.");
    }
  }

  function classify(text) {
    const s = (text || "").toLowerCase();
    if (/\bsingles?\b/.test(s)) return "single";
    if (/\beps?\b/.test(s)) return "ep";
    if (/\balbums?\b/.test(s)) return "album";
    return "other";
  }

  function pickThumb(thumbs) {
    if (!thumbs.length) return "";
    return (thumbs.find((t) => t.width >= 300) || thumbs[thumbs.length - 1]).url;
  }

  async function fetchArtistReleases(artist, request) {
    const releases = new Map();
    const shelves = new Map();
    const currentYear = new Date().getFullYear();
    const readCards = (node, shelfKind = "other") => {
      const cards = findAllByKey(node, "musicTwoRowItemRenderer");
      const rows = findAllByKey(node, "musicResponsiveListItemRenderer").map((row) => ({
        navigationEndpoint: row.navigationEndpoint || row.flexColumns?.[0]
          ?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.navigationEndpoint,
        title: row.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text,
        subtitle: {
          runs: [...(row.flexColumns || []).slice(1), ...(row.fixedColumns || [])]
            .flatMap((col) => {
              const text = col.musicResponsiveListItemFlexColumnRenderer?.text ||
                col.musicResponsiveListItemFixedColumnRenderer?.text;
              return [{ text: " " }, ...(text?.runs || [])];
            }),
        },
        thumbnailRenderer: row.thumbnail,
      }));
      for (const [idx, card] of [...cards, ...rows].entries()) {
        const browseId = card.navigationEndpoint?.browseEndpoint?.browseId || "";
        if (!/^MPRE[\w-]+$/.test(browseId)) continue;
        const subtitle = runsText(card.subtitle?.runs);
        const yearMatch = subtitle.match(/\b(19|20)\d{2}\b/);
        const year = yearMatch ? Number(yearMatch[0]) : 0;
        if (year && year < currentYear - 1) continue;
        const kind = classify(subtitle);
        const release = {
          id: browseId,
          title: runsText(card.title?.runs) || "Untitled",
          artist: artist.name,
          artistId: artist.browseId,
          subtitle,
          kind: kind === "other" ? shelfKind : kind,
          year,
          shelfOrder: idx,
          thumbnail: pickThumb(
            card.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails || []
          ),
        };
        const previous = releases.get(browseId);
        if (!previous || (previous.kind === "other" && release.kind !== "other")) {
          releases.set(browseId, release);
        }
      }
    };

    let status = "checked";
    let issue = "";
    try {
      const data = await request({ browseId: artist.browseId });
      const recognised = ["musicImmersiveHeaderRenderer", "musicVisualHeaderRenderer",
        "musicHeaderRenderer", "musicDetailHeaderRenderer", "musicResponsiveHeaderRenderer",
        "musicCarouselShelfRenderer", "musicImmersiveCarouselShelfRenderer"]
        .some((key) => findAllByKey(data, key).length);
      if (!recognised) throw new Error("Artist page format could not be read.");

      const carousels = [...findAllByKey(data, "musicCarouselShelfRenderer"),
        ...findAllByKey(data, "musicImmersiveCarouselShelfRenderer")];
      for (const shelf of carousels) {
        const header = shelf.header?.musicCarouselShelfBasicHeaderRenderer;
        const kind = classify(runsText(header?.title?.runs));
        readCards(shelf.contents || [], kind);
        const albumCards = findAllByKey(shelf.contents || [], "musicTwoRowItemRenderer").some(
          (card) => card.navigationEndpoint?.browseEndpoint?.browseId?.startsWith("MPRE")
        );
        const more = header?.moreContentButton?.buttonRenderer?.navigationEndpoint?.browseEndpoint ||
          header?.title?.runs?.find((run) => run.navigationEndpoint?.browseEndpoint)?.navigationEndpoint?.browseEndpoint;
        if ((kind !== "other" || albumCards) && more?.browseId &&
            (more.params || more.browseId !== artist.browseId) && !more.browseId.startsWith("MPRE")) {
          shelves.set(`${more.browseId}:${more.params || ""}`, { more, kind });
        }
      }
      for (const { more, kind } of shelves.values()) {
        try {
          const origin = { browseId: more.browseId, params: more.params };
          const page = await request(origin);
          if (!["gridRenderer", "musicShelfRenderer", "musicTwoRowItemRenderer"]
            .some((key) => findAllByKey(page, key).length)) {
            throw new Error("Release shelf format could not be read.");
          }
          await readPages(page, (node) => readCards(node, kind), request, origin);
        } catch (err) {
          status = "partial";
          issue = err.message;
        }
      }
    } catch (err) {
      status = "failed";
      issue = err.message;
    }
    return { ...artist, status, issue, releases: Array.from(releases.values()) };
  }

  async function scan({ artists: retryArtists, accountKey }, progress, signal) {
    const request = async (payload) => {
      signal?.throwIfAborted();
      if ((await account()).key !== accountKey) throw new Error("The YouTube Music account changed.");
      return browse(payload, signal);
    };
    progress({ text: "Loading followed artists…", done: 0, total: 0 });
    const { artists, listIssue } = Array.isArray(retryArtists)
      ? { artists: retryArtists, listIssue: "" } : await fetchSubscribedArtists(request);
    const queue = artists.slice();
    const results = [];
    while (queue.length) {
      signal?.throwIfAborted();
      await Promise.all(queue.splice(0, 3).map(async (artist) => {
        results.push(await fetchArtistReleases(artist, request));
        progress({ text: `Checking artists · ${results.length} of ${artists.length}`,
          done: results.length, total: artists.length });
      }));
    }
    if ((await account()).key !== accountKey) throw new Error("The YouTube Music account changed.");
    signal?.throwIfAborted();
    return { artists: results, listIssue, timestamp: Date.now() };
  }

  /* ------------------------------------------------------------------ */
  /* Album details (tracks, audio playlist id, library state)            */
  /* ------------------------------------------------------------------ */

  function releaseYearFromAlbum(data) {
    const headerKeys = ["musicDetailHeaderRenderer", "musicResponsiveHeaderRenderer"];
    const headers = headerKeys.flatMap((key) => {
      const top = findAllByKey(data.header, key)[0] || findAllByKey(data.contents, key)[0] || data[key];
      return top ? [top] : [];
    });
    const metadata = findAllByKey(data, "musicAlbumReleaseMetadataRenderer")[0];
    const latestYear = new Date().getFullYear() + 1;
    const validYear = (value) => /^(18|19|20)\d{2}$/.test(String(value)) && Number(value) <= latestYear;
    const explicit = new Set();
    for (const item of [...headers, metadata].filter(Boolean)) {
      for (const value of [item.releaseYear, item.albumReleaseYear, item.year]) {
        if (validYear(value)) explicit.add(Number(value));
      }
      for (const date of [item.releaseDate, item.albumReleaseDate]) {
        if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        const parsed = new Date(date + "T00:00:00Z");
        if (Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date &&
            validYear(date.slice(0, 4))) explicit.add(parsed.getUTCFullYear());
      }
    }
    if (explicit.size) return explicit.size === 1 ? explicit.values().next().value : null;

    // In album headers the year can be its own unlinked subtitle field.
    // Preserve links while collecting tokens so a numeric artist name is excluded.
    const years = new Set();
    for (const header of headers) {
      const subtitle = header.subtitle;
      const runs = subtitle?.runs || (subtitle?.simpleText ? [{ text: subtitle.simpleText }] : []);
      const fields = [];
      let value = "";
      let linked = false;
      const commit = () => {
        fields.push(!linked && validYear(value.trim()) ? Number(value.trim()) : null);
        value = "";
        linked = false;
      };
      for (const run of runs) {
        const parts = (run.text || "").split(/[•·]/);
        for (let i = 0; i < parts.length; i++) {
          if (i) commit();
          value += parts[i];
          if (parts[i].trim() && run.navigationEndpoint) linked = true;
        }
      }
      commit();
      if (fields.length > 1 && fields.at(-1) && fields.filter(Boolean).length === 1) {
        years.add(fields.at(-1));
      }
    }
    return years.size === 1 ? years.values().next().value : null;
  }

  document.addEventListener("ytm-ux-read-track-album", (event) => {
    const row = event.target;
    if (!row.matches?.("ytmusic-responsive-list-item-renderer")) return;
    const data = row.data || row.__data?.data;
    const columns = data?.flexColumns || [];
    const candidates = new Set();
    for (const column of columns.slice(1)) {
      const text = column.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
      for (const run of text) {
        const id = run.navigationEndpoint?.browseEndpoint?.browseId;
        if (typeof id === "string" && /^MPRE[\w-]+$/.test(id)) candidates.add(id);
      }
    }
    row.toggleAttribute("data-ytm-ux-album-ambiguous", candidates.size > 1);
    row.removeAttribute("data-ytm-ux-track-album");
    if (candidates.size === 1) {
      row.setAttribute("data-ytm-ux-track-album", candidates.values().next().value);
    }
  });

  async function albumYear({ id }, _progress, signal) {
    if (typeof id !== "string" || !/^MPRE[\w-]+$/.test(id)) throw new Error("Unknown album.");
    const data = await browse({ browseId: id }, signal);
    signal?.throwIfAborted();
    return releaseYearFromAlbum(data);
  }

  async function album({ id, accountKey }, _progress, signal) {
    if (!/^MPRE[\w-]+$/.test(id || "")) throw new Error("Unknown album.");
    const data = await browse({ browseId: id }, signal, accountKey);
    if (accountKey !== undefined && (await account()).key !== accountKey) {
      throw new Error("The YouTube Music account changed.");
    }

    const shelf = findAllByKey(data, "musicShelfRenderer")[0];
    const tracks = [];
    const seenTracks = new Set();
    for (const c of shelf?.contents || []) {
      const it = c.musicResponsiveListItemRenderer;
      if (!it || it.isPlayable === false ||
          it.musicItemRendererDisplayPolicy === "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT") continue;
      const videoId = it.playlistItemData?.videoId || findAllByKey(it, "videoId")[0];
      if (!/^[\w-]{11}$/.test(videoId || "") || seenTracks.has(videoId)) continue;
      seenTracks.add(videoId);
      tracks.push({
        videoId,
        title: runsText(it.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs),
      });
    }

    const playlistId =
      findAllByKey(data, "playlistId").find((p) => typeof p === "string" && p.startsWith("OLAK")) ||
      null;

    // Library state: header toggle with a likeEndpoint that targets the album playlist
    let saved = null;
    const toggles = [
      ...findAllByKey(data, "toggleMenuServiceItemRenderer"),
      ...findAllByKey(data, "toggleButtonRenderer"),
    ];
    for (const t of toggles) {
      const ep = t?.defaultServiceEndpoint?.likeEndpoint;
      if (!ep || !ep.target?.playlistId) continue;
      const icon = t.defaultIcon?.iconType || "";
      saved = icon.includes("SAVED") || ep.status === "INDIFFERENT";
      break;
    }

    const headerKeys = ["musicDetailHeaderRenderer", "musicResponsiveHeaderRenderer",
      "musicAlbumReleaseMetadataRenderer"];
    const releaseDate = headerKeys.flatMap((key) => findAllByKey(data, key))
      .flatMap((header) => [header.releaseDate, header.albumReleaseDate])
      .find((date) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date));
    return { id, playlistId, tracks, saved, releaseDate: releaseDate || null };
  }

  /* ------------------------------------------------------------------ */
  /* Library / playlists                                                 */
  /* ------------------------------------------------------------------ */

  async function setLibrary({ playlistId, add, expectedAccount }) {
    if (!playlistId) throw new Error("This release has no library playlist id.");
    await api(add ? "like/like" : "like/removelike", { target: { playlistId } }, undefined, expectedAccount);
    return true;
  }

  async function playlists({ accountKey }, progress, signal) {
    const origin = { browseId: "FEmusic_liked_playlists" };
    const request = async (params) => {
      signal?.throwIfAborted();
      if (accountKey !== undefined && (await account()).key !== accountKey) {
        throw new Error("The YouTube Music account changed.");
      }
      signal?.throwIfAborted();
      return browse(params, signal, accountKey);
    };
    const data = await request(origin);
    const out = new Map();
    const extract = (node) => {
      const cards = ["musicTwoRowItemRenderer", "musicResponsiveListItemRenderer"]
        .flatMap((renderer) => findAllByKey(node, renderer));
      for (const card of cards) {
        const title = card.title || card.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text;
        const bid = card.navigationEndpoint?.browseEndpoint?.browseId ||
          findAllByKey(title, "browseEndpoint")[0]?.browseId || "";
        if (!/^VL[\w-]+$/.test(bid) || ["VLLM", "VLSE", "VLRDPN"].includes(bid)) continue;
        const thumbs = findAllByKey(card.thumbnailRenderer || card.thumbnail, "thumbnails").find(Array.isArray);
        const id = bid.slice(2);
        if (!out.has(id)) out.set(id, {
          id,
          title: runsText(title?.runs) || title?.simpleText || "Playlist",
          thumbnail: pickThumb(thumbs || []),
        });
      }
      progress?.({ done: out.size });
    };
    let incomplete = false;
    try {
      await readPages(data, extract, request, origin);
    } catch (e) {
      if (signal?.aborted || !out.size) throw e;
      incomplete = true;
    }
    if (accountKey !== undefined && (await account()).key !== accountKey) {
      throw new Error("The YouTube Music account changed.");
    }
    signal?.throwIfAborted();
    return { items: Array.from(out.values()), incomplete };
  }

  function playlistTrackEvidence(row, bylineRuns, watchEndpoints) {
    const artistRun = (bylineRuns || []).find((run) => {
      const browse = run.navigationEndpoint?.browseEndpoint;
      const pageType = browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType;
      return pageType === "MUSIC_PAGE_TYPE_ARTIST" || /^(UC|MPLA)/.test(browse?.browseId || "");
    });
    const artistId = artistRun?.navigationEndpoint?.browseEndpoint?.browseId;
    const byline = runsText(bylineRuns).split("•").map((text) => text.trim());
    const artist = (artistRun?.text || (/^(song|video)$/i.test(byline[0]) ? byline[1] : byline[0]) || "").trim();

    const fixed = row?.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs;
    const time = runsText(fixed).trim() ||
      byline.findLast((text) => /^(?:\d+:)?\d{1,3}:[0-5]\d$/.test(text)) || "";
    const duration = /^(?:\d+:)?\d{1,3}:[0-5]\d$/.test(time) ?
      time.split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0) : null;
    const types = new Set(watchEndpoints.map((watch) => watch
      ?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType));
    const audio = types.has("MUSIC_VIDEO_TYPE_ATV");
    const video = types.has("MUSIC_VIDEO_TYPE_OMV");
    const format = audio === video ? null : audio ? "Audio" : "Music video";

    return { artist, artistId: artistId || null, duration, format };
  }

  function readPlaylistTrack(row) {
    const text = row?.flexColumns || [];
    const titleRuns = text[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs;
    const bylineRuns = text[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs;
    const watchEndpoints = [
      row?.navigationEndpoint?.watchEndpoint,
      titleRuns?.[0]?.navigationEndpoint?.watchEndpoint,
      row?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
        ?.playNavigationEndpoint?.watchEndpoint,
    ];
    const videoId = row?.playlistItemData?.videoId || watchEndpoints.find((entry) => entry?.videoId)?.videoId;
    return {
      videoId: typeof videoId === "string" && /^[\w-]{11}$/.test(videoId) ? videoId : null,
      title: runsText(titleRuns) || "Unknown track",
      byline: runsText(bylineRuns),
      ...playlistTrackEvidence(row, bylineRuns, watchEndpoints.filter((watch) => watch?.videoId === videoId)),
      unavailable: row?.isPlayable === false ||
        row?.musicItemRendererDisplayPolicy === "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT",
    };
  }

  async function homeMusic({ accountKey }, _progress, signal) {
    if (!accountKey) throw new Error("Sign in to see your library.");
    async function readSongs(browseId) {
      const data = await browse({ browseId }, signal, accountKey);
      const shelves = ["musicShelfRenderer", "musicPlaylistShelfRenderer"].flatMap((key) => findAllByKey(data, key));
      const items = new Map();
      for (const row of shelves.flatMap((shelf) => findAllByKey(shelf.contents, "musicResponsiveListItemRenderer"))) {
        const track = readPlaylistTrack(row);
        if (!track.videoId || track.unavailable || items.has(track.videoId)) continue;
        const thumbs = findAllByKey(row.thumbnail || row.thumbnailRenderer, "thumbnails").find(Array.isArray);
        items.set(track.videoId, { ...track, thumbnail: pickThumb(thumbs || []) });
        if (items.size === 8) break;
      }
      const recognised = shelves.length || findAllByKey(data, "musicEmptyStateRenderer").length;
      if (!recognised) throw new Error("This music list couldn’t be read.");
      return Array.from(items.values());
    }
    let library;
    try {
      library = await readSongs("FEmusic_liked_videos");
      if (library.length) return { items: library, source: "library" };
    } catch (error) {
      if (signal?.aborted || error.status === 429) throw error;
    }
    try {
      const liked = await readSongs("VLLM");
      return { items: liked, source: liked.length ? "liked" : "library" };
    } catch (error) {
      if (signal?.aborted || !library) throw error;
      return { items: library, source: "library" };
    }
  }

  async function findVersions({ source, audioOnly = false }, _progress, signal) {
    const query = YTMusicUXAudit.catalogueQuery(source);
    if (!query) throw new Error("This track needs a title and artist before it can be compared.");
    const accountKey = (await account()).key;
    signal?.throwIfAborted();
    const data = await api("search", { query }, signal);
    signal?.throwIfAborted();
    if ((await account()).key !== accountKey) throw new Error("The YouTube Music account changed.");
    const candidates = findAllByKey(data, "musicResponsiveListItemRenderer").map(readPlaylistTrack);
    return YTMusicUXAudit.catalogueMatches(source, audioOnly ? candidates.filter((row) => row.format === "Audio") : candidates);
  }

  async function readPlaylistSnapshot(playlistId, progress, signal) {
    if (typeof playlistId !== "string" || !/^PL[\w-]+$/.test(playlistId)) {
      throw new Error("Open a YouTube Music playlist to review it.");
    }
    const startAccount = (await account()).key;
    const origin = { browseId: "VL" + playlistId };
    const request = async (params) => {
      signal?.throwIfAborted();
      if ((await account()).key !== startAccount) throw new Error("The YouTube Music account changed.");
      signal?.throwIfAborted();
      return browse(params, signal);
    };

    const data = await request(origin);
    signal?.throwIfAborted();
    const editable = findAllByKey(data, "musicEditablePlaylistDetailHeaderRenderer")[0];
    const owned = [...findAllByKey(data.header, "deletePlaylistEndpoint"),
      ...findAllByKey(data.contents, "deletePlaylistEndpoint")]
      .some((endpoint) => endpoint?.playlistId?.replace(/^VL/, "") === playlistId);
    const shelf = findAllByKey(data, "musicPlaylistShelfRenderer")[0];
    const empty = !shelf && (editable || owned) && findAllByKey(data, "musicEmptyStateRenderer").length;
    if (!editable && !owned && !shelf) return { eligible: false };
    if (!Array.isArray(shelf?.contents) && !empty) {
      throw new Error("YouTube Music’s playlist rows couldn’t be read.");
    }
    const header = editable?.header || data.header || data.contents;
    const title = runsText((findAllByKey(header, "musicResponsiveHeaderRenderer")[0] ||
      findAllByKey(header, "musicDetailHeaderRenderer")[0] || editable)?.title?.runs);

    const rows = [];
    const addedEntries = new Set();
    const pages = new Set();
    let incomplete = false;
    let current = shelf || { contents: [] };
    while (current) {
      const items = current.contents || current.continuationItems || [];
      for (const item of items) {
        if (item.continuationItemRenderer) continue;
        const row = item.musicResponsiveListItemRenderer;
        if (!row) continue;
        const removeAction = findAllByKey(row?.menu, "playlistEditEndpoint")
          .filter((endpoint) => endpoint?.playlistId?.replace(/^VL/, "") === playlistId)
          .flatMap((endpoint) => endpoint.actions || [])
          .find((action) => action.action === "ACTION_REMOVE_VIDEO");
        const entryId = row?.playlistItemData?.playlistSetVideoId || row?.playlistItemData?.setVideoId ||
          removeAction?.setVideoId;
        if (entryId && addedEntries.has(entryId)) continue;
        if (entryId) addedEntries.add(entryId);
        rows.push({ ...readPlaylistTrack(row), entryId: typeof entryId === "string" ? entryId : null,
          position: rows.length + 1 });
      }
      progress({ done: rows.length });
      const token = nextToken(current);
      if (!token) break;
      try {
        if (pages.has(token) || pages.size >= 100) throw new Error("Pagination stopped early.");
        pages.add(token);
        const next = await request({ ...origin, continuation: token });
        signal?.throwIfAborted();
        current = next.continuationContents?.musicPlaylistShelfContinuation ||
          [...(next.onResponseReceivedActions || []), ...(next.onResponseReceivedEndpoints || [])]
            .map((action) => action.appendContinuationItemsAction || action.reloadContinuationItemsCommand)
            .find((action) => Array.isArray(action?.continuationItems));
        if (!Array.isArray(current?.contents || current?.continuationItems)) {
          throw new Error("The next playlist page couldn’t be read.");
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        incomplete = true;
        break;
      }
    }
    if ((await account()).key !== startAccount) throw new Error("The YouTube Music account changed.");
    return { eligible: true, owned, incomplete, rows, title, accountKey: startAccount };
  }

  async function reviewPlaylist({ playlistId, includeVersions = true }, progress, signal) {
    const snapshot = await readPlaylistSnapshot(playlistId, progress, signal);
    if (!snapshot.eligible) return { eligible: false };
    const { rows, incomplete, accountKey, title } = snapshot;
    return {
      eligible: true, incomplete, accountKey, title,
      canReplace: canVerifyOrder(snapshot),
      cleanedCopy: await cleanedCopyPreview(snapshot),
      ...YTMusicUXAudit.summarise(rows, includeVersions === true),
    };
  }

  function copyFingerprint(rows) {
    return sha1(JSON.stringify(rows.map(({ entryId, videoId, unavailable }) => [entryId, videoId, unavailable])));
  }

  async function cleanedCopyPreview({ eligible, incomplete, rows, title, accountKey }) {
    if (!eligible || incomplete || !accountKey) return null;
    const { videoIds, omitted } = YTMusicUXAudit.cleanedCopy(rows);
    if (!videoIds.length && !rows.some((row) => YTMusicUXAudit.catalogueQuery(row))) return null;
    return {
      rows: YTMusicUXAudit.copyRows(rows),
      title: title ? `${title.slice(0, 140).trimEnd()} (cleaned)` : "Cleaned playlist",
      kept: videoIds.length,
      omitted,
      fingerprint: await copyFingerprint(rows),
    };
  }

  async function buildCopySelection(rows, changes, progress, positions) {
    if (!Array.isArray(changes) || changes.length > rows.length) {
      throw new Error("Review your track choices again.");
    }
    const overrides = new Map();
    for (const change of changes) {
      if (!Number.isInteger(change?.position) || change.position < 1 || change.position > rows.length ||
          overrides.has(change.position) || !["keep", "omit", "swap"].includes(change.action) ||
          (change.action === "swap" && !/^[\w-]{11}$/.test(change.candidateId || ""))) {
        throw new Error("Review your track choices again.");
      }
      overrides.set(change.position, change);
    }

    const selected = [];
    for (const row of YTMusicUXAudit.copyRows(rows)) {
      if (positions && !positions.has(row.position)) continue;
      const override = overrides.get(row.position);
      const action = override?.action || row.defaultAction;
      if (action === "omit") continue;
      if (action === "keep") {
        if (row.unavailable || !row.videoId) throw new Error(`Row ${row.position} can’t be kept. Omit it or choose audio.`);
        selected.push(row.videoId);
      } else {
        progress({ text: `Checking audio for row ${row.position}…` });
        const versions = await findVersions({ source: row, audioOnly: true }, () => {});
        if (!versions.some((version) => version.videoId === override.candidateId && version.format === "Audio")) {
          throw new Error(`The audio choice for row ${row.position} is no longer available. Run Review again.`);
        }
        selected.push(override.candidateId);
      }
    }
    return selected;
  }

  async function saveCleanedCopy({ playlistId, accountKey, fingerprint, title, changes = [] }, progress) {
    if (typeof playlistId !== "string" || !/^PL[\w-]+$/.test(playlistId) ||
        typeof accountKey !== "string" || !accountKey || typeof fingerprint !== "string" ||
        !/^[a-f0-9]{40}$/.test(fingerprint) || typeof title !== "string" || !title.trim() ||
        title.trim().length > 150) {
      throw new Error("Review the playlist and enter a name for the copy.");
    }
    return navigator.locks.request(`yt-music-ux-copy:${playlistId}`, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error("A copy of this playlist is already being saved.");
      if ((await account()).key !== accountKey) {
        throw new Error("The YouTube Music account changed. Run Review again.");
      }
      progress({ text: "Checking the source playlist…" });
      const source = await readPlaylistSnapshot(playlistId, () => {});
      if (!source.eligible || source.incomplete || source.accountKey !== accountKey ||
          await copyFingerprint(source.rows) !== fingerprint) {
        throw new Error("The source playlist changed or couldn’t be fully read. Run Review again.");
      }
      const videoIds = await buildCopySelection(source.rows, changes, progress);
      if (changes.some((change) => change.action === "swap")) {
        const latest = await readPlaylistSnapshot(playlistId, () => {});
        if (!latest.eligible || latest.incomplete || latest.accountKey !== accountKey ||
            await copyFingerprint(latest.rows) !== fingerprint) {
          throw new Error("The source playlist changed. Run Review again.");
        }
      }
      if (!videoIds.length) throw new Error("There are no playable tracks to copy.");

      progress({ text: "Creating the private copy…" });
      let copyId;
      try {
        const created = await createPlaylist({ title: title.trim(), videoIds, expectedAccount: accountKey });
        copyId = created.playlistId.replace(/^VL/, "");
        if (!/^PL[\w-]+$/.test(copyId) || copyId === playlistId) throw new Error("Unexpected playlist ID.");
      } catch (error) {
        console.warn("[YT Music UX] Cleaned copy could not be confirmed", error.message);
        throw new Error("YouTube Music didn’t confirm the new playlist. Check Library before trying again.");
      }

      progress({ text: "Verifying the copy…" });
      let verified = false;
      try {
        const copy = await readPlaylistSnapshot(copyId, () => {});
        verified = copy.eligible && !copy.incomplete && copy.accountKey === accountKey &&
          copy.rows.length === videoIds.length &&
          copy.rows.every((row, index) => !row.unavailable && row.videoId === videoIds[index]);
      } catch (error) {
        console.warn("[YT Music UX] Cleaned copy verification failed", error.message);
      }
      return { playlistId: copyId, verified, count: videoIds.length };
    });
  }

  async function addSelectedTracks({ playlistId, destinationId, accountKey, fingerprint, changes = [], positions }, progress) {
    if (![playlistId, destinationId].every((id) => typeof id === "string" && /^PL[\w-]+$/.test(id)) ||
        playlistId === destinationId || typeof accountKey !== "string" || !accountKey ||
        typeof fingerprint !== "string" || !/^[a-f0-9]{40}$/.test(fingerprint) ||
        !Array.isArray(positions) || !positions.length) {
      throw new Error("Select tracks and a different destination playlist.");
    }
    return navigator.locks.request(`yt-music-ux-edit:${destinationId}`, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error("Another edit is already running for this playlist.");
      progress({ text: "Checking the selected rows…" });
      const source = await readPlaylistSnapshot(playlistId, () => {});
      if (!source.eligible || source.incomplete || source.accountKey !== accountKey ||
          await copyFingerprint(source.rows) !== fingerprint) {
        throw new Error("The source playlist changed or couldn’t be fully read. Run Review again.");
      }
      if (positions.length > source.rows.length ||
          !positions.every((pos) => Number.isInteger(pos) && pos >= 1 && pos <= source.rows.length)) {
        throw new Error("Select the tracks again.");
      }
      const selected = new Set(positions);
      const ids = await buildCopySelection(source.rows, changes, progress, selected);
      if (!ids.length) throw new Error("Choose at least one selected row to keep or swap.");
      if (changes.some((change) => change.action === "swap" && selected.has(change.position))) {
        const latest = await readPlaylistSnapshot(playlistId, () => {});
        if (!latest.eligible || latest.incomplete || latest.accountKey !== accountKey ||
            await copyFingerprint(latest.rows) !== fingerprint) {
          throw new Error("The source playlist changed. Run Review again.");
        }
      }

      progress({ text: "Checking the destination…" });
      const target = await readPlaylistSnapshot(destinationId, () => {});
      if (!target.owned || target.incomplete || target.accountKey !== accountKey ||
          target.rows.some((row) => !row.videoId && !row.unavailable)) {
        throw new Error("The destination must be a playlist you own with a complete, readable track list.");
      }
      const existing = new Set(target.rows.map((row) => row.videoId));
      const distinct = Array.from(new Set(ids));
      const planned = distinct.filter((id) => !existing.has(id));
      const skipped = {
        omitted: selected.size - ids.length,
        repeats: ids.length - distinct.length,
        existing: distinct.length - planned.length,
      };
      if (!planned.length) return { added: 0, remaining: 0, skipped };

      let attempted = 0;
      try {
        for (let start = 0; start < planned.length; start += 50) {
          const batch = planned.slice(start, start + 50);
          progress({ text: `Adding tracks ${start + 1}–${start + batch.length} of ${planned.length}…` });
          attempted += batch.length;
          await addToPlaylist({ playlistId: destinationId, videoIds: batch, expectedAccount: accountKey,
            requireSuccess: true });
        }
      } catch (error) {
        console.warn("[YT Music UX] Bulk add stopped", error.message);
      }

      progress({ text: "Verifying the destination…" });
      let added = null;
      try {
        const result = await readPlaylistSnapshot(destinationId, () => {});
        if (result.owned && !result.incomplete && result.accountKey === accountKey) {
          const found = new Set(result.rows.map((row) => row.videoId));
          added = planned.slice(0, attempted).filter((id) => found.has(id)).length;
        }
      } catch (error) {
        console.warn("[YT Music UX] Bulk add verification failed", error.message);
      }
      return { added, remaining: planned.length - attempted,
        unconfirmed: attempted - (added || 0), skipped };
    });
  }

  function canVerifyOrder({ owned, incomplete, rows, accountKey }) {
    return Boolean(owned && accountKey && !incomplete && rows.every((row) => row.entryId));
  }

  function samePlaylistOrder(left, right) {
    return left.length === right.length && left.every((row, i) =>
      row.entryId === right[i].entryId && row.videoId === right[i].videoId);
  }

  async function replaceTrack({ playlistId, source, candidateId, accountKey }, progress) {
    if (typeof playlistId !== "string" || !/^PL[\w-]+$/.test(playlistId) ||
        typeof candidateId !== "string" || !/^[\w-]{11}$/.test(candidateId) ||
        typeof source?.entryId !== "string" || !source.entryId ||
        !Number.isInteger(source.position) || source.position < 1 ||
        typeof accountKey !== "string" || !accountKey) {
      throw new Error("Review an owned playlist before choosing a replacement.");
    }
    return navigator.locks.request(`yt-music-ux-edit:${playlistId}`, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error("A replacement is already running for this playlist.");
      const check = async (text) => {
        progress({ text });
        const snapshot = await readPlaylistSnapshot(playlistId, () => {});
        if (!canVerifyOrder(snapshot) || snapshot.accountKey !== accountKey) {
          throw new Error("Ownership or playlist order couldn’t be verified.");
        }
        return snapshot.rows;
      };
      const edit = async (action) => {
        const result = await api("browse/edit_playlist", { playlistId, actions: [action] }, undefined, accountKey);
        if (result.status !== "STATUS_SUCCEEDED") throw new Error("YouTube Music didn’t confirm the edit.");
      };
      const candidates = await findVersions({ source }, () => {});
      if (!candidates.some((candidate) => candidate.videoId === candidateId)) {
        throw new Error("This match is no longer available. Run Review again.");
      }

      const original = await check("Checking the original position…");
      const index = source.position - 1;
      const old = original[index];
      if (!old || old.entryId !== source.entryId || old.videoId !== source.videoId || old.title !== source.title) {
        throw new Error("The original row changed. Run Review again.");
      }
      if (original.some((row) => row.videoId === candidateId)) {
        throw new Error("This version is already in the playlist. Choose a different match.");
      }
      let removalSent = false;
      try {
        progress({ text: "Adding the replacement…" });
        await edit({ action: "ACTION_ADD_VIDEO", addedVideoId: candidateId, dedupeOption: "DEDUPE_OPTION_SKIP" });
        const withNew = await check("Verifying the added track…");
        const newItems = withNew.filter((row) => row.videoId === candidateId);
        const added = newItems[0];
        if (newItems.length !== 1 ||
            !samePlaylistOrder(withNew.filter((row) => row !== added), original)) {
          throw new Error("The playlist changed during the edit.");
        }
        const staged = original.slice();
        staged.splice(index, 0, added);
        if (!samePlaylistOrder(withNew, staged)) {
          progress({ text: "Moving the replacement into position…" });
          await edit({ action: "ACTION_MOVE_VIDEO_BEFORE",
            setVideoId: added.entryId, movedSetVideoIdSuccessor: old.entryId });
          const repositioned = await check("Verifying the new position…");
          if (!samePlaylistOrder(repositioned, staged)) {
            throw new Error("The replacement position couldn’t be verified.");
          }
        }
        progress({ text: "Removing the original row…" });
        removalSent = true;
        await edit({ action: "ACTION_REMOVE_VIDEO", setVideoId: old.entryId,
          ...(old.videoId ? { removedVideoId: old.videoId } : {}) });
        const final = await check("Checking the final order…");
        const expected = staged.filter((row) => row !== old);
        if (!samePlaylistOrder(final, expected)) throw new Error("The final order couldn’t be verified.");
        return { position: source.position, title: added.title };
      } catch (error) {
        console.warn("[YT Music UX] Playlist replacement paused", error.message);
        throw new Error(removalSent ?
          "The final replacement couldn’t be confirmed. Refresh the playlist before trying again." :
          "Replacement stopped before removing the original. Refresh the playlist to check whether the new track was added.");
      }
    });
  }

  async function addToPlaylist({ playlistId, videoIds, expectedAccount, requireSuccess = false }) {
    const id = String(playlistId).replace(/^VL/, "");
    const res = await api("browse/edit_playlist", {
      playlistId: id,
      actions: videoIds.map((v) => ({
        action: "ACTION_ADD_VIDEO",
        addedVideoId: v,
        dedupeOption: "DEDUPE_OPTION_SKIP",
      })),
    }, undefined, expectedAccount);
    if ((requireSuccess || res.status) && res.status !== "STATUS_SUCCEEDED") {
      throw new Error("YouTube Music refused the change (is it your playlist?)");
    }
    return true;
  }

  async function createPlaylist({ title, videoIds, expectedAccount }) {
    const res = await api("playlist/create", {
      title,
      description: "Created by YT Music UX",
      privacyStatus: "PRIVATE",
      videoIds,
    }, undefined, expectedAccount);
    if (!res.playlistId) throw new Error("Playlist could not be created.");
    return { playlistId: res.playlistId };
  }

  /* ------------------------------------------------------------------ */
  /* Navigation & playback                                               */
  /* ------------------------------------------------------------------ */

  function musicConfigBrowse(pageType) {
    return { browseEndpointContextMusicConfig: { pageType } };
  }

  // In-app navigation (keeps music playing); full page load as a fallback.
  function navigateEndpoint(endpoint, fallbackUrl) {
    const before = location.href;
    const beforeNavigation = window.navigation?.currentEntry?.key;
    if (fallbackUrl) nativeNavigationUntil = Date.now() + 2500;
    const app = document.querySelector("ytmusic-app");
    if (app) {
      app.dispatchEvent(
        new CustomEvent("yt-navigate", { bubbles: true, composed: true, detail: { endpoint } })
      );
      if (fallbackUrl) {
        setTimeout(() => {
          if (location.href !== before || window.navigation?.currentEntry?.key !== beforeNavigation) return;
          const requestedVideo = endpoint.watchEndpoint?.videoId;
          if (requestedVideo) {
            const player = app.querySelector("ytmusic-player #movie_player, #movie_player");
            const playing = player?.getVideoData?.();
            const id = playing?.video_id || playing?.videoId;
            if (id === requestedVideo && [1, 3].includes(player.getPlayerState?.())) return;
          }
          location.assign(fallbackUrl);
        }, 1800);
      }
    } else if (fallbackUrl) {
      location.assign(fallbackUrl);
    } else {
      throw new Error("YouTube Music’s player is unavailable.");
    }
  }

  function navigate({ type, browseId }) {
    if (!/^[\w-]+$/.test(browseId || "")) throw new Error("This destination couldn’t be identified.");
    const pageType = {
      album: "MUSIC_PAGE_TYPE_ALBUM",
      artist: "MUSIC_PAGE_TYPE_ARTIST",
      playlist: "MUSIC_PAGE_TYPE_PLAYLIST",
      episode: "MUSIC_PAGE_TYPE_PODCAST_EPISODE",
    }[type];
    navigateEndpoint(
      {
        browseEndpoint: {
          browseId,
          ...(pageType ? { browseEndpointContextSupportedConfigs: musicConfigBrowse(pageType) } : {}),
        },
      },
      `${ORIGIN}/browse/${browseId}`
    );
    return true;
  }

  function play({ playlistId, videoId, shuffle, radio }) {
    if (radio && (playlistId || videoId)) {
      const mixId = playlistId ? "RDAMPL" + playlistId : "RDAMVM" + videoId;
      navigateEndpoint({ watchPlaylistEndpoint: { playlistId: mixId, params: RADIO_PARAMS } });
    } else if (shuffle && playlistId) {
      navigateEndpoint({ watchPlaylistEndpoint: { playlistId, params: SHUFFLE_PARAMS } });
    } else if (videoId && !playlistId) {
      navigateEndpoint({ watchEndpoint: { videoId, playlistId: "RDAMVM" + videoId } });
    } else if (videoId && playlistId) {
      navigateEndpoint({
        watchEndpoint: {
          videoId,
          playlistId,
          watchEndpointMusicSupportedConfigs: {
            watchEndpointMusicConfig: { musicVideoType: "MUSIC_VIDEO_TYPE_ATV" },
          },
        },
      });
    } else if (playlistId) {
      navigateEndpoint({ watchPlaylistEndpoint: { playlistId } });
    } else {
      throw new Error("Nothing to play.");
    }
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* Player queue                                                        */
  /* ------------------------------------------------------------------ */

  function getQueue() {
    const app = document.querySelector("ytmusic-app");
    const player = document.querySelector("ytmusic-player-page") ||
      app?.shadowRoot?.querySelector("ytmusic-player-page");
    const candidates = [
      ...document.querySelectorAll("ytmusic-player-queue"),
      player?.shadowRoot?.querySelector("ytmusic-player-queue, #queue"),
      document.querySelector("ytmusic-player-page #queue"),
    ];
    let empty = null;
    for (const element of candidates) {
      if (!element) continue;
      const model = element.queue;
      const store = model?.store?.store || model?.store || element.store?.store || element.store;
      const snapshot = store?.getState?.();
      const state = snapshot?.queue || (Array.isArray(snapshot?.items) ? snapshot : model);
      const receiver = typeof element.dispatch === "function" ? element : store;
      if (!Array.isArray(state?.items) || typeof receiver?.dispatch !== "function") continue;
      const queue = { element, state, receiver, items: state.items };
      if (queue.items.length) return queue;
      empty ||= queue;
    }
    return empty;
  }

  function itemRenderer(item) {
    return item?.playlistPanelVideoRenderer ||
      item?.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer || null;
  }

  function selectedIndex(queue) {
    const index = queue.state.selectedItemIndex;
    if (Number.isInteger(index) && index >= 0 && index < queue.items.length) return index;
    return queue.items.findIndex((item) => itemRenderer(item)?.selected);
  }

  function currentVideo(queue) {
    return itemRenderer(queue.items[selectedIndex(queue)])?.videoId;
  }

  function nextCrossfadeTrack(id) {
    const queue = getQueue();
    if (!queue || currentVideo(queue) !== id) return null;
    const repeat = String(queue.state.repeatMode ?? queue.state.repeat ?? "").toUpperCase();
    if (/(?:^|_)(?:ONE|SINGLE)$/.test(repeat) || queue.state.repeatOne === true ||
        document.querySelector('ytmusic-player-bar [repeat-mode="ONE"], ytmusic-player-bar [repeat-mode="REPEAT_ONE"]')) {
      return null;
    }

    const next = itemRenderer(queue.items[selectedIndex(queue) + 1]);
    return next?.videoId && next.videoId !== id && next.isPlayable !== false ? next.videoId : null;
  }

  async function crossfadeFormats(id, signal) {
    const response = await api("player", { videoId: id }, signal);
    const details = response?.videoDetails;
    if (response?.playabilityStatus?.status !== "OK" || details?.videoId !== id ||
        details.isLive || details.isLiveContent) return [];

    return (response.streamingData?.adaptiveFormats || []).flatMap((format) => {
      if (!format.url || !format.mimeType?.startsWith("audio/") || format.drmFamilies?.length ||
          format.audioTrack?.audioIsDefault === false || format.isDrc) return [];
      try {
        const url = new URL(format.url);
        if (url.protocol !== "https:" || !url.hostname.endsWith(".googlevideo.com") ||
            url.pathname !== "/videoplayback" || url.username || url.password || url.port) return [];
        return [{ url: url.href, mime: format.mimeType }];
      } catch {
        return [];
      }
    });
  }

  globalThis.YTMusicUXCrossfade?.install({
    getNext: nextCrossfadeTrack,
    isSelected: (id) => {
      const queue = getQueue();
      return queue && currentVideo(queue) === id;
    },
    getPreview: crossfadeFormats,
  });

  function queueSupported() {
    return Boolean(getQueue());
  }

  async function waitForQueue(videoIds) {
    const end = Date.now() + 12000;
    while (Date.now() < end) {
      const queue = getQueue();
      if (queue && videoIds.includes(currentVideo(queue))) return;
      await sleep(150);
    }
    throw new Error("The playback queue did not start in time.");
  }

  async function queueRead(payload) {
    const manager = document.querySelector("ytmusic-app")?.networkManager;
    if (typeof manager?.fetch === "function") {
      try {
        const data = await manager.fetch("/music/get_queue", payload);
        if (Array.isArray(data?.queueDatas)) return data;
      } catch {}
    }
    return api("music/get_queue", payload);
  }

  function queuedCount(items, ids) {
    const counts = new Map();
    for (const item of items) {
      const id = itemRenderer(item)?.videoId;
      if (ids.has(id)) counts.set(id, (counts.get(id) || 0) + 1);
    }
    return counts;
  }

  let queueWork = Promise.resolve();

  function runQueueWork(task) {
    const result = queueWork.then(task);
    queueWork = result.catch(() => {});
    return result;
  }

  function queueAdd(params) {
    return runQueueWork(() => insertQueueItems(params));
  }

  function shuffleQueue() {
    return runQueueWork(shuffleUpcomingItems);
  }

  const automixMarker = "automix-preview";

  function queueIdentity(queue) {
    return Array.from(queue.items, (item) => {
      if (item?.automixPreviewVideoRenderer) return automixMarker;
      const row = itemRenderer(item);
      const queueId = row?.queueItemId ?? item?.queueItemId;
      return row?.videoId ? JSON.stringify([row.videoId, queueId ?? null]) : null;
    });
  }

  function shuffleOrder(upcoming, random = Math.random) {
    const result = upcoming.slice();
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function verifyQueueOrder(original, index, expected) {
    const current = getQueue();
    if (current?.element !== original.element || selectedIndex(current) !== index ||
        current.items.length !== expected.length) return false;
    return queueIdentity(current).every((key, i) => key === expected[i]);
  }

  async function shuffleUpcomingItems() {
    const queue = getQueue();
    if (!queue) throw new Error("queue_unavailable");
    const current = selectedIndex(queue);
    if (current < 0) throw new Error("queue_empty");
    if (queue.state.shuffleEnabled === true || queue.state.isShuffled === true) {
      throw new Error("Turn off YouTube Music’s shuffle before reordering Up next.");
    }
    const expected = queueIdentity(queue);
    // An Automix preview may sit at the bottom of the regular queue.
    const end = expected.findLastIndex((key) => key !== automixMarker) + 1;
    if (expected.slice(0, end).some((key) => !key || key === automixMarker)) {
      throw new Error("Some queue entries couldn’t be identified.");
    }
    const count = end - current - 1;
    if (count < 2) throw new Error("Add at least two upcoming tracks to shuffle.");
    const target = shuffleOrder(expected.slice(current + 1, end));
    let moved = 0;
    for (let i = 0; i < target.length; i++) {
      const toIndex = current + 1 + i;
      if (expected[toIndex] === target[i]) continue;
      if (!verifyQueueOrder(queue, current, expected)) {
        throw new Error("The queue changed during shuffle. Check Up next.");
      }
      const fromIndex = expected.indexOf(target[i], toIndex + 1);
      queue.receiver.dispatch({ type: "MOVE_ITEM", payload: { fromIndex, toIndex } });
      expected.splice(toIndex, 0, expected.splice(fromIndex, 1)[0]);
      if (!verifyQueueOrder(queue, current, expected)) {
        // Allow time for hosts which publish their queue changes asynchronously.
        await sleep(80);
        if (!verifyQueueOrder(queue, current, expected)) {
          throw new Error("YouTube Music couldn’t confirm the new order. Check Up next.");
        }
      }
      moved++;
      if (moved % 8 === 0) await sleep(0);
    }
    if (!verifyQueueOrder(queue, current, expected)) throw new Error("The queue changed during shuffle. Check Up next.");
    return { count, changed: moved > 0 };
  }

  async function insertQueueItems({ videoIds, mode, waitFor }) {
    if (waitFor?.length) await waitForQueue(waitFor);
    const original = getQueue();
    if (!original) throw new Error("queue_unavailable");
    if (!original.items.length) throw new Error("queue_empty");
    const originalVideo = currentVideo(original);
    const position = mode === "next" ? { queueInsertPosition: "INSERT_AFTER_CURRENT_VIDEO" } : {};
    const ids = Array.from(new Set(videoIds.filter((id) => typeof id === "string" && id)));
    const fetched = new Map();
    for (const group of chunk(ids, 50)) {
      const res = await queueRead({
        videoIds: group,
        ...position,
        queueContextParams: original.state.queueContextParams,
      });
      for (const entry of res.queueDatas || []) {
        const id = itemRenderer(entry?.content)?.videoId;
        if (id) fetched.set(id, entry.content);
      }
    }
    const items = ids.map((id) => fetched.get(id)).filter(Boolean);
    if (!items.length) throw new Error("YouTube Music couldn’t load those tracks for the queue.");

    // Playback and the host queue may change while the track details load.
    const queue = getQueue();
    if (!queue || queue.element !== original.element || !queue.items.length ||
        (originalVideo && currentVideo(queue) !== originalVideo)) {
      throw new Error("The current track changed. Try the queue action again.");
    }
    const current = selectedIndex(queue);
    if (mode === "next" && current < 0) throw new Error("queue_empty");
    const trackIds = new Set(fetched.keys());
    const before = queuedCount(queue.items, trackIds);
    queue.receiver.dispatch({
      type: "ADD_ITEMS",
      payload: {
        nextQueueItemId: queue.state.nextQueueItemId,
        index: mode === "next" ? current + 1 : queue.items.length,
        items,
        shuffleEnabled: false,
        shouldAssignIds: true,
      },
    });
    const deadline = Date.now() + 1500;
    let added = 0;
    do {
      const updated = getQueue();
      const after = queuedCount(updated?.items || [], trackIds);
      added = Array.from(trackIds).filter((id) => (after.get(id) || 0) > (before.get(id) || 0)).length;
      if (added === items.length) return { added, requested: ids.length };
      await sleep(60);
    } while (Date.now() <= deadline);
    if (added > 0) return { added, requested: ids.length };
    throw new Error("YouTube Music did not confirm the queue change. Check Up next before retrying.");
  }

  /* ------------------------------------------------------------------ */
  /* RPC                                                                 */
  /* ------------------------------------------------------------------ */

  async function readPodcastEpisodes(browseId, accountKey, progress, signal) {
    if (!accountKey) throw new Error("Sign in to YouTube Music to see your podcasts.");
    const origin = { browseId };
    const showId = /^MPSP[\w-]+$/.test(browseId) ? browseId : null;
    const request = (params) => browse(params, signal, accountKey);
    const first = await request(origin);
    const showTitle = showId && ["musicResponsiveHeaderRenderer", "musicDetailHeaderRenderer", "musicImmersiveHeaderRenderer"]
      .flatMap((key) => findAllByKey(first, key)).map((header) => runsText(header.title?.runs) || header.title?.simpleText)
      .find(Boolean);
    const episodes = new Map();
    const shelf = findAllByKey(first, "musicPlaylistShelfRenderer")[0];
    let page = shelf || first;
    let incomplete = false;
    const seen = new Set();
    while (page) {
      for (const row of YTMusicUXPodcastData.list(page, findAllByKey)) {
        if (showId) {
          row.showId = showId;
          row.show = showTitle || row.show;
        }
        const previous = episodes.get(row.id);
        if (!previous || row.progress > previous.progress) episodes.set(row.id, row);
      }
      progress?.({ done: episodes.size });
      const token = nextToken(page) || (!seen.size && shelf ? nextToken(first) : null);
      if (!token || (!showId && episodes.size >= 250)) break;
      try {
        if (seen.has(token) || seen.size >= 100) throw new Error("Podcast pagination stopped early.");
        seen.add(token);
        page = await request({ ...origin, continuation: token });
        if (!["continuationContents", "onResponseReceivedActions", "onResponseReceivedEndpoints"]
          .some((key) => key in page)) throw new Error("The next episode page couldn’t be read.");
      } catch (error) {
        if (signal?.aborted) throw error;
        incomplete = true;
        break;
      }
    }
    if (!episodes.size && !["musicPlaylistShelfRenderer", "musicShelfRenderer", "musicEmptyStateRenderer"]
      .some((key) => findAllByKey(first, key).length)) {
      throw new Error("YouTube Music’s episode list is unavailable. Try opening the show in your library.");
    }
    const items = Array.from(episodes.values());
    return { items: showId ? items : items.slice(0, 250), incomplete };
  }

  function podcastEpisodes({ accountKey }, progress, signal) {
    return readPodcastEpisodes("VLRDPN", accountKey, progress, signal);
  }

  function podcastShow({ showId, accountKey }, progress, signal) {
    if (!/^MPSP[\w-]+$/.test(showId || "")) throw new Error("This podcast show couldn’t be identified.");
    return readPodcastEpisodes(showId, accountKey, progress, signal);
  }

  async function podcastShows({ accountKey }, _progress, signal) {
    if (!accountKey) throw new Error("Sign in to YouTube Music to see your podcasts.");
    const origin = { browseId: "FEmusic_library_non_music_audio_list" };
    const request = (params) => browse(params, signal, accountKey);
    const library = await request(origin);
    const shows = new Map();
    let incomplete = false;
    function collect(page) {
      for (const key of ["musicTwoRowItemRenderer", "musicResponsiveListItemRenderer"]) {
        for (const card of findAllByKey(page, key)) {
          const endpoint = card.navigationEndpoint?.browseEndpoint ||
            findAllByKey(card.title || card.flexColumns?.[0], "browseEndpoint")[0];
          const id = endpoint?.browseId;
          if (!/^MPSP[\w-]+$/.test(id || "")) continue;
          const title = card.title || card.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text;
          shows.set(id, runsText(title?.runs) || title?.simpleText || "");
        }
      }
    }
    try {
      await readPages(library, collect, request, origin);
    } catch (error) {
      if (signal?.aborted || !shows.size) throw error;
      incomplete = true;
    }
    if (!shows.size && !["gridRenderer", "musicShelfRenderer", "musicEmptyStateRenderer"]
      .some((key) => findAllByKey(library, key).length)) {
      throw new Error("Your podcast library couldn’t be read.");
    }
    return { items: Array.from(shows, ([id, title]) => ({ id, title })), incomplete };
  }

  async function followedPodcastEpisodes({ accountKey }, progress, signal) {
    const library = await podcastShows({ accountKey }, null, signal);
    const entries = library.items;
    let incomplete = library.incomplete;
    let checked = 0;
    const results = new Array(entries.length);
    let cursor = 0;
    async function loadShows() {
      while (cursor < entries.length) {
        signal?.throwIfAborted();
        const index = cursor++;
        const { id, title } = entries[index];
        try {
          const result = await readPodcastEpisodes(id, accountKey, null, signal);
          results[index] = result.items.map((item) => ({ ...item, show: item.show || title }));
          if (result.incomplete) incomplete = true;
        } catch (error) {
          if (signal?.aborted) throw error;
          incomplete = true;
        }
        progress?.({ checked: ++checked, total: entries.length });
      }
    }
    await Promise.all([loadShows(), loadShows()]);
    return { items: results.flat(), incomplete };
  }

  function playHomeSong({ id }) {
    if (!/^[\w-]{11}$/.test(id || "")) throw new Error("This track couldn’t be identified.");
    navigateEndpoint({ watchEndpoint: { videoId: id } }, `${ORIGIN}/watch?v=${id}`);
    return true;
  }

  function playPodcast({ id }) {
    if (!/^[\w-]{11}$/.test(id || "")) throw new Error("This episode couldn’t be identified.");
    navigateEndpoint({ watchEndpoint: { videoId: id, watchEndpointMusicSupportedConfigs: {
      watchEndpointMusicConfig: { musicVideoType: "MUSIC_VIDEO_TYPE_PODCAST_EPISODE" },
    } } }, `${ORIGIN}/watch?v=${id}`);
    return true;
  }

  function nativeEpisodePlayback(event) {
    const player = document.querySelector("ytmusic-player #movie_player, #movie_player");
    if (player?.querySelector("video.html5-main-video, video") !== event.target ||
        player.matches(".ad-showing, .ad-interrupting")) return null;
    const playing = player.getVideoData?.();
    const id = playing?.video_id || playing?.videoId;
    const responseId = player.getPlayerResponse?.()?.videoDetails?.videoId;
    return /^[\w-]{11}$/.test(id || "") && id === responseId ? id : null;
  }

  let reportedPlayback;
  document.addEventListener("playing", (event) => {
    if (routes.podcasts && nativeEpisodePlayback(event) !== reportedPlayback) reportedPlayback = null;
  }, true);
  document.addEventListener("pause", (event) => {
    if (!routes.podcasts || event.target.currentTime < 30 || event.target.ended) return;
    const id = nativeEpisodePlayback(event);
    if (!id || id === reportedPlayback) return;
    reportedPlayback = id;
    document.dispatchEvent(new CustomEvent("ytm-ux-episode-progress", { detail: id }));
  }, true);
  document.addEventListener("ended", (event) => {
    if (!routes.podcasts || !event.target.ended) return;
    const id = nativeEpisodePlayback(event);
    if (id) document.dispatchEvent(new CustomEvent("ytm-ux-episode-ended", { detail: id }));
  }, true);

  const methods = {
    scan,
    account,
    podcastEpisodes,
    podcastShow,
    podcastShows,
    followedPodcastEpisodes,
    playPodcast,
    playHomeSong,
    homeMusic,
    album,
    albumYear,
    setLibrary,
    playlists,
    reviewPlaylist,
    findVersions,
    replaceTrack,
    saveCleanedCopy,
    addSelectedTracks,
    addToPlaylist,
    createPlaylist,
    navigate,
    play,
    queueAdd,
    shuffleQueue,
    queueSupported: async () => queueSupported(),
    ping: async () => true,
  };

  function post(msg) {
    window.postMessage(msg, ORIGIN);
  }

  const activeReads = new Map();
  window.addEventListener("message", async (event) => {
    const d = event.data;
    if (event.source !== window || event.origin !== ORIGIN || !d) return;
    if (d.ytmFr === "cancel") {
      activeReads.get(d.id)?.abort();
      return;
    }
    if (d.ytmFr !== "req") return;
    const { id, method, params } = d;
    const controller = ["scan", "reviewPlaylist", "findVersions", "playlists", "album", "albumYear", "podcastEpisodes", "podcastShow", "podcastShows", "followedPodcastEpisodes", "homeMusic"].includes(method) ? new AbortController() : null;
    if (controller) activeReads.set(id, controller);
    try {
      const fn = Object.hasOwn(methods, method) && methods[method];
      if (!fn) throw new Error(`Unknown method: ${method}`);
      const result = await fn(params || {}, (p) => {
        if (!controller?.signal.aborted) post({ ytmFr: "progress", id, ...p });
      }, controller?.signal);
      if (!controller?.signal.aborted) post({ ytmFr: "res", id, result });
    } catch (err) {
      if (!controller?.signal.aborted) {
        console.warn("[YT Music UX]", method, err);
        post({ ytmFr: "res", id, error: String((err && err.message) || err) });
      }
    } finally {
      if (controller) activeReads.delete(id);
    }
  });
})();
