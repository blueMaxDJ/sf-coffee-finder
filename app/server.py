"""Async web server and REST API for SF Brew Index."""

from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import aiohttp
from aiohttp import web
from dotenv import load_dotenv

from app.aggregator import (
    discover_sf_shops,
    fetch_sf_weather,
    probe_website_metadata,
    refresh_all_sources,
)
from app.ranking import PRESETS, rank_shops

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_PATH = ROOT_DIR / "data" / "shops.json"
STATIC_DIR = ROOT_DIR / "static"


class AppState:
    """In-memory runtime state for shops, live weather cache, and API config."""

    def __init__(self, shops: List[Dict[str, Any]]) -> None:
        self.shops: List[Dict[str, Any]] = shops
        self.weather: Optional[Dict[str, Any]] = None
        self.weather_fetched_at: float = 0.0
        self.last_refresh: Optional[Dict[str, Any]] = None
        self.yelp_api_key: str = os.getenv("YELP_API_KEY", "").strip()
        self.google_places_api_key: str = os.getenv("GOOGLE_PLACES_API_KEY", "").strip()
        self.client_session: Optional[aiohttp.ClientSession] = None


STATE_KEY = web.AppKey("state", AppState)


def load_baseline_shops(path: Path = DATA_PATH) -> List[Dict[str, Any]]:
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _filter_shops(shops: List[Dict[str, Any]], query_params: Any) -> List[Dict[str, Any]]:
    q = (query_params.get("q") or "").strip().lower()
    neighborhood = (query_params.get("neighborhood") or "").strip().lower()
    require_wifi = query_params.get("wifi") == "true"
    require_laptop = query_params.get("laptop") == "true"
    require_roaster = query_params.get("roaster") == "true"
    require_pourover = query_params.get("pour_over") == "true"
    require_outdoor = query_params.get("outdoor") == "true"

    filtered: List[Dict[str, Any]] = []
    for s in shops:
        if neighborhood and neighborhood != "all" and neighborhood not in (s.get("neighborhood") or "").lower():
            continue
        amenities = s.get("amenities") or {}
        if require_wifi and not amenities.get("wifi"):
            continue
        if require_laptop and not amenities.get("laptop_friendly"):
            continue
        if require_roaster and not amenities.get("in_house_roaster"):
            continue
        if require_pourover and not amenities.get("pour_over"):
            continue
        if require_outdoor and not amenities.get("outdoor_seating"):
            continue
        if q:
            haystack = " ".join([
                s.get("name", ""),
                s.get("branch", ""),
                s.get("neighborhood", ""),
                s.get("address", ""),
                s.get("roast_profile", ""),
                s.get("summary", ""),
                " ".join(s.get("signature_drinks") or []),
            ]).lower()
            if q not in haystack:
                continue
        filtered.append(s)
    return filtered


def _extract_weights_from_params(params: Any) -> Optional[Dict[str, float]]:
    keys = ("google", "yelp", "editorial", "reddit", "craft")
    found: Dict[str, float] = {}
    for k in keys:
        raw = params.get(f"w_{k}")
        if raw is not None and raw != "":
            try:
                found[k] = float(raw)
            except ValueError:
                pass
    return found if len(found) == len(keys) else None


async def handle_index(_request: web.Request) -> web.FileResponse:
    return web.FileResponse(STATIC_DIR / "index.html")


async def handle_static_css(_request: web.Request) -> web.FileResponse:
    return web.FileResponse(STATIC_DIR / "styles.css")


async def handle_static_js(_request: web.Request) -> web.FileResponse:
    return web.FileResponse(STATIC_DIR / "app.js")


async def handle_shops_json(_request: web.Request) -> web.FileResponse:
    return web.FileResponse(DATA_PATH)


async def handle_health(request: web.Request) -> web.Response:
    state = request.app[STATE_KEY]
    return web.json_response({
        "status": "ok",
        "shop_count": len(state.shops),
        "yelp_configured": bool(state.yelp_api_key),
        "google_configured": bool(state.google_places_api_key),
    })


async def handle_get_shops(request: web.Request) -> web.Response:
    state = request.app[STATE_KEY]
    preset = request.query.get("preset") or "balanced"
    if preset not in PRESETS:
        preset = "balanced"
    weights = _extract_weights_from_params(request.query)

    # Refresh weather cache every 10 minutes lazily
    now = time.monotonic()
    if state.client_session and (state.weather is None or now - state.weather_fetched_at > 600):
        state.weather = await fetch_sf_weather(state.client_session)
        state.weather_fetched_at = now

    ranked = rank_shops(state.shops, weights=weights, preset=preset)
    filtered = _filter_shops(ranked, request.query)
    neighborhoods = sorted({s.get("neighborhood", "San Francisco") for s in state.shops})

    return web.json_response({
        "shops": filtered,
        "total_shops": len(state.shops),
        "filtered_count": len(filtered),
        "preset": preset,
        "presets": PRESETS,
        "neighborhoods": neighborhoods,
        "weather": state.weather,
        "last_refresh": state.last_refresh,
        "config": {
            "yelp_configured": bool(state.yelp_api_key),
            "google_configured": bool(state.google_places_api_key),
        },
    })


async def handle_rank_shops(request: web.Request) -> web.Response:
    state = request.app[STATE_KEY]
    try:
        body = await request.json()
    except Exception:
        body = {}
    preset = body.get("preset") or "balanced"
    if preset not in PRESETS:
        preset = "balanced"
    weights = body.get("weights")
    ranked = rank_shops(state.shops, weights=weights, preset=preset)
    return web.json_response({"shops": ranked, "preset": preset})


