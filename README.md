# WeChMap — mushroom foraging map for Belgium

WeChMap is a mobile web app (an installable PWA) that shows where in Belgium you are most likely to find the
**10 most foraged wild mushrooms**, today or in the coming week. It combines vegetation, soil, terrain,
public observations and live weather. You can also log your own finds with a comment and a photo.

| Species | FR | NL | Season |
|---|---|---|---|
| *Boletus edulis* (cep) | Cèpe de Bordeaux | Eekhoorntjesbrood | Jul–Nov |
| *Cantharellus cibarius* (chanterelle) | Girolle | Hanenkam | Jun–Oct |
| *Imleria badia* (bay bolete) | Bolet bai | Kastanjeboleet | Aug–Dec |
| *Macrolepiota procera* (parasol) | Coulemelle | Grote parasolzwam | Jul–Nov |
| *Craterellus cornucopioides* (horn of plenty) | Trompette de la mort | Hoorn des overvloeds | Aug–Dec |
| *Hydnum repandum* (hedgehog) | Pied-de-mouton | Gele stekelzwam | Aug–Dec |
| *Lepista nuda* (wood blewit) | Pied-bleu | Paarse schijnridderzwam | Sep–Jan |
| *Pleurotus ostreatus* (oyster) | Pleurote en huître | Gewone oesterzwam | Oct–Apr |
| *Morchella esculenta* (morel) | Morille | Gewone morielje | Mar–May |
| *Laetiporus sulphureus* (chicken of the woods) | Polypore soufré | Zwavelzwam | May–Oct |

## Features

- **Heat map per species or for all species.** In **Now** mode the map shows the chance of finding the species
  on the selected day; in **Habitat** mode it shows where the species can grow at any time of year.
- **Day slider**: today and up to 7 days ahead, using the weather forecast.
- **Tap anywhere** to see why a spot scores as it does: vegetation, soil pH and texture, terrain and recent
  weather, the 10 species ranked, and the factors behind each score. From there you can check public records
  within 3 km (GBIF), get directions, or add a find.
- **Top spots**: the 10 best spots in the visible map area, spread out so they are not all next to each other.
- **My finds**: add a point (GPS position or the cross at the map centre) with species, date, quantity,
  comment and photo. Finds are stored only on your phone (IndexedDB) and work offline. You can export and import
  them as GeoJSON, with or without photos. The model also scores the area around your own finds higher.
- **Species guide**: season calendar, habitat, tips, the ecological settings the model uses, and
  **dangerous look-alikes** for each species.
- **Safety and picking rules** for Flanders, Wallonia and Brussels, and the Belgian Poison Centre number.
- Extra map layers: OpenStreetMap, topographic map and satellite imagery. Overlays: GBIF observations of the
  selected species, SoilGrids soil pH and ESA WorldCover land cover.
- **Works offline in the field**: the app, the habitat data, the last weather download and the map tiles you
  have viewed are cached.

## How the model works

The model scores each cell of about 500 × 500 m in Belgium (105 000 cells) for each species:

```
score(cell, species, day) = habitat(cell, species) × timing(cell, species, day)
```

**Habitat** (static, precomputed in `public/data/grid.bin`):

| Factor | Source |
|---|---|
| Tree cover, grassland, shrub, cropland, built-up and wetland fractions; forest-edge density | ESA WorldCover 2021 (10 m) |
| Conifer vs broadleaf share of the tree cover | Copernicus Sentinel-2 leaf-off NDVI (March scenes). Bare deciduous canopies have low NDVI and evergreen conifers high NDVI |
| Topsoil pH, clay, sand, organic carbon (5–15 cm) | ISRIC SoilGrids 2.0 (250 m) |
| Elevation, slope, topographic position (valleys and hollows) | Copernicus DEM GLO-30 |
| Observation density of each species | GBIF (mainly waarnemingen.be / observations.be) |

Each species (`src/species.json`) has host weights (broadleaf, conifer, grassland, edge, parks, wetland), a
preferred soil pH and clay range, and a terrain preference. The modelled habitat is then blended with the
observation density (a probabilistic OR), so well-recorded hotspots stand out but unrecorded good habitat still
shows. The area around your own finds gets a boost.

**12 m detail.** From map zoom 13 upwards, every ~12 m pixel is scored on its own vegetation class:
broadleaf or conifer forest (interior or edge), grassland (open or near trees), heath, cropland, built-up, water,
wetland or bare ground. The classes come from ESA WorldCover 10 m and the Sentinel-2 leaf type
(`python tools/build_grid.py fine` writes them as zoom-13 tiles to `public/fine/`, about 40 MB). The pixel score is
the species' preference for that class, combined with the soil, terrain, observation and timing factors interpolated
from the 500 m cells. Fields, water and roads disappear, and woods, forest edges and clearings show at their real
shape. **Top spots** are pinned to the best 12 m pixel in each area. Soil, weather and observations stay coarser
(250 m, ~30 km and ~500 m), so the fine detail is about *where in the landscape* to look, not a promise for an
exact tree.

