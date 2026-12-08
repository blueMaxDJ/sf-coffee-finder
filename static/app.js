(() => {
  const state = {
    shops: [],
    presets: {},
    preset: "balanced",
    customWeights: null,
    filters: {
      q: "",
      neighborhood: "all",
      wifi: false,
      laptop: false,
      roaster: false,
      pour_over: false,
      outdoor: false,
    },
    selectedId: null,
    compareIds: [],
    weather: null,
    lastRefresh: null,
    map: null,
    markers: {},
  };

  const els = {
    weatherText: document.getElementById("weather-text"),
    weatherPairingInline: document.getElementById("weather-pairing-inline"),
    searchInput: document.getElementById("search-input"),
    neighborhoodSelect: document.getElementById("neighborhood-select"),
    shopList: document.getElementById("shop-list"),
    resultsSummary: document.getElementById("results-summary"),
    weightsPanel: document.getElementById("weights-panel"),
    toggleWeightsBtn: document.getElementById("toggle-weights-btn"),
    syncSourcesBtn: document.getElementById("sync-sources-btn"),
    openDiscoverBtn: document.getElementById("open-discover-btn"),
    openSourcesBtn: document.getElementById("open-sources-btn"),
    comparePillWrap: document.getElementById("compare-pill-wrap"),
    compareCount: document.getElementById("compare-count"),
    openCompareBtn: document.getElementById("open-compare-btn"),
    detailModal: document.getElementById("detail-modal"),
    detailContent: document.getElementById("detail-content"),
    discoverModal: document.getElementById("discover-modal"),
    discoverForm: document.getElementById("discover-form"),
    discoverInput: document.getElementById("discover-input"),
    discoverStatus: document.getElementById("discover-status"),
    discoverResults: document.getElementById("discover-results"),
    sourcesModal: document.getElementById("sources-modal"),
    sourcesTelemetry: document.getElementById("sources-telemetry"),
    keysForm: document.getElementById("keys-form"),
    compareModal: document.getElementById("compare-modal"),
    compareContent: document.getElementById("compare-content"),
  };

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtRating(val) {
    return val != null ? Number(val).toFixed(1) : "—";
  }

  function fmtCount(val) {
    if (!val) return "0";
    return Number(val).toLocaleString();
  }

  function initMap() {
    if (typeof window.L === "undefined") {
      document.getElementById("sf-map").innerHTML =
        '<div style="padding:24px;text-align:center;color:#5c5048;">Interactive map unavailable offline. Shop coordinates remain listed in each card.</div>';
      return;
    }
    const map = L.map("sf-map", { zoomControl: true }).setView([37.772, -122.442], 12);
    L.tileLayer("https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png", {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      maxZoom: 19,
    }).addTo(map);
    state.map = map;
  }

  function updateMapMarkers() {
    if (!state.map || typeof window.L === "undefined") return;

    Object.values(state.markers).forEach((m) => state.map.removeLayer(m));
    state.markers = {};

    state.shops.forEach((shop) => {
      if (typeof shop.lat !== "number" || typeof shop.lon !== "number") return;
      let cls = "other";
      if (shop.discovered) cls = "live";
      else if (shop.rank <= 3) cls = "top";
      else if (shop.rank <= 10) cls = "mid";
      if (shop.id === state.selectedId) cls += " active";

      const icon = L.divIcon({
        className: "",
        html: `<div class="sf-pin ${cls}">${shop.rank}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

      const marker = L.marker([shop.lat, shop.lon], { icon }).addTo(state.map);
      const g = shop.ratings?.google_rating ? `Google ${fmtRating(shop.ratings.google_rating)}★` : "Google —";
      const y = shop.ratings?.yelp_rating ? `Yelp ${fmtRating(shop.ratings.yelp_rating)}★` : "Yelp —";

      marker.bindPopup(`
        <div style="font-family:var(--font-sans);min-width:190px;">
          <strong style="font-size:0.95rem;">#${shop.rank} ${esc(shop.name)}</strong><br/>
          <span style="color:#5c5048;font-size:0.78rem;">${esc(shop.neighborhood)} • Brew Index ${shop.computed_score}</span><br/>
          <span style="font-size:0.78rem;">${esc(g)} · ${esc(y)}</span><br/>
          <button type="button" onclick="window.__openShopDetail('${esc(shop.id)}')" style="margin-top:6px;padding:4px 8px;border-radius:6px;border:none;background:#1d1612;color:#fff;cursor:pointer;font-size:0.75rem;">
            Inspect Multi-Source Reviews
          </button>
        </div>
      `);

      marker.on("click", () => {
        selectShop(shop.id, false);
      });

      state.markers[shop.id] = marker;
    });
  }

  function renderWeather() {
    const w = state.weather;
    if (!w || w.status !== "ok") {
      els.weatherText.textContent = "SF Weather Ready";
      return;
    }
    els.weatherText.textContent = `${w.temp_f}°F • ${w.badge}`;
    els.weatherPairingInline.textContent = w.suggestion || "";
  }

  function renderNeighborhoods(neighborhoods) {
    const current = els.neighborhoodSelect.value || "all";
    const opts = ['<option value="all">All SF Neighborhoods</option>'];
    neighborhoods.forEach((n) => {
      opts.push(`<option value="${esc(n)}">${esc(n)}</option>`);
    });
    els.neighborhoodSelect.innerHTML = opts.join("");
    if ([...els.neighborhoodSelect.options].some((o) => o.value === current)) {
      els.neighborhoodSelect.value = current;
    }
  }

  function renderShopList(totalCount) {
    const presetLabel = state.presets[state.preset]?.label || "SF Brew Index";
    els.resultsSummary.innerHTML = `Showing <strong>${state.shops.length}</strong> of <strong>${totalCount}</strong> SF coffee shops • Ranked by <strong>${esc(presetLabel)}</strong>`;

    if (state.shops.length === 0) {
      els.shopList.innerHTML = `
        <div class="empty-state">
          <h3>No matching SF coffee shops</h3>
          <p>Try clearing a filter chip or use <strong>+ Discover Any SF Cafe</strong> to search live across SF Open Data &amp; OpenStreetMap.</p>
        </div>
      `;
      return;
    }

    els.shopList.innerHTML = state.shops
      .map((shop) => {
        const r = shop.ratings || {};
        const bd = shop.score_breakdown || {};
        const live = shop.live_enrichment || {};
        const am = shop.amenities || {};
        const isSelected = shop.id === state.selectedId;
        const isCompared = state.compareIds.includes(shop.id);

        const totalSeg = (bd.google || 0) + (bd.yelp || 0) + (bd.editorial || 0) + (bd.reddit || 0) + (bd.craft || 0) || 1;
        const pct = (v) => ((v / totalSeg) * 100).toFixed(1);

        const amenityTags = [];
        if (am.wifi && am.laptop_friendly) amenityTags.push("Wi-Fi & Laptop");
        else if (am.wifi) amenityTags.push("Wi-Fi");
        if (am.in_house_roaster) amenityTags.push("Roaster");
        if (am.pour_over) amenityTags.push("Pour-Over");
        if (am.outdoor_seating) amenityTags.push("Outdoor");

        const liveBadge = live.inspection_score
          ? `<span class="rating-badge verified" title="Live SF Dept of Public Health Score">DPH ${live.inspection_score}/100 ✓</span>`
          : live.datasf_registered
          ? `<span class="rating-badge verified" title="Verified Active in SF Business Registry">SF Registered ✓</span>`
          : "";

        return `
          <article class="shop-card ${isSelected ? "selected" : ""}" data-shop-id="${esc(shop.id)}">
            <div class="card-top">
              <div class="card-title-group">
                <div class="rank-badge ${shop.rank <= 3 ? "top3" : ""}">#${shop.rank}</div>
                <div>
                  <h2 class="shop-name">${esc(shop.name)}</h2>
                  <div class="shop-meta">
                    <span>${esc(shop.neighborhood)}</span>
                    <span>•</span>
                    <span>${esc(shop.price || "$$")}</span>
                    <span>•</span>
                    <span class="tier-tag ${shop.discovered ? "live" : ""}">${esc(shop.tier)}</span>
                  </div>
                </div>
              </div>
              <div class="score-pill" title="Weighted SF Brew Index (0–100)">
                <div class="score-num">${shop.computed_score}</div>
                <div class="score-label">Brew Index</div>
              </div>
            </div>

            <div class="signal-strip" title="Google (${bd.google}) · Yelp (${bd.yelp}) · Editorial (${bd.editorial}) · Reddit (${bd.reddit}) · Craft (${bd.craft})">
              <div class="seg-google" style="width:${pct(bd.google)}%"></div>
              <div class="seg-yelp" style="width:${pct(bd.yelp)}%"></div>
              <div class="seg-editorial" style="width:${pct(bd.editorial)}%"></div>
              <div class="seg-reddit" style="width:${pct(bd.reddit)}%"></div>
              <div class="seg-craft" style="width:${pct(bd.craft)}%"></div>
            </div>

            <div class="ratings-row">
              <span class="rating-badge">
                <i class="src-dot" style="background:var(--google-color)"></i>
                Google ${fmtRating(r.google_rating)}★ (${fmtCount(r.google_reviews)})
              </span>
              <span class="rating-badge">
                <i class="src-dot" style="background:var(--yelp-color)"></i>
                Yelp ${fmtRating(r.yelp_rating)}★ (${fmtCount(r.yelp_reviews)})
              </span>
              <span class="rating-badge">
                <i class="src-dot" style="background:var(--reddit-color)"></i>
                Reddit ${Math.round(bd.reddit || 0)}
              </span>
              ${liveBadge}
            </div>

            <p class="shop-summary">${esc(shop.summary)}</p>

            <div class="card-footer">
              <div class="drink-tags">
                <strong>Try:</strong> ${esc((shop.signature_drinks || []).slice(0, 2).join(", "))}
                ${amenityTags.slice(0, 3).map((t) => `<span class="amenity-pill">${esc(t)}</span>`).join("")}
              </div>
              <div class="card-actions">
                <button class="btn-card ${isCompared ? "compared" : ""}" data-action="compare" data-shop-id="${esc(shop.id)}" type="button">
                  ${isCompared ? "✓ Comparing" : "+ Compare"}
                </button>
                <button class="btn-card primary" data-action="detail" data-shop-id="${esc(shop.id)}" type="button">
                  Full Reviews
                </button>
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function selectShop(shopId, panMap = true) {
    state.selectedId = shopId;
    document.querySelectorAll(".shop-card").forEach((el) => {
      el.classList.toggle("selected", el.dataset.shopId === shopId);
    });
    updateMapMarkers();
    const shop = state.shops.find((s) => s.id === shopId);
    if (shop && state.map && panMap) {
      state.map.setView([shop.lat, shop.lon], 14, { animate: true });
      state.markers[shopId]?.openPopup();
    }
  }

  function openShopDetail(shopId) {
    const shop = state.shops.find((s) => s.id === shopId);
    if (!shop) return;
    const r = shop.ratings || {};
    const bd = shop.score_breakdown || {};
    const sig = shop.signals || {};
    const live = shop.live_enrichment || {};
    const gMapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(shop.name + " " + shop.address)}`;
    const yelpUrl = `https://www.yelp.com/search?find_desc=${encodeURIComponent(shop.name)}&find_loc=${encodeURIComponent("San Francisco, CA")}`;

    const bars = [
      { label: "Google (Bayesian)", val: bd.google, color: "var(--google-color)" },
      { label: "Yelp (Bayesian)", val: bd.yelp, color: "var(--yelp-color)" },
      { label: "Editorial Acclaim", val: bd.editorial, color: "var(--editorial-color)" },
      { label: "Reddit Local Buzz", val: bd.reddit, color: "var(--reddit-color)" },
      { label: "Espresso & Craft", val: bd.craft, color: "var(--craft-color)" },
    ];

    els.detailContent.innerHTML = `
      <div class="detail-header">
        <div>
          <span class="tier-tag ${shop.discovered ? "live" : ""}">Rank #${shop.rank} • ${esc(shop.tier)}</span>
          <h2 id="detail-title">${esc(shop.name)}</h2>
          <div class="detail-sub">${esc(shop.branch || "")} · ${esc(shop.address)} · ${esc(shop.hours || "")}</div>
        </div>
        <div class="score-pill">
          <div class="score-num" style="font-size:2rem;">${shop.computed_score}</div>
          <div class="score-label">SF Brew Index</div>
        </div>
      </div>

      <div class="ratings-row">
        <span class="rating-badge">Google: ${fmtRating(r.google_rating)}★ (${fmtCount(r.google_reviews)} reviews)</span>
        <span class="rating-badge">Yelp: ${fmtRating(r.yelp_rating)}★ (${fmtCount(r.yelp_reviews)} reviews)</span>
        <span class="rating-badge">${esc(shop.roaster_type || "Specialty")}</span>
        ${live.datasf_registered ? `<span class="rating-badge verified">SF Registry Verified (${esc(live.registered_since || "Active")})</span>` : ""}
        ${live.inspection_score ? `<span class="rating-badge verified">SF Health Score: ${live.inspection_score}/100</span>` : ""}
      </div>

      <p>${esc(shop.summary)}</p>

      <div class="breakdown-list">
        ${bars
          .map(
            (b) => `
          <div class="breakdown-row">
            <span>${esc(b.label)}</span>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, b.val || 0)}%;background:${b.color}"></div></div>
            <strong style="font-family:var(--font-mono);text-align:right;">${b.val ?? 0}</strong>
          </div>
        `
          )
          .join("")}
      </div>

      <div class="detail-grid">
        <div class="detail-box">
          <h3>Editorial &amp; Community Quotes</h3>
          ${(sig.editorial_sources || [])
            .map((e) => `<div class="quote-item"><strong>${esc(e.name)}:</strong> ${esc(e.note)}</div>`)
            .join("")}
          ${(sig.reddit_mentions || [])
            .map((m) => `<div class="quote-item"><strong>${esc(m.sub)}:</strong> "${esc(m.quote)}"</div>`)
            .join("")}
          ${!(sig.editorial_sources?.length || sig.reddit_mentions?.length) ? "<p>No editorial quotes attached yet.</p>" : ""}
        </div>

        <div class="detail-box">
          <h3>Signature Drinks &amp; Reviewer Notes</h3>
          <p><strong>Must Try:</strong> ${esc((shop.signature_drinks || []).join(" · "))}</p>
          <p><strong>Roast Profile:</strong> ${esc(shop.roast_profile || "Specialty")}</p>
          <p><strong>What Reviewers Love:</strong></p>
          <ul>${(shop.pros || []).map((p) => `<li>${esc(p)}</li>`).join("")}</ul>
          ${(shop.cons || []).length ? `<p><strong>Watch Outs:</strong></p><ul>${shop.cons.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}
        </div>
      </div>

      <div class="detail-links">
        <a class="btn btn-primary" href="${gMapsUrl}" target="_blank" rel="noopener">Open in Google Maps ↗</a>
        <a class="btn btn-ghost" href="${yelpUrl}" target="_blank" rel="noopener">View on Yelp ↗</a>
        ${shop.website ? `<a class="btn btn-ghost" href="${esc(shop.website)}" target="_blank" rel="noopener">Official Website ↗</a>` : ""}
        ${shop.website ? `<button id="probe-site-btn" class="btn btn-ghost" type="button">🔍 Probe Live Website</button>` : ""}
      </div>
      <div id="probe-output" class="discover-status"></div>
    `;

    const probeBtn = document.getElementById("probe-site-btn");
    if (probeBtn) {
      probeBtn.addEventListener("click", async () => {
        const out = document.getElementById("probe-output");
        out.textContent = "Fetching live website metadata…";
        try {
          const res = await fetch("/api/shops/probe", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ shop_id: shop.id, url: shop.website }),
          });
          const data = await res.json();
          if (data.probe?.status === "ok") {
            out.innerHTML = `<strong>Live Site Check OK:</strong> ${esc(data.probe.title)} — ${esc(data.probe.description)}`;
          } else {
            out.textContent = `Site probe status: ${data.probe?.status || "unavailable"}`;
          }
        } catch (err) {
          out.textContent = `Probe failed: ${err.message}`;
        }
      });
    }

    els.detailModal.classList.remove("hidden");
  }

  window.__openShopDetail = openShopDetail;

  function toggleCompare(shopId) {
    const idx = state.compareIds.indexOf(shopId);
    if (idx >= 0) {
      state.compareIds.splice(idx, 1);
    } else {
      if (state.compareIds.length >= 3) {
        state.compareIds.shift();
      }
      state.compareIds.push(shopId);
    }
    els.compareCount.textContent = String(state.compareIds.length);
    els.comparePillWrap.classList.toggle("hidden", state.compareIds.length === 0);
    renderShopList(state.totalCount || state.shops.length);
  }

  function openCompareModal() {
    const selected = state.compareIds.map((id) => state.shops.find((s) => s.id === id)).filter(Boolean);
    if (selected.length === 0) return;

    const rows = [
      { label: "SF Brew Index", fn: (s) => `<strong>${s.computed_score}</strong> (#${s.rank})` },
      { label: "Neighborhood", fn: (s) => esc(s.neighborhood) },
      { label: "Google Rating", fn: (s) => `${fmtRating(s.ratings?.google_rating)}★ (${fmtCount(s.ratings?.google_reviews)})` },
      { label: "Yelp Rating", fn: (s) => `${fmtRating(s.ratings?.yelp_rating)}★ (${fmtCount(s.ratings?.yelp_reviews)})` },
      { label: "Editorial / Reddit", fn: (s) => `${s.score_breakdown?.editorial} / ${s.score_breakdown?.reddit}` },
      { label: "Roast / Style", fn: (s) => esc(s.roast_profile) },
      { label: "Wi-Fi & Laptop", fn: (s) => (s.amenities?.wifi && s.amenities?.laptop_friendly ? "Yes ✓" : s.amenities?.wifi ? "Wi-Fi only" : "No (Social / Walk-up)") },
      { label: "Signature Drinks", fn: (s) => esc((s.signature_drinks || []).join(", ")) },
      { label: "Hours", fn: (s) => esc(s.hours) },
    ];

    els.compareContent.innerHTML = `
      <table class="compare-table">
        <thead>
          <tr>
            <th>Metric</th>
            ${selected.map((s) => `<th>${esc(s.name)}</th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r) => `
            <tr>
              <td><strong>${esc(r.label)}</strong></td>
              ${selected.map((s) => `<td>${r.fn(s)}</td>`).join("")}
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    `;
    els.compareModal.classList.remove("hidden");
  }

  function renderTelemetry() {
    const sources = state.lastRefresh?.sources || [];
    if (sources.length === 0) {
      els.sourcesTelemetry.innerHTML = '<div class="telemetry-row">Click "Live Sync Sources" to inspect real-time connector status.</div>';
      return;
    }
    els.sourcesTelemetry.innerHTML = sources
      .map((s) => {
        const cls = s.status === "ok" ? "status-ok" : s.status === "standby" ? "status-standby" : "status-error";
        const detail = s.detail || (s.shops_verified != null ? `${s.shops_verified} shops verified (${s.records_scanned} records)` : s.error || "");
        return `
          <div class="telemetry-row">
            <div>
              <strong>${esc(s.source)}</strong>
              <div style="color:var(--ink-muted);font-size:0.76rem;">${esc(detail)} ${s.latency_ms ? `· ${s.latency_ms}ms` : ""}</div>
            </div>
            <span class="status-pill ${cls}">${esc(s.status)}</span>
          </div>
        `;
      })
      .join("");
  }

  async function loadShops() {
    const params = new URLSearchParams();
    params.set("preset", state.preset);
    if (state.filters.q) params.set("q", state.filters.q);
    if (state.filters.neighborhood !== "all") params.set("neighborhood", state.filters.neighborhood);
    ["wifi", "laptop", "roaster", "pour_over", "outdoor"].forEach((k) => {
      if (state.filters[k]) params.set(k, "true");
    });
    if (state.customWeights) {
      Object.entries(state.customWeights).forEach(([k, v]) => params.set(`w_${k}`, String(v)));
    }

    const res = await fetch(`/api/shops?${params.toString()}`);
    const data = await res.json();
    state.shops = data.shops || [];
    state.totalCount = data.total_shops || state.shops.length;
    state.presets = data.presets || {};
    state.weather = data.weather;
    state.lastRefresh = data.last_refresh;

    renderWeather();
    renderNeighborhoods(data.neighborhoods || []);
    renderShopList(state.totalCount);
    updateMapMarkers();
    renderTelemetry();
  }

  let debounceTimer = null;
  function scheduleLoad() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(loadShops, 140);
  }

  function wireEvents() {
    els.searchInput.addEventListener("input", (e) => {
      state.filters.q = e.target.value;
      scheduleLoad();
    });

    els.neighborhoodSelect.addEventListener("change", (e) => {
      state.filters.neighborhood = e.target.value;
      loadShops();
    });

    document.querySelectorAll(".filter-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.filter;
        state.filters[key] = !state.filters[key];
        btn.classList.toggle("active", state.filters[key]);
        loadShops();
      });
    });

    document.querySelectorAll(".preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".preset-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.preset = btn.dataset.preset;
        state.customWeights = null;

        const w = state.presets[state.preset]?.weights;
        if (w) {
          Object.entries(w).forEach(([k, v]) => {
            const slider = document.querySelector(`input[data-weight="${k}"]`);
            const label = document.getElementById(`w-val-${k}`);
            if (slider) slider.value = v;
            if (label) label.textContent = `${v}%`;
          });
        }
        loadShops();
      });
    });

    els.toggleWeightsBtn.addEventListener("click", () => {
      els.weightsPanel.classList.toggle("hidden");
    });

    document.querySelectorAll('input[data-weight]').forEach((slider) => {
      slider.addEventListener("input", () => {
        const weights = {};
        document.querySelectorAll('input[data-weight]').forEach((s) => {
          const k = s.dataset.weight;
          weights[k] = Number(s.value);
          const lbl = document.getElementById(`w-val-${k}`);
          if (lbl) lbl.textContent = `${s.value}%`;
        });
        state.customWeights = weights;
        scheduleLoad();
      });
    });

    els.shopList.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-action]");
      if (btn) {
        e.stopPropagation();
        const id = btn.dataset.shopId;
        if (btn.dataset.action === "detail") openShopDetail(id);
        if (btn.dataset.action === "compare") toggleCompare(id);
        return;
      }
      const card = e.target.closest(".shop-card");
      if (card) selectShop(card.dataset.shopId, true);
    });

    document.querySelectorAll(".zoom-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!state.map) return;
        const [lat, lon, zoom] = btn.dataset.center.split(",").map(Number);
        state.map.setView([lat, lon], zoom, { animate: true });
      });
    });

    els.syncSourcesBtn.addEventListener("click", async () => {
      els.syncSourcesBtn.disabled = true;
      els.syncSourcesBtn.textContent = "↻ Syncing Live…";
      try {
        const res = await fetch(`/api/refresh?preset=${encodeURIComponent(state.preset)}`, { method: "POST" });
        const data = await res.json();
        state.lastRefresh = data.report;
        state.weather = data.report?.weather;
        await loadShops();
        els.sourcesModal.classList.remove("hidden");
      } finally {
        els.syncSourcesBtn.disabled = false;
        els.syncSourcesBtn.textContent = "↻ Live Sync Sources";
      }
    });

    els.openDiscoverBtn.addEventListener("click", () => {
      els.discoverModal.classList.remove("hidden");
      els.discoverInput.focus();
    });

    els.openSourcesBtn.addEventListener("click", () => {
      renderTelemetry();
      els.sourcesModal.classList.remove("hidden");
    });

    els.openCompareBtn.addEventListener("click", openCompareModal);

    els.discoverForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const query = els.discoverInput.value.trim();
      if (!query) return;
      els.discoverStatus.textContent = "Searching SF Open Data (DataSF), OpenStreetMap Nominatim, and configured APIs…";
      els.discoverResults.innerHTML = "";
      try {
        const res = await fetch("/api/discover", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query }),
        });
        const data = await res.json();
        if (!res.ok) {
          els.discoverStatus.textContent = data.error || "Search failed.";
          return;
        }
        const results = data.results || [];
        els.discoverStatus.textContent = `Checked ${(data.sources_checked || []).join(", ") || "live sources"} — found ${results.length} new SF spot(s).`;
        if (results.length === 0) {
          els.discoverResults.innerHTML = '<div class="discover-item">No additional SF cafes found (or already on the board!).</div>';
          return;
        }
        els.discoverResults.innerHTML = results
          .map(
            (r, idx) => `
          <div class="discover-item">
            <div>
              <strong>${esc(r.name)}</strong>
              <div style="font-size:0.78rem;color:var(--ink-muted);">${esc(r.address)} · ${esc(r.neighborhood)}</div>
              <div style="font-size:0.75rem;color:var(--sage);">${esc(r.roast_profile)}</div>
            </div>
            <button class="btn btn-primary" data-add-idx="${idx}" type="button">+ Add to Map</button>
          </div>
        `
          )
          .join("");

        els.discoverResults.querySelectorAll("button[data-add-idx]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const shop = results[Number(btn.dataset.addIdx)];
            btn.disabled = true;
            btn.textContent = "Adding…";
            await fetch("/api/shops/add", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(shop),
            });
            btn.textContent = "✓ Added";
            await loadShops();
            selectShop(shop.id, true);
          });
        });
      } catch (err) {
        els.discoverStatus.textContent = `Discovery error: ${err.message}`;
      }
    });

    els.keysForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const yelpKey = document.getElementById("yelp-key-input").value.trim();
      const googleKey = document.getElementById("google-key-input").value.trim();
      await fetch("/api/config/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ yelp_api_key: yelpKey, google_places_api_key: googleKey }),
      });
      await fetch(`/api/refresh?preset=${encodeURIComponent(state.preset)}`, { method: "POST" });
      await loadShops();
    });

    // Modal closers
    [
      ["close-detail-btn", els.detailModal],
      ["close-discover-btn", els.discoverModal],
      ["close-sources-btn", els.sourcesModal],
      ["close-compare-btn", els.compareModal],
    ].forEach(([btnId, modal]) => {
      document.getElementById(btnId).addEventListener("click", () => modal.classList.add("hidden"));
      modal.addEventListener("click", (e) => {
        if (e.target === modal) modal.classList.add("hidden");
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        [els.detailModal, els.discoverModal, els.sourcesModal, els.compareModal].forEach((m) => m.classList.add("hidden"));
      }
    });
  }

  initMap();
  wireEvents();
  loadShops();
})();
