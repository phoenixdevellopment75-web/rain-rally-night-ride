# Environmental Asset Attribution

All imported environmental props below are **CC0 1.0 Universal (Public Domain)** assets from [Poly Haven](https://polyhaven.com/), downloaded as complete 2K glTF packages (including `.bin` buffers and PBR texture sets) and optimized into self-contained `.glb` files using `@gltf-transform/functions` (`dedup`, `weld`, `simplify` via `meshoptimizer`) and `sharp` (WebP texture compression).

| Local File | Source Asset | License | Notes |
| --- | --- | --- | --- |
| `rock_moss_set_01.glb` | [rock_moss_set_01](https://polyhaven.com/a/rock_moss_set_01) | CC0 1.0 | Simplified from 63,127 → 8,832 tris across 6 boulders; 2K textures resized to 1024×1024 WebP (507 KB GLB). Instanced roadside on wet shoulders. |
| `tree_stump_01.glb` | [tree_stump_01](https://polyhaven.com/a/tree_stump_01) | CC0 1.0 | Simplified from 41,046 → ~2,660 tris; 2K textures resized to 768×768 WebP. Instanced sparsely in clearings/shoulders on Medium/High/Ultra presets. |

## Inspiration & Existing Assets
- Existing hero car (`corvette.glb`), wheel (`wheel.glb`), and streetlight (`poles.glb`) assets remain unchanged from the repository.
- Material & shading inspiration (procedural noise, normal mapping, roughness variation, and restrained foliage subsurface-scattering-style translucency) draws from the visible examples in https://www.instagram.com/p/DhVKMwOzeMP/ (without assuming hidden prompts beyond what is publicly visible).
