#!/usr/bin/env python3
"""
Build the static habitat grid used by the WeChMap app.

The grid covers Belgium in regular lat/lon cells of 0.0075 deg lon x 0.005 deg lat
(roughly 530 m x 560 m). Each layer is one uint8 per cell; layers are stored
row-major (north row first), concatenated, and gzip-compressed into
public/data/grid.bin. Layer names, scaling and provenance go into
public/data/grid.json.

Two stages:

  base    Heavy raster processing (run once, results are committed):
            - Belgium mask + region (Natural Earth admin-1)
            - land cover fractions (ESA WorldCover 2021, 10 m)
            - conifer share of tree cover (Sentinel-2 L2A leaf-off NDVI, March)
            - elevation, slope, topographic position (Copernicus DEM GLO-30)

  enrich  Light API calls (run in CI, weekly):
            - topsoil pH, clay, sand, organic carbon (ISRIC SoilGrids 2.0 WCS)
            - observations of the 10 target species in Belgium (GBIF)

Usage:
  python tools/build_grid.py base   [--cache DIR]
  python tools/build_grid.py fine   [--cache DIR]   (12 m vegetation tiles, needs the base cache)
  python tools/build_grid.py enrich [--skip-soil] [--skip-gbif]
"""
from __future__ import annotations

import argparse
import datetime as dt
import gzip
import io
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "public" / "data"
# gzip-compressed, but deliberately not named *.gz: Android packaging strips ".gz" from asset names
GRID_BIN = DATA_DIR / "grid.bin"
GRID_META = DATA_DIR / "grid.json"
SPECIES_JSON = ROOT / "src" / "species.json"

# ---------------------------------------------------------------- grid definition
LON0, LON1 = 2.50, 6.43
LAT0, LAT1 = 49.48, 51.52
DLON, DLAT = 0.0075, 0.005
COLS = round((LON1 - LON0) / DLON)  # 524
ROWS = round((LAT1 - LAT0) / DLAT)  # 408
FINE = 8  # fine working grid = 8x8 sub-cells per cell (~66 m x 70 m)
FCOLS, FROWS = COLS * FINE, ROWS * FINE

MISSING = 255

BASE_LAYERS = [
    # name, description, scale note
    ("region", "0 outside Belgium, 1 Flanders, 2 Wallonia, 3 Brussels", "code"),
    ("tree", "tree cover fraction (WorldCover)", "percent"),
    ("conifer", "conifer share of tree cover (Sentinel-2 leaf-off NDVI); 255 = no trees", "percent"),
    ("grass", "grassland fraction (WorldCover)", "percent"),
    ("shrub", "shrubland fraction (WorldCover)", "percent"),
    ("crop", "cropland fraction (WorldCover)", "percent"),
    ("built", "built-up fraction (WorldCover)", "percent"),
    ("wet", "water + herbaceous wetland fraction (WorldCover)", "percent"),
    ("edge", "forest edge density: share of fine tree pixels touching open land", "percent"),
    ("elev", "mean elevation (Copernicus DEM)", "metres / 3"),
    ("slope", "mean slope (Copernicus DEM)", "degrees * 5"),
    ("tpi", "topographic position: elevation minus 2 km neighbourhood mean", "metres + 128"),
]
SOIL_LAYERS = [
    ("ph", "topsoil pH(H2O) 5-15 cm (SoilGrids)", "pH * 10; 255 missing"),
    ("clay", "topsoil clay 5-15 cm (SoilGrids)", "percent; 255 missing"),
    ("sand", "topsoil sand 5-15 cm (SoilGrids)", "percent; 255 missing"),
    ("soc", "topsoil organic carbon 5-15 cm (SoilGrids)", "g/kg (capped 254); 255 missing"),
]


def species_list():
    return json.loads(SPECIES_JSON.read_text())


def all_layer_names():
    names = [n for n, _, _ in BASE_LAYERS] + [n for n, _, _ in SOIL_LAYERS]
    names += ["obs_" + s["id"] for s in species_list()]
    return names


def cell_transform():
    from rasterio.transform import from_origin
    return from_origin(LON0, LAT1, DLON, DLAT)


def fine_transform():
    from rasterio.transform import from_origin
    return from_origin(LON0, LAT1, DLON / FINE, DLAT / FINE)


