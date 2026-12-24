# Cockpit Camera Archive

The full first-person cockpit rig (`CockpitRig`) is safely preserved here (`archive/cockpit/cockpit.ts`) along with its uploaded gauge dials in `public/textures/gauges/{rpm,speedometer,turbo,temp,oil,fuel}.png`.

It was removed from the live web build at the developer's request so the live game focuses on:
- **Chase** camera (default)
- **Hood** camera
- **Road** camera (low bumper/asphalt rally view)
- **Orbit** camera

## How to restore
1. Copy `archive/cockpit/cockpit.ts` back to `src/vehicle/cockpit.ts`.
2. Re-add `'cockpit'` to `CameraMode` in `src/types.ts`.
3. Import and instantiate `CockpitRig` in `src/core/engine.ts` (`cockpit.attachRealGlass(...)`, `cockpit.update(...)`, `cockpit.renderMirrors(...)`, `carModel.setCockpitMode(...)`).
4. Restore the `cockpit` camera branch in `src/camera/cameraController.ts` and `inCockpit` layout toggle in `src/ui/hud.ts`.
