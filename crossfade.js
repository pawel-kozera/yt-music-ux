(() => {
  "use strict";

  const output = globalThis.YTMusicUXMediaGain;
  const endTolerance = 0.55;
  const handoffMs = 2600;
  const preparationLead = 12;

  function install({ getNext, isSelected, getPreview }) {
    if (!output) return;
    let seconds = 0;
    let job = null;
    let attemptedTrack = null;
    const attemptedNext = new Set();
    let timer = null;

    function stop() {
      const previous = job;
      job = null;
      clearInterval(timer);
      timer = null;
      if (!previous) return;
      previous.controller.abort();
      releasePreview(previous);
      output.clear(previous.source, "crossfade");
      if (previous.destination && previous.destination !== previous.source) {
        output.clear(previous.destination, "crossfade");
      }
    }

    function releasePreview(current) {
      const preview = current.preview;
      current.preview = null;
      if (!preview) return;
      preview.pause();
      preview.removeAttribute("src");
      preview.load();
    }

    function loadPreview(current, media) {
      releasePreview(current);
      const format = current.formats.shift();
      if (!format) return stop();

      const preview = media || new Audio();
      current.preview = preview;
      current.loadedAt = performance.now();
      preview.preload = "auto";
      preview.volume = 0;
      preview.addEventListener("error", () => {
        if (job !== current || current.preview !== preview) return;
        if (current.starting) stop();
        else loadPreview(current);
      }, { once: true, signal: current.controller.signal });
      preview.addEventListener("waiting", () => {
        if (job === current && current.preview === preview && current.overlap) stop();
      }, { signal: current.controller.signal });
      preview.src = format.url;
    }

    function prepare(source, id, next) {
      const current = { source, id, next, controller: new AbortController() };
      job = current;
      attemptedNext.add(next);
      getPreview(next, current.controller.signal).then((formats) => {
        if (job !== current) return;
        const media = new Audio();
        const supported = formats.filter(({ mime }) => media.canPlayType(mime));
        const first = supported[0];
        const alternateCodec = supported.find(({ mime }) => mime !== first?.mime);
        current.formats = first ? [first, alternateCodec || supported[1]].filter(Boolean) : [];
        loadPreview(current, media);
      }).catch(() => {
        if (job === current) stop();
      });
    }

    function start(current) {
      current.starting = true;
      current.preview.play().then(() => {
        if (current !== job) return;
        const remaining = current.source.duration - current.source.currentTime;
        if (current.source.paused || current.source.seeking || remaining <= endTolerance ||
            !output.set(current.source, "crossfade", 1)) return stop();
        current.overlap = remaining;
        timer = setInterval(tick, 50);
        tick();
      }).catch(() => {
        if (current === job) stop();
      });
    }

    function handoff(current, media) {
      const { preview } = current;
      if (performance.now() > current.deadline || preview.paused) return stop();
      if (!isSelected(current.next)) return;
      if (current.destination && current.destination !== media) return stop();
      current.destination = media;
      if (!output.set(media, "crossfade", 0)) return stop();
      preview.volume = media.muted ? 0 : media.volume;
      if (media.readyState < 2 || media.paused || !Number.isFinite(media.duration)) return;
      if (Math.abs(media.duration - preview.duration) > 1.5) return stop();
      if (current.seekTime === undefined) {
        const target = preview.currentTime;
        if (target >= media.duration - 0.5 || media.currentTime > target + 0.35) return stop();
        if (Math.abs(media.currentTime - target) <= 0.14) return stop();
        current.seekTime = target;
        media.currentTime = target;
        return;
      }
      if (!media.seeking && Math.abs(media.currentTime - preview.currentTime) < 0.5) stop();
    }

    function tick() {
      if (!seconds) return;
      try {
        const player = document.querySelector("ytmusic-player #movie_player, #movie_player");
        const media = player?.querySelector("video.html5-main-video, video");
        if (!media || player.matches(".ad-showing, .ad-interrupting")) return stop();
        const data = player.getVideoData?.();
        const id = data?.video_id || data?.videoId;
        const details = player.getPlayerResponse?.()?.videoDetails;
        if (details?.isLive || details?.isLiveContent) return stop();
        const reliable = id && details?.videoId === id;
        const current = job;

        const now = performance.now();
        if (current?.overlap && !current.deadline && id !== current.id &&
            current.remaining <= 1.1 && now - current.sampledAt >= (current.remaining - endTolerance) * 1000) {
          current.deadline = now + handoffMs;
        }
        if (current?.deadline && now > current.deadline) return stop();
        if (current && id === current.next && current.overlap && current.deadline) {
          if (reliable) handoff(current, media);
          return;
        }
        if (current && current.id !== id) {
          if (current.deadline && !reliable) return;
          stop();
        }

        if (!reliable) return;
        if (attemptedTrack !== id) {
          attemptedTrack = id;
          attemptedNext.clear();
        }
        const remaining = media.duration - media.currentTime;
        if (job?.overlap) {
          if (job.source !== media || media.seeking || media.playbackRate !== 1 ||
              (!job.deadline && getNext(id) !== job.next)) return stop();
          if (remaining <= endTolerance || media.ended) job.deadline ??= now + handoffMs;
          if ((media.paused && !job.deadline) || job.preview.paused) return stop();
          if (job.deadline && (!Number.isFinite(remaining) || remaining > 1.1)) return;
          job.remaining = remaining;
          job.sampledAt = now;
          const progress = Math.max(0, Math.min(1, 1 - remaining / job.overlap));
          if (!output.set(media, "crossfade", Math.cos(progress * Math.PI / 2))) return stop();
          job.preview.volume = media.muted ? 0 : media.volume * Math.sin(progress * Math.PI / 2);
          return;
        }

        if (media.paused || media.seeking || media.muted || media.volume === 0 ||
            media.playbackRate !== 1 || media.readyState < 2 ||
            !Number.isFinite(media.duration) || media.duration < seconds * 2 ||
            remaining <= endTolerance || remaining > seconds + preparationLead) return stop();
        const next = getNext(id);
        if (job && (job.source !== media || job.next !== next)) stop();
        if (next && !job && !attemptedNext.has(next) && attemptedNext.size < 3) {
          prepare(media, id, next);
        }
        const preview = job?.preview;
        if (!preview || job.starting) return;
        if (job.formats.length && preview.readyState < 2 && now - job.loadedAt > 6000) {
          return loadPreview(job);
        }
        if (remaining <= seconds && preview.readyState >= 3 &&
            Number.isFinite(preview.duration) && preview.duration >= remaining + 1 &&
            preview.buffered.length && preview.buffered.start(0) <= 0.1 &&
            preview.buffered.end(0) >= remaining + 0.25) start(job);
      } catch {
        stop();
      }
    }

    function onMedia(event) {
      const media = event.target;
      if (!(media instanceof HTMLMediaElement)) return;
      if (job && (media === job.source || media === job.destination)) {
        if (event.type === "seeking" && !(job.destination === media && job.seekTime !== undefined &&
            Math.abs(media.currentTime - job.seekTime) < 0.3)) return stop();
        if (event.type === "pause" && !media.ended && !(job.deadline && media.readyState === 0)) return stop();
        if (event.type === "waiting" && job.overlap && !job.deadline) return stop();
        if (event.type === "ended" && media === job.source && job.overlap) {
          job.deadline ??= performance.now() + handoffMs;
        }
      }
      tick();
    }

    function onTrackControl(event) {
      if (event.composedPath().some((node) => node.matches?.(
        ".next-button, .previous-button, .play-pause-button, .ytp-next-button, .ytp-prev-button, " +
        "ytmusic-player-bar #next-button, ytmusic-player-bar #previous-button, ytmusic-player-bar #play-pause-button, " +
        "ytmusic-player-queue ytmusic-player-queue-item, ytmusic-play-button-renderer, " +
        "ytmusic-play-button, ytmusic-responsive-list-item-renderer #play-button"
      ))) stop();
    }

    const events = ["playing", "timeupdate", "loadedmetadata", "seeking", "seeked", "pause", "ended", "ratechange", "waiting"];
    document.addEventListener("ytm-ux-crossfade", ({ detail }) => {
      const next = Number.isInteger(detail) && detail >= 2 && detail <= 12 ? detail : 0;
      if (next === seconds) return;
      stop();
      attemptedTrack = null;
      attemptedNext.clear();
      if (Boolean(next) !== Boolean(seconds)) {
        const listen = next ? "addEventListener" : "removeEventListener";
        for (const event of events) document[listen](event, onMedia, true);
        document[listen]("click", onTrackControl, true);
      }
      seconds = next;
      if (seconds) tick();
    });
  }

  globalThis.YTMusicUXCrossfade = Object.freeze({ install });
})();
