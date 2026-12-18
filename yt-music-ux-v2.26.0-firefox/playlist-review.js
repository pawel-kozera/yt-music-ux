(() => {
  "use strict";

  function playlistIdFor(url) {
    const id = url.pathname === "/playlist" ? url.searchParams.get("list") :
      url.pathname.match(/^\/browse\/VL([^/]+)$/)?.[1];
    return /^PL[\w-]+$/.test(id || "") ? id : null;
  }

  function appendText(parent, tag, text, className) {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }

  function durationLabel(total) {
    const seconds = String(total % 60).padStart(2, "0");
    const minutes = Math.floor(total / 60);
    if (minutes < 60) return `${minutes}:${seconds}`;
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${seconds}`;
  }

  function create({ rpc, icon, friendly }) {
    let currentId;
    let versionsEnabled = true;
    let replacementsEnabled = false;
    let replacementContext;
    let confirmation;
    let replacing = false;
    let savingCopy = false;
    let copyEditor;
    let destinationRequest;
    let controller;
    let lookup;
    let dialog;
    let trigger;
    let fallback;
    let status;
    let title;
    let results;
    let closeButton;

    function updateCloseButton() {
      if (closeButton) closeButton.disabled = savingCopy || replacing;
    }

    function reviewError(error, fallback) {
      const message = friendly(error);
      return /^(?:HTTP \d{3}|Failed to fetch|NetworkError|Load failed|Permission denied|Not allowed to define cross-origin|Invalid extension|Unknown method|queue_unavailable)/i
        .test(message) ? fallback : message;
    }

    function close() {
      destinationRequest?.abort();
      destinationRequest = null;
      copyEditor?.dispose();
      copyEditor = null;
      dialog?.classList.remove("ytm-ux-copy-open");
      confirmation?.remove();
      confirmation = null;
      lookup?.controller.abort();
      lookup = null;
      controller?.abort();
      controller = null;
      replacementContext = null;
      if (dialog?.open) dialog.close();
    }

    function reset() {
      close();
      trigger?.remove();
      fallback?.remove();
    }

    function ensureDialog() {
      if (dialog) return;
      dialog = document.createElement("dialog");
      dialog.className = "ytm-fr-dialog ytm-ux-review";
      dialog.setAttribute("aria-labelledby", "ytm-ux-review-title");
      dialog.innerHTML = `
        <header class="ytm-fr-dialog-head">
          <h2 id="ytm-ux-review-title">Review playlist</h2>
          <button class="ytm-fr-btn icon" type="button" aria-label="Close">${icon("close")}</button>
        </header>
        <p class="ytm-ux-review-status" role="status"></p>
        <div class="ytm-ux-review-results"></div>`;
      title = dialog.querySelector("h2");
      status = dialog.querySelector("[role=status]");
      results = dialog.querySelector(".ytm-ux-review-results");
      closeButton = dialog.querySelector("button");
      closeButton.addEventListener("click", close);
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        if (!savingCopy && !replacing) close();
      });
      dialog.addEventListener("close", () => trigger?.focus({ preventScroll: true }));
      document.body.append(dialog);
    }

    function confirmReplacement(parent, source, match) {
      if (replacing || savingCopy || !replacementsEnabled || !replacementContext) return;
      const { accountKey } = replacementContext;
      const playlistId = currentId;
      confirmation?.remove();
      const box = appendText(parent, "div", "", "ytm-ux-replace-confirm");
      confirmation = box;
      appendText(box, "strong", `Replace row ${source.position}?`);
      appendText(box, "p", `${source.title} → ${match.title}`);
      const actions = appendText(box, "div", "", "ytm-fr-dialog-actions");
      const cancel = appendText(actions, "button", "Cancel", "ytm-fr-btn");
      cancel.type = "button";
      cancel.addEventListener("click", () => {
        box.remove();
        confirmation = null;
        parent.querySelector(".ytm-ux-replace-button")?.focus();
      });
      const confirm = appendText(actions, "button", "Replace", "ytm-fr-btn primary");
      confirm.type = "button";
      cancel.focus();
      confirm.addEventListener("click", async () => {
        if (replacing || savingCopy || !replacementsEnabled || currentId !== playlistId) return;
        replacing = true;
        updateCloseButton();
        actions.remove();
        const feedback = appendText(box, "p", "Checking the playlist…");
        feedback.setAttribute("role", "status");
        let message;
        try {
          const result = await rpc("replaceTrack", { playlistId, source, candidateId: match.videoId, accountKey }, {
            timeout: 120000,
            onProgress: ({ text }) => { feedback.textContent = text; },
          });
          message = `Track replaced in position ${result.position}.`;
        } catch (error) {
          message = reviewError(error, "Couldn’t finish replacing the track. Check the playlist before trying again.");
        } finally {
          replacing = false;
          updateCloseButton();
        }
        if (!box.isConnected || currentId !== playlistId || !dialog.open) return;
        replacementContext = null;
        confirmation = null;
        status.textContent = message;
        results.replaceChildren();
        const again = appendText(results, "button", "Review again", "ytm-fr-btn");
        again.type = "button";
        again.addEventListener("click", open);
        again.focus();
      });
    }

    function addCatalogueLookup(parent, row) {
      if (!row.artist?.trim() || row.title === "Unknown track") return;
      const button = appendText(parent, "button", "Find versions", "ytm-fr-btn ytm-ux-lookup-button");
      button.type = "button";
      const panel = appendText(parent, "div", "", "ytm-ux-lookup-panel");
      button.addEventListener("click", async () => {
        if (lookup?.panel === panel || replacing) return;
        confirmation?.remove();
        confirmation = null;
        if (lookup) {
          lookup.controller.abort();
          lookup.panel.replaceChildren();
        }
        const controller = new AbortController();
        lookup = { panel, controller };
        panel.replaceChildren();
        const feedback = appendText(panel, "p", "Searching YouTube Music…", "ytm-ux-review-status");
        feedback.setAttribute("role", "status");
        try {
          const matches = await rpc("findVersions", { source: row }, {
            signal: controller.signal,
            timeout: 25000,
          });
          if (lookup?.controller !== controller) return;
          feedback.textContent = matches.length ? `${matches.length} possible matches` : "No close matches found.";
          if (!matches.length) return;
          const list = appendText(panel, "ul", "", "ytm-ux-review-list");
          for (const match of matches) {
            const item = appendText(list, "li", "");
            const link = appendText(item, "a", match.title, "ytm-ux-lookup-link");
            link.href = `/watch?v=${encodeURIComponent(match.videoId)}`;
            link.target = "_blank";
            link.rel = "noopener";
            link.setAttribute("aria-label", `Open ${match.title} in a new tab`);
            const evidence = [match.sameArtistId ? "Same artist listing" : "Same artist name"];
            if (match.format) evidence.push(match.format);
            if (match.version) evidence.push(match.version);
            else if (!match.sameEdition) evidence.push("No version label");
            if (Number.isFinite(match.duration)) evidence.push(durationLabel(match.duration));
            if (Number.isFinite(match.secondsApart) && match.secondsApart > 0) {
              evidence.push(`${match.secondsApart} sec difference`);
            }
            appendText(item, "span", evidence.join(" · "));
            if (replacementsEnabled && replacementContext && row.entryId) {
              const replace = appendText(item, "button", "Replace…", "ytm-fr-btn ytm-ux-replace-button");
              replace.type = "button";
              replace.setAttribute("aria-label", `Replace row ${row.position} with ${match.title}`);
              replace.addEventListener("click", () => confirmReplacement(item, row, match));
            }
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            feedback.textContent = reviewError(error, "Couldn’t look up versions. Try again.");
          }
        } finally {
          if (lookup?.controller === controller) lookup = null;
        }
      });
    }

    function renderVersions(versions) {
      appendText(results, "h3", `Possible versions · ${versions.matches.length}`);
      if (!versions.matches.length) {
        appendText(results, "p", versions.comparable > 1 ?
          "No possible versions found among tracks with matching titles and artist details." :
          "Too few tracks had title and artist details to compare.", "ytm-ux-review-empty");
        return;
      }
      for (const group of versions.matches) {
        const section = appendText(results, "details", "", "ytm-ux-version-group");
        const summary = appendText(section, "summary", "");
        appendText(summary, "strong", group.title);
        appendText(summary, "span", `${group.artist} · ${group.tracks.length} versions`);
        const evidence = [
          "Matching base title",
          group.artistId ? "Same artist listing" : "Same artist name",
        ];
        if (group.distinctEditions) evidence.push("Version labels differ");
        if (group.distinctFormats) evidence.push("Audio and video");
        if (group.closeDuration) evidence.push("Some durations within 3 sec");
        appendText(section, "p", evidence.join(" · "), "ytm-ux-version-evidence");
        const list = appendText(section, "ul", "", "ytm-ux-review-list");
        for (const row of group.tracks) {
          const item = appendText(list, "li", "");
          appendText(item, "strong", row.title);
          const details = [`Row ${row.position}`];
          if (row.version) details.push(row.version);
          if (row.format && !row.version.toLowerCase().includes(row.format.toLowerCase())) details.push(row.format);
          if (Number.isFinite(row.duration)) details.push(durationLabel(row.duration));
          if (row.unavailable) details.push("Unavailable");
          appendText(item, "span", details.join(" · "));
          addCatalogueLookup(item, row);
        }
      }
    }

    function chooseDestination({ panel, playlistId, accountKey, trackCount, cancel, confirm }) {
      const request = new AbortController();
      destinationRequest?.abort();
      destinationRequest = request;
      appendText(panel, "h4", "Add to playlist");
      const label = appendText(panel, "label", "Find a playlist");
      const search = appendText(label, "input", "");
      search.type = "search";
      search.placeholder = "Search playlists";
      const status = appendText(panel, "p", "Loading playlists…");
      status.setAttribute("role", "status");
      const list = appendText(panel, "div", "", "ytm-ux-bulk-destinations");
      const actions = appendText(panel, "div", "", "ytm-fr-dialog-actions");
      const back = appendText(actions, "button", "Back", "ytm-fr-btn");
      back.type = "button";
      back.addEventListener("click", () => { request.abort(); cancel(); });
      const add = appendText(actions, "button", `Add ${trackCount} selected`, "ytm-fr-btn primary");
      add.type = "button";
      add.disabled = true;
      let destination;
      add.addEventListener("click", () => {
        if (!destination || request.signal.aborted) return;
        confirm(destination);
      });

      const key = (value) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase().trim();
      search.focus();
      rpc("playlists", { accountKey }, {
        signal: request.signal, timeout: 60000,
        onProgress: ({ done }) => { if (done) status.textContent = `Loading playlists… ${done} found`; },
      }).then(({ items, incomplete }) => {
        if (request.signal.aborted) return;
        const available = items.filter((item) => /^PL[\w-]+$/.test(item.id) && item.id !== playlistId);
        function render() {
          const matches = available.filter((item) => key(item.title).includes(key(search.value)));
          list.replaceChildren();
          if (destination && !matches.some((item) => item.id === destination.id)) {
            destination = null;
            add.disabled = true;
          }
          status.textContent = (matches.length ? "Choose a playlist you own." :
            search.value.trim() ? "No matching playlists." : "No other playlists found.") +
            (incomplete ? " Some playlists couldn’t be loaded." : "");
          for (const playlist of matches) {
            const row = appendText(list, "label", "", "ytm-ux-bulk-destination");
            const radio = appendText(row, "input", "");
            radio.type = "radio";
            radio.name = "ytm-ux-destination";
            radio.checked = destination?.id === playlist.id;
            appendText(row, "span", playlist.title);
            radio.addEventListener("change", () => {
              destination = playlist;
              add.disabled = false;
            });
          }
        }
        search.addEventListener("input", render);
        render();
      }).catch((error) => {
        if (!request.signal.aborted) {
          status.textContent = reviewError(error, "Couldn’t load your playlists. Go back and try again.");
        }
      });
    }

    function addCleanedCopy(preview, accountKey) {
      const region = appendText(results, "div", "", "ytm-ux-copy-region");
      const button = appendText(region, "button", "Save cleaned copy", "ytm-fr-btn");
      button.type = "button";
      button.addEventListener("click", () => {
        if (savingCopy || replacing || region.querySelector("form")) return;
        const playlistId = currentId;
        button.hidden = true;
        const form = appendText(region, "form", "", "ytm-ux-copy-form");
        appendText(form, "h3", "Save cleaned copy");
        const summary = appendText(form, "p", "", "ytm-ux-copy-summary");
        summary.setAttribute("role", "status");
        dialog.classList.add("ytm-ux-copy-open");
        const editorHost = appendText(form, "fieldset", "", "ytm-ux-copy-editor");

        const label = appendText(form, "label", "Playlist name");
        const name = appendText(label, "input", "");
        name.type = "text";
        name.maxLength = 150;
        name.value = preview.title;
        name.required = true;
        const actions = appendText(form, "div", "", "ytm-fr-dialog-actions");
        const cancel = appendText(actions, "button", "Cancel", "ytm-fr-btn");
        cancel.type = "button";
        const save = appendText(actions, "button", "Create private copy", "ytm-fr-btn primary");
        save.type = "submit";
        const addSelected = appendText(actions, "button", "Add selected to playlist", "ytm-fr-btn");
        addSelected.type = "button";
        let trackCount = 0;
        let destinationPanel;
        copyEditor = YTMusicUXCopyEditor.create({
          root: editorHost, rows: preview.rows, rpc, friendly, durationLabel,
          update: ({ kept, swapped, omitted, selectedTracks }) => {
            summary.textContent = [
              `${kept} in copy`,
              omitted ? `${omitted} omitted` : "",
              swapped ? `${swapped} replaced with audio` : "",
            ].filter(Boolean).join(" · ");
            trackCount = selectedTracks;
            save.disabled = !kept;
            addSelected.disabled = !selectedTracks;
          },
        });
        cancel.addEventListener("click", () => {
          copyEditor?.dispose();
          copyEditor = null;
          dialog.classList.remove("ytm-ux-copy-open");
          form.remove();
          button.hidden = false;
          button.focus();
        });
        addSelected.addEventListener("click", () => {
          if (savingCopy || replacing || !trackCount || destinationPanel) return;
          const positions = copyEditor.selection();
          const changes = copyEditor.changes();
          destinationPanel = appendText(form, "div", "", "ytm-ux-bulk-panel");
          editorHost.disabled = true;
          actions.hidden = true;
          const restoreEditor = () => {
            destinationPanel.remove();
            destinationPanel = null;
            editorHost.disabled = false;
            actions.hidden = false;
            addSelected.focus();
          };
          chooseDestination({
            panel: destinationPanel, playlistId, accountKey, trackCount, cancel: restoreEditor,
            confirm: async (destination) => {
              if (savingCopy || replacing || currentId !== playlistId) return;
              savingCopy = true;
              updateCloseButton();
              const panel = destinationPanel;
              panel.replaceChildren();
              const feedback = appendText(panel, "p", "Checking the playlists…");
              feedback.setAttribute("role", "status");
              try {
                const result = await rpc("addSelectedTracks", {
                  playlistId, destinationId: destination.id, accountKey,
                  fingerprint: preview.fingerprint, positions, changes,
                }, { timeout: 120000, onProgress: ({ text }) => { feedback.textContent = text; } });
                if (!panel.isConnected || !dialog.open) return;
                feedback.textContent = result.added === null
                  ? `Open ${destination.title} to see which tracks were added.`
                  : `${result.added} ${result.added === 1 ? "track" : "tracks"} added to ${destination.title}.`;
                const details = [
                  [result.skipped.existing, "already there"], [result.skipped.repeats, "repeated selection"],
                  [result.skipped.omitted, "omitted"], [result.remaining, "not sent"],
                  [result.added !== null ? result.unconfirmed : 0, "missing from playlist"],
                ].filter(([count]) => count).map(([count, label]) => `${count} ${label}`);
                if (details.length) appendText(panel, "p", details.join(" · ") + ".");
                const link = appendText(panel, "a", "Open playlist", "ytm-fr-btn ytm-ux-copy-link");
                link.href = `/playlist?list=${encodeURIComponent(destination.id)}`;
                link.target = "_blank";
                link.rel = "noopener";
                link.focus();
              } catch (error) {
                if (!panel.isConnected || !dialog.open) return;
                feedback.textContent = reviewError(error, "Couldn’t finish adding tracks. Check the playlist before trying again.");
              } finally {
                savingCopy = false;
                updateCloseButton();
              }
              if (!panel.isConnected || !dialog.open) return;
              const back = appendText(panel, "button", "Back to selection", "ytm-fr-btn");
              back.type = "button";
              back.addEventListener("click", restoreEditor);
              if (!panel.querySelector("a")) back.focus();
            },
          });
          destinationPanel.scrollIntoView({ block: "nearest" });
        });
        name.focus();
        name.select();
        name.addEventListener("input", () => name.setCustomValidity(""));
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          if (savingCopy || replacing || destinationPanel || currentId !== playlistId) return;
          const title = name.value.trim();
          if (!title) {
            name.setCustomValidity("Enter a playlist name.");
            name.reportValidity();
            return;
          }
          const changes = copyEditor.changes();
          copyEditor.dispose();
          copyEditor = null;
          savingCopy = true;
          updateCloseButton();
          name.disabled = true;
          editorHost.disabled = true;
          actions.remove();
          const feedback = appendText(form, "p", "Checking the original playlist…");
          feedback.setAttribute("role", "status");
          try {
            const copied = await rpc("saveCleanedCopy", {
              playlistId, accountKey, fingerprint: preview.fingerprint, title, changes,
            }, { timeout: 120000, onProgress: ({ text }) => { feedback.textContent = text; } });
            if (!region.isConnected || !dialog.open || currentId !== playlistId) return;
            region.replaceChildren();
            dialog.classList.remove("ytm-ux-copy-open");
            const summary = appendText(region, "p", copied.verified ?
              `Private copy saved · ${copied.count} ${copied.count === 1 ? "track" : "tracks"}` :
              "Private copy created. Open it to check the tracks and their order.");
            summary.setAttribute("role", "status");
            const link = appendText(region, "a", "Open copy", "ytm-fr-btn ytm-ux-copy-link");
            link.href = `/playlist?list=${encodeURIComponent(copied.playlistId)}`;
            link.target = "_blank";
            link.rel = "noopener";
            link.focus();
          } catch (error) {
            if (!region.isConnected || !dialog.open || currentId !== playlistId) return;
            region.replaceChildren();
            dialog.classList.remove("ytm-ux-copy-open");
            const message = appendText(region, "p", reviewError(error, "Couldn’t finish saving the copy. Check Library before trying again."));
            message.setAttribute("role", "status");
            const again = appendText(region, "button", "Review again", "ytm-fr-btn");
            again.type = "button";
            again.addEventListener("click", open);
            again.focus();
          } finally {
            savingCopy = false;
            updateCloseButton();
          }
        });
      });
    }

    function renderReport(report) {
      replacementContext = report.canReplace ? { accountKey: report.accountKey } : null;
      if (!report.eligible) {
        status.textContent = "YouTube Music couldn’t read this playlist.";
        return;
      }
      if (report.title) title.textContent = report.title;
      status.textContent = `${report.checked} ${report.checked === 1 ? "track" : "tracks"} checked` +
        (report.skipped ? ` · ${report.skipped} couldn’t be checked` : "");
      if (report.incomplete) {
        const notice = appendText(results, "div", "", "ytm-ux-review-notice");
        appendText(notice, "p", "Some tracks couldn’t be loaded. Retry the review before making a copy.");
        const retry = appendText(notice, "button", "Retry review", "ytm-fr-btn");
        retry.type = "button";
        retry.addEventListener("click", open);
      }
      if (report.cleanedCopy) addCleanedCopy(report.cleanedCopy, report.accountKey);
      if (!report.repeats.length && !report.unavailable.length && !report.versions?.matches.length) {
        appendText(results, "p",
          !report.checked && !report.skipped && !report.incomplete ? "This playlist is empty." :
            report.checked ? "No duplicates or unavailable tracks in this review." :
              "No tracks could be checked.", "ytm-ux-review-empty");
      }

      if (report.repeats.length) {
        appendText(results, "h3", `Exact repeats · ${report.repeats.length}`);
        const list = appendText(results, "ul", "", "ytm-ux-review-list");
        for (const group of report.repeats) {
          const item = appendText(list, "li", "");
          appendText(item, "strong", group[0].title);
          if (group[0].byline) appendText(item, "span", group[0].byline);
          const positions = group.slice(0, 12).map((row) => row.position).join(", ");
          appendText(item, "span", `Rows ${positions}${group.length > 12 ? ` and ${group.length - 12} more` : ""}`);
        }
      }
      if (report.unavailable.length) {
        appendText(results, "h3", `Unavailable · ${report.unavailable.length}`);
        const list = appendText(results, "ul", "", "ytm-ux-review-list");
        for (const row of report.unavailable) {
          const item = appendText(list, "li", "");
          appendText(item, "strong", row.title);
          appendText(item, "span", row.byline ? `Row ${row.position} · ${row.byline}` : `Row ${row.position}`);
          addCatalogueLookup(item, row);
        }
      }
      if (report.versions && report.checked > 0) renderVersions(report.versions);
    }

    async function open() {
      if (controller || replacing || savingCopy || !currentId) return;
      const id = currentId;
      destinationRequest?.abort();
      destinationRequest = null;
      replacementContext = null;
      copyEditor?.dispose();
      copyEditor = null;
      dialog?.classList.remove("ytm-ux-copy-open");
      confirmation = null;
      const request = new AbortController();
      controller = request;
      ensureDialog();
      lookup?.controller.abort();
      lookup = null;
      results.replaceChildren();
      title.textContent = "Review playlist";
      status.textContent = "Checking playlist…";
      if (!dialog.open) dialog.showModal();
      else dialog.querySelector("header button").focus({ preventScroll: true });
      try {
        const report = await rpc("reviewPlaylist", { playlistId: id, includeVersions: versionsEnabled }, {
          signal: request.signal,
          timeout: 60000,
          onProgress: ({ done }) => {
            if (controller === request && done) status.textContent = `Checking playlist… ${done} tracks`;
          },
        });
        if (controller === request) renderReport(report);
      } catch (error) {
        if (controller === request && !request.signal.aborted) {
          status.textContent = reviewError(error, "Couldn’t read this playlist. Try again.");
          const retry = appendText(results, "button", "Try again", "ytm-fr-btn");
          retry.type = "button";
          retry.addEventListener("click", open);
        }
      } finally {
        if (controller === request) controller = null;
      }
    }

    function sync(enabled, includeVersions = true, allowReplacements = false) {
      const id = enabled ? playlistIdFor(new URL(location.href)) : null;
      const settingsChanged = includeVersions !== versionsEnabled || allowReplacements !== replacementsEnabled;
      versionsEnabled = includeVersions;
      replacementsEnabled = allowReplacements;
      if (id !== currentId) {
        reset();
        currentId = id;
      } else if (settingsChanged && dialog?.open && !replacing && !savingCopy) {
        controller?.abort();
        controller = null;
        open();
      }
      if (!id) return;

      const app = document.querySelector("ytmusic-app");
      const headerActions = "ytmusic-editable-playlist-detail-header-renderer #buttons, " +
        "ytmusic-responsive-header-renderer #buttons, ytmusic-detail-header-renderer #buttons";
      const shelfSelector = "ytmusic-playlist-shelf-renderer";
      const visible = (element) => element?.getClientRects().length && !element.closest("[hidden], [aria-hidden=true]");
      const candidates = Array.from(app?.querySelectorAll("ytmusic-browse-response") || []).filter(visible);
      const findVisible = (selector) => candidates
        .map((node) => Array.from(node.querySelectorAll(selector)).find(visible)).find(Boolean);
      const shelf = findVisible(shelfSelector);
      const actions = shelf ? null : findVisible(headerActions);
      if (!shelf && !actions) {
        trigger?.remove();
        fallback?.remove();
        return;
      }

      if (!trigger) {
        trigger = document.createElement("button");
        trigger.type = "button";
        trigger.className = "ytm-fr-btn outline ytm-ux-review-trigger";
        trigger.setAttribute("aria-haspopup", "dialog");
        trigger.innerHTML = `${icon("playlistCheck")}<span>Review</span>`;
        trigger.setAttribute("aria-label", "Review playlist");
        trigger.title = "Review playlist";
        trigger.addEventListener("click", open);
      }
      if (shelf) {
        if (!fallback) {
          fallback = document.createElement("div");
          fallback.className = "ytm-ux-review-inline";
        }
        if (fallback.nextElementSibling !== shelf) shelf.before(fallback);
        if (trigger.parentElement !== fallback) fallback.append(trigger);
      } else {
        if (trigger.parentElement !== actions) actions.append(trigger);
        fallback?.remove();
      }
    }

    return { sync };
  }

  globalThis.YTMusicUXPlaylistReview = Object.freeze({ create });
})();
