"""Unit and API tests for SF Brew Index."""

from __future__ import annotations

import unittest

from aiohttp.test_utils import TestClient, TestServer

from app.aggregator import _in_sf_bounds, _street_token, _weather_pairing
from app.ranking import bayesian_rating_score, normalize_weights, rank_shops, star_to_100
from app.server import create_app, load_baseline_shops


class TestRankingAndData(unittest.TestCase):
    def test_baseline_shops_valid_sf_coords(self) -> None:
        shops = load_baseline_shops()
        self.assertGreaterEqual(len(shops), 18)
        ids = set()
        for shop in shops:
            self.assertNotIn(shop["id"], ids)
            ids.add(shop["id"])
            self.assertTrue(_in_sf_bounds(shop["lat"], shop["lon"]), f"{shop['name']} out of SF bounds")
            self.assertTrue(shop["address"])
            self.assertTrue(shop["neighborhood"])

    def test_bayesian_and_star_mapping(self) -> None:
        self.assertEqual(star_to_100(5.0), 100.0)
        self.assertEqual(star_to_100(4.0), 72.0)
        high_vol = bayesian_rating_score(4.7, 1400, hidden_gem_boost=False)
        low_vol = bayesian_rating_score(4.7, 25, hidden_gem_boost=False)
        self.assertGreater(high_vol, low_vol)

        gem_boosted = bayesian_rating_score(4.7, 280, hidden_gem_boost=True)
        gem_standard = bayesian_rating_score(4.7, 280, hidden_gem_boost=False)
        self.assertGreater(gem_boosted, gem_standard)

    def test_normalize_weights(self) -> None:
        w = normalize_weights({"google": 50, "yelp": 50, "editorial": 0, "reddit": 0, "craft": 0})
        self.assertAlmostEqual(sum(w.values()), 1.0, places=6)
        self.assertEqual(w["google"], 0.5)
        self.assertEqual(w["yelp"], 0.5)

    def test_workspace_preset_boosts_wifi_shops(self) -> None:
        shops = load_baseline_shops()
        workspace_ranked = rank_shops(shops, preset="workspace")
        top3 = workspace_ranked[:3]
        self.assertTrue(all(s["amenities"]["wifi"] for s in top3))

    def test_aggregator_helpers(self) -> None:
        self.assertEqual(_street_token("1030 Washington St, San Francisco, CA 94108"), "1030 washington")
        self.assertTrue(_in_sf_bounds(37.7749, -122.4194))
        self.assertFalse(_in_sf_bounds(34.0522, -118.2437))
        fog = _weather_pairing(55.0, 80.0, 3)
        self.assertIn("Fog", fog["badge"])


class TestServerAPI(unittest.IsolatedAsyncioTestCase):
    async def test_api_endpoints(self) -> None:
        app = create_app(run_startup_sync=False)
        async with TestClient(TestServer(app)) as client:
            r_idx = await client.get("/")
            self.assertEqual(r_idx.status, 200)
            text = await r_idx.text()
            self.assertIn("SF Brew Index", text)
            self.assertIn("./styles.css", text)
            self.assertIn("./app.js", text)

            self.assertEqual((await client.get("/styles.css")).status, 200)
            self.assertEqual((await client.get("/app.js")).status, 200)
            self.assertEqual((await client.get("/data/shops.json")).status, 200)

            r_health = await client.get("/api/health")
            self.assertEqual(r_health.status, 200)
            h_json = await r_health.json()
            self.assertEqual(h_json["status"], "ok")
            self.assertGreaterEqual(h_json["shop_count"], 18)

            r_all = await client.get("/api/shops?preset=crowd")
            self.assertEqual(r_all.status, 200)
            all_json = await r_all.json()
            self.assertEqual(all_json["shops"][0]["rank"], 1)

            r_shops = await client.get("/api/shops?preset=crowd&wifi=true")
            self.assertEqual(r_shops.status, 200)
            s_json = await r_shops.json()
            self.assertEqual(s_json["preset"], "crowd")
            self.assertTrue(all(s["amenities"]["wifi"] for s in s_json["shops"]))
            self.assertGreaterEqual(s_json["shops"][0]["rank"], 1)

            r_rank = await client.post(
                "/api/rank",
                json={"preset": "balanced", "weights": {"google": 100, "yelp": 0, "editorial": 0, "reddit": 0, "craft": 0}},
            )
            self.assertEqual(r_rank.status == 200, True)
            rk_json = await r_rank.json()
            self.assertEqual(rk_json["shops"][0]["weights_used"]["google"], 100.0)

            r_keys = await client.post("/api/config/keys", json={"yelp_api_key": "", "google_places_api_key": ""})
            self.assertEqual(r_keys.status, 200)
            k_json = await r_keys.json()
            self.assertFalse(k_json["yelp_configured"])


if __name__ == "__main__":
    unittest.main()
