import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, meshopt, textureCompress } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const CORVETTE_SRC = '/home/phoenix/Downloads/Corvette_Stingray_GLB_File.glb';
const WHEEL_SRC = '/home/phoenix/Downloads/model.glb';
const OUT_DIR = path.resolve('public/models');

function countStats(doc) {
  let tris = 0;
  let verts = 0;
  let meshes = 0;
  for (const m of doc.getRoot().listMeshes()) {
    meshes++;
    for (const p of m.listPrimitives()) {
      const pos = p.getAttribute('POSITION');
      const idx = p.getIndices();
      verts += pos ? pos.getCount() : 0;
      tris += (idx ? idx.getCount() : (pos ? pos.getCount() : 0)) / 3;
    }
  }
  return { meshes, tris: Math.round(tris), verts };
}

function compactPrimitive(prim) {
  const posAttr = prim.getAttribute('POSITION');
  const idxAttr = prim.getIndices();
  if (!posAttr || !idxAttr) return;
  const oldIdx = idxAttr.getArray();
  const vCount = posAttr.getCount();
  const remap = new Int32Array(vCount).fill(-1);
  const newIdx = new Uint32Array(oldIdx.length);
  let nextV = 0;
  for (let i = 0; i < oldIdx.length; i++) {
    const o = oldIdx[i];
    if (remap[o] === -1) remap[o] = nextV++;
    newIdx[i] = remap[o];
  }
  for (const sem of prim.listSemantics()) {
    const attr = prim.getAttribute(sem);
    if (!attr) continue;
    const es = attr.getElementSize();
    const src = attr.getArray();
    const dst = new src.constructor(nextV * es);
    for (let o = 0; o < vCount; o++) {
      const n = remap[o];
      if (n === -1) continue;
      for (let k = 0; k < es; k++) dst[n * es + k] = src[o * es + k];
    }
    attr.setArray(dst);
  }
  idxAttr.setArray(newIdx);
}

/**
 * High-precision normal-aware mesh simplification:
 * - NO weld() across sharp creases
 * - NO 'Permissive' flag
 * - ALWAYS 'LockBorder' so panel seams, bumpers, light housings stay airtight!
 * - Weights vertex normals so smooth glossy body reflections remain liquid-smooth!
 */
function simplifyClean(prim, targetRatio, errorLimit, normalWeight = 0.65) {
  const posAttr = prim.getAttribute('POSITION');
  const idxAttr = prim.getIndices();
  if (!posAttr || !idxAttr) return;
  const origIdx = new Uint32Array(idxAttr.getArray());
  const posArr = new Float32Array(posAttr.getArray());
  const curTris = Math.floor(origIdx.length / 3);
  if (curTris < 250 || targetRatio >= 0.99) return;

  const targetTris = Math.max(120, Math.round(curTris * targetRatio));
  if (targetTris >= curTris) return;
  const targetIdxCount = targetTris * 3;

  const normAttr = prim.getAttribute('NORMAL');
  let newIdx;
  if (normAttr && normalWeight > 0) {
    const normArr = new Float32Array(normAttr.getArray());
    // Simplify with vertex normals preserved cleanly (no wavy/mashed reflection edges)
    [newIdx] = MeshoptSimplifier.simplifyWithAttributes(
      origIdx,
      posArr,
      3,
      normArr,
      3,
      [normalWeight, normalWeight, normalWeight],
      null,
      targetIdxCount,
      errorLimit,
      ['LockBorder']
    );
  } else {
    [newIdx] = MeshoptSimplifier.simplify(
      origIdx,
      posArr,
      3,
      targetIdxCount,
      errorLimit,
      ['LockBorder']
    );
  }

  if (newIdx && newIdx.length >= 36 && newIdx.length < origIdx.length) {
    idxAttr.setArray(newIdx);
    compactPrimitive(prim);
  }
}

