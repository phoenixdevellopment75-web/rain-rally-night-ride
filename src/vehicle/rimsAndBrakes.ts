import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { RimStyleId } from '../types';

export function createBrakeRotorTexture(): THREE.CanvasTexture {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = s; c.height = s;
  const ctx = c.getContext('2d')!;
  const cx = s * 0.5, cy = s * 0.5;
  ctx.fillStyle = '#535a65';
  ctx.fillRect(0, 0, s, s);
  for (let r = 36; r < 126; r += 1.6) {
    const shade = 112 + Math.round(Math.sin(r * 1.9) * 14);
    ctx.strokeStyle = `rgb(${shade},${shade + 4},${shade + 9})`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = '#1b1f26';
  ctx.beginPath();
  ctx.arc(cx, cy, 48, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#0f1217';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    for (const rr of [66, 86, 106]) {
      const hx = cx + Math.cos(a + rr * 0.008) * rr;
      const hy = cy + Math.sin(a + rr * 0.008) * rr;
      ctx.beginPath();
      ctx.arc(hx, hy, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
    if (i % 2 === 0) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(a + 0.14);
      ctx.fillRect(62, -1.6, 52, 3.2);
      ctx.restore();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// Cache lazy-loaded CC0 rim geometry only while selected (released if switched away to keep GPU lean)
let cachedGrab3dGeo: THREE.BufferGeometry | null = null;
let cachedGrab3dPromise: Promise<THREE.BufferGeometry | null> | null = null;

export function releaseGrab3dRimCache(): void {
  cachedGrab3dGeo?.dispose();
  cachedGrab3dGeo = null;
  cachedGrab3dPromise = null;
}

async function loadGrab3dRimGeo(): Promise<THREE.BufferGeometry | null> {
  if (cachedGrab3dGeo) return cachedGrab3dGeo;
  if (cachedGrab3dPromise) return cachedGrab3dPromise;
  const loader = new GLTFLoader();
  cachedGrab3dPromise = loader
    .loadAsync('./models/rims/grab3d-double5.glb')
    .then((gltf) => {
      let found: THREE.BufferGeometry | null = null;
      gltf.scene.updateMatrixWorld(true);
      gltf.scene.traverse((obj) => {
        if (!found && obj instanceof THREE.Mesh && obj.geometry) {
          const g = obj.geometry.clone();
          g.applyMatrix4(obj.matrixWorld);
          // Grab3D wheel axle lies along Z; rotate so outward face aligns with +X wheel.glb convention!
          g.rotateY(Math.PI * 0.5);
          // Compute bounds strictly over referenced (indexed) vertices so unreferenced tire verts
          // left in the GLB buffer never inflate the rim radius!
          const posAttr = g.getAttribute('position');
          const idxAttr = g.getIndex();
          const minV = new THREE.Vector3(Infinity, Infinity, Infinity);
          const maxV = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
          const tmp = new THREE.Vector3();
          const vCount = idxAttr ? idxAttr.count : posAttr.count;
          for (let k = 0; k < vCount; k++) {
            const vi = idxAttr ? idxAttr.getX(k) : k;
            tmp.fromBufferAttribute(posAttr, vi);
            minV.min(tmp);
            maxV.max(tmp);
          }
          const c = new THREE.Vector3().addVectors(minV, maxV).multiplyScalar(0.5);
          const s = new THREE.Vector3().subVectors(maxV, minV);
          // Center cleanly and normalize radius to 1.0 and width to 1.0 for exact per-axle scaling!
          const rad = Math.max(s.y, s.z) * 0.5 || 0.2323;
          const wid = s.x || 0.22;
          g.translate(-c.x, -c.y, -c.z);
          g.scale(1 / wid, 1 / rad, 1 / rad);
          g.computeBoundingBox();
          g.computeBoundingSphere();
          g.computeVertexNormals();
          found = g;
        }
      });
      cachedGrab3dGeo = found;
      return found;
    })
    .catch((err) => {
      console.warn('[+4°] Could not load grab3d-double5.glb, using procedural fallback:', err);
      cachedGrab3dPromise = null;
      return null;
    });
  return cachedGrab3dPromise;
}

function buildSteppedBarrel(beadR: number, width: number, rimMat: THREE.MeshPhysicalMaterial, deepDish = false): THREE.Mesh {
  const halfW = width * 0.5;
  const lipOutX = halfW * 0.85;
  const barrelInX = -halfW * 0.82;
  const innerClearR = beadR * (deepDish ? 0.835 : 0.855);
  const stepX = deepDish ? lipOutX - 0.068 : lipOutX - 0.044;
  const prof: THREE.Vector2[] = [
    new THREE.Vector2(innerClearR, barrelInX),
    new THREE.Vector2(beadR, barrelInX),
    new THREE.Vector2(beadR, barrelInX + 0.018),
    new THREE.Vector2(beadR * 0.94, barrelInX + 0.032),
    new THREE.Vector2(beadR * 0.92, stepX),
    new THREE.Vector2(beadR * 0.96, lipOutX - 0.020),
    new THREE.Vector2(beadR * 1.005, lipOutX - 0.008),
    new THREE.Vector2(beadR * 1.005, lipOutX + 0.005),
    new THREE.Vector2(beadR * 0.945, lipOutX + 0.005),
    new THREE.Vector2(innerClearR + 0.010, lipOutX - 0.024),
    new THREE.Vector2(innerClearR, barrelInX + 0.030),
    new THREE.Vector2(innerClearR, barrelInX),
  ];
  const barrelGeo = new THREE.LatheGeometry(prof, 40);
  barrelGeo.rotateZ(-Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, rimMat);
  barrel.receiveShadow = true;
  return barrel;
}

function addHubAndLugs(
  g: THREE.Group,
  hubX: number,
  innerClearR: number,
  lipOutX: number,
  rimMat: THREE.MeshPhysicalMaterial,
  lugMat: THREE.MeshStandardMaterial,
  capAccentMat: THREE.MeshStandardMaterial,
  centerLock = false
): void {
  const hubGeo = new THREE.CylinderGeometry(0.086, 0.094, 0.066, 28);
  hubGeo.rotateZ(-Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, rimMat);
  hub.position.set(hubX - 0.004, 0, 0);
  hub.receiveShadow = true;
  g.add(hub);

  const collarGeo = new THREE.TorusGeometry(0.082, 0.006, 8, 28);
  collarGeo.rotateY(Math.PI / 2);
  const collar = new THREE.Mesh(collarGeo, rimMat);
  collar.position.set(hubX + 0.028, 0, 0);
  g.add(collar);

  if (centerLock) {
    const nutGeo = new THREE.CylinderGeometry(0.044, 0.048, 0.026, 6);
    nutGeo.rotateZ(-Math.PI / 2);
    const nut = new THREE.Mesh(nutGeo, lugMat);
    nut.position.set(hubX + 0.038, 0, 0);
    const ringGeo = new THREE.TorusGeometry(0.052, 0.005, 8, 24);
    ringGeo.rotateY(Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, capAccentMat);
    ring.position.set(hubX + 0.031, 0, 0);
    g.add(nut, ring);
  } else {
    const lugGeo = new THREE.CylinderGeometry(0.0102, 0.0102, 0.022, 6);
    lugGeo.rotateZ(-Math.PI / 2);
    const pocketGeo = new THREE.CylinderGeometry(0.0155, 0.0155, 0.008, 12);
    pocketGeo.rotateZ(-Math.PI / 2);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + Math.PI / 5;
      const py = Math.sin(a) * 0.0603;
      const pz = Math.cos(a) * 0.0603;
      const pocket = new THREE.Mesh(pocketGeo, capAccentMat);
      pocket.position.set(hubX + 0.027, py, pz);
      const lug = new THREE.Mesh(lugGeo, lugMat);
      lug.position.set(hubX + 0.032, py, pz);
      g.add(pocket, lug);
    }
    const capGeo = new THREE.CylinderGeometry(0.029, 0.031, 0.014, 24);
    capGeo.rotateZ(-Math.PI / 2);
    const cap = new THREE.Mesh(capGeo, capAccentMat);
    cap.position.set(hubX + 0.032, 0, 0);
    const capRingGeo = new THREE.TorusGeometry(0.026, 0.003, 6, 24);
    capRingGeo.rotateY(Math.PI / 2);
    const capRing = new THREE.Mesh(capRingGeo, lugMat);
    capRing.position.set(hubX + 0.038, 0, 0);
    g.add(cap, capRing);
  }

  const valveGeo = new THREE.CylinderGeometry(0.0038, 0.0042, 0.024, 6);
  const valve = new THREE.Mesh(valveGeo, capAccentMat);
  valve.position.set(lipOutX - 0.028, -(innerClearR + 0.008), 0);
  g.add(valve);
}

/**
 * Builds only the 1 currently selected rim style (outward face = +X matching wheel.glb!).
 * Never keeps all 5 high-detail rim models resident in memory simultaneously.
 */
export async function buildRimAssemblyAsync(
  style: RimStyleId,
  beadR: number,
  width: number,
  rimMat: THREE.MeshPhysicalMaterial,
  lugMat: THREE.MeshStandardMaterial,
  capAccentMat: THREE.MeshStandardMaterial
): Promise<THREE.Group> {
  const g = new THREE.Group();
  const halfW = width * 0.5;
  const lipOutX = halfW * 0.85;
  const faceX = halfW * 0.72;
  const hubX = halfW * 0.34;
  const innerClearR = beadR * 0.855;

  if (style === 'grab3d-double5') {
    const geo = await loadGrab3dRimGeo();
    if (geo) {
      const m = new THREE.Mesh(geo, rimMat);
      // Tuck rim lip cleanly inside tire bead to prevent 1px edge sparkles
      m.scale.set(width * 0.86, beadR * 1.018, beadR * 1.018);
      m.receiveShadow = true;
      g.add(m);
      addHubAndLugs(g, hubX * 0.9, innerClearR, lipOutX, rimMat, lugMat, capAccentMat, false);
      return g;
    }
    // Falls back gracefully to forged-split5 if offline
  } else {
    releaseGrab3dRimCache();
  }

  g.add(buildSteppedBarrel(beadR, width, rimMat, style === 'muscle-6spoke' || style === 'mesh-classic'));

  if (style === 'rally-aero') {
    // Deep-dish rally tarmac/gravel turbofan disc + 16 raised cooling vanes + 5 brake vents!
    const discGeo = new THREE.RingGeometry(0.068, innerClearR + 0.006, 36);
    discGeo.rotateY(Math.PI * 0.5);
    const disc = new THREE.Mesh(discGeo, rimMat);
    disc.position.set(faceX - 0.016, 0, 0);
    disc.receiveShadow = true;
    g.add(disc);
    const backRingGeo = new THREE.RingGeometry(0.068, innerClearR + 0.006, 36);
    backRingGeo.rotateY(-Math.PI * 0.5);
    const backRing = new THREE.Mesh(backRingGeo, rimMat);
    backRing.position.set(faceX - 0.028, 0, 0);
    g.add(backRing);
    const vaneGeo = new THREE.BoxGeometry(0.018, 0.008, innerClearR - 0.088);
    vaneGeo.translate(0, 0, (innerClearR - 0.088) * 0.5 + 0.072);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const v = new THREE.Mesh(vaneGeo, capAccentMat);
      v.position.set(faceX - 0.008, 0, 0);
      v.rotation.x = a;
      g.add(v);
    }
    const ventRingGeo = new THREE.TorusGeometry(innerClearR * 0.68, 0.010, 6, 32);
    ventRingGeo.rotateY(Math.PI / 2);
    const vr = new THREE.Mesh(ventRingGeo, lugMat);
    vr.position.set(faceX - 0.006, 0, 0);
    g.add(vr);
    addHubAndLugs(g, faceX - 0.045, innerClearR, lipOutX, rimMat, lugMat, capAccentMat, true);
    return g;
  }

  if (style === 'mesh-classic') {
    // Classic 16-spoke cross-mesh endurance motorsport basketweave!
    const sLen = beadR * 0.835 - 0.048;
    const spGeo = new THREE.BoxGeometry(0.016, sLen, 0.010);
    spGeo.translate(0, sLen * 0.5, 0);
    const dishAng = Math.atan2(faceX - 0.022 - hubX, sLen);
    for (let i = 0; i < 8; i++) {
      const baseA = (i / 8) * Math.PI * 2;
      for (const sgn of [-1, 1]) {
        const piv = new THREE.Group();
        piv.rotation.x = baseA + sgn * 0.09;
        const m = new THREE.Mesh(spGeo, rimMat);
        m.position.set(hubX + 0.016, 0.052, sgn * 0.012);
        m.rotation.z = -dishAng;
        m.rotation.x = sgn * 0.34;
        m.receiveShadow = true;
        piv.add(m);
        g.add(piv);
      }
    }
    // Outer ring rivets matching classic 3-piece motorsport rims
    const rivetGeo = new THREE.CylinderGeometry(0.004, 0.004, 0.010, 6);
    rivetGeo.rotateZ(-Math.PI / 2);
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      const r = new THREE.Mesh(rivetGeo, lugMat);
      r.position.set(faceX - 0.018, Math.sin(a) * (beadR * 0.86), Math.cos(a) * (beadR * 0.86));
      g.add(r);
    }
    addHubAndLugs(g, hubX, innerClearR, lipOutX, rimMat, lugMat, capAccentMat, true);
    return g;
  }

  if (style === 'muscle-6spoke') {
    // Aggressive wide concave 6-spoke TE-style motorsport / muscle rim!
    const sLen = beadR * 0.835 - 0.036;
    const spShape = new THREE.Shape();
    spShape.moveTo(-0.024, 0);
    spShape.lineTo(0.024, 0);
    spShape.lineTo(0.019, sLen);
    spShape.lineTo(0.0, sLen + 0.012);
    spShape.lineTo(-0.019, sLen);
    spShape.closePath();
    const spGeo = new THREE.ExtrudeGeometry(spShape, {
      depth: 0.032,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.003,
      bevelSegments: 2,
    });
    spGeo.translate(0, 0, -0.016);
    spGeo.rotateY(Math.PI * 0.5);
    const dishAng = Math.atan2(faceX - 0.026 - (hubX - 0.012), sLen);
    for (let i = 0; i < 6; i++) {
      const piv = new THREE.Group();
      piv.rotation.x = (i / 6) * Math.PI * 2;
      const m = new THREE.Mesh(spGeo, rimMat);
      m.position.set(hubX, 0.044, 0);
      m.rotation.z = -dishAng;
      m.receiveShadow = true;
      piv.add(m);
      g.add(piv);
    }
    addHubAndLugs(g, hubX - 0.008, innerClearR, lipOutX, rimMat, lugMat, capAccentMat, false);
    return g;
  }

  // Default: 'forged-split5' — crisp split-5 Y-spoke forged alloy
  const sLen = innerClearR - 0.044;
  const spShape = new THREE.Shape();
  spShape.moveTo(-0.014, 0);
  spShape.lineTo(0.014, 0);
  spShape.lineTo(0.010, sLen);
  spShape.lineTo(0.0, sLen + 0.014);
  spShape.lineTo(-0.010, sLen);
  spShape.closePath();
  const spokeGeo = new THREE.ExtrudeGeometry(spShape, {
    depth: 0.024,
    bevelEnabled: true,
    bevelThickness: 0.0035,
    bevelSize: 0.0025,
    bevelSegments: 2,
  });
  spokeGeo.translate(0, 0, -0.012);
  spokeGeo.rotateY(Math.PI * 0.5);
  const dishAng = Math.atan2(faceX - hubX, sLen);
  for (let i = 0; i < 5; i++) {
    const baseA = (i / 5) * Math.PI * 2;
    for (const pairOff of [-0.14, 0.14]) {
      const spPivot = new THREE.Group();
      spPivot.rotation.x = baseA + pairOff;
      const m = new THREE.Mesh(spokeGeo, rimMat);
      m.position.set(hubX + 0.012, 0.048, pairOff * 0.12);
      m.rotation.z = -dishAng;
      m.rotation.x = pairOff * 0.72;
      m.receiveShadow = true;
      spPivot.add(m);
      g.add(spPivot);
    }
  }
  addHubAndLugs(g, hubX, innerClearR, lipOutX, rimMat, lugMat, capAccentMat, false);
  return g;
}

/**
 * Unbranded sculpted 6-piston monoblock racing brake caliper mounted rigidly to `steerPivot`
 * (never spins with the rotor!). Positioned on the rear/trailing side of front rotors and forward side of rear rotors.
 */
export function buildDetailedCaliper(
  isFront: boolean,
  isLeft: boolean,
  rotorR: number,
  rotorXShift: number,
  caliperMat: THREE.MeshPhysicalMaterial,
  hardwareMat: THREE.MeshStandardMaterial
): THREE.Group {
  const g = new THREE.Group();
  const spanAngle = isFront ? 0.92 : 0.74;
  const bodyGeo = new THREE.ExtrudeGeometry(
    (() => {
      const sh = new THREE.Shape();
      const rIn = rotorR - 0.036;
      const rOut = rotorR + 0.030;
      sh.absarc(0, 0, rOut, -spanAngle * 0.5, spanAngle * 0.5, false);
      sh.absarc(0, 0, rIn, spanAngle * 0.5, -spanAngle * 0.5, true);
      sh.closePath();
      return sh;
    })(),
    { depth: 0.072, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.006, bevelSegments: 2, curveSegments: 14 }
  );
  bodyGeo.translate(0, 0, -0.036);
  bodyGeo.rotateY(Math.PI * 0.5); // align arc onto Y-Z rotor plane, thickness across X!
  const body = new THREE.Mesh(bodyGeo, caliperMat);
  body.receiveShadow = true;
  g.add(body);

  // Raised hydraulic piston domes + hex bridge bolts across outer caliper face
  const domeGeo = new THREE.CylinderGeometry(0.014, 0.016, 0.014, 12);
  domeGeo.rotateZ(-Math.PI / 2);
  const boltGeo = new THREE.CylinderGeometry(0.0055, 0.0055, 0.092, 6);
  boltGeo.rotateZ(-Math.PI / 2);
  const outSign = isLeft ? -1 : 1;
  const pCount = isFront ? 3 : 2;
  for (let i = 0; i < pCount; i++) {
    const a = ((i - (pCount - 1) * 0.5) / Math.max(1, pCount)) * spanAngle * 0.78;
    const py = Math.sin(a) * (rotorR - 0.005);
    const pz = Math.cos(a) * (rotorR - 0.005);
    const dome = new THREE.Mesh(domeGeo, caliperMat);
    dome.position.set(outSign * 0.041, py, pz);
    const bolt = new THREE.Mesh(boltGeo, hardwareMat);
    bolt.position.set(0, Math.sin(a) * (rotorR + 0.020), Math.cos(a) * (rotorR + 0.020));
    g.add(dome, bolt);
  }

  // Dark brake pad backing peeking through center bridge slot + bleeder nipple
  const padGeo = new THREE.BoxGeometry(0.018, 0.068, 0.036);
  const padMat = new THREE.MeshStandardMaterial({ color: 0x1c2026, roughness: 0.85, metalness: 0.15 });
  const pad = new THREE.Mesh(padGeo, padMat);
  pad.position.set(0, 0, rotorR - 0.016);
  const bleederGeo = new THREE.CylinderGeometry(0.0045, 0.0055, 0.018, 6);
  const bleeder = new THREE.Mesh(bleederGeo, hardwareMat);
  bleeder.position.set(outSign * 0.018, Math.sin(spanAngle * 0.48) * (rotorR + 0.032), Math.cos(spanAngle * 0.48) * (rotorR + 0.032));
  g.add(pad, bleeder);

  // Position caliper on trailing side of front rotors (+Z) or leading side of rear rotors (-Z)
  g.position.set(rotorXShift, 0, 0);
  g.rotation.x = isFront ? -0.18 : Math.PI + 0.18;
  return g;
}