**Timing** (live, computed in the browser): the fruiting-season curve, multiplied by a weather factor from
[Open-Meteo](https://open-meteo.com). Open-Meteo is queried on a lattice of about 30 km (72 points) and the values
are interpolated. The weather factor uses:
- rain in the species' lag window (for example 6–21 days before for the cep, with an optimum around 45 mm)
- soil moisture (3–9 cm)
- mean soil temperature (6 cm) over the last 7 days
- frost nights, scaled by each species' frost tolerance

It is a heuristic expert model, not a trained statistical model. Use it to decide where to start looking.

## Running locally

```bash
npm install
```

```bash
npm run dev
```

```bash
npm test
```

```bash
npm run build
```

## Deployment

The `.github/workflows/deploy.yml` workflow runs on every push to the default branch and again every Monday. It:
1. adds fresh GBIF observations and SoilGrids soil data to the committed base grid (`tools/build_grid.py enrich`)
2. runs the tests and builds the app
3. publishes the result to **GitHub Pages**

To turn it on once: open **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
The app is then served at `https://<user>.github.io/WeChMap/`.

To install it on a phone, open that URL. On Android (Chrome), choose **Add to Home screen / Install app**. On iOS
(Safari), choose **Share → Add to Home Screen**.

## Android app (APK)

The Android app is the same web app wrapped with [Capacitor](https://capacitorjs.com) (`android/`).
GitHub Actions builds a signed APK on every push. It appears under **Releases** (`WeChMap-1.0.N.apk`) and as a
workflow artifact. To install it, download the APK on your phone and open it, allowing "install unknown apps"
for your browser or file manager when asked. New versions install over old ones and keep your finds.

To build it locally you need the Android SDK and JDK 21:

```bash
npm run build && npx cap sync android
```

```bash
cd android && ./gradlew assembleRelease
```

A local build without a release key is signed with the standard Android debug key, for testing only.

### Release signing key

Released APKs are signed with a private key so that every new version installs as an update over the previous
one. The key is never committed. GitHub Actions reads it from four repository secrets
(**Settings → Secrets and variables → Actions**):

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | The `.jks` key file, base64-encoded |
| `ANDROID_KEYSTORE_PASSWORD` | The key store password |
| `ANDROID_KEY_ALIAS` | The key alias (`wechmap`) |
| `ANDROID_KEY_PASSWORD` | The key password |

To create the key (`keytool` comes with any JDK, including Android Studio's):

```bash
keytool -genkeypair -v -keystore wechmap-release.jks -alias wechmap -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 wechmap-release.jks > wechmap-release.jks.b64   # macOS: base64 -i wechmap-release.jks -o wechmap-release.jks.b64
```

Keep `wechmap-release.jks` and its password somewhere safe: without them you cannot publish updates that
install over existing installations. If the secrets are missing, the workflow still builds and deploys the web
app but skips the APK.

**Upgrading from versions before the key change:** versions up to 1.0.15 were signed with a different key, so
Android will not install the new APK over them. Export your finds (My finds → Export), uninstall the old app,
install the new one, and import them again.

## Rebuilding the base habitat grid

```bash
pip install numpy rasterio shapely
```

```bash
python tools/build_grid.py base
```

```bash
python tools/build_grid.py fine
```

```bash
python tools/build_grid.py enrich
```

`base` reads the WorldCover, Sentinel-2 and Copernicus DEM cloud-optimised GeoTIFFs directly from their public
AWS buckets. Only the parts covering Belgium are downloaded. It takes about 15 minutes. `enrich` needs access to
`api.gbif.org` and `maps.isric.org`.

## Data licences and attribution

- ESA WorldCover 2021 © ESA WorldCover project, CC BY 4.0
- Contains modified Copernicus Sentinel data 2022/2025
- Copernicus DEM GLO-30 © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, provided under COPERNICUS by the EU and ESA
- ISRIC SoilGrids 2.0, CC BY 4.0
- GBIF.org occurrence data. Individual datasets carry their own licences (CC0 / CC BY / CC BY-NC)
- Weather: Open-Meteo.com, CC BY 4.0
- Boundaries: Natural Earth (public domain). Base maps © OpenStreetMap contributors, OpenTopoMap, Esri

## Disclaimer

This app predicts where mushrooms are likely to grow. It **does not identify mushrooms**. Never eat a wild
mushroom unless you are completely sure what it is. Check the local picking rules: picking is restricted or
forbidden in many Belgian forests and in all nature reserves.
Belgian Poison Centre: **070 245 245**.
