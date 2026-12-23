# Rain Rally Night Ride

A rainy night driving web game built with Three.js, Rapier physics, TypeScript, and Vite—tuned for crisp night-rain reflections, dual-layer shadows, and smooth cross-device play (desktop, tablet, phone, and Intel HD 520 integrated GPUs).

**Live Demo:** https://phoenixdevellopment75-web.github.io/rain-rally-night-ride/

## Features
- **Infinite Procedural Forest Road:** Alternating warm sodium-vapor (`#ff9e2c`) and cool LED (`#d8ebff`) highway streetlights, wet puddles with stretched planar reflections, fluted tree trunks with upward-biased foliage normals, and gravel/soil/water-spray debris.
- **Dual-Layer Night Shadows:** Tight `9m × 9m` dynamic streetlight shadow frustum paired with a feathered `512×512` tire/floorpan ambient occlusion map and a lightweight shadow proxy for the hero car.
- **Weather & Cinematic Post-FX:** Switch between **rain**, **foggy**, **snow**, and **clear**, with selective bloom, film grain, chromatic aberration, velocity motion blur, SMAA, dynamic FOV, and speed-reactive windshield rain + working wipers.
- **Hardware Presets & Tuning:** Frosted-glass **Settings → Graphics** modal (`High Quality`, `HD 520 Balanced`, `Max FPS`), render distance (`150–800 m`), internal render scale, reflection resolution, shadow mode, foliage density, rain streak count, live FPS/ms readout, and **Tune car** paint/rim finishes.
- **Responsive Controls:** Full keyboard controls on desktop plus safe-area touch controls on tablets and phones, and a tilted 3D bottom-left GPS minimap.

## Controls
- `W` / `S` or `↑` / `↓` — Throttle / Brake & Reverse
- `A` / `D` or `←` / `→` — Steer
- `Space` — Handbrake
- `C` — Switch Camera (Cockpit / Chase / Hood / Bumper / Orbit)
- `L` — Headlights (Low / High / Off)
- `Z` / `X` / `T` — Left / Right Blinkers / Hazards
- `E` — Wipers · `G` — Weather · `B` — Post-FX · `H` — HUD · `M` — Mute · `Esc` — Pause & Settings

## Local Development
```bash
npm ci
npm run dev
```

To build for production:
```bash
npm run build
```

## Notes
- The Corvette C7 Stingray body, wheel, and streetlight pole models (`./models/corvette.glb`, `./models/wheel.glb`, `./models/poles.glb`) are bundled locally under `public/models/` so the app loads offline/on GitHub Pages without external CDN dependencies.
