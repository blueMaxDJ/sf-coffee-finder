(() => {
  const STATIC_PRESETS = {
    balanced: {
      label: "SF Brew Index (Balanced)",
      description: "Balances Google & Yelp Bayesian scores, Eater/Sprudge editorial acclaim, Reddit buzz, and craft.",
      weights: { google: 28, yelp: 24, editorial: 18, reddit: 16, craft: 14 },
      hidden_gem_boost: false,
      workspace_boost: false,
    },
    purist: {
      label: "Coffee Purist",
      description: "Prioritizes espresso & pour-over craft, editorial pedigree, and r/espresso / r/AskSF consensus.",
      weights: { google: 14, yelp: 10, editorial: 26, reddit: 20, craft: 30 },
      hidden_gem_boost: false,
      workspace_boost: false,
    },
    crowd: {
      label: "Crowd Favorites",
      description: "Driven heavily by verified Google & Yelp star ratings weighted by review volume.",
      weights: { google: 45, yelp: 43, editorial: 5, reddit: 5, craft: 2 },
      hidden_gem_boost: false,
      workspace_boost: false,
    },
    workspace: {
      label: "Laptop & Study Friendly",
      description: "Rewards shops with Wi-Fi, seating, and laptop-friendly vibes alongside strong ratings.",
      weights: { google: 30, yelp: 28, editorial: 12, reddit: 15, craft: 15 },
      hidden_gem_boost: false,
      workspace_boost: true,
    },
    hidden_gems: {
      label: "Hidden Gems",
      description: "Surfaces high-rated neighborhood favorites without penalizing lower review counts.",
      weights: { google: 26, yelp: 24, editorial: 14, reddit: 20, craft: 16 },
      hidden_gem_boost: true,
      workspace_boost: false,
    },
  };

  const state = {
    staticMode: null, // null = probing, true = GitHub Pages / static, false = Python backend
    rawShops: [],
    shops: [],
    totalCount: 0,
    presets: STATIC_PRESETS,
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

  // --- Client-side Bayesian Ranking Engine (used in static / GitHub Pages mode) ---
  function starTo100(rating) {
    const clamped = Math.max(1.0, Math.min(5.0, Number(rating)));
    if (clamped >= 4.0) return 72.0 + (clamped - 4.0) * 28.0;
    if (clamped >= 3.0) return 40.0 + (clamped - 3.0) * 32.0;
    return Math.max(0.0, (clamped - 1.0) * 20.0);
  }

  function bayesianRatingScore(rating, reviews, priorMean = 4.35, minVotes = 260, hiddenGemBoost = false) {
    if (rating == null || rating <= 0) return 62.0;
    const count = Math.max(0, Math.trunc(reviews || 0));
    if (hiddenGemBoost) {
      const m = 60;
      const adj = (count / (count + m)) * rating + (m / (count + m)) * priorMean;
      let base = starTo100(adj);
      if (count >= 40 && count <= 850 && rating >= 4.55) {
        base = Math.min(100.0, base + 4.5);
      }
      return Math.round(base * 100) / 100;
    }
    const adj = (count / (count + minVotes)) * rating + (minVotes / (count + minVotes)) * priorMean;
    const bonus = Math.min(2.5, (count / 1500.0) * 2.5);
    return Math.round(Math.min(100.0, starTo100(adj) + bonus) * 100) / 100;
  }

  function normalizeWeights(rawWeights) {
    const keys = ["google", "yelp", "editorial", "reddit", "craft"];
    const def = STATIC_PRESETS.balanced.weights;
    const src = rawWeights || def;
    const cleaned = {};
    let total = 0;
    keys.forEach((k) => {
      const v = Math.max(0, Number(src[k] ?? def[k]));
      cleaned[k] = v;
      total += v;
    });
    const out = {};
    keys.forEach((k) => {
      out[k] = total > 0 ? cleaned[k] / total : def[k] / 100.0;
    });
    return out;
  }

  function rankShopsClient(shops, weights, preset) {
    const cfg = STATIC_PRESETS[preset] || STATIC_PRESETS.balanced;
    const w = normalizeWeights(weights || cfg.weights);
    const hiddenGem = Boolean(cfg.hidden_gem_boost);
    const workspaceMode = Boolean(cfg.workspace_boost);

    const ranked = shops.map((shop) => {
      const r = shop.ratings || {};
      const sig = shop.signals || {};
      const am = shop.amenities || {};
      const live = shop.live_enrichment || {};

      const gScore = bayesianRatingScore(r.google_rating, r.google_reviews, 4.45, 240, hiddenGem);
      const yScore = bayesianRatingScore(r.yelp_rating, r.yelp_reviews, 4.25, 240, hiddenGem);
      const edScore = Number(sig.editorial_score ?? 70);
      const rdScore = Number(sig.reddit_score ?? 70);
      const crScore = Number(sig.craft_score ?? 75);

      const rawTotal = w.google * gScore + w.yelp * yScore + w.editorial * edScore + w.reddit * rdScore + w.craft * crScore;
      let bonus = 0;
      if (workspaceMode) {
        if (am.wifi) bonus += 5;
        if (am.laptop_friendly) bonus += 5;
        if (!am.wifi && !am.laptop_friendly) bonus -= 9;
      }
      if (typeof live.inspection_score === "number" && live.inspection_score >= 90) {
        bonus += 0.8;
      }
      const finalScore = Math.round(Math.max(0, Math.min(99.9, rawTotal + bonus)) * 10) / 10;
      let tier = "Neighborhood Gem";
      if (shop.discovered) tier = "Live Discovered";
      else if (finalScore >= 90.0) tier = "SF Icon";
      else if (finalScore >= 86.0) tier = "Standout";

      return {
        ...shop,
        computed_score: finalScore,
        tier,
        score_breakdown: {
          google: Math.round(gScore * 10) / 10,
          yelp: Math.round(yScore * 10) / 10,
          editorial: Math.round(edScore * 10) / 10,
          reddit: Math.round(rdScore * 10) / 10,
          craft: Math.round(crScore * 10) / 10,
          workspace_bonus: Math.round(bonus * 10) / 10,
        },
      };
    });

    ranked.sort((a, b) => {
      if (b.computed_score !== a.computed_score) return b.computed_score - a.computed_score;
      const grDiff = (b.ratings?.google_rating || 0) - (a.ratings?.google_rating || 0);
      if (grDiff !== 0) return grDiff;
      return (b.ratings?.google_reviews || 0) - (a.ratings?.google_reviews || 0);
    });
    ranked.forEach((s, idx) => {
      s.rank = idx + 1;
    });
    return ranked;
  }

  function filterShopsClient(shops) {
    const q = state.filters.q.trim().toLowerCase();
    const nb = state.filters.neighborhood.trim().toLowerCase();
    return shops.filter((s) => {
      if (nb && nb !== "all" && !(s.neighborhood || "").toLowerCase().includes(nb)) return false;
      const am = s.amenities || {};
      if (state.filters.wifi && !am.wifi) return false;
      if (state.filters.laptop && !am.laptop_friendly) return false;
      if (state.filters.roaster && !am.in_house_roaster) return false;
      if (state.filters.pour_over && !am.pour_over) return false;
      if (state.filters.outdoor && !am.outdoor_seating) return false;
      if (q) {
        const hay = [
          s.name,
          s.branch,
          s.neighborhood,
          s.address,
          s.roast_profile,
          s.summary,
          ...(s.signature_drinks || []),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  async function fetchStaticWeather() {
    const started = performance.now();
    try {
      const url =
        "https://api.open-meteo.com/v1/forecast?latitude=37.7749&longitude=-122.4194&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,cloud_cover&temperature_unit=fahrenheit&wind_speed_unit=mph";
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const cur = data.current || {};
      const temp = Number(cur.temperature_2m ?? 60);
      const cloud = Number(cur.cloud_cover ?? 25);
      const code = Number(cur.weather_code ?? 0);
      let badge = "Mild SF Breeze";
      let suggestion = "Walk-and-sip weather — grab a Gibraltar at Ritual or a Pandan Aerocano at Paper Son.";
      if (code >= 51) {
        badge = "Rainy SF Day";
        suggestion = "Warm up with a Velvet Cappuccino at Linea Caffe or a Snowy Plover indoors in Sunset.";
      } else if (cloud >= 65 || temp <= 58) {
        badge = "Karl the Fog / Crisp Air";
        suggestion = "Classic fog weather — try a hot Cocoa Cappuccino at The Coffee Movement or a single-origin pour-over at Saint Frank.";
      } else if (temp >= 72) {
        badge = "Sunny SF";
        suggestion = "Bright SF sunshine — ideal for an Espresso Tonic at Saint Frank, Cool Hunter at SPRO, or iced Snowy Plover at Andytown.";
      }
      return {
        status: "ok",
        source: "Open-Meteo Live",
        temp_f: Math.round(temp * 10) / 10,
        badge,
        suggestion,
        latency_ms: Math.round(performance.now() - started),
      };
    } catch (err) {
      return { status: "error", source: "Open-Meteo Live", error: err.message, latency_ms: Math.round(performance.now() - started) };
    }
  }

  async function discoverStaticNominatim(query) {
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query + " coffee San Francisco CA")}&format=json&addressdetails=1&limit=6`;
    const resp = await fetch(url);
    if (!resp.ok) return [];
    const rows = await resp.json();
    const existingNames = new Set(state.rawShops.map((s) => s.name.toLowerCase()));
    const results = [];
    for (const row of rows) {
      const lat = Number(row.lat);
      const lon = Number(row.lon);
      if (!(lat >= 37.7 && lat <= 37.835 && lon >= -122.52 && lon <= -122.35)) continue;
      const addrObj = row.address || {};
      const street = [addrObj.house_number, addrObj.road].filter(Boolean).join(" ") || (row.display_name || "").split(",")[0];
      const fullAddr = `${street}, San Francisco, CA ${addrObj.postcode || "94103"}`;
      const name = row.name || street;
      if (existingNames.has(name.toLowerCase())) continue;
      existingNames.add(name.toLowerCase());
      const nb = addrObj.neighbourhood || addrObj.suburb || "San Francisco";
      results.push({
        id: `osm-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Math.abs(Math.round(lat * 10000))}`,
        name,
        branch: nb,
        neighborhood: nb,
        address: fullAddr,
        lat,
        lon,
        website: "",
        hours: "Check shop website / Google Maps",
        price: "$$",
        roaster_type: "OpenStreetMap Live Discovery",
        roast_profile: "Discovered live via OpenStreetMap Nominatim",
        signature_drinks: ["Espresso", "Pour-Over"],
        amenities: { wifi: true, laptop_friendly: true, in_house_roaster: false, pour_over: true, outdoor_seating: false, pastries: true },
        ratings: { google_rating: null, google_reviews: 0, yelp_rating: null, yelp_reviews: 0 },
        signals: {
          editorial_score: 68,
          reddit_score: 70,
          craft_score: 74,
          editorial_sources: [{ name: "OpenStreetMap Live", note: `Discovered live for '${query}'.` }],
          reddit_mentions: [],
        },
        pros: ["Located live in San Francisco via OpenStreetMap Nominatim"],
        cons: ["Static GitHub Pages mode: open Google Maps / Yelp links below for live user stars"],
        summary: `Live-discovered San Francisco cafe at ${fullAddr} matching '${query}'.`,
        discovered: true,
      });
    }
    return results;
  }

  function initMap() {
    if (typeof window.L === "undefined") {
      document.getElementById("sf-map").innerHTML =
        '<div style="padding:24px;text-align:center;color:#5c5048;">Interactive map unavailable offline. Shop coordinates remain listed in each card.</div>';
      return;
    }
    const map = L.map("sf-map", { zoomControl: true }).setView([37.772, -122.442], 12);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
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
          <p>Try clearing a filter chip or use <strong>+ Discover Any SF Cafe</strong> to search live via OpenStreetMap Nominatim.</p>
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
          ? `<span class="rating-badge verified" title="SF Dept of Public Health Inspection Score">DPH ${live.inspection_score}/100 ✓</span>`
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
    const osmUrl = `https://www.openstreetmap.org/?mlat=${encodeURIComponent(shop.lat)}&mlon=${encodeURIComponent(shop.lon)}#map=17/${encodeURIComponent(shop.lat)}/${encodeURIComponent(shop.lon)}`;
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
        <a class="btn btn-primary" href="${osmUrl}" target="_blank" rel="noopener">OpenStreetMap ↗</a>
        <a class="btn btn-ghost" href="${gMapsUrl}" target="_blank" rel="noopener">Google Maps ↗</a>
        <a class="btn btn-ghost" href="${yelpUrl}" target="_blank" rel="noopener">Yelp ↗</a>
        ${shop.website ? `<a class="btn btn-ghost" href="${esc(shop.website)}" target="_blank" rel="noopener">Official Website ↗</a>` : ""}
        ${shop.website && !state.staticMode ? `<button id="probe-site-btn" class="btn btn-ghost" type="button">🔍 Probe Live Website</button>` : ""}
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
      if (state.compareIds.length >= 3) state.compareIds.shift();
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
    if (state.staticMode) {
      els.keysForm.classList.add("hidden");
    } else {
      els.keysForm.classList.remove("hidden");
    }
  }

  async function detectMode() {
    if (state.staticMode !== null) return state.staticMode;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1200);
      const res = await fetch("./api/health", { signal: ctrl.signal });
      clearTimeout(timer);
      state.staticMode = !res.ok;
    } catch {
      state.staticMode = true;
    }
    return state.staticMode;
  }

  async function loadShops() {
    const isStatic = await detectMode();

    if (!isStatic) {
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
      state.presets = data.presets || STATIC_PRESETS;
      state.weather = data.weather;
      state.lastRefresh = data.last_refresh;

      renderWeather();
      renderNeighborhoods(data.neighborhoods || []);
      renderShopList(state.totalCount);
      updateMapMarkers();
      renderTelemetry();
      return;
    }

    // Static GitHub Pages mode
    if (state.rawShops.length === 0) {
      const res = await fetch("./data/shops.json");
      state.rawShops = await res.json();
      state.weather = await fetchStaticWeather();
      const verifiedCount = state.rawShops.filter((s) => s.live_enrichment && (s.live_enrichment.datasf_registered || s.live_enrichment.inspection_score)).length;
      state.lastRefresh = {
        sources: [
          {
            source: "Open-Meteo SF Weather",
            status: state.weather.status,
            detail: state.weather.status === "ok" ? `${state.weather.temp_f}°F — ${state.weather.badge}` : state.weather.error,
            latency_ms: state.weather.latency_ms,
          },
          {
            source: "OpenStreetMap Tiles & Nominatim",
            status: "ok",
            detail: "OpenStreetMap basemap & live SF cafe discovery active (no API key required)",
            latency_ms: 0,
          },
          {
            source: "SF Open Data (DataSF Snapshot)",
            status: "ok",
            detail: `${verifiedCount} shops pre-verified from City of SF Registry & DPH`,
            latency_ms: 0,
          },
          {
            source: "Multi-Source Review Dataset",
            status: "ok",
            detail: "Verified Google, Yelp, Eater SF, Sprudge & Reddit scores loaded (no API key required)",
            latency_ms: 0,
          },
        ],
      };
    }

    const ranked = rankShopsClient(state.rawShops, state.customWeights, state.preset);
    state.totalCount = ranked.length;
    state.shops = filterShopsClient(ranked);
    const neighborhoods = [...new Set(state.rawShops.map((s) => s.neighborhood || "San Francisco"))].sort();

    renderWeather();
    renderNeighborhoods(neighborhoods);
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

    document.querySelectorAll("input[data-weight]").forEach((slider) => {
      slider.addEventListener("input", () => {
        const weights = {};
        document.querySelectorAll("input[data-weight]").forEach((s) => {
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
        if (state.staticMode) {
          state.weather = await fetchStaticWeather();
          if (state.lastRefresh?.sources?.[0]) {
            state.lastRefresh.sources[0] = {
              source: "Open-Meteo SF Weather",
              status: state.weather.status,
              detail: state.weather.status === "ok" ? `${state.weather.temp_f}°F — ${state.weather.badge}` : state.weather.error,
              latency_ms: state.weather.latency_ms,
            };
          }
          renderWeather();
          renderTelemetry();
        } else {
          const res = await fetch(`/api/refresh?preset=${encodeURIComponent(state.preset)}`, { method: "POST" });
          const data = await res.json();
          state.lastRefresh = data.report;
          state.weather = data.report?.weather;
          await loadShops();
        }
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
      els.discoverStatus.textContent = state.staticMode
        ? "Searching OpenStreetMap Nominatim live for San Francisco cafes…"
        : "Searching SF Open Data (DataSF), OpenStreetMap Nominatim, and configured APIs…";
      els.discoverResults.innerHTML = "";
      try {
        let results = [];
        let checked = [];
        if (state.staticMode) {
          checked = ["OpenStreetMap Nominatim"];
          results = await discoverStaticNominatim(query);
        } else {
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
          results = data.results || [];
          checked = data.sources_checked || [];
        }

        els.discoverStatus.textContent = `Checked ${checked.join(", ") || "live sources"} — found ${results.length} new SF spot(s).`;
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
            if (state.staticMode) {
              if (!state.rawShops.some((s) => s.id === shop.id)) {
                state.rawShops.push(shop);
              }
            } else {
              await fetch("/api/shops/add", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(shop),
              });
            }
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
      if (state.staticMode) return;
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
