(() => {
  "use strict";

  const transportSelector = "#left-controls, .left-controls, #transport-controls, .transport-controls, .playback-controls";
  const trackSelector = "#middle-controls, .middle-controls, #now-playing, .now-playing, #song-info";
  const utilitySelector = "#right-controls, .right-controls, #right-controls-buttons, .right-controls-buttons";
  const playSelector = "#play-pause-button, .play-pause-button";
  const inlineVolume = "#volume-slider, .volume-slider";
  const nativeVolumes = inlineVolume + ", #expand-volume-slider, .expand-volume-slider";
  const audioPlayer = () => document.querySelector("ytmusic-player #movie_player, #movie_player");
  const query = (node, selector) => node?.querySelector(selector) || node?.shadowRoot?.querySelector(selector);
  const groups = ["transport", "track", "utility"];
  const volumeIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 9v6h4l5 4V5L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>';

  let options = { centre: false, track: "default", volume: false };
  let current;
  let volume;
  let frame;
  let layoutSheet;
  const styledRoots = new WeakSet();
  const suppressedSliders = new Set();
  const resize = new ResizeObserver(schedule);

  function playerParts(bar) {
    const renderer = query(bar, "ytmusic-player-controls-renderer");
    const play = query(renderer, playSelector) || query(bar, playSelector);
    const transport = play?.closest(transportSelector);
    const wrapper = transport?.parentElement;
    const children = Array.from(wrapper?.children || []);
    const track = children.find((element) => element.matches(trackSelector));
    const utility = children.find((element) => element.matches(utilitySelector));
    return { bar, play, transport, track, utility, wrapper, renderer };
  }

  function styleRoot(node) {
    const root = node?.getRootNode();
    if (!root || styledRoots.has(root)) return;
    if (!layoutSheet) {
      layoutSheet = new CSSStyleSheet();
      layoutSheet.replaceSync(`
        [data-ytm-ux-player-layout] {
          display: grid !important;
          grid-template-columns: minmax(0, 1fr) max-content minmax(0, 1fr);
          align-items: center;
          reading-flow: grid-rows;
          column-gap: max(8px, var(--ytm-ux-play-offset, 0px), calc(0px - var(--ytm-ux-play-offset, 0px)));
        }
        [data-ytm-ux-player-layout="edge-left"] { grid-template-columns: minmax(0, 34%) max-content minmax(0, 1fr); }
        [data-ytm-ux-player-layout="edge-right"] { grid-template-columns: max-content minmax(0, 1fr) minmax(0, 1fr); }
        [data-ytm-ux-player-layout] > [data-ytm-ux-player-part] {
          grid-row: 1;
          position: relative !important;
          inset: auto !important;
          transform: none !important;
          min-width: 0 !important;
          max-width: 100%;
          margin-inline: 0 !important;
        }
        [data-ytm-ux-player-layout] > [data-ytm-ux-player-part="transport"] { grid-column: 2; justify-self: center; }
        [data-ytm-ux-player-layout^="centre"] > [data-ytm-ux-player-part="transport"] {
          transform: translateX(var(--ytm-ux-play-offset, 0px)) !important;
        }
        [data-ytm-ux-player-layout="edge-right"] > [data-ytm-ux-player-part="transport"] { grid-column: 1; }
        [data-ytm-ux-player-layout] > [data-ytm-ux-player-part="track"] { grid-column: 1; justify-self: start; }
        [data-ytm-ux-player-layout$="right"] > [data-ytm-ux-player-part="track"] { grid-column: 3; justify-self: end; }
        [data-ytm-ux-player-layout] > [data-ytm-ux-player-part="utility"] { grid-column: 3; justify-self: end; }
        [data-ytm-ux-player-layout="centre-right"] > [data-ytm-ux-player-part="utility"] { grid-column: 1; justify-self: start; }
        [data-ytm-ux-player-layout="edge-right"] > [data-ytm-ux-player-part="utility"] { grid-column: 2; justify-self: end; }
        [data-ytm-ux-inline-volume-hidden] { display: none !important; }
        .ytm-ux-player-volume {
          display: inline-flex;
          flex: 0 0 auto;
          align-items: center;
          gap: 4px;
          margin-inline: 4px 8px;
          color: var(--ytmusic-text-primary, #f1f1f1);
        }
        .ytm-ux-player-volume svg { width: 18px; height: 18px; flex: none; pointer-events: none; }
        .ytm-ux-player-volume input {
          appearance: none;
          width: clamp(38px, 6vw, 92px);
          height: 32px;
          padding: 0;
          margin: 0;
          background: transparent;
          cursor: pointer;
        }
        .ytm-ux-player-volume input::-webkit-slider-runnable-track {
          height: 3px;
          border-radius: 4px;
          background: linear-gradient(to right, currentColor var(--ytm-ux-volume-value, 0%), #ffffff45 0);
        }
        .ytm-ux-player-volume input::-webkit-slider-thumb {
          appearance: none;
          width: 10px;
          height: 10px;
          margin-top: -3.5px;
          border-radius: 50%;
          background: currentColor;
        }
        .ytm-ux-player-volume input:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
        .ytm-ux-player-volume input:disabled { opacity: .5; cursor: default; }
        .ytm-ux-player-volume.floating {
          position: fixed;
          right: 12px;
          bottom: calc(var(--ytmusic-player-bar-height, 64px) + 8px);
          z-index: 2;
          padding: 0 8px;
          margin: 0;
          border-radius: 16px;
          background: var(--ytmusic-player-bar-background, #212121);
        }
        @media (forced-colors: active) {
          .ytm-ux-player-volume input { appearance: auto; }
        }
      `);
    }
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, layoutSheet];
    styledRoots.add(root);
  }

  function restoreSliders() {
    for (const slider of suppressedSliders) slider.removeAttribute("data-ytm-ux-inline-volume-hidden");
    suppressedSliders.clear();
  }

  function clearLayout() {
    if (!current) return;
    current.wrapper?.removeAttribute("data-ytm-ux-player-layout");
    current.wrapper?.style.removeProperty("--ytm-ux-play-offset");
    for (const group of groups) current[group]?.removeAttribute("data-ytm-ux-player-part");
    restoreSliders();
    current = null;
    volume?.remove();
    resize.disconnect();
  }

  function schedule() {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      sync();
    });
  }

  function nativeSliderList() {
    const roots = [current?.bar, current?.bar?.shadowRoot, current?.renderer?.shadowRoot];
    const sliders = new Set();
    for (const root of roots) {
      for (const slider of root?.querySelectorAll(nativeVolumes) || []) sliders.add(slider);
    }
    return sliders;
  }

  function volumeValue(value) {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 && number <= 100 ? number : null;
  }

  function syncVolume() {
    if (!volume?.isConnected) return;
    const player = audioPlayer();
    const sliders = [...nativeSliderList()];
    const inline = sliders.filter((slider) => slider.matches(inlineVolume) &&
      !slider.closest("#expanding-menu, ytmusic-player-expanding-menu"));
    const native = [...inline, ...sliders]
      .map((slider) => volumeValue(slider.value ?? slider.getAttribute("aria-valuenow")))
      .find((value) => value !== null);
    const level = native ?? volumeValue(player?.getVolume?.());
    const input = volume.querySelector("input");
    input.disabled = level === null || !(typeof current?.bar.updateVolume === "function" ||
      typeof player?.setVolume === "function");
    const muted = player?.isMuted?.() ?? player?.querySelector("video")?.muted ?? false;
    for (const slider of suppressedSliders) {
      if (!input.disabled && inline.includes(slider)) continue;
      slider.removeAttribute("data-ytm-ux-inline-volume-hidden");
      suppressedSliders.delete(slider);
    }
    if (!input.disabled) {
      for (const slider of inline) {
        if (suppressedSliders.has(slider)) continue;
        styleRoot(slider);
        slider.setAttribute("data-ytm-ux-inline-volume-hidden", "");
        suppressedSliders.add(slider);
      }
    }
    if (level === null) return;
    input.value = muted ? "0" : String(level);
    input.setAttribute("aria-valuetext", muted ? "Muted" : `${input.value}%`);
    volume.style.setProperty("--ytm-ux-volume-value", `${input.value}%`);
  }

  function writeVolume(event) {
    const value = volumeValue(event.target.value);
    const player = audioPlayer();
    const bar = current?.bar;
    if (value === null || !bar) return;
    if (value > 0 && player?.isMuted?.()) player.unMute?.();
    if (typeof bar.updateVolume === "function") bar.updateVolume(value);
    else player?.setVolume?.(value);
    for (const slider of nativeSliderList()) {
      if (slider.value !== value && slider.value !== String(value)) slider.value = value;
    }
    syncVolume();
  }

  function mountVolume(parts) {
    if (!options.volume || !parts.bar.getClientRects().length || getComputedStyle(parts.bar).visibility === "hidden") {
      volume?.remove();
      restoreSliders();
      return;
    }
    const utility = parts.utility || query(parts.renderer, utilitySelector) || query(parts.bar, utilitySelector);
    const row = query(utility, "#right-controls-buttons, .right-controls-buttons");
    const visible = (node) => node?.getClientRects().length && getComputedStyle(node).visibility === "visible";
    const inlineHost = parts.bar.getBoundingClientRect().width >= 520 ?
      (visible(row) ? row : visible(utility) ? utility : null) : null;
    const host = inlineHost || parts.bar;

    if (!volume) {
      volume = document.createElement("label");
      volume.className = "ytm-ux-player-volume";
      volume.dataset.ytmUxPlayerVolume = "";
      volume.innerHTML = `${volumeIcon}<input type="range" min="0" max="100" step="1" value="0" aria-label="Volume" title="Volume" disabled>`;
      volume.querySelector("input").addEventListener("input", writeVolume);
      volume.addEventListener("click", (event) => event.stopPropagation());
      volume.addEventListener("keydown", (event) => {
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) {
          event.stopPropagation();
        }
      });
    }
    styleRoot(host);
    volume.classList.toggle("floating", !inlineHost);
    if (volume.parentElement !== host) host.prepend(volume);
    syncVolume();
  }

  function setLayout(parts) {
    const { wrapper, play, transport, track, utility } = parts;
    if (!wrapper || !play || !transport || !track || !utility) return;
    const requested = options.centre || options.track !== "default";
    // Only replace the layout of a recognisable three-group desktop bar.
    // Native controls, listeners and the seek bar stay in their original DOM.
    const minWidth = options.volume ? 800 : 680;
    if (!requested || wrapper.getBoundingClientRect().width < minWidth || !play.getClientRects().length ||
        Array.from(wrapper.children).some((child) =>
          child !== transport && child !== track && child !== utility &&
          child.getClientRects().length && !["absolute", "fixed"].includes(getComputedStyle(child).position))) {
      wrapper.removeAttribute("data-ytm-ux-player-layout");
      wrapper.style.removeProperty("--ytm-ux-play-offset");
      return;
    }
    styleRoot(wrapper);
    for (const group of groups) parts[group].setAttribute("data-ytm-ux-player-part", group);
    const layout = `${options.centre ? "centre" : "edge"}-${options.track === "right" ? "right" : "left"}`;
    wrapper.setAttribute("data-ytm-ux-player-layout", layout);
    if (!options.centre) {
      wrapper.style.removeProperty("--ytm-ux-play-offset");
      return;
    }
    const playBox = play.getBoundingClientRect();
    const transportBox = transport.getBoundingClientRect();
    const offset = transportBox.left + transportBox.width / 2 - (playBox.left + playBox.width / 2);
    if (Number.isFinite(offset)) wrapper.style.setProperty("--ytm-ux-play-offset", `${Math.round(offset)}px`);
  }

  function sync() {
    if (!options.centre && options.track === "default" && !options.volume) {
      clearLayout();
      return;
    }
    const bars = Array.from(document.querySelectorAll("ytmusic-player-bar"));
    const bar = bars.find((candidate) => candidate.getClientRects().length) || bars[0];
    if (!bar) return clearLayout();
    const parts = playerParts(bar);
    if (!current || Object.keys(parts).some((key) => current[key] !== parts[key])) {
      clearLayout();
      current = parts;
      resize.observe(bar);
      if (parts.wrapper && parts.wrapper !== bar) resize.observe(parts.wrapper);
      if (parts.transport) resize.observe(parts.transport);
      if (parts.utility) resize.observe(parts.utility);
    }

    mountVolume(parts);
    setLayout(parts);
  }

  document.addEventListener("ytm-ux-player-layout", (event) => {
    if (typeof event.detail !== "string") return;
    let detail;
    try {
      detail = JSON.parse(event.detail);
    } catch {
      return;
    }
    options = {
      centre: detail?.centre === true,
      track: ["left", "right"].includes(detail?.track) ? detail.track : "default",
      volume: detail?.volume === true,
    };
    schedule();
  });
  document.addEventListener("ytm-ux-resolve-player-layout", schedule);
  for (const event of ["volumechange", "value-changed", "playing", "loadedmetadata"]) {
    document.addEventListener(event, (e) => {
      if (!options.volume || !current) return;
      if (e.target instanceof HTMLMediaElement || e.target.matches?.(nativeVolumes)) syncVolume();
    }, true);
  }
})();