def block_mean(a: np.ndarray, valid: np.ndarray | None = None) -> np.ndarray:
    """Mean over FINE x FINE blocks of a fine-grid array."""
    a = a.astype(np.float64)
    if valid is None:
        return a.reshape(ROWS, FINE, COLS, FINE).mean(axis=(1, 3))
    v = valid.astype(np.float64)
    s = (a * v).reshape(ROWS, FINE, COLS, FINE).sum(axis=(1, 3))
    n = v.reshape(ROWS, FINE, COLS, FINE).sum(axis=(1, 3))
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(n > 0, s / n, np.nan)


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- I/O of the grid
def load_grid():
    meta = json.loads(GRID_META.read_text())
    raw = gzip.decompress(GRID_BIN.read_bytes())
    arr = np.frombuffer(raw, dtype=np.uint8).reshape(len(meta["layers"]), ROWS, COLS).copy()
    layers = {l["name"]: arr[i] for i, l in enumerate(meta["layers"])}
    return meta, layers


def save_grid(meta: dict, layers: dict[str, np.ndarray]):
    names = all_layer_names()
    descr = {n: (d, s) for n, d, s in BASE_LAYERS + SOIL_LAYERS}
    sp = {"obs_" + s["id"]: s for s in species_list()}
    out = []
    meta_layers = []
    for n in names:
        a = layers.get(n)
        if a is None:  # soil layers default to "missing", observation layers to "no records"
            a = np.full((ROWS, COLS), MISSING if n in descr else 0, np.uint8)
        out.append(a.astype(np.uint8))
        if n in descr:
            meta_layers.append({"name": n, "description": descr[n][0], "scale": descr[n][1]})
        else:
            meta_layers.append({"name": n, "description": f"GBIF observation density of {sp[n]['latin']}",
                                "scale": "log-scaled smoothed record density, 0-254"})
    meta["layers"] = meta_layers
    meta["grid"] = {"lon0": LON0, "lat1": LAT1, "dlon": DLON, "dlat": DLAT, "cols": COLS, "rows": ROWS,
                    "order": "row-major, first row is the northern edge"}
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    GRID_BIN.write_bytes(gzip.compress(np.stack(out).tobytes(), compresslevel=9, mtime=0))
    GRID_META.write_text(json.dumps(meta, indent=1))
    log(f"wrote {GRID_BIN} ({GRID_BIN.stat().st_size/1e6:.2f} MB) and {GRID_META}")


# ---------------------------------------------------------------- base stage
def stage_mask(cache: Path):
    """Rasterise Belgian regions (Natural Earth admin-1) on the cell grid."""
    from rasterio.features import rasterize
    from shapely.geometry import shape, mapping
    from shapely.ops import unary_union

    src = cache / "ne_admin1.geojson"
    if not src.exists():
        url = ("https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
               "ne_10m_admin_1_states_provinces.geojson")
        log("downloading", url)
        src.write_bytes(http_get(url))
    d = json.loads(src.read_text())
    code = {"Flemish": 1, "Walloon": 2, "Capital Region": 3}
    regions = {1: [], 2: [], 3: []}
    for f in d["features"]:
        p = f["properties"]
        if p.get("adm0_a3") != "BEL":
            continue
        regions[code[p["region"]]].append(shape(f["geometry"]))
    shapes = []
    outline = []
    for c, geoms in regions.items():
        g = unary_union(geoms)
        shapes.append((mapping(g), c))
        outline.append({"type": "Feature", "properties": {"region": {1: "Flanders", 2: "Wallonia", 3: "Brussels"}[c]},
                        "geometry": mapping(g.simplify(0.002, preserve_topology=True))})
    # Brussels drawn last so it wins on shared edges
    region = rasterize(shapes, out_shape=(ROWS, COLS), transform=cell_transform(), fill=0,
                       all_touched=True, dtype=np.uint8)
    fine_region = rasterize(shapes, out_shape=(FROWS, FCOLS), transform=fine_transform(), fill=0,
                            all_touched=False, dtype=np.uint8)
    geo = {"type": "FeatureCollection", "features": outline}
    (DATA_DIR / "belgium.geojson").write_text(json.dumps(round_coords(geo)))
    log("mask: cells in Belgium", int((region > 0).sum()))
    return region, fine_region


def round_coords(obj, nd=4):
    if isinstance(obj, float):
        return round(obj, nd)
    if isinstance(obj, (list, tuple)):
        return [round_coords(x, nd) for x in obj]
    if isinstance(obj, dict):
        return {k: round_coords(v, nd) for k, v in obj.items()}
    return obj


