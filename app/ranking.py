"""Multi-source ranking engine for San Francisco coffee shops."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

PRESETS: Dict[str, Dict[str, Any]] = {
    "balanced": {
        "label": "SF Brew Index (Balanced)",
        "description": "Balances Google & Yelp Bayesian scores, Eater/Sprudge editorial acclaim, Reddit buzz, and craft.",
        "weights": {"google": 28, "yelp": 24, "editorial": 18, "reddit": 16, "craft": 14},
        "hidden_gem_boost": False,
        "workspace_boost": False,
    },
    "purist": {
        "label": "Coffee Purist",
        "description": "Prioritizes espresso & pour-over craft, editorial pedigree, and r/espresso / r/AskSF consensus.",
        "weights": {"google": 14, "yelp": 10, "editorial": 26, "reddit": 20, "craft": 30},
        "hidden_gem_boost": False,
        "workspace_boost": False,
    },
    "crowd": {
        "label": "Crowd Favorites",
        "description": "Driven heavily by verified Google & Yelp star ratings weighted by review volume.",
        "weights": {"google": 45, "yelp": 43, "editorial": 5, "reddit": 5, "craft": 2},
        "hidden_gem_boost": False,
        "workspace_boost": False,
    },
    "workspace": {
        "label": "Laptop & Study Friendly",
        "description": "Rewards shops with Wi-Fi, seating, and laptop-friendly vibes alongside strong ratings.",
        "weights": {"google": 30, "yelp": 28, "editorial": 12, "reddit": 15, "craft": 15},
        "hidden_gem_boost": False,
        "workspace_boost": True,
    },
    "hidden_gems": {
        "label": "Hidden Gems",
        "description": "Surfaces high-rated neighborhood favorites without penalizing lower review counts.",
        "weights": {"google": 26, "yelp": 24, "editorial": 14, "reddit": 20, "craft": 16},
        "hidden_gem_boost": True,
        "workspace_boost": False,
    },
}


def star_to_100(rating: float) -> float:
    """Map a 1.0–5.0 star rating onto a 0–100 specialty scale.

    A 3.0★ maps to 40, 4.0★ maps to 72, 4.5★ maps to 88, and 5.0★ maps to 100.
    """
    clamped = max(1.0, min(5.0, float(rating)))
    if clamped >= 4.0:
        return 72.0 + (clamped - 4.0) * 28.0
    if clamped >= 3.0:
        return 40.0 + (clamped - 3.0) * 32.0
    return max(0.0, (clamped - 1.0) * 20.0)


def bayesian_rating_score(
    rating: Optional[float],
    reviews: Optional[int],
    prior_mean: float = 4.35,
    min_votes: int = 260,
    hidden_gem_boost: bool = False,
) -> float:
    """Compute a Bayesian-damped 0–100 score from rating and review volume."""
    if rating is None or rating <= 0:
        return 62.0  # Neutral fallback when a newly discovered shop lacks a rating from one platform
    count = max(0, int(reviews or 0))
    if hidden_gem_boost:
        # In Hidden Gems mode, reduce damping and reward high-rated smaller shops (< 850 reviews)
        effective_m = 60
        adj_rating = (count / (count + effective_m)) * rating + (effective_m / (count + effective_m)) * prior_mean
        base = star_to_100(adj_rating)
        if 40 <= count <= 850 and rating >= 4.55:
            base = min(100.0, base + 4.5)
        return round(base, 2)

    adj_rating = (count / (count + min_votes)) * rating + (min_votes / (count + min_votes)) * prior_mean
    # Volume confidence nudge (up to +2.5 pts for 1,500+ reviews)
    volume_bonus = min(2.5, (count / 1500.0) * 2.5)
    return round(min(100.0, star_to_100(adj_rating) + volume_bonus), 2)


def normalize_weights(raw_weights: Optional[Dict[str, float]]) -> Dict[str, float]:
    """Normalize weight dictionary so components sum to 1.0."""
    keys = ("google", "yelp", "editorial", "reddit", "craft")
    default = PRESETS["balanced"]["weights"]
    source = raw_weights or default
    cleaned = {k: max(0.0, float(source.get(k, default[k]))) for k in keys}
    total = sum(cleaned.values())
    if total <= 0:
        return {k: default[k] / 100.0 for k in keys}
    return {k: cleaned[k] / total for k in keys}


def compute_shop_score(
    shop: Dict[str, Any],
    weights: Optional[Dict[str, float]] = None,
    preset: str = "balanced",
) -> Dict[str, Any]:
    """Compute a transparent multi-signal score and breakdown for one shop."""
    preset_cfg = PRESETS.get(preset, PRESETS["balanced"])
    norm_w = normalize_weights(weights or preset_cfg["weights"])
    hidden_gem = bool(preset_cfg.get("hidden_gem_boost", False))
    workspace_mode = bool(preset_cfg.get("workspace_boost", False))

    ratings = shop.get("ratings") or {}
    signals = shop.get("signals") or {}
    amenities = shop.get("amenities") or {}
    live = shop.get("live_enrichment") or {}

    google_score = bayesian_rating_score(
        ratings.get("google_rating"),
        ratings.get("google_reviews"),
        prior_mean=4.45,
        min_votes=240,
        hidden_gem_boost=hidden_gem,
    )
    yelp_score = bayesian_rating_score(
        ratings.get("yelp_rating"),
        ratings.get("yelp_reviews"),
        prior_mean=4.25,
        min_votes=240,
        hidden_gem_boost=hidden_gem,
    )
    editorial_score = float(signals.get("editorial_score", 70.0))
    reddit_score = float(signals.get("reddit_score", 70.0))
    craft_score = float(signals.get("craft_score", 75.0))

    raw_total = (
        norm_w["google"] * google_score
        + norm_w["yelp"] * yelp_score
        + norm_w["editorial"] * editorial_score
        + norm_w["reddit"] * reddit_score
        + norm_w["craft"] * craft_score
    )

    bonus = 0.0
    if workspace_mode:
        if amenities.get("wifi"):
            bonus += 5.0
        if amenities.get("laptop_friendly"):
            bonus += 5.0
        if not amenities.get("wifi") and not amenities.get("laptop_friendly"):
            bonus -= 9.0

    # Small verification boost when live DataSF health inspection score is >= 90
    insp = live.get("inspection_score")
    if isinstance(insp, (int, float)) and insp >= 90:
        bonus += 0.8

    final_score = round(max(0.0, min(99.9, raw_total + bonus)), 1)

    if shop.get("discovered"):
        tier = "Live Discovered"
    elif final_score >= 90.0:
        tier = "SF Icon"
    elif final_score >= 86.0:
        tier = "Standout"
    else:
        tier = "Neighborhood Gem"

    return {
        "computed_score": final_score,
        "tier": tier,
        "score_breakdown": {
            "google": round(google_score, 1),
            "yelp": round(yelp_score, 1),
            "editorial": round(editorial_score, 1),
            "reddit": round(reddit_score, 1),
            "craft": round(craft_score, 1),
            "workspace_bonus": round(bonus, 1),
        },
        "weights_used": {k: round(v * 100, 1) for k, v in norm_w.items()},
    }


def rank_shops(
    shops: List[Dict[str, Any]],
    weights: Optional[Dict[str, float]] = None,
    preset: str = "balanced",
) -> List[Dict[str, Any]]:
    """Score and sort shops descending by computed_score, returning annotated copies."""
    ranked: List[Dict[str, Any]] = []
    for shop in shops:
        item = dict(shop)
        scoring = compute_shop_score(item, weights=weights, preset=preset)
        item.update(scoring)
        ranked.append(item)

    ranked.sort(
        key=lambda s: (
            s["computed_score"],
            (s.get("ratings") or {}).get("google_rating") or 0,
            (s.get("ratings") or {}).get("google_reviews") or 0,
        ),
        reverse=True,
    )
    for idx, item in enumerate(ranked, start=1):
        item["rank"] = idx
    return ranked
