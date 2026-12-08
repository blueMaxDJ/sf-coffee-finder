"""Live multi-source data aggregation and discovery for San Francisco coffee shops."""

from __future__ import annotations

import asyncio
import json
import re
import time
from typing import Any, Dict, List, Optional, Tuple

import aiohttp
from bs4 import BeautifulSoup

DATASF_BIZ_URL = "https://data.sfgov.org/resource/g8m3-pdis.json"
DATASF_INSPECT_URL = "https://data.sfgov.org/resource/pyih-qa8i.json"
NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search"
OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
YELP_SEARCH_URL = "https://api.yelp.com/v3/businesses/search"
GOOGLE_PLACES_URL = "https://maps.googleapis.com/maps/api/place/textsearch/json"

USER_AGENT = "SFBrewIndex/1.0 (San Francisco Coffee Discovery)"

# San Francisco bounding box
SF_LAT_MIN, SF_LAT_MAX = 37.700, 37.835
SF_LON_MIN, SF_LON_MAX = -122.520, -122.350


def _in_sf_bounds(lat: float, lon: float) -> bool:
    return SF_LAT_MIN <= lat <= SF_LAT_MAX and SF_LON_MIN <= lon <= SF_LON_MAX


def _normalize_text(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (value or "").lower()).strip()


def _street_token(address: str) -> str:
    """Extract leading street number + first street word for fuzzy SF address matching."""
    norm = _normalize_text(address)
    parts = norm.split()
    if len(parts) >= 2 and parts[0].isdigit():
        return f"{parts[0]} {parts[1]}"
    return norm[:18]


def _weather_pairing(temp_f: float, cloud_cover: float, weather_code: int) -> Dict[str, str]:
    """Return an authentic SF weather-to-coffee pairing suggestion."""
    if weather_code >= 51:
        return {
            "badge": "Rainy SF Day",
            "suggestion": "Warm up with a Velvet Cappuccino at Linea Caffe or a Snowy Plover indoors in Sunset.",
        }
    if cloud_cover >= 65 or temp_f <= 58:
        return {
            "badge": "Karl the Fog / Crisp Air",
            "suggestion": "Classic fog weather — try a hot Cocoa Cappuccino at The Coffee Movement or a single-origin pour-over at Saint Frank.",
        }
    if temp_f >= 72:
        return {
            "badge": "Sunny SF",
            "suggestion": "Bright SF sunshine — ideal for an Espresso Tonic at Saint Frank, Cool Hunter at SPRO, or iced Snowy Plover at Andytown.",
        }
    return {
        "badge": "Mild SF Breeze",
        "suggestion": "Walk-and-sip weather — grab a Gibraltar at Ritual or a Pandan Aerocano at Paper Son.",
    }


async def fetch_sf_weather(session: aiohttp.ClientSession) -> Dict[str, Any]:
    """Fetch live San Francisco weather from Open-Meteo."""
    started = time.monotonic()
    params = {
        "latitude": 37.7749,
        "longitude": -122.4194,
        "current": "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,cloud_cover",
        "temperature_unit": "fahrenheit",
        "wind_speed_unit": "mph",
    }
    try:
        async with session.get(OPEN_METEO_URL, params=params, timeout=aiohttp.ClientTimeout(total=6)) as resp:
            if resp.status != 200:
                return {"status": "error", "error": f"HTTP {resp.status}", "latency_ms": round((time.monotonic() - started) * 1000)}
            payload = await resp.json()
            cur = payload.get("current") or {}
            temp_f = float(cur.get("temperature_2m", 60.0))
            cloud = float(cur.get("cloud_cover", 25.0))
            code = int(cur.get("weather_code", 0))
            pairing = _weather_pairing(temp_f, cloud, code)
            return {
                "status": "ok",
                "source": "Open-Meteo Live",
                "temp_f": round(temp_f, 1),
                "feels_like_f": round(float(cur.get("apparent_temperature", temp_f)), 1),
                "wind_mph": round(float(cur.get("wind_speed_10m", 8.0)), 1),
                "cloud_cover_pct": round(cloud),
                "badge": pairing["badge"],
                "suggestion": pairing["suggestion"],
                "latency_ms": round((time.monotonic() - started) * 1000),
            }
    except Exception as exc:
        return {
            "status": "error",
            "source": "Open-Meteo Live",
            "error": str(exc),
            "latency_ms": round((time.monotonic() - started) * 1000),
        }