def warp_to_fine(url: str, resampling, band: int = 1, dtype="float32", nodata=None, fill=np.nan,
                 transform=None, shape=None, crs="EPSG:4326"):
    """Read a remote raster (via GDAL /vsicurl/) warped onto the fine lat/lon grid."""
    import rasterio
    from rasterio.vrt import WarpedVRT

    transform = transform or fine_transform()
    h, w = shape or (FROWS, FCOLS)
    path = url if url.startswith("/vsi") else "/vsicurl/" + url
    with rasterio.open(path) as src:
        dst_nodata = 0 if np.dtype(dtype).kind in "ui" else -9999.0
        with WarpedVRT(src, crs=crs, transform=transform, width=w, height=h,
                       resampling=resampling, src_nodata=nodata if nodata is not None else src.nodata,
                       nodata=dst_nodata) as vrt:
            arr = vrt.read(band, out_dtype=dtype, masked=True)
    return np.ma.filled(arr.astype(dtype), fill)


def stage_worldcover(cache: Path, fine_region):
    from rasterio.enums import Resampling

    out = cache / "worldcover_fine.npy"
    if out.exists():
        lc = np.load(out)
    else:
        lc = np.zeros((FROWS, FCOLS), np.uint8)
        for lat in (48, 51):
            for lon in (0, 3, 6):
                url = (f"https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/"
                       f"ESA_WorldCover_10m_2021_v200_N{lat:02d}E{lon:03d}_Map.tif")
                log("worldcover", url)
                a = warp_to_fine(url, Resampling.mode, dtype="uint8", nodata=0, fill=0)
                lc = np.where(lc == 0, a, lc)
        np.save(out, lc)
    inside = fine_region > 0
    frac = {}
    for name, classes in {"tree": [10], "grass": [30], "shrub": [20], "crop": [40], "built": [50],
                          "wet": [80, 90]}.items():
        m = np.isin(lc, classes)
        frac[name] = np.nan_to_num(block_mean(m, inside | (lc > 0))) * 100
    # forest edge: tree pixel with at least one 4-neighbour that is open (not tree, not built)
    tree = lc == 10
    open_ = np.isin(lc, [20, 30, 40, 60, 90, 100])
    nb_open = np.zeros_like(tree)
    nb_open[1:, :] |= open_[:-1, :]
    nb_open[:-1, :] |= open_[1:, :]
    nb_open[:, 1:] |= open_[:, :-1]
    nb_open[:, :-1] |= open_[:, 1:]
    edge = tree & nb_open
    # 2x amplification: an edge share of 50 % of fine pixels is a very "edgy" cell
    frac["edge"] = np.clip(np.nan_to_num(block_mean(edge, inside | (lc > 0))) * 200, 0, 100)
    log("worldcover: mean tree % in Belgium", float(frac["tree"][block_mean(inside) > 0.5].mean()))
    return lc, frac


# Sentinel-2 scenes: cloud-free, leaf-off (March), chosen from the AWS sentinel-cogs archive.
S2_SCENES = [
    "31/U/DS/2022/3/S2B_31UDS_20220319_1_L2A",
    "31/U/ES/2022/3/S2B_31UES_20220326_0_L2A",
    "31/U/FS/2022/3/S2B_31UFS_20220323_0_L2A",
    "31/U/ER/2025/3/S2B_31UER_20250320_0_L2A",
    "31/U/FR/2022/3/S2B_31UFR_20220323_0_L2A",
    "31/U/FQ/2022/3/S2B_31UFQ_20220323_0_L2A",
    "31/U/GR/2022/3/S2B_31UGR_20220323_0_L2A",
    "31/U/GS/2022/3/S2B_31UGS_20220323_0_L2A",
    "32/U/LA/2022/3/S2B_32ULA_20220323_0_L2A",
    "32/U/LB/2022/3/S2B_32ULB_20220323_0_L2A",
    # northern strip (Kempen, Antwerp, Zeeland border) lies in the T row
    "31/U/DT/2022/3/S2B_31UDT_20220319_0_L2A",
    "31/U/ET/2022/3/S2B_31UET_20220326_0_L2A",
    "31/U/FT/2022/3/S2A_31UFT_20220321_0_L2A",
]
S2_BASE = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/"