async def handle_refresh(request: web.Request) -> web.Response:
    state = request.app[STATE_KEY]
    if not state.client_session:
        return web.json_response({"error": "HTTP client unavailable"}, status=500)

    report = await refresh_all_sources(
        state.client_session,
        state.shops,
        yelp_key=state.yelp_api_key or None,
        google_key=state.google_places_api_key or None,
    )
    state.weather = report.get("weather")
    state.weather_fetched_at = time.monotonic()
    state.last_refresh = report

    preset = request.query.get("preset") or "balanced"
    ranked = rank_shops(state.shops, preset=preset)
    return web.json_response({"report": report, "shops": ranked})


async def handle_discover(request: web.Request) -> web.Response:
    state = request.app[STATE_KEY]
    if not state.client_session:
        return web.json_response({"error": "HTTP client unavailable"}, status=500)

    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON body"}, status=400)

    query = (body.get("query") or "").strip()
    if len(query) < 2:
        return web.json_response({"error": "Please enter at least 2 characters to search."}, status=400)

    discovery = await discover_sf_shops(
        state.client_session,
        query,
        state.shops,
        yelp_key=state.yelp_api_key or None,
        google_key=state.google_places_api_key or None,
    )
    ranked_results = rank_shops(discovery["results"]) if discovery["results"] else []
    return web.json_response({
        "query": query,
        "results": ranked_results,
        "sources_checked": discovery["sources_checked"],
    })


async def handle_add_shop(request: web.Request) -> web.Response:
    state = request.app[STATE_KEY]
    try:
        shop = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON payload"}, status=400)

    if not shop.get("id") or not shop.get("name"):
        return web.json_response({"error": "Shop requires id and name"}, status=400)

    existing_ids = {s.get("id") for s in state.shops}
    if shop["id"] not in existing_ids:
        state.shops.append(shop)

    ranked = rank_shops(state.shops)
    return web.json_response({"added": True, "total_shops": len(state.shops), "shops": ranked})


async def handle_probe_website(request: web.Request) -> web.Response:
    state = request.app[STATE_KEY]
    if not state.client_session:
        return web.json_response({"error": "HTTP client unavailable"}, status=500)
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    shop_id = body.get("shop_id")
    shop = next((s for s in state.shops if s.get("id") == shop_id), None)
    url = body.get("url") or (shop.get("website") if shop else "")
    meta = await probe_website_metadata(state.client_session, url)
    if shop and meta.get("status") == "ok":
        shop.setdefault("live_enrichment", {})["website_probe"] = meta
    return web.json_response({"shop_id": shop_id, "probe": meta})


async def handle_config_keys(request: web.Request) -> web.Response:
    state = request.app[STATE_KEY]
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"error": "Invalid JSON"}, status=400)

    if "yelp_api_key" in body:
        state.yelp_api_key = str(body["yelp_api_key"] or "").strip()
    if "google_places_api_key" in body:
        state.google_places_api_key = str(body["google_places_api_key"] or "").strip()

    return web.json_response({
        "yelp_configured": bool(state.yelp_api_key),
        "google_configured": bool(state.google_places_api_key),
    })


async def _initial_sync(app: web.Application) -> None:
    state = app[STATE_KEY]
    try:
        report = await refresh_all_sources(
            state.client_session,
            state.shops,
            yelp_key=state.yelp_api_key or None,
            google_key=state.google_places_api_key or None,
        )
        state.weather = report.get("weather")
        state.weather_fetched_at = time.monotonic()
        state.last_refresh = report
    except Exception:
        pass


async def on_startup(app: web.Application) -> None:
    state = app[STATE_KEY]
    state.client_session = aiohttp.ClientSession()
    app["sync_task"] = asyncio.create_task(_initial_sync(app))


async def on_cleanup(app: web.Application) -> None:
    sync_task = app.get("sync_task")
    if sync_task and not sync_task.done():
        sync_task.cancel()
    state = app[STATE_KEY]
    if state.client_session:
        await state.client_session.close()


def create_app(run_startup_sync: bool = True) -> web.Application:
    load_dotenv()
    shops = load_baseline_shops()
    app = web.Application()
    app[STATE_KEY] = AppState(shops)

    if run_startup_sync:
        app.on_startup.append(on_startup)
    else:
        async def _init_session(a: web.Application) -> None:
            a[STATE_KEY].client_session = aiohttp.ClientSession()
        app.on_startup.append(_init_session)

    app.on_cleanup.append(on_cleanup)

    app.router.add_get("/", handle_index)
    app.router.add_get("/styles.css", handle_static_css)
    app.router.add_get("/app.js", handle_static_js)
    app.router.add_get("/data/shops.json", handle_shops_json)
    app.router.add_get("/api/health", handle_health)
    app.router.add_get("/api/shops", handle_get_shops)
    app.router.add_post("/api/rank", handle_rank_shops)
    app.router.add_post("/api/refresh", handle_refresh)
    app.router.add_post("/api/discover", handle_discover)
    app.router.add_post("/api/shops/add", handle_add_shop)
    app.router.add_post("/api/shops/probe", handle_probe_website)
    app.router.add_post("/api/config/keys", handle_config_keys)
    app.router.add_static("/static/", STATIC_DIR, show_index=False)
    return app


def main() -> None:
    load_dotenv()
    port = int(os.getenv("PORT", "8080"))
    host = os.getenv("HOST", "0.0.0.0")
    app = create_app(run_startup_sync=True)
    web.run_app(app, host=host, port=port)


if __name__ == "__main__":
    main()
