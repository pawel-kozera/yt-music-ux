(() => {
  "use strict";
  const entrySelector = "ytmusic-guide-entry-renderer, ytmusic-mini-guide-entry-renderer, ytmusic-guide-navigation-item-renderer";

  function child(entry, selector) {
    return entry.querySelector(selector) || entry.shadowRoot?.querySelector(selector);
  }

  function navigationKind(entry) {
    const data = entry.data || entry.__data?.data || {};
    const endpoint = data.navigationEndpoint || data.endpoint || data.command;
    const browseId = endpoint?.browseEndpoint?.browseId;
    if (browseId === "FEmusic_explore") return "explore";
    const icon = data.icon?.iconType || child(entry, "yt-icon")?.getAttribute("icon") || "";
    const iconName = icon.split(":").at(-1).toUpperCase().replaceAll("-", "_");
    if (["EXPLORE", "EXPLORE_OUTLINE"].includes(iconName)) return "explore";
    if (["MUSIC_PREMIUM", "YOUTUBE_PREMIUM", "UPGRADE"].includes(iconName)) return "upgrade";

    const link = entry.matches("a[href]") ? entry : child(entry, "a[href]");
    const href = link?.getAttribute("href") || endpoint?.commandMetadata?.webCommandMetadata?.url ||
      endpoint?.urlEndpoint?.url;
    if (href && URL.canParse(href, location.origin)) {
      const url = new URL(href, location.origin);
      const path = url.pathname.replace(/\/$/, "");
      if (url.origin === location.origin && ["/explore", "/browse/FEmusic_explore"].includes(path)) return "explore";
      if (["music.youtube.com", "www.youtube.com", "youtube.com"].includes(url.hostname) &&
          ["/premium", "/music_premium"].includes(path)) return "upgrade";
    }

    const title = child(entry, ".title, #title, yt-formatted-string");
    const dataTitle = data.title?.simpleText || data.title?.runs?.map((run) => run.text).join("");
    const labels = [entry.getAttribute("aria-label"), link?.getAttribute("aria-label"),
      title?.textContent, dataTitle, link?.textContent, entry.textContent]
      .map((text) => (text || "").trim().toLowerCase());
    if (labels.some((label) => ["explore", "open explore", "go to explore"].includes(label))) return "explore";
    if (labels.some((label) => ["upgrade", "music premium", "upgrade to premium", "get music premium"].includes(label))) {
      return "upgrade";
    }
    return "";
  }

  document.addEventListener("ytm-ux-sync-navigation", () => {
    if (!document.body?.matches("[data-ytm-ux-hide-explore], [data-ytm-ux-hide-upgrade]")) return;
    const candidates = new Set(document.querySelectorAll(entrySelector));
    for (const link of document.querySelectorAll(
      'ytmusic-guide-renderer :is(a, [role="link"]), ytmusic-mini-guide-renderer :is(a, [role="link"]), ' +
      '#mini-guide :is(a, [role="link"]), ytmusic-nav-bar a[href*="premium"]'
    )) {
      if (!link.closest(entrySelector) && !link.closest("[data-ytm-fr-entry]")) candidates.add(link);
    }
    for (const entry of candidates) {
      const kind = navigationKind(entry);
      if (!kind) entry.removeAttribute("data-ytm-ux-nav-item");
      else if (entry.getAttribute("data-ytm-ux-nav-item") !== kind) {
        entry.setAttribute("data-ytm-ux-nav-item", kind);
      }
    }
  });
})();