def stage_leaftype(cache: Path, lc, fine_region):
    """Conifer share of tree cover from leaf-off NDVI.

    In March, before bud-burst, deciduous broadleaf canopies are bare (NDVI ~0.25-0.5)
    while evergreen conifers (spruce, pine, Douglas fir) stay green (NDVI ~0.65-0.85).
    Larch is deciduous and will be counted as broadleaf; that is acceptable.
    """
    from rasterio.enums import Resampling

    out = cache / "ndvi_fine.npy"
    if out.exists():
        ndvi = np.load(out)
    else:
        ndvi = np.full((FROWS, FCOLS), np.nan, np.float32)
        for scene in S2_SCENES:
            base = S2_BASE + scene + "/"
            log("sentinel-2", scene)
            try:
                red = warp_to_fine(base + "B04.tif", Resampling.average, nodata=0)
                nir = warp_to_fine(base + "B08.tif", Resampling.average, nodata=0)
                scl = warp_to_fine(base + "SCL.tif", Resampling.nearest, dtype="uint8", nodata=0, fill=0)
            except Exception as e:  # scene may be missing (e.g. T row naming); keep going
                log("  skipped:", e)
                continue
            # Processing baseline >= 04.00 adds a +1000 DN offset, but parts of the archive were
            # re-harmonised. Detect it from the data: dark targets (water, conifers) have red
            # reflectance < 0.05, so the 1st percentile of red DN is < 1000 only without offset.
            valid_dn = np.isin(scl, [4, 5, 6]) & (red > 0)
            off = 0.1 if valid_dn.any() and np.percentile(red[valid_dn], 1) > 950 else 0.0
            log(f"  reflectance offset applied: {off}")
            r = red * 1e-4 - off
            n = nir * 1e-4 - off
            with np.errstate(invalid="ignore", divide="ignore"):
                v = (n - r) / (n + r)
            ok = np.isin(scl, [4, 5]) & np.isfinite(v)  # vegetation / bare soil, no cloud/shadow/snow
            ndvi = np.where(np.isnan(ndvi) & ok, v, ndvi).astype(np.float32)
        np.save(out, ndvi)
    tree = lc == 10
    valid = tree & np.isfinite(ndvi)
    # soft classification between 0.5 (bare broadleaf) and 0.68 (evergreen)
    p_conifer = np.clip((ndvi - 0.50) / 0.18, 0, 1)
    share = block_mean(np.nan_to_num(p_conifer), valid) * 100
    share = np.where(np.isnan(share), MISSING, share)
    vals = share[(share != MISSING)]
    log("leaftype: tree cells", vals.size, "mean conifer share", float(vals.mean()) if vals.size else None)
    return share


def stage_dem(cache: Path, fine_region):
    from rasterio.enums import Resampling

    out = cache / "dem_fine.npy"
    if out.exists():
        dem = np.load(out)
    else:
        dem = np.full((FROWS, FCOLS), np.nan, np.float32)
        for lat in (49, 50, 51):
            for lon in (2, 3, 4, 5, 6):
                name = f"Copernicus_DSM_COG_10_N{lat:02d}_00_E{lon:03d}_00_DEM"
                url = f"https://copernicus-dem-30m.s3.amazonaws.com/{name}/{name}.tif"
                log("dem", name)
                try:
                    a = warp_to_fine(url, Resampling.average)
                except Exception as e:
                    log("  skipped:", e)
                    continue
                dem = np.where(np.isnan(dem), a, dem).astype(np.float32)
        np.save(out, dem)
    # slope on the fine grid
    lat_c = np.linspace(LAT1, LAT0, FROWS)[:, None]
    dy = DLAT / FINE * 111_320
    dx = DLON / FINE * 111_320 * np.cos(np.radians(lat_c))
    gy, gx = np.gradient(np.nan_to_num(dem, nan=0.0))
    slope = np.degrees(np.arctan(np.hypot(gx / dx, gy / dy)))
    valid = np.isfinite(dem) & (fine_region > 0)
    elev = block_mean(np.nan_to_num(dem), valid)
    slope_c = block_mean(slope, valid)
    # TPI: cell elevation minus mean of a ~2 km (4 cell radius) window
    e = np.nan_to_num(elev, nan=0.0)
    w = (~np.isnan(elev)).astype(float)
    k = 4
    pad_e = np.pad(e, k)
    pad_w = np.pad(w, k)
    s = np.zeros_like(e)
    n = np.zeros_like(e)
    for di in range(-k, k + 1):
        for dj in range(-k, k + 1):
            s += pad_e[k + di:k + di + ROWS, k + dj:k + dj + COLS]
            n += pad_w[k + di:k + di + ROWS, k + dj:k + dj + COLS]
    with np.errstate(invalid="ignore", divide="ignore"):
        tpi = e - s / np.maximum(n, 1)
    log("dem: max elevation", float(np.nanmax(elev)))
    return elev, slope_c, tpi