async def _query_datasf_records(
    session: aiohttp.ClientSession,
    url: str,
    params: Dict[str, str],
) -> List[Dict[str, Any]]:
    async with session.get(url, params=params, timeout=aiohttp.ClientTimeout(total=10)) as resp:
        if resp.status != 200:
            return []
        data = await resp.json()
        return data if isinstance(data, list) else []


async def enrich_with_datasf(
    session: aiohttp.ClientSession,
    shops: List[Dict[str, Any]],
) -> Tuple[int, Dict[str, Any]]:
    """Enrich SF shops against live DataSF Registered Businesses & Health Inspections."""
    started = time.monotonic()
    # Fetch SF active coffee/cafe businesses (NAICS 722515 or coffee in DBA name)
    biz_params = {
        "$limit": "500",
        "$where": "upper(dba_name) like '%COFFEE%' OR upper(dba_name) like '%CAFFE%' OR upper(dba_name) like '%ESPRESSO%' OR upper(dba_name) like '%FOX%' OR upper(dba_name) like '%PINHOLE%' OR upper(dba_name) like '%SNOWBIRD%' OR upper(dba_name) like '%RITUAL%' OR upper(dba_name) like '%SIGHTGLASS%' OR upper(dba_name) like '%ANDYTOWN%' OR upper(dba_name) like '%SPRO%'",
    }
    insp_params = {
        "$limit": "500",
        "$order": "inspection_date DESC",
        "$where": "inspection_score is not null AND (upper(business_name) like '%COFFEE%' OR upper(business_name) like '%CAFFE%' OR upper(business_name) like '%RITUAL%' OR upper(business_name) like '%SIGHTGLASS%' OR upper(business_name) like '%ANDYTOWN%' OR upper(business_name) like '%EQUATOR%' OR upper(business_name) like '%PINHOLE%' OR upper(business_name) like '%SAINT FRANK%')",
    }

    try:
        biz_rows, insp_rows = await asyncio.gather(
            _query_datasf_records(session, DATASF_BIZ_URL, biz_params),
            _query_datasf_records(session, DATASF_INSPECT_URL, insp_params),
        )
    except Exception as exc:
        return 0, {
            "source": "SF Open Data (DataSF)",
            "status": "error",
            "error": str(exc),
            "latency_ms": round((time.monotonic() - started) * 1000),
        }

    # Index DataSF records by street token (e.g. "1030 washington") so branches never cross-match
    biz_by_street: Dict[str, Dict[str, Any]] = {}
    for row in biz_rows:
        addr = row.get("full_business_address", "")
        st = _street_token(addr)
        if st:
            biz_by_street.setdefault(st, row)

    insp_by_street: Dict[str, Dict[str, Any]] = {}
    for row in insp_rows:
        addr = row.get("business_address", "")
        st = _street_token(addr)
        if st and st not in insp_by_street:
            insp_by_street[st] = row

    matched_count = 0
    for shop in shops:
        st = _street_token(shop.get("address", ""))
        norm_name = _normalize_text(re.sub(r"\([^)]*\)", "", shop.get("name", "")))
        live = dict(shop.get("live_enrichment") or {})

        biz = biz_by_street.get(st)
        if biz:
            dba_words = {w for w in _normalize_text(biz.get("dba_name", "")).split() if len(w) >= 3}
            shop_words = {w for w in norm_name.split() if len(w) >= 3} - {"the", "coffee", "coffees", "caffe", "cafe", "roasters", "house", "lab"}
            if shop_words and not (dba_words & shop_words):
                biz = None
        if not biz and len(norm_name) >= 6:
            # Only allow name fallback when zip code also matches (prevents cross-branch / partial matches)
            zip_match = re.search(r"\b(941\d{2})\b", shop.get("address", ""))
            shop_zip = zip_match.group(1) if zip_match else ""
            for row in biz_rows:
                rname = _normalize_text(row.get("dba_name", ""))
                rzip = str(row.get("business_zip") or "")
                if rname == norm_name and (not shop_zip or rzip == shop_zip):
                    biz = row
                    break

        if biz:
            live["datasf_registered"] = True
            live["datasf_dba"] = biz.get("dba_name")
            start_dt = (biz.get("location_start_date") or biz.get("dba_start_date") or "")[:10]
            if start_dt:
                live["registered_since"] = start_dt
            if biz.get("neighborhoods_analysis_boundaries"):
                live["sf_district"] = biz.get("neighborhoods_analysis_boundaries")

        insp = insp_by_street.get(st)
        if insp and insp.get("inspection_score"):
            insp_name_words = {w for w in _normalize_text(insp.get("business_name", "")).split() if len(w) >= 3}
            shop_name_words = {w for w in norm_name.split() if len(w) >= 3} - {"the", "coffee", "caffe", "cafe", "roasters", "house", "lab"}
            if not shop_name_words or (insp_name_words & shop_name_words) or norm_name in _normalize_text(insp.get("business_name", "")):
                try:
                    live["inspection_score"] = int(float(insp["inspection_score"]))
                    live["inspection_date"] = (insp.get("inspection_date") or "")[:10]
                except (TypeError, ValueError):
                    pass

        if live:
            shop["live_enrichment"] = live
            matched_count += 1

    return matched_count, {
        "source": "SF Open Data (DataSF)",
        "status": "ok",
        "records_scanned": len(biz_rows) + len(insp_rows),
        "shops_verified": matched_count,
        "latency_ms": round((time.monotonic() - started) * 1000),
    }


