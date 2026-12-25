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

## Inspiration & Existing Assets
- Existing hero car (`corvette.glb`), wheel (`wheel.glb`), and streetlight (`poles.glb`) assets remain unchanged from the repository.
- Material & shading inspiration (procedural noise, normal mapping, roughness variation, and restrained foliage subsurface-scattering-style translucency) draws from the visible examples in https://www.instagram.com/p/DhVKMwOzeMP/ (without assuming hidden prompts beyond what is publicly visible).
