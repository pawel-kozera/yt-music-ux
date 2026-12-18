// Each playlist row is an occurrence. Different video IDs can only be suggestions.
(() => {
  "use strict";

  function normalise(value) {
    return value.normalize("NFKC").toLowerCase()
      .replace(/[‘’]/g, "'").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();
  }

  function titleParts(title) {
    const versions = [];
    let base = title.trim();
    const suffix = /\s*(?:\(([^()]+)\)|\[([^\[\]]+)\]|\s[-–—]\s(.+))$/;
    const knownVersion = /^(?:(?:official )?(?:music video|video|audio|lyric video)|live(?:\s+(?:at|in|from|version|recording|session)\b.*)?|acoustic(?:\s+(?:version|session))?|demo|instrumental|karaoke|(?:radio|single|extended|album|original|clean|explicit) (?:edit|mix|version)|(?:(?:\d{4}|digital) )?remaster(?:ed)?(?: \d{4})?|(?:.+ )?remix)$/i;
    for (let match = base.match(suffix); match; match = base.match(suffix)) {
      const text = (match[1] || match[2] || match[3]).trim();
      if (!knownVersion.test(text)) break;
      versions.unshift(text);
      base = base.slice(0, match.index).trim();
    }
    const formatLabel = /^(?:official )?(?:music video|video|audio|lyric video)$/i;
    const edition = versions.filter((part) => !formatLabel.test(part)).join(" · ");
    return { base: base || title, version: versions.join(" · "), edition };
  }

  function possibleVersions(byVideo) {
    const groups = new Map();
    let comparable = 0;
    for (const occurrences of byVideo.values()) {
      const row = occurrences.find((item) => item.artist && item.title !== "Unknown track");
      if (!row) continue;
      const { base, version } = titleParts(row.title);
      const artistKey = row.artistId ? `id:${row.artistId}` : `name:${normalise(row.artist)}`;
      const key = JSON.stringify([normalise(base), artistKey]);
      const group = groups.get(key) || { title: base, artist: row.artist, artistId: row.artistId, tracks: [] };
      group.tracks.push({ ...row, version });
      groups.set(key, group);
      comparable++;
    }

    const matches = [];
    for (const group of groups.values()) {
      if (group.tracks.length < 2) continue;
      const editions = new Set(group.tracks.map((row) => normalise(row.version)));
      const formats = new Set(group.tracks.map((row) => row.format).filter(Boolean));
      const timed = group.tracks.filter((row) => Number.isFinite(row.duration))
        .sort((a, b) => a.duration - b.duration);
      const close = new Set();
      for (let i = 1; i < timed.length; i++) {
        if (timed[i].duration - timed[i - 1].duration > 3) continue;
        close.add(timed[i].videoId);
        close.add(timed[i - 1].videoId);
      }

      const distinctEditions = editions.size > 1;
      const distinctFormats = formats.size > 1;
      // Keep rows with evidence. An unlabeled row with a different duration
      // can still be relevant when the other row has an explicit edition.
      const tracks = distinctEditions ? group.tracks : group.tracks.filter((row) =>
        (distinctFormats && row.format) || close.has(row.videoId));
      if (tracks.length < 2) continue;
      matches.push({ ...group, tracks, distinctEditions, distinctFormats, closeDuration: close.size > 1 });
    }
    return { matches, comparable };
  }

  function catalogueQuery(source) {
    if (typeof source?.title !== "string" || typeof source.artist !== "string" ||
        source.title === "Unknown track" || !source.artist.trim()) return "";
    return `${titleParts(source.title).base} ${source.artist}`.trim().slice(0, 220);
  }

  function catalogueMatches(source, candidates) {
    const original = titleParts(source.title);
    const seen = new Set();
    const matches = [];
    for (const candidate of candidates) {
      if (!candidate.videoId || candidate.videoId === source.videoId ||
          candidate.unavailable || seen.has(candidate.videoId)) continue;
      const version = titleParts(candidate.title);
      if (normalise(version.base) !== normalise(original.base)) continue;
      const sameArtistId = Boolean(source.artistId && candidate.artistId);
      if (sameArtistId ? source.artistId !== candidate.artistId :
          normalise(source.artist) !== normalise(candidate.artist || "")) continue;
      const secondsApart = Number.isFinite(source.duration) && Number.isFinite(candidate.duration)
        ? Math.abs(source.duration - candidate.duration) : null;
      const sameEdition = normalise(version.edition) === normalise(original.edition);
      seen.add(candidate.videoId);
      matches.push({ ...candidate, version: version.version, sameEdition, sameArtistId, secondsApart });
    }
    return matches.sort((a, b) =>
      Number(b.sameEdition) - Number(a.sameEdition) ||
      Number(b.sameArtistId) - Number(a.sameArtistId) ||
      (a.secondsApart ?? Infinity) - (b.secondsApart ?? Infinity) ||
      Number(b.format === "Audio") - Number(a.format === "Audio")
    ).slice(0, 6);
  }

  function copyRows(rows) {
    const seen = new Set();
    return rows.map((row) => {
      const reason = row.unavailable ? "unavailable" : !row.videoId ? "unknown" :
        seen.has(row.videoId) ? "repeats" : "";
      if (!reason) seen.add(row.videoId);
      return { ...row, reason, defaultAction: reason ? "omit" : "keep" };
    });
  }

  function cleanedCopy(rows) {
    const omitted = { repeats: 0, unavailable: 0, unknown: 0 };
    const videoIds = [];
    for (const row of copyRows(rows)) {
      if (row.reason) omitted[row.reason]++;
      else videoIds.push(row.videoId);
    }
    return { videoIds, omitted };
  }

  function summarise(rows, includeVersions = true) {
    const byVideo = new Map();
    const unavailable = [];
    let skipped = 0;
    for (const row of rows) {
      if (row.unavailable) unavailable.push(row);
      if (!row.videoId) {
        if (!row.unavailable) skipped++;
        continue;
      }
      if (!byVideo.has(row.videoId)) byVideo.set(row.videoId, []);
      byVideo.get(row.videoId).push(row);
    }
    return {
      checked: rows.length - skipped,
      skipped,
      repeats: Array.from(byVideo.values()).filter((group) => group.length > 1),
      unavailable,
      versions: includeVersions ? possibleVersions(byVideo) : null,
    };
  }

  globalThis.YTMusicUXAudit = Object.freeze({ summarise, catalogueQuery, catalogueMatches, cleanedCopy, copyRows });
})();
