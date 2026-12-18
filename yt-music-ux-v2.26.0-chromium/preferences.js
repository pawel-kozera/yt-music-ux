(() => {
  "use strict";
  const key = "yt_music_ux_preferences";
  const defaults = Object.freeze({
    alternativeHome: false,
    followedReleases: true,
    podcasts: true,
    autoRefresh: true,
    playlistSearch: true,
    playlistReview: true,
    trackYears: false,
    queueShuffle: false,
    artistSort: true,
    playlistShuffle: true,
    volumeLevel: false,
    crossfade: false,
    centrePlayback: false,
    alwaysShowVolume: false,
    hideMiniPlayer: false,
    staticArtwork: false,
    playlistVersions: true,
    playlistReplace: false,
    hideExplore: false,
    hideUpgrade: false,
    hideCast: false,
  });

  function read(value) {
    const fadeSeconds = Number(value?.crossfadeSeconds);
    return {
      crossfadeSeconds: String(Number.isInteger(fadeSeconds) && fadeSeconds >= 2 && fadeSeconds <= 12 ? fadeSeconds : 4),
      nowPlayingPosition: ["left", "right"].includes(value?.nowPlayingPosition) ? value.nowPlayingPosition : "default",
      refreshInterval: value?.refreshInterval === "weekly" ? "weekly" : "daily",
      ...Object.fromEntries(Object.entries(defaults).map(([name, fallback]) =>
        [name, typeof value?.[name] === "boolean" ? value[name] : fallback]
      )),
    };
  }

  globalThis.YTMusicUXPreferences = Object.freeze({ key, defaults, read });
})();
