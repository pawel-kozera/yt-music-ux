(() => {
  "use strict";
  const videoId = /^[\w-]{11}$/;
  const text = (data) => typeof data === "string" ? data : data?.simpleText || data?.runs?.map((run) => run.text || "").join("") || "";
  const column = (row, i) => row.flexColumns?.[i]?.musicResponsiveListItemFlexColumnRenderer?.text;

  function publishedDay(candidates) {
    for (const raw of candidates) {
      const value = String(raw || "").trim();
      const iso = /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value);
      const named = /^(?:[A-Z][a-z]{2,8} \d{1,2},? \d{4}|\d{1,2} [A-Z][a-z]{2,8} \d{4})$/.test(value);
      if (!iso && !named) continue;
      const day = new Date(iso ? value.slice(0, 10) + "T00:00:00Z" : value + " UTC");
      if (!Number.isNaN(+day) && (!iso || day.toISOString().slice(0, 10) === value.slice(0, 10))) {
        return day.toISOString().slice(0, 10);
      }
    }
    return null;
  }

  function durationSeconds(candidates) {
    for (const part of candidates) {
      if (/^(?:\d+:)?\d{1,3}:[0-5]\d$/.test(part)) {
        return part.split(":").reduce((total, unit) => total * 60 + Number(unit), 0);
      }
      const english = part.trim().match(/^(?:(\d+)\s*(?:h|hr|hrs|hours?)\s*)?(?:(\d+)\s*(?:m|min|mins|minutes?))?$/i);
      if (english && (english[1] || english[2])) return Number(english[1] || 0) * 3600 + Number(english[2] || 0) * 60;
    }
    return null;
  }

  function episode(row, find) {
    const title = row.title || column(row, 0);
    const subtitle = row.subtitle || column(row, 1);
    const second = row.secondSubtitle || row.secondarySubtitle;
    const publisher = row.podcastTitle || row.showTitle || row.seriesTitle || row.byline || row.secondTitle;
    const watch = [
      row.navigationEndpoint?.watchEndpoint,
      row.onTap?.watchEndpoint,
      ...find(row.overlay, "watchEndpoint"),
      ...find(row.thumbnailOverlay, "watchEndpoint"),
      ...find(row.thumbnailRenderer?.musicThumbnailRenderer?.thumbnailOverlay, "watchEndpoint"),
      ...find(row.playButton, "watchEndpoint"),
      ...find(row.onTap, "watchEndpoint"),
      ...find(title, "watchEndpoint"),
      ...find(row.menu, "watchEndpoint"),
    ].find((endpoint) => videoId.test(endpoint?.videoId || ""));
    const queued = find(row.menu, "queueAddEndpoint").map((endpoint) => endpoint?.queueTarget?.videoId)
      .find((id) => videoId.test(id || ""));
    const id = row.playlistItemData?.videoId || watch?.videoId || queued;
    const name = text(title).trim();
    if (!videoId.test(id || "") || !name || row.isPlayable === false ||
        row.musicItemRendererDisplayPolicy === "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT") return null;

    const isShow = (id) => /^MPSP[\w-]+$/.test(id || "");
    const showRun = [...(subtitle?.runs || []), ...(second?.runs || []), ...(publisher?.runs || [])]
      .find((run) => isShow(run.navigationEndpoint?.browseEndpoint?.browseId));
    const showMenu = find(row.menu, "menuNavigationItemRenderer")
      .find((item) => isShow(item.navigationEndpoint?.browseEndpoint?.browseId));
    const parts = [text(subtitle), text(second)].join(" · ").split(/[•·]/)
      .map((part) => part.trim()).filter(Boolean);
    const show = showRun?.text || text(publisher) || "";
    const showId = showRun?.navigationEndpoint?.browseEndpoint?.browseId ||
      showMenu?.navigationEndpoint?.browseEndpoint?.browseId;
    const detailId = [row.navigationEndpoint?.browseEndpoint?.browseId, ...find(row.onTap, "browseId"),
      ...find(title, "browseId"), ...find(row.menu, "browseId")].find((value) => /^MPE[\w-]+$/.test(value || ""));
    const images = find(row.thumbnail || row.thumbnailRenderer, "thumbnails").find(Array.isArray) || [];
    const picture = (images.find((image) => image.width >= 280) || images.at(-1))?.url || "";
    const progress = find(row, "percentDurationWatched")
      .filter((value) => typeof value === "number" || typeof value === "string")
      .map(Number).find((value) => value > 0 && value <= 100) || 0;
    const durationText = text(row.durationText) || text(row.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text);
    const duration = durationSeconds([durationText, ...parts]);
    const meta = parts.filter((part) => part !== show);
    const published = text(row.publishedTimeText) || text(row.releaseDateText);
    if (published && !meta.includes(published)) meta.unshift(published);
    if (durationText && !meta.includes(durationText)) meta.push(durationText);
    return { id, title: name, show, showId, detailId, image: picture.startsWith("https://") ? picture : "",
      metadata: meta.join(" · "), progress, duration,
      publishedDay: publishedDay([row.releaseDate, row.publishDate, published, ...parts]) };
  }

  const episodeRenderers = new Set([
    "musicMultiRowListItemRenderer", "musicResponsiveListItemRenderer",
    "musicPodcastEpisodeRenderer", "musicEpisodeListItemRenderer",
  ]);

  function list(data, find, items = []) {
    if (!data || typeof data !== "object") return items;
    for (const [key, value] of Object.entries(data)) {
      if (episodeRenderers.has(key)) {
        const item = value && episode(value, find);
        if (item) items.push(item);
      } else {
        list(value, find, items);
      }
    }
    return items;
  }

  globalThis.YTMusicUXPodcastData = Object.freeze({ list });
})();