async function rebuildCorvette(io) {
  console.log('\n=== Rebuilding corvette.glb cleanly from original 139MB source ===');
  const doc = await io.read(CORVETTE_SRC);
  const root = doc.getRoot();
  const before = countStats(doc);
  console.log('Source stats:', before);

  // Measure exact original wheel mount centers BEFORE removing static wheel meshes
  const wheelMounts = [];
  for (const nm of ['CAR-_Wheel.Ft.L', 'CAR-_Wheel.Ft.R', 'CAR-_Wheel.Bk.L', 'CAR-_Wheel.Bk.R']) {
    const node = root.listNodes().find((n) => n.getName() === nm);
    if (!node) continue;
    const mat = node.getWorldMatrix();
    let mnx = Infinity, mxx = -Infinity, mny = Infinity, mxy = -Infinity, mnz = Infinity, mxz = -Infinity;
    for (const p of node.getMesh().listPrimitives()) {
      const pos = p.getAttribute('POSITION');
      const a = pos.getArray();
      for (let i = 0; i < pos.getCount(); i += 8) {
        const x = a[i * 3], y = a[i * 3 + 1], z = a[i * 3 + 2];
        const wx = mat[0] * x + mat[4] * y + mat[8] * z + mat[12];
        const wy = mat[1] * x + mat[5] * y + mat[9] * z + mat[13];
        const wz = mat[2] * x + mat[6] * y + mat[10] * z + mat[14];
        if (wx < mnx) mnx = wx; if (wx > mxx) mxx = wx;
        if (wy < mny) mny = wy; if (wy > mxy) mxy = wy;
        if (wz < mnz) mnz = wz; if (wz > mxz) mxz = wz;
      }
    }
    const cx = (mnx + mxx) * 0.5;
    const cy = (mny + mxy) * 0.5;
    const cz = (mnz + mxz) * 0.5;
    const radius = Math.max(mxy - mny, mxz - mnz) * 0.5;
    const width = mxx - mnx;
    // carModel rotates carWrap by Math.PI around Y: gameX = -rawX, gameZ = -rawZ
    const gx = +(-cx).toFixed(4);
    const gy = +(cy + 0.004).toFixed(4);
    const gz = +(-cz).toFixed(4);
    const isFront = gz < 0;
    const isLeft = gx < 0;
    wheelMounts.push({
      id: `${isFront ? 'f' : 'r'}${isLeft ? 'l' : 'r'}`,
      isFront,
      isLeft,
      x: gx,
      y: gy,
      z: gz,
      radius: +radius.toFixed(4),
      width: +width.toFixed(4),
    });
  }
  console.log('Measured exact Corvette wheel mounts:', wheelMounts);

  // Remove helper Shadow_Planes and static CAR-_Wheel.* meshes (we mount animated wheel.glb rigs at exact centers!)
  for (const node of [...root.listNodes()]) {
    const nm = node.getName();
    if (nm === 'Shadow_Planes' || nm.startsWith('CAR-_Wheel.')) {
      node.dispose();
    }
  }

  // Careful per-material & per-node budget: keep ALL glossy body panels & corners crisp and smooth!
  const matBefore = new Map();
  const matAfter = new Map();

  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const nodeName = node.getName().toLowerCase();
    const isInterior = nodeName.startsWith('interior');
    const isBrake = nodeName.includes('wheelbrake');
    const isExhaust = nodeName === 'circle.001' || nodeName === 'circle.003';

    for (const prim of mesh.listPrimitives()) {
      const matName = (prim.getMaterial()?.getName() || 'none').toLowerCase();
      const idx = prim.getIndices();
      const pos = prim.getAttribute('POSITION');
      const tris = Math.round((idx ? idx.getCount() : pos.getCount()) / 3);
      matBefore.set(matName, (matBefore.get(matName) || 0) + tris);

      let ratio = 0.25;
      let err = 0.002;
      let nWeight = 0.6;

      if (isBrake) {
        // Keep calipers recognizable and smooth without blowing 340k tris on tiny hidden parts
        ratio = matName.includes('secondary') ? 0.08 : 0.20;
        err = 0.005;
        nWeight = 0.45;
      } else if (isExhaust) {
        // Clean round exhaust barrels (194k -> ~8k!)
        ratio = 0.06;
        err = 0.003;
        nWeight = 0.7;
      } else if (matName.includes('car_paint_main')) {
        // KEEP PRIMARY BODY PANELS ULTRA-SMOOTH (~435k -> ~190k tris, razor-sharp creases & zero wobble!)
        ratio = 0.44;
        err = 0.0007;
        nWeight = 0.9;
      } else if (matName.includes('glass_tinted') || matName.includes('glass_clear') || matName.includes('glass_red') || matName.includes('glass_-_')) {
        // Keep smooth glass canopies & lenses clean
        ratio = tris > 15000 ? 0.35 : 0.65;
        err = 0.0008;
        nWeight = 0.85;
      } else if (isInterior) {
        // Preserve cockpit shell/trim detail cleanly
        ratio = 0.75;
        err = 0.0006;
        nWeight = 0.8;
      } else if (matName.includes('plastic_black_bumpy')) {
        // Tiny recessed grille bump micro-geometry (225k -> ~20k — keep border locked, relax error!)
        ratio = 0.08;
        err = 0.08;
        nWeight = 0.0;
      } else if (matName.includes('side_light_bulb') || matName.includes('light_bulb_off') || matName.includes('white_light_bulb')) {
        ratio = 0.22;
        err = 0.04;
        nWeight = 0.0;
      } else if (matName.includes('car_paint_secondary') || matName.includes('car_painnt_black')) {
        // Keep vents, splitters, diffusers & trim panels sharp & crease-free!
        ratio = 0.24;
        err = 0.0012;
        nWeight = 0.75;
      } else if (matName.includes('rubber') || matName.includes('window_border')) {
        ratio = 0.16;
        err = 0.0025;
        nWeight = 0.55;
      } else if (matName.includes('metal_chrome') || matName.includes('metal_black') || matName.includes('metal-black')) {
        ratio = 0.16;
        err = 0.002;
        nWeight = 0.6;
      } else if (matName.includes('flag_logo')) {
        ratio = 0.45;
        err = 0.001;
        nWeight = 0.6;
      }

      simplifyClean(prim, ratio, err, nWeight);
      const afterIdx = prim.getIndices();
      const afterPos = prim.getAttribute('POSITION');
      const aTris = Math.round((afterIdx ? afterIdx.getCount() : afterPos.getCount()) / 3);
      matAfter.set(matName, (matAfter.get(matName) || 0) + aTris);
    }
  }

  console.log('Corvette body tris by material (before -> after):');
  for (const [k, v] of [...matBefore.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k}: ${v} -> ${matAfter.get(k) || 0}`);
  }

  // DO NOT run dedup(): all 25 named Corvette materials share default Blender PBR factors,
  // so dedup() would collapse glass, black trim, grille & lights into Car_Paint_Main_Color!
  // Slightly tighten unseen tiny parts while preserving ultra-smooth body panels & LockBorder creases.
  await doc.transform(
    prune(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' })
  );

  const outPath = path.join(OUT_DIR, 'corvette.glb');
  await io.write(outPath, doc);
  const mountsPath = path.join(OUT_DIR, 'corvette-wheels.json');
  fs.writeFileSync(mountsPath, JSON.stringify(wheelMounts, null, 2) + '\n');
  const after = countStats(doc);
  console.log('corvette.glb rebuilt:', after, 'sizeMB:', +(fs.statSync(outPath).size / 1048576).toFixed(2));
}

async function rebuildWheel(io) {
  console.log('\n=== Rebuilding wheel.glb cleanly from original model.glb ===');
  const doc = await io.read(WHEEL_SRC);
  const root = doc.getRoot();
  const before = countStats(doc);
  console.log('Wheel source stats:', before);

  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const nm = node.getName().toLowerCase();
    for (const prim of mesh.listPrimitives()) {
      if (nm.includes('tire')) {
        // Keep tire nearly full fidelity so sidewall curvature & tread shoulder are 100% smooth & round!
        simplifyClean(prim, 0.72, 0.0005, 0.9);
      } else if (nm.includes('rim') && !nm.includes('bolt') && !nm.includes('cap')) {
        // Keep rim spokes 100% untouched for razor-sharp machined edges!
        continue;
      } else if (nm.includes('bolt') || nm.includes('cap')) {
        simplifyClean(prim, 0.40, 0.001, 0.7);
      }
    }
  }

  // Downsample absurd 4096x4096 wheel PNG textures to crisp 1024x1024 (keeps tread normal razor-sharp!)
  await doc.transform(
    textureCompress({
      encoder: sharp,
      resize: [1024, 1024],
      quality: 90,
    }),
    dedup(),
    prune(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' })
  );

  const outPath = path.join(OUT_DIR, 'wheel.glb');
  await io.write(outPath, doc);
  const after = countStats(doc);
  console.log('wheel.glb rebuilt:', after, 'sizeKB:', Math.round(fs.statSync(outPath).size / 1024));
}

async function main() {
  await MeshoptSimplifier.ready;
  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'meshopt.encoder': MeshoptEncoder,
      'meshopt.decoder': MeshoptDecoder,
    });
  await rebuildCorvette(io);
  await rebuildWheel(io);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
