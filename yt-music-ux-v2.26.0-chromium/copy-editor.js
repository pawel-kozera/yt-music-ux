(() => {
  "use strict";
  const pageSize = 25;
  const reasons = { repeats: "Exact repeat", unavailable: "Unavailable", unknown: "Track details missing" };

  function create({ root, rows, rpc, update, friendly, durationLabel }) {
    const selected = new Set();
    const choices = new Map();
    let page = 0;
    let filter = "all";
    let request;
    let activeRow;
    let matches;
    let lookupMessage;
    let disposed = false;

    root.innerHTML = `
      <div class="ytm-ux-copy-controls">
        <label class="ytm-ux-copy-filter">Show
          <select><option value="all">All rows</option><option value="issues">Flagged</option>
          <option value="selected">Selected</option></select>
        </label>
        <button type="button" class="ytm-fr-btn" data-copy="select" aria-pressed="false">Select page</button>
      </div>
      <div class="ytm-ux-copy-selection">
        <span data-copy="count" role="status"></span>
        <button type="button" class="ytm-fr-btn" data-copy="keep">Keep selected</button>
        <button type="button" class="ytm-fr-btn" data-copy="omit">Omit selected</button>
      </div>
      <ol class="ytm-ux-copy-rows" aria-label="Playlist rows"></ol>
      <div class="ytm-ux-copy-pagination">
        <button type="button" class="ytm-fr-btn" data-copy="previous">Previous</button>
        <span data-copy="page"></span>
        <button type="button" class="ytm-fr-btn" data-copy="next">Next</button>
      </div>`;
    const q = (name) => root.querySelector(`[data-copy="${name}"]`);
    const list = root.querySelector("ol");
    const select = root.querySelector("select");
    const canKeep = (row) => Boolean(row.videoId && !row.unavailable);
    const canSearch = (row) => Boolean(row.artist?.trim() && row.title && row.title !== "Unknown track");
    const chosen = (row) => choices.get(row.position) || { action: row.defaultAction };
    const matching = () => rows.filter((row) => filter === "all" ||
      (filter === "selected" ? selected.has(row.position) : row.reason));
    const pageRows = () => matching().slice(page * pageSize, (page + 1) * pageSize);

    function add(parent, tag, text, cls) {
      const element = document.createElement(tag);
      element.textContent = text;
      if (cls) element.className = cls;
      parent.append(element);
      return element;
    }

    function change(row, action, candidate) {
      if (action === row.defaultAction) choices.delete(row.position);
      else choices.set(row.position, { action, candidateId: candidate?.videoId, title: candidate?.title });
    }

    function refreshControls() {
      const keepable = rows.filter((row) => selected.has(row.position) && canKeep(row)).length;
      const blocked = selected.size - keepable;
      q("count").textContent = `${selected.size} selected` +
        (blocked ? ` · ${blocked} need an audio replacement or will be omitted` : "");
      q("keep").disabled = !keepable;
      q("omit").disabled = !selected.size;
      const visible = pageRows();
      const all = visible.length > 0 && visible.every((row) => selected.has(row.position));
      q("select").textContent = all ? "Deselect page" : "Select page";
      q("select").setAttribute("aria-pressed", String(all));
      q("select").disabled = !visible.length;
      let kept = 0;
      let swapped = 0;
      let selectedTracks = 0;
      for (const row of rows) {
        const action = chosen(row).action;
        if (action !== "omit") {
          kept++;
          if (selected.has(row.position)) selectedTracks++;
        }
        if (action === "swap") swapped++;
      }
      update({ kept, swapped, omitted: rows.length - kept, selectedTracks });
    }

    function button(parent, label, click) {
      const el = add(parent, "button", label, "ytm-fr-btn");
      el.type = "button";
      el.addEventListener("click", click);
      return el;
    }

    function renderChoices(container, row) {
      const panel = add(container, "div", "", "ytm-ux-copy-audio");
      if (lookupMessage) {
        add(panel, "p", lookupMessage).setAttribute("role", "status");
        return;
      }
      for (const match of matches) {
        const item = add(panel, "div", "", "ytm-ux-copy-candidate");
        const preview = add(item, "a", match.title, "ytm-ux-lookup-link");
        preview.href = `/watch?v=${encodeURIComponent(match.videoId)}`;
        preview.target = "_blank";
        preview.rel = "noopener";
        preview.setAttribute("aria-label", `Preview ${match.title} in a new tab`);
        const detail = [match.version,
          Number.isFinite(match.duration) ? durationLabel(match.duration) : "",
          Number.isFinite(match.secondsApart) ? `${match.secondsApart} sec difference` : ""].filter(Boolean);
        if (detail.length) add(item, "small", detail.join(" · "));
        button(item, "Use audio", () => {
          change(row, "swap", match);
          activeRow = null;
          render();
          list.querySelector(`[data-row="${row.position}"] select`)?.focus();
        }).setAttribute("aria-label", `Use ${match.title} for track ${row.position}`);
      }
    }

    async function findAudio(row) {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      activeRow = row.position;
      lookupMessage = "Finding audio…";
      render();
      list.querySelector(`[data-row="${row.position}"] .ytm-ux-copy-audio`)?.scrollIntoView({ block: "nearest" });
      try {
        const found = await rpc("findVersions", { source: row, audioOnly: true }, {
          signal: controller.signal, timeout: 25000,
        });
        if (request !== controller || disposed) return;
        matches = found;
        lookupMessage = found.length ? "" : "No matching audio tracks found.";
      } catch (error) {
        if (request !== controller || disposed) return;
        lookupMessage = friendly(error);
      }
      render();
      const first = list.querySelector(`[data-row="${row.position}"] .ytm-ux-copy-audio button`);
      (first || list.querySelector(`[data-row="${row.position}"] [data-audio]`))?.focus({ preventScroll: true });
    }

    function render() {
      const total = matching().length;
      const pages = Math.max(1, Math.ceil(total / pageSize));
      page = Math.min(page, pages - 1);
      const visible = pageRows();
      list.replaceChildren();
      q("page").textContent = total ? `${page * pageSize + 1}–${page * pageSize + visible.length} of ${total}` : "0 tracks";
      q("previous").disabled = page === 0;
      q("next").disabled = page + 1 >= pages;
      if (!visible.length) add(list, "li", "No tracks match this filter.", "ytm-ux-copy-empty");
      for (const row of visible) {
        const item = add(list, "li", "", "ytm-ux-copy-row");
        item.dataset.row = row.position;
        const mark = add(item, "input", "");
        mark.type = "checkbox";
        mark.checked = selected.has(row.position);
        mark.setAttribute("aria-label", `Select ${row.title}, track ${row.position}`);
        mark.addEventListener("change", () => {
          if (mark.checked) selected.add(row.position);
          else selected.delete(row.position);
          if (filter === "selected") {
            render();
            select.focus({ preventScroll: true });
          } else refreshControls();
        });
        const text = add(item, "div", "", "ytm-ux-copy-row-text");
        add(text, "strong", row.title);
        const action = chosen(row);
        add(text, "small", [`Track ${row.position}`, row.artist, reasons[row.reason]].filter(Boolean).join(" · "));
        if (action.action === "swap") add(text, "small", `Audio · ${action.title}`);
        const right = add(item, "div", "", "ytm-ux-copy-row-actions");
        const disposition = add(right, "select", "");
        disposition.setAttribute("aria-label", `Action for track ${row.position}`);
        if (canKeep(row)) add(disposition, "option", "Keep").value = "keep";
        add(disposition, "option", "Omit").value = "omit";
        if (action.action === "swap") add(disposition, "option", "Swap").value = "swap";
        disposition.value = action.action;
        disposition.addEventListener("change", () => {
          change(row, disposition.value);
          render();
          list.querySelector(`[data-row="${row.position}"] select`)?.focus();
        });
        if (canSearch(row)) {
          const audio = button(right, "Find audio", () => findAudio(row));
          audio.dataset.audio = "";
          audio.setAttribute("aria-label", `Find audio for track ${row.position}, ${row.title}`);
        }
        if (activeRow === row.position) renderChoices(item, row);
      }
      refreshControls();
    }

    select.addEventListener("change", () => { filter = select.value; page = 0; render(); });
    q("select").addEventListener("click", () => {
      const visible = pageRows();
      const all = visible.every((row) => selected.has(row.position));
      for (const row of visible) {
        if (all) selected.delete(row.position);
        else selected.add(row.position);
      }
      render();
    });
    for (const action of ["keep", "omit"]) {
      q(action).addEventListener("click", () => {
        for (const row of rows) {
          if (selected.has(row.position) && (action === "omit" || canKeep(row))) change(row, action);
        }
        render();
      });
    }
    q("previous").addEventListener("click", () => { page--; render(); });
    q("next").addEventListener("click", () => { page++; render(); });
    render();

    return {
      selection: () => Array.from(selected),
      changes: () => Array.from(choices, ([position, { action, candidateId }]) => ({ position, action, candidateId })),
      dispose() { disposed = true; request?.abort(); },
    };
  }

  globalThis.YTMusicUXCopyEditor = Object.freeze({ create });
})();