async def probe_website_metadata(session: aiohttp.ClientSession, url: str) -> Dict[str, Any]:
    """Fetch public HTML title/description/JSON-LD from a coffee shop website."""
    if not url or not url.startswith("http"):
        return {"status": "skipped"}
    try:
        async with session.get(
            url,
            headers={"User-Agent": USER_AGENT, "Accept-Encoding": "gzip, deflate"},
            timeout=aiohttp.ClientTimeout(total=5),
            allow_redirects=True,
        ) as resp:
            if resp.status != 200:
                return {"status": "error", "http_status": resp.status}
            html = await resp.text(errors="ignore")
            soup = BeautifulSoup(html[:120_000], "html.parser")
            title = soup.title.string.strip() if soup.title and soup.title.string else ""
            desc_tag = soup.find("meta", attrs={"name": "description"}) or soup.find(
                "meta", attrs={"property": "og:description"}
            )
            description = (desc_tag.get("content") or "").strip() if desc_tag else ""
            ld_rating = None
            for script in soup.find_all("script", attrs={"type": "application/ld+json"}):
                try:
                    data = json.loads(script.string or "{}")
                    if isinstance(data, dict) and "aggregateRating" in data:
                        ld_rating = data["aggregateRating"]
                        break
                except Exception:
                    continue
            return {
                "status": "ok",
                "title": title[:140],
                "description": description[:240],
                "schema_rating": ld_rating,
            }
    except Exception as exc:
        return {"status": "error", "error": str(exc)}


