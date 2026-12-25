# Environmental Asset Attribution

All imported environmental props below are **CC0 1.0 Universal (Public Domain)** assets from [Poly Haven](https://polyhaven.com/), downloaded as complete 2K glTF packages (including `.bin` buffers and PBR texture sets) and optimized into self-contained `.glb` files using `@gltf-transform/functions` (`dedup`, `weld`, `simplify` via `meshoptimizer`) and `sharp` (WebP texture compression).

| Local File | Source Asset | License | Notes |
| --- | --- | --- | --- |
| `rock_moss_set_01.glb` | [rock_moss_set_01](https://polyhaven.com/a/rock_moss_set_01) | CC0 1.0 | Simplified from 63,127 → 8,832 tris across 6 boulders; 2K textures resized to 1024×1024 WebP (507 KB GLB). Instanced roadside on wet shoulders. |
| `tree_stump_01.glb` | [tree_stump_01](https://polyhaven.com/a/tree_stump_01) | CC0 1.0 | Simplified from 41,046 → 2,664 tris; 2K textures resized to 768×768 WebP (472 KB GLB). Instanced sparsely in clearings/shoulders on Medium/High/Ultra presets. |
| `dead_tree_trunk.glb` | [dead_tree_trunk](https://polyhaven.com/a/dead_tree_trunk) | CC0 1.0 | Simplified from 101,802 → 2,544 tris; 2K textures resized to 768×768 WebP (328 KB GLB). Instanced fallen forest logs flanking roadside embankments. |
| `concrete_road_barrier_02.glb` | [concrete_road_barrier_02](https://polyhaven.com/a/concrete_road_barrier_02) | CC0 1.0 | Simplified from 23,822 → 1,428 tris; 2K textures resized to 768×768 WebP (272 KB GLB). Placed selectively on sharp hairpin outer curve apexes with collision. |
| `fir_sapling.glb` | [fir_sapling](https://polyhaven.com/a/fir_sapling) | CC0 1.0 | Isolated `fir_sapling_c` (`Cylinder.125`), simplified from 124,359 → 4,802 tris; 2K textures resized to 512×512 WebP (584 KB GLB). Instanced as understory young firs on Medium/High/Ultra presets. |

> Note: Larger Poly Haven 2K trees (`fir_tree_01` `.bin` 467 MB, `pine_sapling_medium` 257 MB, `tree_small_02` 93 MB, `fir_sapling_medium` 72 MB) were intentionally skipped in favor of lightweight instanced conifers/broadleafs with modeled trunks, woody branches, and `fir_sapling.glb` to keep browser load sizes reasonable.

## Vehicles, Rims & Brake Hardware

| Local File | Source Asset | License | Notes |
| --- | --- | --- | --- |
| `corvette.glb`, `wheel.glb` | Existing repository hero car & tire/wheel assets | Existing repo | Kept unchanged as default selectable car and shared tire rubber mesh. |
| `audi-a3-rally.glb` | [2025 Audi A3 Sportback - Pegasus 3 Rally Car](https://sketchfab.com/3d-models/2025-audi-a3-sportback-pegasus-3-rally-car-c011c3de96d0439eafc27351db386dbb) by **Ddiaz Design** | CC BY-NC-SA 4.0 | User-supplied Sketchfab GLB (`21.51 MB`, `383,898 tris`) optimized to `2.60 MB` (`164,034 tris`, WebP `1024px`, Meshopt). Scaled `100×` to meters; native corner wheels/calipers hidden to share `wheel.glb` tires, selectable rims, and sculpted 6-piston calipers (hatch spare wheel retained). Credit required; non-commercial / share-alike. |
| `camaro-z28-70.glb` | [1970 Chevrolet Camaro Z28](https://sketchfab.com/3d-models/1970-chevrolet-camaro-z28-557423e7aa9a418f80cd17a1848ef076) by **OUTPISTON** | CC BY-NC-SA 4.0 | User-supplied Sketchfab GLB (`8.73 MB`, `186,920 tris`) optimized to `1.25 MB` (`94,687 tris`, WebP `1024px`, Meshopt, `--palette false` to preserve named paint/glass/light materials). Native wheels/rotors/calipers hidden to share `wheel.glb` tires, selectable rims, and sculpted 6-piston calipers. Credit required; non-commercial / share-alike. |
| `rally-hatch-cc0.glb` | Grab3D `rally-car.glb` (CC0 bonus car, user-downloaded local file) | CC0 1.0 | `19,726 tris`; 2048px textures resized to `1024×1024` WebP (`652 KB`). Additional selectable AWD car in Garage. |
| `rims/grab3d-double5.glb` | [Grab3D Alloy Wheel](https://grab3d.com/models/vehicles/alloy-wheel/) | CC0 1.0 | Rim-only triangles isolated (`r <= 0.2323 m`, tire excluded); 2048px textures resized to `512×512` WebP. Lazy-loaded only when selected in Garage. |

### Requested External Assets Audited & Not Bundled (License / Access Status)
- **Wheel/ rim 5 lug** by `✮𝖀𝖓𝖋𝖔𝖗𝖌𝖊𝖙𝖙𝖆𝖇𝖑𝖊 𝕹𝖆𝖒𝖊✮` (https://sketchfab.com/3d-models/wheel-rim-5-lug-30a117a5c4c04ae5aab17fc371df3d28) — `isDownloadable: true`, **CC BY-NC 4.0** (requires authenticated download).
- **Alloy Wheel Rims (Free)** by `Imagigoo` (https://sketchfab.com/3d-models/alloy-wheel-rims-free-5e04d32fcb174e3b882857168ddb2059) — **CC BY 4.0**, **marked `NoAI`** — intentionally **not** downloaded or processed in this AI workflow.
- **FREE - Brake Caliper Brembo** by `Unity Fan youtube channel` (https://sketchfab.com/3d-models/free-brake-caliper-brembo-39980ecb6a474ba38b1cf8e7df411a56) — `isDownloadable: true`, **CC BY 4.0** (contains Brembo trademark/IP note; requires authenticated download). Replaced with an unbranded procedural 6-piston monoblock racing caliper.
- **CGTrader listings** (`wheel-rim-ef41b7dd-6466-4bd1-9e27-ae908e3e7c80`, `realistic-car-wheel-rim-model-high-quality-game-ready`) — returned `HTTP 202` anti-bot/login gate; not bypassed.

## Inspiration & Existing Assets
- Existing streetlight (`poles.glb`) remains unchanged from the repository.
- Material & shading inspiration (procedural noise, normal mapping, roughness variation, and restrained foliage subsurface-scattering-style translucency) draws from the visible examples in https://www.instagram.com/p/DhVKMwOzeMP/ (without assuming hidden prompts beyond what is publicly visible).