def run_base(cache: Path):
    cache.mkdir(parents=True, exist_ok=True)
    region, fine_region = stage_mask(cache)
    lc, frac = stage_worldcover(cache, fine_region)
    conifer = stage_leaftype(cache, lc, fine_region)
    elev, slope, tpi = stage_dem(cache, fine_region)

    def u8(a, lo=0, hi=254):
        return np.clip(np.rint(np.nan_to_num(a, nan=0)), lo, hi).astype(np.uint8)

    outside = region == 0
    layers = {
        "region": region,
        "tree": u8(frac["tree"]),
        "conifer": np.where(frac["tree"] < 1, MISSING, u8(conifer, hi=255)).astype(np.uint8),
        "grass": u8(frac["grass"]),
        "shrub": u8(frac["shrub"]),
        "crop": u8(frac["crop"]),
        "built": u8(frac["built"]),
        "wet": u8(frac["wet"]),
        "edge": u8(frac["edge"]),
        "elev": u8(elev / 3),
        "slope": u8(slope * 5),
        "tpi": u8(tpi + 128, 0, 255),
    }
    for k, a in layers.items():
        if k != "region":
            a[outside] = 0 if k != "conifer" else MISSING
    meta = {
        "built": dt.date.today().isoformat(),
        "sources": {
            "boundaries": "Natural Earth 1:10m admin-1 (public domain)",
            "landcover": "ESA WorldCover 2021 v200, 10 m (CC BY 4.0, (c) ESA WorldCover project)",
            "leaftype": "Copernicus Sentinel-2 L2A, leaf-off scenes March 2022/2025 (AWS sentinel-cogs)",
            "elevation": "Copernicus DEM GLO-30 ((c) DLR e.V. 2010-2014 and (c) Airbus 2014-2018, ESA)",
        },
        "available": {"base": True, "soil": False, "gbif": False},
        "gbif": {},
    }
    save_grid(meta, layers)


# ---------------------------------------------------------------- fine stage (12 m vegetation tiles)
FINE_Z = 13
FINE_DIR = ROOT / "public" / "fine"
MERC = 20037508.342789244
FINE_CLASSES = [  # value v is stored in a grayscale PNG as v * 16
    (0, "outside"), (1, "broadleaf forest"), (2, "conifer forest"), (3, "broadleaf forest edge"),
    (4, "conifer forest edge"), (5, "grassland"), (6, "grassland near trees"), (7, "heath / shrubland"),
    (8, "cropland"), (9, "built-up"), (10, "water"), (11, "wetland"), (12, "bare ground / moss"),
]


def lon2tx(lon, z):
    return (lon + 180) / 360 * 2 ** z


