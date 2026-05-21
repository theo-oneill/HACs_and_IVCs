/* Cloud-information hover overlay for the moments viewer.
 *
 * This file is loaded by viewer.html via a single <script src> line.
 * Removing or commenting out that line fully reverts the viewer to its
 * previous behavior (no overlay, no toggle button).
 *
 * The overlay self-injects into the DOM:
 *   1. A "Show Cloud Information" toggle button (default OFF).
 *   2. An SVG layer absolutely positioned over the main image.
 *   3. A tooltip div for hover info.
 *
 * It tracks the existing image's transform / src via MutationObserver so
 * we don't have to touch the IIFE in viewer.html.
 *
 * Markers are forced off (and toggle disabled) when the active quantity
 * is the RGB composite, since the RGB renders use a different figure
 * geometry than the centroid pixel coordinates were computed for.
 */

(function () {
  "use strict";

  const CENTROIDS_URL = "centroids.json";

  // Quantities that render with a dark background — markers should be light.
  const DARK_BG_QTYS = new Set(["vLSR", "vDev"]);
  // RGB qty: incompatible figure geometry; markers are suppressed entirely.
  const RGB_QTYS     = new Set(["rgbAv"]);

  // ── State ──────────────────────────────────────────────────────────────
  let centroidsData = null;     // parsed JSON
  let overlayEnabled = true;    // toggle state (default ON)
  let svgLayer = null;
  let tooltip  = null;
  let lastSrc  = "";
  let toggleCb = null;
  let toggleLabel = null;
  let highlightId = null;       // cloud id currently highlighted via input
  let highlightInput = null;

  // ── DOM injection ──────────────────────────────────────────────────────
  function injectToggle() {
    const projGroup = document.getElementById("proj-group");
    if (!projGroup) return null;
    const projRow = projGroup.parentElement;
    const container = projRow.parentElement;

    const row = document.createElement("div");
    row.className = "mb-4";
    row.innerHTML = `
      <div class="section-label">Cloud information</div>
      <div class="d-flex align-items-center gap-3 flex-wrap">
        <div class="btn-group" role="group">
          <input type="checkbox" class="btn-check" id="centroid-toggle" autocomplete="off" checked disabled>
          <label class="btn btn-outline-info ext-btn disabled" for="centroid-toggle" id="centroid-toggle-label" style="opacity:0.6;cursor:wait">Show Cloud Information</label>
        </div>
        <div class="d-flex align-items-center gap-2">
          <label for="centroid-highlight" class="small text-secondary mb-0">Highlight Cloud #</label>
          <input id="centroid-highlight" type="number" class="form-control form-control-sm bg-dark text-light border-secondary" style="width: 100px" placeholder="ID" min="0" autocomplete="off" disabled>
          <span id="centroid-highlight-warn" class="small" style="color:#ff5d73;display:none"></span>
        </div>
        <div id="centroid-loading" class="d-flex align-items-center gap-2 small text-secondary">
          <span class="spinner-border spinner-border-sm" role="status" aria-hidden="true" style="width:0.9rem;height:0.9rem"></span>
          <span>Loading cloud information…</span>
        </div>
      </div>
    `;
    container.insertBefore(row, projRow.nextSibling);

    toggleCb    = document.getElementById("centroid-toggle");
    toggleLabel = document.getElementById("centroid-toggle-label");
    toggleCb.addEventListener("change", function (e) {
      overlayEnabled = e.target.checked;
      svgLayer.style.display = overlayEnabled ? "" : "none";
      if (overlayEnabled) renderMarkers();
    });

    highlightInput = document.getElementById("centroid-highlight");
    highlightInput.addEventListener("input", function (e) {
      const raw = e.target.value.trim();
      if (raw === "") {
        highlightId = null;
      } else {
        const n = Number(raw);
        highlightId = Number.isFinite(n) ? n : null;
      }
      // Auto-enable overlay so the highlight is visible.
      if (highlightId != null && !overlayEnabled && !toggleCb.disabled) {
        toggleCb.checked = true;
        overlayEnabled = true;
        svgLayer.style.display = "";
      }
      renderMarkers();
      updateHighlightWarning();
    });
    return toggleCb;
  }

  function injectOverlay() {
    const stage = document.getElementById("zoom-stage");
    if (!stage) return;

    svgLayer = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svgLayer.setAttribute("id", "centroid-svg");
    Object.assign(svgLayer.style, {
      position: "absolute",
      left: "0", top: "0",
      width: "100%", height: "100%",
      pointerEvents: "none",
      transformOrigin: "0 0",
      display: overlayEnabled ? "" : "none",
    });
    stage.appendChild(svgLayer);

    tooltip = document.createElement("div");
    tooltip.id = "centroid-tooltip";
    Object.assign(tooltip.style, {
      position: "fixed",
      pointerEvents: "none",
      background: "rgba(13, 17, 23, 0.95)",
      border: "1px solid #30363d",
      borderRadius: "4px",
      padding: "8px 10px",
      fontSize: "0.82rem",
      color: "#c9d1d9",
      fontFamily: "Avenir, 'Avenir Next', sans-serif",
      zIndex: "10000",
      display: "none",
      whiteSpace: "nowrap",
      boxShadow: "0 4px 12px rgba(0,0,0,0.5)",
    });
    document.body.appendChild(tooltip);
  }

  // ── Active state read from existing UI ────────────────────────────────
  function getActiveState() {
    const subset = document.querySelector('input[name="subset"]:checked')?.value || "all_matched";
    const proj   = document.querySelector('input[name="proj"]:checked')?.value   || "mollweide";
    const qty    = document.querySelector('input[name="qty"]:checked')?.value    || "Av";
    return { subset, proj, qty };
  }

  // ── RGB lockout: disable toggle whenever rgbAv is the active qty ──────
  function refreshRgbLockout() {
    if (!toggleCb) return;
    const { qty } = getActiveState();
    const isRGB = RGB_QTYS.has(qty);
    if (isRGB) {
      if (toggleCb.checked) {
        toggleCb.checked = false;
        overlayEnabled = false;
        if (svgLayer) svgLayer.style.display = "none";
        if (tooltip)  tooltip.style.display = "none";
      }
      toggleCb.disabled = true;
      toggleLabel.classList.add("disabled");
      toggleLabel.style.opacity = "0.45";
      toggleLabel.style.cursor  = "not-allowed";
      toggleLabel.title = "Cloud-information overlay isn't supported on RGB views.";
    } else {
      toggleCb.disabled = false;
      toggleLabel.classList.remove("disabled");
      toggleLabel.style.opacity = "";
      toggleLabel.style.cursor  = "";
      toggleLabel.title = "";
    }
  }

  // ── Highlight-id membership check ─────────────────────────────────────
  const SUBSET_LABEL = {
    all_matched: "All Matched",
    HACs: "HACs",
    IVCs: "IVCs",
    fail_matched: "Failed to Match",
  };
  function updateHighlightWarning() {
    const warn = document.getElementById("centroid-highlight-warn");
    if (!warn) return;
    if (highlightId == null || !centroidsData) {
      warn.style.display = "none";
      return;
    }
    const { subset, proj } = getActiveState();
    const projData = centroidsData[subset]?.[proj];
    let found = false;
    if (projData) {
      for (const c of projData.clouds) {
        if (c.id === highlightId) { found = true; break; }
      }
    }
    if (found) {
      warn.style.display = "none";
    } else {
      warn.textContent = `Cloud ${highlightId} not in ${SUBSET_LABEL[subset] || subset}`;
      warn.style.display = "";
    }
  }

  // ── Marker rendering ──────────────────────────────────────────────────
  function renderMarkers() {
    updateHighlightWarning();
    if (!svgLayer || !centroidsData || !overlayEnabled) return;
    while (svgLayer.firstChild) svgLayer.removeChild(svgLayer.firstChild);

    const img = document.getElementById("main-image");
    if (!img || !img.complete || !img.naturalWidth) return;
    const { subset, proj, qty } = getActiveState();
    if (RGB_QTYS.has(qty)) return;  // belt + suspenders
    const sub = centroidsData[subset];
    if (!sub) return;
    const projData = sub[proj];
    if (!projData) return;

    // imgRect is post-transform (pan/zoom included).  Position SVG to
    // overlap the image and scale marker coords from source PNG pixels
    // to displayed pixels.
    const imgRect = img.getBoundingClientRect();
    // Layout may still be settling (e.g. just after fetch resolves on
    // first paint).  Retry on the next frame instead of rendering at 0px.
    if (imgRect.width === 0 || imgRect.height === 0) {
      requestAnimationFrame(renderMarkers);
      return;
    }
    const stage   = document.getElementById("zoom-stage");
    const stageRect = stage.getBoundingClientRect();
    svgLayer.setAttribute("width",  imgRect.width);
    svgLayer.setAttribute("height", imgRect.height);
    Object.assign(svgLayer.style, {
      width:  imgRect.width  + "px",
      height: imgRect.height + "px",
      left:   (imgRect.left  - stageRect.left) + "px",
      top:    (imgRect.top   - stageRect.top)  + "px",
      transform: "",
    });

    const sx = imgRect.width  / projData.img_w;
    const sy = imgRect.height / projData.img_h;

    // Marker color: black on dark-background velocity panels, amber otherwise.
    const onDark = DARK_BG_QTYS.has(qty);
    const stroke = onDark ? "#000000" : "#e8b86d";
    const fillHover = onDark ? "rgba(0,0,0,0.45)" : "rgba(232, 184, 109, 0.4)";

    if (proj === "edgeon") {
      for (const c of projData.clouds) {
        for (const [px, py] of [[c.px_xy, c.py_xy], [c.px_xz, c.py_xz], [c.px_yz, c.py_yz]]) {
          if (px == null || py == null) continue;
          addMarker(px * sx, py * sy, c, stroke, fillHover);
        }
      }
    } else {
      for (const c of projData.clouds) {
        if (c.px == null || c.py == null) continue;
        addMarker(c.px * sx, c.py * sy, c, stroke, fillHover);
      }
    }
  }

  function addMarker(px, py, info, stroke, fillHover) {
    const ns = "http://www.w3.org/2000/svg";
    const isHL = (highlightId != null && info.id === highlightId);
    const hlStroke = "#ff5d73";
    const hlFill   = "rgba(255, 93, 115, 0.45)";

    // Outer ring on highlighted markers, so they pop on any background.
    if (isHL) {
      const ring = document.createElementNS(ns, "circle");
      ring.setAttribute("cx", px);
      ring.setAttribute("cy", py);
      ring.setAttribute("r", 14);
      ring.setAttribute("fill", "none");
      ring.setAttribute("stroke", hlStroke);
      ring.setAttribute("stroke-width", 2);
      ring.setAttribute("stroke-opacity", "0.9");
      ring.style.pointerEvents = "none";
      svgLayer.appendChild(ring);
    }

    const circ = document.createElementNS(ns, "circle");
    circ.setAttribute("cx", px);
    circ.setAttribute("cy", py);
    circ.setAttribute("r", isHL ? 7 : 4);
    circ.setAttribute("fill", isHL ? hlFill : "rgba(0,0,0,0)");
    circ.setAttribute("stroke", isHL ? hlStroke : stroke);
    circ.setAttribute("stroke-width", isHL ? 2 : 1.2);
    circ.style.pointerEvents = "auto";
    circ.style.cursor = "pointer";
    circ.addEventListener("mouseenter", function (e) {
      circ.setAttribute("fill", isHL ? hlFill : fillHover);
      showTooltip(e, info);
    });
    circ.addEventListener("mousemove", function (e) {
      moveTooltip(e);
    });
    circ.addEventListener("mouseleave", function () {
      circ.setAttribute("fill", isHL ? hlFill : "rgba(0,0,0,0)");
      tooltip.style.display = "none";
    });
    circ.addEventListener("click", function (e) {
      e.stopPropagation();
      if (!highlightInput) return;
      // Click the already-highlighted cloud to clear; otherwise highlight it.
      const next = (highlightId === info.id) ? "" : String(info.id);
      highlightInput.value = next;
      highlightInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    svgLayer.appendChild(circ);
  }

  function fmt(v, digits = 1) {
    if (v == null || !isFinite(v)) return "—";
    return Number(v).toFixed(digits);
  }

  function showTooltip(e, info) {
    const tagBits = [];
    if (info.is_HAC) tagBits.push('<span style="color:#f78166">HAC</span>');
    if (info.is_IVC) tagBits.push('<span style="color:#56b6c2">IVC</span>');
    // Superstructure wins over embedded when both apply.
    if (info.is_super) {
      tagBits.push('<span style="color:#a371f7">superstructure</span>');
    } else if (info.embedded) {
      tagBits.push('<span style="color:#a371f7">embedded</span>');
    }
    const tags = tagBits.length ? tagBits.join(" · ") + "<br>" : "";
    const designation = info.designation ? `<div style="color:#8b949e">${info.designation}</div>` : "";
    const names = (info.names && info.names.length)
      ? `<div style="color:#79c0ff;white-space:normal;max-width:320px">${info.names.join(", ")}</div>`
      : "";
    const ndrawsLine = info.n_draws != null ? `<div>N<sub>draws</sub> = ${info.n_draws}</div>` : "";
    tooltip.innerHTML =
      `<div><b>Cloud ${info.id}</b> &nbsp; ${tags}</div>` +
      names +
      designation +
      `<div>l = ${fmt(info.l, 2)}°, &nbsp; b = ${fmt(info.b, 2)}°</div>` +
      `<div>d = ${fmt(info.d, 0)} pc, &nbsp; z = ${fmt(info.z, 0)} pc</div>` +
      `<div>R<sub>eq</sub> = ${fmt(info.radius, 1)} pc, &nbsp; M = ${info.mass != null ? Number(info.mass).toLocaleString(undefined, {maximumFractionDigits: 0}) : "—"} M<sub>&#9737;</sub></div>` +
      `<div>v<sub>LSR</sub> = ${fmt(info.vLSR)} km/s${(info.vMin != null && info.vMax != null) ? ` &nbsp; (${fmt(info.vMin)} km/s &ndash; ${fmt(info.vMax)} km/s)` : ""}</div>` +
      `<div>v<sub>dev</sub> = ${fmt(info.vDev)} km/s</div>` +
      ndrawsLine;
    tooltip.style.display = "block";
    moveTooltip(e);
  }

  function moveTooltip(e) {
    const pad = 14;
    let x = e.clientX + pad;
    let y = e.clientY + pad;
    const rect = tooltip.getBoundingClientRect();
    if (x + rect.width > window.innerWidth - 8) x = e.clientX - rect.width - pad;
    if (y + rect.height > window.innerHeight - 8) y = e.clientY - rect.height - pad;
    tooltip.style.left = x + "px";
    tooltip.style.top  = y + "px";
  }

  // ── Watch for src/transform changes on the main image ─────────────────
  function watchImage() {
    const img = document.getElementById("main-image");
    if (!img) return;
    const obs = new MutationObserver(function () {
      refreshRgbLockout();
      if (!overlayEnabled) return;
      if (img.src !== lastSrc) {
        lastSrc = img.src;
        if (img.complete && img.naturalWidth) {
          renderMarkers();
        } else {
          img.addEventListener("load", renderMarkers, { once: true });
        }
      } else {
        renderMarkers();
      }
    });
    obs.observe(img, { attributes: true, attributeFilter: ["src", "style"] });
    // Also re-render on window resize (image bounding box changes).
    window.addEventListener("resize", function () {
      if (overlayEnabled) renderMarkers();
    });
    // First render after initial load.
    img.addEventListener("load", function () {
      lastSrc = img.src;
      refreshRgbLockout();
      if (overlayEnabled) renderMarkers();
    });
    // Also listen for qty changes directly to update marker color promptly.
    document.getElementById("qty-group")?.addEventListener("change", function () {
      refreshRgbLockout();
      if (overlayEnabled) renderMarkers();
    });
  }

  function clearLoading() {
    const node = document.getElementById("centroid-loading");
    if (node) node.style.display = "none";
    if (toggleCb)    toggleCb.disabled    = false;
    if (highlightInput) highlightInput.disabled = false;
    if (toggleLabel) {
      toggleLabel.classList.remove("disabled");
      toggleLabel.style.opacity = "";
      toggleLabel.style.cursor  = "";
    }
  }

  function showLoadingError(msg) {
    const node = document.getElementById("centroid-loading");
    if (!node) return;
    node.innerHTML = `<span style="color:#ff5d73">Cloud information failed to load (${msg})</span>`;
  }

  // ── Boot ──────────────────────────────────────────────────────────────
  function boot() {
    // Inject UI up front in a disabled "loading" state so the user sees
    // immediate feedback while the (~2 MB) centroids.json is downloading.
    injectOverlay();
    injectToggle();
    fetch(CENTROIDS_URL)
      .then(r => r.ok ? r.json() : Promise.reject(r.status))
      .then(data => {
        centroidsData = data;
        clearLoading();
        watchImage();
        refreshRgbLockout();
        // First render: if the image is still loading, wait for its
        // load event; otherwise schedule on the next frame so layout
        // has a chance to settle before we read getBoundingClientRect.
        const img = document.getElementById("main-image");
        if (img && (!img.complete || !img.naturalWidth)) {
          img.addEventListener("load", () => requestAnimationFrame(renderMarkers), { once: true });
        } else {
          requestAnimationFrame(renderMarkers);
        }
      })
      .catch(err => {
        console.warn("[centroids] disabled (could not load centroids.json):", err);
        showLoadingError(err);
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