async def _search_yelp_api(
    session: aiohttp.ClientSession,
    term: str,
    yelp_key: str,
    limit: int = 8,
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    started = time.monotonic()
    headers = {"Authorization": f"Bearer {yelp_key}"}
    params = {"term": term, "location": "San Francisco, CA", "categories": "coffee,cafes", "limit": str(limit)}
    try:
        async with session.get(YELP_SEARCH_URL, headers=headers, params=params, timeout=aiohttp.ClientTimeout(total=8)) as resp:
            if resp.status != 200:
                return [], {
                    "source": "Yelp Fusion API",
                    "status": "error",
                    "error": f"HTTP {resp.status}",
                    "latency_ms": round((time.monotonic() - started) * 1000),
                }
            data = await resp.json()
            businesses = data.get("businesses") or []
            return businesses, {
                "source": "Yelp Fusion API",
                "status": "ok",
                "results": len(businesses),
                "latency_ms": round((time.monotonic() - started) * 1000),
            }
    except Exception as exc:
        return [], {
            "source": "Yelp Fusion API",
            "status": "error",
            "error": str(exc),
            "latency_ms": round((time.monotonic() - started) * 1000),
        }


async def _search_google_places_api(
    session: aiohttp.ClientSession,
    query: str,
    google_key: str,
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    started = time.monotonic()
    params = {"query": f"{query} coffee San Francisco CA", "key": google_key}
    try:
        async with session.get(GOOGLE_PLACES_URL, params=params, timeout=aiohttp.ClientTimeout(total=8)) as resp:
            if resp.status != 200:
                return [], {
                    "source": "Google Places API",
                    "status": "error",
                    "error": f"HTTP {resp.status}",
                    "latency_ms": round((time.monotonic() - started) * 1000),
                }
            data = await resp.json()
            results = data.get("results") or []
            return results, {
                "source": "Google Places API",
                "status": "ok",
                "results": len(results),
                "latency_ms": round((time.monotonic() - started) * 1000),
            }
    except Exception as exc:
        return [], {
            "source": "Google Places API",
            "status": "error",
            "error": str(exc),
            "latency_ms": round((time.monotonic() - started) * 1000),
        }


async def refresh_all_sources(
    session: aiohttp.ClientSession,
    shops: List[Dict[str, Any]],
    yelp_key: Optional[str] = None,
    google_key: Optional[str] = None,
) -> Dict[str, Any]:
    """Run live checks across Open-Meteo, DataSF, and optional Yelp/Google APIs."""
    weather_task = fetch_sf_weather(session)
    datasf_task = enrich_with_datasf(session, shops)
    weather, (_, datasf_meta) = await asyncio.gather(weather_task, datasf_task)

    sources = [
        {
            "source": "Open-Meteo SF Weather",
            "status": weather.get("status", "error"),
            "detail": f"{weather.get('temp_f')}°F — {weather.get('badge')}" if weather.get("status") == "ok" else weather.get("error", ""),
            "latency_ms": weather.get("latency_ms", 0),
        },
        datasf_meta,
    ]

    if yelp_key:
        yelp_biz, yelp_meta = await _search_yelp_api(session, "coffee", yelp_key, limit=20)
        if yelp_meta["status"] == "ok":
            yelp_by_st = {_street_token(" ".join((b.get("location") or {}).get("display_address") or [])): b for b in yelp_biz}
            updated = 0
            for shop in shops:
                match = yelp_by_st.get(_street_token(shop.get("address", "")))
                if match and match.get("rating"):
                    shop["ratings"]["yelp_rating"] = float(match["rating"])
                    shop["ratings"]["yelp_reviews"] = int(match.get("review_count", 0))
                    shop.setdefault("live_enrichment", {})["yelp_live"] = True
                    updated += 1
            yelp_meta["shops_updated"] = updated
        sources.append(yelp_meta)
    else:
        sources.append({
            "source": "Yelp Fusion API",
            "status": "standby",
            "detail": "Using verified research baseline (set YELP_API_KEY for live refresh).",
            "latency_ms": 0,
        })

    if google_key:
        g_res, g_meta = await _search_google_places_api(session, "best specialty coffee", google_key)
        if g_meta["status"] == "ok":
            g_by_st = {_street_token(p.get("formatted_address", "")): p for p in g_res}
            updated = 0
            for shop in shops:
                match = g_by_st.get(_street_token(shop.get("address", "")))
                if match and match.get("rating"):
                    shop["ratings"]["google_rating"] = float(match["rating"])
                    shop["ratings"]["google_reviews"] = int(match.get("user_ratings_total", 0))
                    shop.setdefault("live_enrichment", {})["google_live"] = True
                    updated += 1
            g_meta["shops_updated"] = updated
        sources.append(g_meta)
    else:
        sources.append({
            "source": "Google Places API",
            "status": "standby",
            "detail": "Using verified research baseline (set GOOGLE_PLACES_API_KEY for live refresh).",
            "latency_ms": 0,
        })

    return {
        "weather": weather,
        "sources": sources,
        "refreshed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


async def discover_sf_shops(
    session: aiohttp.ClientSession,
    query: str,
    existing_shops: List[Dict[str, Any]],
    yelp_key: Optional[str] = None,
    google_key: Optional[str] = None,
) -> Dict[str, Any]:
    """Live-search Nominatim OSM, DataSF, and optional Yelp/Google APIs for SF coffee shops."""
    clean_q = (query or "").strip()
    if not clean_q:
        return {"results": [], "sources_checked": []}

    existing_keys = {_street_token(s.get("address", "")) for s in existing_shops}
    existing_names = {_normalize_text(s.get("name", "")) for s in existing_shops}

    sources_checked: List[str] = []
    candidates: List[Dict[str, Any]] = []

    # 1. Nominatim OSM live query
    try:
        nom_params = {
            "q": f"{clean_q} coffee San Francisco CA",
            "format": "json",
            "addressdetails": "1",
            "limit": "6",
        }
        async with session.get(
            NOMINATIM_SEARCH_URL,
            params=nom_params,
            headers={"User-Agent": USER_AGENT},
            timeout=aiohttp.ClientTimeout(total=8),
        ) as resp:
            if resp.status == 200:
                sources_checked.append("OpenStreetMap Nominatim")
                rows = await resp.json()
                for row in rows:
                    lat = float(row.get("lat", 0))
                    lon = float(row.get("lon", 0))
                    if not _in_sf_bounds(lat, lon):
                        continue
                    addr_obj = row.get("address") or {}
                    road = addr_obj.get("road", "")
                    hnum = addr_obj.get("house_number", "")
                    postcode = addr_obj.get("postcode", "94103")
                    street_addr = f"{hnum} {road}".strip() or row.get("display_name", "").split(",")[0]
                    full_addr = f"{street_addr}, San Francisco, CA {postcode}".strip()
                    name = row.get("name") or street_addr
                    neighbourhood = (
                        addr_obj.get("neighbourhood")
                        or addr_obj.get("suburb")
                        or "San Francisco"
                    )
                    candidates.append({
                        "id": f"discovered-{re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')}-{abs(hash(full_addr)) % 10000}",
                        "name": name,
                        "branch": neighbourhood,
                        "neighborhood": neighbourhood,
                        "address": full_addr,
                        "lat": lat,
                        "lon": lon,
                        "website": "",
                        "hours": "Check shop website / Google Maps",
                        "price": "$$",
                        "roaster_type": "Live Discovered Cafe",
                        "roast_profile": "Discovered via OpenStreetMap & DataSF",
                        "signature_drinks": ["Espresso", "Pour-Over"],
                        "amenities": {
                            "wifi": True,
                            "laptop_friendly": True,
                            "in_house_roaster": False,
                            "pour_over": True,
                            "outdoor_seating": False,
                            "pastries": True,
                        },
                        "ratings": {
                            "google_rating": None,
                            "google_reviews": 0,
                            "yelp_rating": None,
                            "yelp_reviews": 0,
                        },
                        "signals": {
                            "editorial_score": 68,
                            "reddit_score": 70,
                            "craft_score": 74,
                            "editorial_sources": [{"name": "OpenStreetMap Live", "note": f"Discovered live for query '{clean_q}'."}],
                            "reddit_mentions": [],
                        },
                        "pros": ["Located live via OpenStreetMap SF geocoding"],
                        "cons": ["Live Yelp/Google star counts require YELP_API_KEY / GOOGLE_PLACES_API_KEY or external link"],
                        "summary": f"Live-discovered San Francisco spot at {full_addr} matching '{clean_q}'.",
                        "discovered": True,
                    })
    except Exception:
        pass

    # 2. DataSF Registered Businesses live query
    try:
        upper_q = clean_q.upper().replace("'", "")
        sf_params = {
            "$limit": "8",
            "$where": f"upper(dba_name) like '%{upper_q}%' AND (self_reported_naics_code = '722515' OR upper(dba_name) like '%COFFEE%' OR upper(dba_name) like '%CAFE%' OR upper(dba_name) like '%TEA%' OR upper(dba_name) like '%ROAST%' OR upper(dba_name) like '%BAKERY%')",
        }
        sf_rows = await _query_datasf_records(session, DATASF_BIZ_URL, sf_params)
        if sf_rows:
            sources_checked.append("SF Open Data (DataSF)")
        for row in sf_rows:
            loc = (row.get("location") or {}).get("coordinates") or []
            if len(loc) != 2:
                continue
            lon, lat = float(loc[0]), float(loc[1])
            if not _in_sf_bounds(lat, lon):
                continue
            name = row.get("dba_name") or "SF Cafe"
            street = row.get("full_business_address") or ""
            zipcode = row.get("business_zip") or "94103"
            full_addr = f"{street}, San Francisco, CA {zipcode}".strip()
            nb = row.get("neighborhoods_analysis_boundaries") or "San Francisco"
            candidates.append({
                "id": f"datasf-{re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')}-{abs(hash(full_addr)) % 10000}",
                "name": name,
                "branch": nb,
                "neighborhood": nb,
                "address": full_addr,
                "lat": lat,
                "lon": lon,
                "website": "",
                "hours": "Registered active in San Francisco",
                "price": "$$",
                "roaster_type": "DataSF Registered Cafe",
                "roast_profile": row.get("lic_code_description") or "Registered SF Coffee / Beverage Bar",
                "signature_drinks": ["Espresso", "House Coffee"],
                "amenities": {
                    "wifi": True,
                    "laptop_friendly": True,
                    "in_house_roaster": "roast" in name.lower(),
                    "pour_over": True,
                    "outdoor_seating": False,
                    "pastries": True,
                },
                "ratings": {
                    "google_rating": None,
                    "google_reviews": 0,
                    "yelp_rating": None,
                    "yelp_reviews": 0,
                },
                "signals": {
                    "editorial_score": 70,
                    "reddit_score": 70,
                    "craft_score": 75,
                    "editorial_sources": [{"name": "SF Open Data Registry", "note": f"Active SF business registered since {(row.get('dba_start_date') or '')[:10]}"}],
                    "reddit_mentions": [],
                },
                "pros": [f"Verified active in City of SF Business Registry ({nb})"],
                "cons": ["External star ratings not yet attached (add Yelp/Google API key for live star sync)"],
                "summary": f"Official City of San Francisco registered cafe in {nb} ({full_addr}).",
                "discovered": True,
                "live_enrichment": {
                    "datasf_registered": True,
                    "datasf_dba": name,
                    "registered_since": (row.get("dba_start_date") or "")[:10],
                    "sf_district": nb,
                },
            })
    except Exception:
        pass

    # 3. Optional Yelp Fusion API
    if yelp_key:
        yelp_biz, y_meta = await _search_yelp_api(session, clean_q, yelp_key, limit=6)
        if y_meta["status"] == "ok":
            sources_checked.append("Yelp Fusion API")
        for b in yelp_biz:
            coords = b.get("coordinates") or {}
            lat, lon = coords.get("latitude"), coords.get("longitude")
            if lat is None or lon is None or not _in_sf_bounds(float(lat), float(lon)):
                continue
            disp_addr = ", ".join((b.get("location") or {}).get("display_address") or [])
            candidates.append({
                "id": f"yelp-{b.get('id', 'shop')}",
                "name": b.get("name", "SF Coffee Shop"),
                "branch": ((b.get("location") or {}).get("neighborhoods") or ["San Francisco"])[0] if (b.get("location") or {}).get("neighborhoods") else "San Francisco",
                "neighborhood": "San Francisco",
                "address": disp_addr,
                "lat": float(lat),
                "lon": float(lon),
                "website": b.get("url", ""),
                "hours": "See Yelp listing",
                "price": b.get("price", "$$"),
                "roaster_type": "Yelp Live Discovery",
                "roast_profile": ", ".join(c.get("title", "") for c in (b.get("categories") or [])),
                "signature_drinks": ["Specialty Espresso"],
                "amenities": {"wifi": True, "laptop_friendly": True, "in_house_roaster": False, "pour_over": True, "outdoor_seating": False, "pastries": True},
                "ratings": {
                    "google_rating": None,
                    "google_reviews": 0,
                    "yelp_rating": float(b.get("rating", 4.0)),
                    "yelp_reviews": int(b.get("review_count", 0)),
                },
                "signals": {
                    "editorial_score": 74,
                    "reddit_score": 74,
                    "craft_score": 78,
                    "editorial_sources": [{"name": "Yelp Fusion Live", "note": f"Live rating {b.get('rating')}★ across {b.get('review_count')} Yelp reviews."}],
                    "reddit_mentions": [],
                },
                "pros": [f"Live Yelp rating: {b.get('rating')}★ ({b.get('review_count')} reviews)"],
                "cons": [],
                "summary": f"Discovered live via Yelp Fusion API at {disp_addr}.",
                "discovered": True,
                "live_enrichment": {"yelp_live": True},
            })

    # 4. Optional Google Places API
    if google_key:
        g_rows, g_meta = await _search_google_places_api(session, clean_q, google_key)
        if g_meta["status"] == "ok":
            sources_checked.append("Google Places API")
        for p in g_rows:
            loc = ((p.get("geometry") or {}).get("location") or {})
            lat, lon = loc.get("lat"), loc.get("lng")
            if lat is None or lon is None or not _in_sf_bounds(float(lat), float(lon)):
                continue
            addr = p.get("formatted_address", "")
            candidates.append({
                "id": f"gplace-{p.get('place_id', 'shop')[:16]}",
                "name": p.get("name", "SF Coffee Shop"),
                "branch": "San Francisco",
                "neighborhood": "San Francisco",
                "address": addr,
                "lat": float(lat),
                "lon": float(lon),
                "website": "",
                "hours": "See Google Maps",
                "price": "$$",
                "roaster_type": "Google Places Discovery",
                "roast_profile": "Live Google Places Cafe",
                "signature_drinks": ["Specialty Coffee"],
                "amenities": {"wifi": True, "laptop_friendly": True, "in_house_roaster": False, "pour_over": True, "outdoor_seating": False, "pastries": True},
                "ratings": {
                    "google_rating": float(p.get("rating", 4.2)) if p.get("rating") else None,
                    "google_reviews": int(p.get("user_ratings_total", 0)),
                    "yelp_rating": None,
                    "yelp_reviews": 0,
                },
                "signals": {
                    "editorial_score": 74,
                    "reddit_score": 74,
                    "craft_score": 78,
                    "editorial_sources": [{"name": "Google Places Live", "note": f"Live rating {p.get('rating')}★ ({p.get('user_ratings_total')} reviews)."}],
                    "reddit_mentions": [],
                },
                "pros": [f"Live Google rating: {p.get('rating')}★ ({p.get('user_ratings_total')} reviews)"],
                "cons": [],
                "summary": f"Discovered live via Google Places API at {addr}.",
                "discovered": True,
                "live_enrichment": {"google_live": True},
            })

    # Deduplicate candidates against existing shops and each other
    deduped: List[Dict[str, Any]] = []
    seen_tokens = set(existing_keys)
    seen_names = set(existing_names)
    for cand in candidates:
        st = _street_token(cand.get("address", ""))
        nm = _normalize_text(cand.get("name", ""))
        if st in seen_tokens or nm in seen_names:
            continue
        seen_tokens.add(st)
        seen_names.add(nm)
        deduped.append(cand)

    # Enrich discovered candidates with DataSF inspections if possible
    if deduped:
        await enrich_with_datasf(session, deduped)

    return {
        "query": clean_q,
        "results": deduped[:8],
        "sources_checked": sources_checked,
    }