def lat2ty(lat, z):
    r = math.radians(lat)
    return (1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * 2 ** z


def dilate(mask, r):
    out = mask.copy()
    for di in range(-r, r + 1):
        for dj in range(-r, r + 1):
            if di == 0 and dj == 0:
                continue
            sh = np.zeros_like(mask)
            ys = slice(max(di, 0), mask.shape[0] + min(di, 0))
            yd = slice(max(-di, 0), mask.shape[0] + min(-di, 0))
            xs = slice(max(dj, 0), mask.shape[1] + min(dj, 0))
            xd = slice(max(-dj, 0), mask.shape[1] + min(-dj, 0))
            sh[yd, xd] = mask[ys, xs]
            out |= sh
    return out


def run_fine(cache: Path):
    """Classify every ~12 m pixel (Web Mercator zoom 13 tiles of 256 px) into vegetation classes."""
    from PIL import Image
    from rasterio.enums import Resampling
    from rasterio.features import rasterize
    from rasterio.transform import from_origin
    from rasterio.warp import transform_geom
    from shapely.geometry import shape, mapping
    from shapely.ops import unary_union

    z = FINE_Z
    tx0, tx1 = int(lon2tx(LON0, z)), int(lon2tx(LON1, z))
    ty0, ty1 = int(lat2ty(LAT1, z)), int(lat2ty(LAT0, z))
    ntx = tx1 - tx0 + 1
    res = 2 * MERC / (256 * 2 ** z)
    halo = 3

    d = json.loads((cache / "ne_admin1.geojson").read_text())
    bel = unary_union([shape(f["geometry"]) for f in d["features"] if f["properties"].get("adm0_a3") == "BEL"])
    bel3857 = transform_geom("EPSG:4326", "EPSG:3857", mapping(bel))
    ndvi = np.load(cache / "ndvi_fine.npy")  # 4326 working grid from the base stage
    wc_urls = [f"https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/"
               f"ESA_WorldCover_10m_2021_v200_N{la:02d}E{lo:03d}_Map.tif" for la in (48, 51) for lo in (0, 3, 6)]

    FINE_DIR.mkdir(parents=True, exist_ok=True)
    has = np.zeros((ty1 - ty0 + 1, ntx), bool)
    total_bytes = 0
    counts = np.zeros(13, np.int64)
    for ty in range(ty0, ty1 + 1):
        W, H = ntx * 256, 256 + 2 * halo
        x0 = -MERC + tx0 * 256 * res
        y0 = MERC - ty * 256 * res + halo * res
        tr = from_origin(x0, y0, res, res)
        inside = rasterize([(bel3857, 1)], out_shape=(H, W), transform=tr, fill=0, dtype=np.uint8) > 0
        if not inside[halo:-halo].any():
            continue
        lc = np.zeros((H, W), np.uint8)
        for url in wc_urls:
            try:
                a = warp_to_fine(url, Resampling.nearest, dtype="uint8", nodata=0, fill=0,
                                 transform=tr, shape=(H, W), crs="EPSG:3857")
            except Exception as e:
                log("  worldcover skipped:", e)
                continue
            lc = np.where(lc == 0, a, lc)
        # leaf type from the 66 m leaf-off NDVI grid (separable lookup)
        xs = x0 + (np.arange(W) + 0.5) * res
        ys = y0 - (np.arange(H) + 0.5) * res
        lons = np.degrees(xs / 6378137.0)
        lats = np.degrees(2 * np.arctan(np.exp(ys / 6378137.0)) - math.pi / 2)
        ci = np.clip(((lons - LON0) / (DLON / FINE)).astype(int), 0, FCOLS - 1)
        ri = np.clip(((LAT1 - lats) / (DLAT / FINE)).astype(int), 0, FROWS - 1)
        nd = ndvi[ri[:, None], ci[None, :]]
        tree = lc == 10
        conifer = tree & (nd >= 0.59)
        open_ = np.isin(lc, [20, 30, 40, 60, 90, 100])
        near_open = dilate(open_, 2)
        near_tree = dilate(tree, 2)
        cls = np.zeros((H, W), np.uint8)
        cls[tree & ~conifer] = 1
        cls[conifer] = 2
        cls[tree & ~conifer & near_open] = 3
        cls[conifer & near_open] = 4
        cls[lc == 30] = 5
        cls[(lc == 30) & near_tree] = 6
        cls[lc == 20] = 7
        cls[lc == 40] = 8
        cls[lc == 50] = 9
        cls[lc == 80] = 10
        cls[lc == 90] = 11
        cls[np.isin(lc, [60, 70, 100])] = 12
        cls[~inside] = 0
        cls = cls[halo:-halo]
        for k in range(ntx):
            t = cls[:, k * 256:(k + 1) * 256]
            if not t.any():
                continue
            out = FINE_DIR / str(z) / str(tx0 + k) / f"{ty}.png"
            out.parent.mkdir(parents=True, exist_ok=True)
            Image.fromarray(t * 16, mode="L").save(out, optimize=True)
            total_bytes += out.stat().st_size
            has[ty - ty0, k] = True
            counts += np.bincount(t.ravel(), minlength=13)
        log(f"fine row {ty - ty0 + 1}/{ty1 - ty0 + 1}: {int(has[ty - ty0].sum())} tiles, total {total_bytes / 1e6:.1f} MB")
    index = {
        "z": z, "x0": tx0, "y0": ty0, "nx": ntx, "ny": ty1 - ty0 + 1,
        "has": "".join("1" if v else "0" for v in has.ravel()),
        "encoding": "grayscale PNG, class = round(value / 16)",
        "classes": {v: n for v, n in FINE_CLASSES},
        "source": "ESA WorldCover 2021 (10 m) + Sentinel-2 leaf-off NDVI; edges = within ~25 m of the other cover",
        "pixel_share": {n: round(float(counts[v]) / max(1, counts[1:].sum()), 4) for v, n in FINE_CLASSES if v},
    }
    (FINE_DIR / "index.json").write_text(json.dumps(index))
    log(f"fine: {int(has.sum())} tiles, {total_bytes / 1e6:.1f} MB")


# ---------------------------------------------------------------- enrich stage
UA = "WeChMap-data-builder/1.0 (+https://github.com/lobetb/WeChMap)"


def http_get(url: str, tries: int = 4, timeout: int = 120) -> bytes:
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:  # network hiccup / rate limit
            last = e
            time.sleep(2 ** (i + 1))
    raise RuntimeError(f"GET failed {url}: {last}")


def fetch_soilgrids(prop: str, depth: str = "5-15cm"):
    """Fetch a SoilGrids 2.0 property for the grid via WCS, resampled to the cell grid."""
    import rasterio

    cov = f"{prop}_{depth}_mean"
    base = f"https://maps.isric.org/mapserv?map=/map/{prop}.map"
    candidates = [
        # WCS 2.0.1 with subset in lat/long and an explicit output size
        base + "&" + urllib.parse.urlencode([
            ("SERVICE", "WCS"), ("VERSION", "2.0.1"), ("REQUEST", "GetCoverage"), ("COVERAGEID", cov),
            ("FORMAT", "image/tiff"),
            ("SUBSET", f"long({LON0},{LON1})"), ("SUBSET", f"lat({LAT0},{LAT1})"),
            ("SUBSETTINGCRS", "http://www.opengis.net/def/crs/EPSG/0/4326"),
            ("OUTPUTCRS", "http://www.opengis.net/def/crs/EPSG/0/4326"),
            ("SCALESIZE", f"long({COLS}),lat({ROWS})"),
        ]),
        # WCS 1.0.0 variant (as used in ISRIC's own tutorials)
        base + "&" + urllib.parse.urlencode({
            "SERVICE": "WCS", "VERSION": "1.0.0", "REQUEST": "GetCoverage", "COVERAGE": cov,
            "CRS": "urn:ogc:def:crs:EPSG::4326", "RESPONSE_CRS": "urn:ogc:def:crs:EPSG::4326",
            "BBOX": f"{LON0},{LAT0},{LON1},{LAT1}", "WIDTH": COLS, "HEIGHT": ROWS, "FORMAT": "GEOTIFF_INT16",
        }),
        base + "&" + urllib.parse.urlencode({
            "SERVICE": "WCS", "VERSION": "1.0.0", "REQUEST": "GetCoverage", "COVERAGE": cov,
            "CRS": "EPSG:4326", "BBOX": f"{LON0},{LAT0},{LON1},{LAT1}", "WIDTH": COLS, "HEIGHT": ROWS,
            "FORMAT": "GEOTIFF_INT16",
        }),
    ]
    from rasterio.io import MemoryFile
    from rasterio.enums import Resampling
    from rasterio.warp import reproject

    for url in candidates:
        try:
            data = http_get(url, tries=2, timeout=300)
            if data[:2] not in (b"II", b"MM"):
                log(f"  soilgrids {cov}: not a TIFF ({data[:120]!r})")
                continue
            with MemoryFile(data) as mf, mf.open() as src:
                dst = np.full((ROWS, COLS), np.nan, np.float32)
                reproject(rasterio.band(src, 1), dst, dst_transform=cell_transform(), dst_crs="EPSG:4326",
                          resampling=Resampling.average, src_nodata=src.nodata if src.nodata is not None else -32768,
                          dst_nodata=np.nan)
            ok = np.isfinite(dst) & (dst > 0)
            if ok.sum() < 1000:
                log(f"  soilgrids {cov}: too few valid cells ({ok.sum()})")
                continue
            log(f"  soilgrids {cov}: ok, median {float(np.nanmedian(dst[ok]))}")
            return np.where(ok, dst, np.nan)
        except Exception as e:
            log(f"  soilgrids {cov}: {e}")
    return None


def stage_soil(layers, meta):
    region = layers["region"]
    conv = {  # SoilGrids mapped units -> our storage units
        "ph": ("phh2o", lambda a: a / 10 * 10),      # pH*10 -> pH*10
        "clay": ("clay", lambda a: a / 10),          # g/kg -> %
        "sand": ("sand", lambda a: a / 10),          # g/kg -> %
        "soc": ("soc", lambda a: a / 10),            # dg/kg -> g/kg
    }
    got = 0
    for name, (prop, f) in conv.items():
        a = fetch_soilgrids(prop)
        if a is None:
            continue
        v = f(a)
        # fill small gaps (urban areas, water) from neighbours so that every Belgian cell has a value
        v = fill_nan(v, iterations=6)
        out = np.where(np.isfinite(v), np.clip(np.rint(v), 0, 254), MISSING).astype(np.uint8)
        out[region == 0] = MISSING
        layers[name] = out
        got += 1
    meta["available"]["soil"] = got == 4
    if got:
        meta["sources"]["soil"] = "ISRIC SoilGrids 2.0, 250 m (CC BY 4.0)"


def fill_nan(a, iterations=4):
    a = a.copy()
    for _ in range(iterations):
        m = np.isnan(a)
        if not m.any():
            break
        p = np.pad(a, 1, constant_values=np.nan)
        stack = np.stack([p[:-2, 1:-1], p[2:, 1:-1], p[1:-1, :-2], p[1:-1, 2:]])
        with np.errstate(invalid="ignore"), _quiet():
            nb = np.nanmean(stack, axis=0)
        a = np.where(m, nb, a)
    return a


class _quiet:
    def __enter__(self):
        import warnings
        self._w = warnings.catch_warnings()
        self._w.__enter__()
        warnings.simplefilter("ignore")

    def __exit__(self, *a):
        self._w.__exit__(*a)


GBIF = "https://api.gbif.org/v1"


def gbif_occurrences(taxon_key: int, max_records: int = 60000):
    """Yield (lat, lon, year) for occurrences of a taxon in Belgium."""
    offset = 0
    limit = 300
    while offset < max_records:
        q = urllib.parse.urlencode([
            ("taxonKey", taxon_key), ("country", "BE"), ("hasCoordinate", "true"),
            ("hasGeospatialIssue", "false"), ("occurrenceStatus", "PRESENT"),
            ("year", "1990,2100"),
            ("limit", limit), ("offset", offset),
        ])
        d = json.loads(http_get(f"{GBIF}/occurrence/search?{q}"))
        for r in d.get("results", []):
            lat, lon = r.get("decimalLatitude"), r.get("decimalLongitude")
            unc = r.get("coordinateUncertaintyInMeters")
            if unc is not None and unc > 5000:  # too vague for ~500 m cells (e.g. atlas squares)
                continue
            if lat is not None and lon is not None:
                yield lat, lon, r.get("year"), r.get("month")
        if d.get("endOfRecords", True) or not d.get("results"):
            break
        offset += limit


def gaussian_blur(a, sigma=1.2):
    r = int(math.ceil(sigma * 3))
    x = np.arange(-r, r + 1)
    k = np.exp(-(x ** 2) / (2 * sigma ** 2))
    k /= k.sum()
    b = np.apply_along_axis(lambda m: np.convolve(m, k, mode="same"), 0, a)
    b = np.apply_along_axis(lambda m: np.convolve(m, k, mode="same"), 1, b)
    return b


def stage_gbif(layers, meta):
    region = layers["region"]
    ok_all = True
    gmeta = {}
    for sp in species_list():
        try:
            m = json.loads(http_get(f"{GBIF}/species/match?" + urllib.parse.urlencode(
                {"name": sp["gbif_name"], "kingdom": "Fungi", "strict": "false"})))
            key = m.get("usageKey")
            if m.get("acceptedUsageKey"):
                key = m["acceptedUsageKey"]
            if not key:
                raise RuntimeError(f"no GBIF match for {sp['gbif_name']}: {m}")
            counts = np.zeros((ROWS, COLS), np.float64)
            months = np.zeros(12, np.int64)
            n = 0
            for lat, lon, year, month in gbif_occurrences(key):
                c = int((lon - LON0) / DLON)
                r = int((LAT1 - lat) / DLAT)
                if 0 <= r < ROWS and 0 <= c < COLS:
                    counts[r, c] += 1
                    n += 1
                    if month:
                        months[int(month) - 1] += 1
            dens = gaussian_blur(counts, 1.2)
            # log scale: a single record peaks at ~65, 1 record/cell ~137, 10 ~216, 30+ ~254
            v = np.clip(80 * np.log10(1 + dens / 0.02), 0, 254)
            v[dens < 0.005] = 0
            v[region == 0] = 0
            layers["obs_" + sp["id"]] = v.astype(np.uint8)
            gmeta[sp["id"]] = {"taxonKey": key, "records": n, "monthly": months.tolist()}
            log(f"gbif {sp['latin']}: key {key}, {n} records")
        except Exception as e:
            ok_all = False
            log(f"gbif {sp['latin']}: FAILED {e}")
    meta["gbif"] = gmeta
    meta["available"]["gbif"] = ok_all and bool(gmeta)
    if gmeta:
        meta["sources"]["observations"] = ("GBIF.org occurrence data for Belgium (mainly waarnemingen.be / "
                                           "observations.be), fetched " + dt.date.today().isoformat())


def run_enrich(skip_soil: bool, skip_gbif: bool):
    meta, layers = load_grid()
    if not skip_soil:
        stage_soil(layers, meta)
    if not skip_gbif:
        stage_gbif(layers, meta)
    meta["enriched"] = dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes")
    save_grid(meta, layers)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("stage", choices=["base", "fine", "enrich"])
    ap.add_argument("--cache", default=str(ROOT / ".cache"))
    ap.add_argument("--skip-soil", action="store_true")
    ap.add_argument("--skip-gbif", action="store_true")
    a = ap.parse_args()
    os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
    os.environ.setdefault("GDAL_HTTP_MULTIRANGE", "YES")
    os.environ.setdefault("GDAL_HTTP_MERGE_CONSECUTIVE_RANGES", "YES")
    os.environ.setdefault("VSI_CACHE", "TRUE")
    if a.stage == "base":
        run_base(Path(a.cache))
    elif a.stage == "fine":
        run_fine(Path(a.cache))
    else:
        run_enrich(a.skip_soil, a.skip_gbif)


if __name__ == "__main__":
    main()
