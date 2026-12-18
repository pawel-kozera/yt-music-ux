(() => {
  "use strict";

  const targetDb = -4;
  const minimumGain = 10 ** (-12 / 20);

  function extraGain(loudnessDb, volume, slider) {
    if (!Number.isFinite(loudnessDb) || Math.abs(loudnessDb) > 45 ||
        !Number.isFinite(volume) || volume <= 0 || volume > 1 ||
        !Number.isFinite(slider) || slider <= 0 || slider > 1) return 1;
    const nativeReduction = Math.min(0, 20 * Math.log10(volume / slider));
    const residual = loudnessDb + nativeReduction;
    return Math.max(minimumGain, Math.min(1, 10 ** ((targetDb - residual) / 20)));
  }

  function create() {
    const output = globalThis.YTMusicUXMediaGain;
    let enabled = false;
    let pending = null;
    let attachedMedia = null;

    function detach() {
      if (!attachedMedia) return;
      output.clear(attachedMedia, "level");
      attachedMedia = null;
    }

    function sync() {
      pending = null;
      if (!enabled || !output) return;
      try {
        const player = document.querySelector("ytmusic-player #movie_player, #movie_player");
        const media = player?.querySelector("video.html5-main-video, video");
        if (!media || media.readyState < 2 || player.matches(".ad-showing, .ad-interrupting")) {
          detach();
          return;
        }
        const response = player.getPlayerResponse?.();
        const playing = player.getVideoData?.();
        const videoId = playing?.video_id || playing?.videoId;
        if (!videoId || videoId !== response?.videoDetails?.videoId ||
            response.videoDetails.isLive || response.videoDetails.isLiveContent) {
          detach();
          return;
        }

        // Prefer the user's slider setting. getVolume is the host player API,
        // and is only used if the visible control has no readable value.
        const control = document.querySelector("ytmusic-player-bar #volume-slider");
        const controlValue = control?.value ?? control?.getAttribute("aria-valuenow");
        const volume = controlValue == null || controlValue === "" ? player.getVolume?.() : Number(controlValue);
        if (attachedMedia !== media) detach();
        const gain = extraGain(response.playerConfig?.audioConfig?.loudnessDb, media.volume, volume / 100);
        if (gain >= 0.999 || media.muted) detach();
        else if (output.set(media, "level", gain)) attachedMedia = media;
      } catch {
        detach();
      }
    }

    function schedule() {
      if (!enabled || pending !== null) return;
      pending = setTimeout(sync, 16);
    }

    const playEvents = ["playing", "canplay", "timeupdate", "volumechange", "loadedmetadata"];
    function mediaEvent(event) {
      if (event.target instanceof HTMLMediaElement) schedule();
    }

    function unloadMedia(event) {
      if (event.target === attachedMedia) detach();
    }

    return function setEnabled(next) {
      if (enabled === next) return;
      enabled = next;
      for (const name of playEvents) {
        if (enabled) document.addEventListener(name, mediaEvent, true);
        else document.removeEventListener(name, mediaEvent, true);
      }
      for (const name of ["loadstart", "emptied"]) {
        if (enabled) document.addEventListener(name, unloadMedia, true);
        else document.removeEventListener(name, unloadMedia, true);
      }
      if (enabled) schedule();
      else {
        if (pending !== null) clearTimeout(pending);
        pending = null;
        detach();
      }
    };
  }

  const setEnabled = create();
  document.addEventListener("ytm-ux-volume-level", (event) => setEnabled(event.detail === true));
})();
