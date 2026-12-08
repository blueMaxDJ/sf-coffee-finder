# SF Brew Index — San Francisco Multi-Source Coffee Finder

An interactive web app that finds and ranks the best coffee shops in San Francisco by combining reviews and signals from **Google**, **Yelp**, **editorial guides** (Eater SF, Sprudge, The Bold Italic), **Reddit** (`r/AskSF`, `r/sanfrancisco`, `r/espresso`), **SF Open Data (DataSF)**, **OpenStreetMap Nominatim**, and live **Open-Meteo** SF weather pairings.

Live Static Site: **https://bluemaxdj.github.io/sf-coffee-finder/**

## Features
- **Multi-Source Ranking Engine (`app/ranking.py`)**: Computes a transparent 0–100 **SF Brew Index** using Bayesian volume-damped Google & Yelp scores, editorial acclaim, Reddit buzz, and specialty craft signals.
- **Interactive Ranking Modes & Custom Sliders**: Switch between *Balanced Index*, *Coffee Purist*, *Crowd Favorites*, *Laptop & Study*, and *Hidden Gems*, or drag custom sliders for each source weight.
- **Interactive San Francisco Map (`static/app.js`)**: Leaflet map with rank-colored markers, synchronized shop cards, neighborhood zoom shortcuts, and side-by-side comparison (up to 3 shops).
- **Live Data Aggregation (`app/aggregator.py`)**:
  - **SF Open Data (DataSF)**: Live checks against SF Registered Business Locations and SF DPH health inspection scores.
  - **OpenStreetMap Nominatim + DataSF Discovery**: Search for any SF cafe via **+ Discover Any SF Cafe** and add it directly to the map.
  - **Live Website Probe**: Inspect any coffee shop's live site title, meta description, and Schema.org ratings.
  - **Open-Meteo SF Weather**: Real-time San Francisco weather with fog/sun coffee pairings.
  - **Optional Yelp Fusion & Google Places API Keys**: Add `YELP_API_KEY` or `GOOGLE_PLACES_API_KEY` in `.env` (or in the UI's Data Sources modal) for live star/review-count refreshes.

## Quick Start

```bash
python3 -m app.server
```

Then open **http://localhost:8080** in your browser (override port with `PORT=8787 python3 -m app.server`).

## Tests

```bash
python3 -m unittest -v tests/test_app.py
```
