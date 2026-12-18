(async () => {
  "use strict";
  const storage = (globalThis.browser ?? globalThis.chrome).storage;
  const { key, read } = YTMusicUXPreferences;
  const controls = document.querySelector("fieldset");
  const status = document.querySelector("[role=status]");
  const fields = Array.from(controls.querySelectorAll("input, select"));
  let saved;

  function render() {
    for (const field of fields) {
      if (field.matches("select")) field.value = saved[field.name];
      else field.checked = saved[field.name];
    }
    controls.querySelector("[name=refreshInterval]").disabled = !saved.followedReleases || !saved.autoRefresh;
    controls.querySelector("[name=crossfadeSeconds]").disabled = !saved.crossfade;
    controls.querySelector("[name=autoRefresh]").disabled = !saved.followedReleases;
    controls.querySelector("[name=playlistSearch]").disabled = !saved.followedReleases;
    controls.querySelector("[name=playlistVersions]").disabled = !saved.playlistReview;
    controls.querySelector("[name=playlistReplace]").disabled = !saved.playlistReview;
  }

  function showError(message) {
    status.textContent = message;
    status.hidden = false;
  }

  try {
    saved = read((await storage.local.get(key))[key]);
    render();
    controls.disabled = false;
  } catch {
    showError("Couldn’t load settings. Reopen the extension and try again.");
    return;
  }

  controls.addEventListener("change", async ({ target }) => {
    if (!fields.includes(target)) return;
    controls.disabled = true;
    status.hidden = true;
    const next = { ...saved, [target.name]: target.matches("select") ? target.value : target.checked };
    try {
      await storage.local.set({ [key]: next });
      saved = next;
    } catch {
      showError("Couldn’t save that setting. Try again.");
    } finally {
      render();
      controls.disabled = false;
      if (!target.disabled) target.focus();
    }
  });
})();
