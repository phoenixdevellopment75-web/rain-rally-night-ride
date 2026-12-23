import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, weld, simplify, textureCompress, prune } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const SRC = '/home/phoenix/Downloads/3d-red-sports-car.glb';
const OUT_DIR = path.resolve('public/models');
const OUT_GLB = path.join(OUT_DIR, 'car.glb');
const OUT_META = path.join(OUT_DIR, 'car-meta.json');
const SCRATCH = '/home/phoenix/.gemini/antigravity/brain/61758514-34f8-47f5-a133-710cd504c079/scratch';

// Exact measured raw wheel centers (source space: +Z = front, Y up)
const WHEELS_RAW = [
  { side: -1, z: 0.424,  y: -0.093, cutR: 0.156, tireR: 0.153, rimR: 0.104, width: 0.118, xCenter: -0.376, xInnerCut: 0.295 },
  { side:  1, z: 0.424,  y: -0.093, cutR: 0.156, tireR: 0.153, rimR: 0.104, width: 0.118, xCenter:  0.376, xInnerCut: 0.295 },
  { side: -1, z: -0.578, y: -0.091, cutR: 0.160, tireR: 0.157, rimR: 0.108, width: 0.132, xCenter: -0.370, xInnerCut: 0.280 },
  { side:  1, z: -0.578, y: -0.091, cutR: 0.160, tireR: 0.157, rimR: 0.108, width: 0.132, xCenter:  0.370, xInnerCut: 0.280 },
];

function compactPrimitive(prim) {
  const idxAttr = prim.getIndices();
  const oldIdx = idxAttr.getArray();
  const oldToNew = new Int32Array(prim.getAttribute('POSITION').getCount()).fill(-1);
  let nextVert = 0;
  const newIdx = new Uint32Array(oldIdx.length);
  for (let i = 0; i < oldIdx.length; i++) {
    const ov = oldIdx[i];
    let nv = oldToNew[ov];
    if (nv === -1) {
      nv = nextVert++;
      oldToNew[ov] = nv;
    }
    newIdx[i] = nv;
  }

  // Remap every vertex attribute
  for (const sem of prim.listSemantics()) {
    const attr = prim.getAttribute(sem);
    const arr = attr.getArray();
    const es = attr.getElementSize();
    const out = new arr.constructor(nextVert * es);
    for (let ov = 0; ov < oldToNew.length; ov++) {
      const nv = oldToNew[ov];
      if (nv === -1) continue;
      for (let k = 0; k < es; k++) {
        out[nv * es + k] = arr[ov * es + k];
      }
    }
    attr.setArray(out);
  }
  idxAttr.setArray(newIdx);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(SCRATCH, { recursive: true });
  await MeshoptSimplifier.ready;

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.read(SRC);
  const root = doc.getRoot();
  const prim0 = root.listMeshes()[0].listPrimitives()[0];
  const pos0 = prim0.getAttribute('POSITION').getArray();
  const origVerts = prim0.getAttribute('POSITION').getCount();
  const origTris = prim0.getIndices().getCount() / 3;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < origVerts; i++) {
    const x = pos0[i*3], y = pos0[i*3+1], z = pos0[i*3+2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  // Higher-fidelity simplify (~30% tris, tight error!) to preserve smooth wedge curves & crisp panel lines
  await doc.transform(
    dedup(),
    weld({ tolerance: 0.0004 }),
    simplify({ simplifier: MeshoptSimplifier, ratio: 0.30, error: 0.0008 }),
  );

  // Cleanly slice out static fused wheel triangles so our rotating/steering wheels fit flush
  const prim = root.listMeshes()[0].listPrimitives()[0];
  const pos = prim.getAttribute('POSITION').getArray();
  const idx = prim.getIndices().getArray();
  const kept = [];
  let removedTris = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i+1], c = idx[i+2];
    const cx = (pos[a*3] + pos[b*3] + pos[c*3]) / 3;
    const cy = (pos[a*3+1] + pos[b*3+1] + pos[c*3+1]) / 3;
    const cz = (pos[a*3+2] + pos[b*3+2] + pos[c*3+2]) / 3;
    let insideWheel = false;
    for (const w of WHEELS_RAW) {
      if (Math.sign(cx) === w.side && Math.abs(cx) > w.xInnerCut) {
        if (Math.hypot(cz - w.z, cy - w.y) < w.cutR) {
          insideWheel = true;
          break;
        }
      }
    }
    if (insideWheel) removedTris++;
    else kept.push(a, b, c);
  }
  prim.getIndices().setArray(new Uint32Array(kept));
  compactPrimitive(prim);

  // Measure exact rear fascia surface Z at taillight height & X so lamps sit flush with zero gaps!
  const pPost = root.listMeshes()[0].listPrimitives()[0];
  const fPosMeasure = pPost.getAttribute('POSITION').getArray();
  const fIdxMeasure = pPost.getIndices().getArray();
  // In raw coords, rear is -Z (becomes +Z after 180° Y flip)
  let rearMinZLeft = Infinity, rearMinZRight = Infinity;
  let rearCount = 0;
  for (let i = 0; i < fIdxMeasure.length; i++) {
    const vi = fIdxMeasure[i];
    const rx = fPosMeasure[vi * 3];
    const ry = fPosMeasure[vi * 3 + 1];
    const rz = fPosMeasure[vi * 3 + 2];
    if (rz < -0.82 && ry > -0.02 && ry < 0.08 && Math.abs(rx) > 0.16 && Math.abs(rx) < 0.36) {
      if (rx < 0) rearMinZLeft = Math.min(rearMinZLeft, rz);
      else rearMinZRight = Math.min(rearMinZRight, rz);
      rearCount++;
    }
  }
  const rearFaceRawZ = rearCount > 0 ? Math.min(rearMinZLeft, rearMinZRight) : -0.905;

  // Compute gentle angle-preserving normal smoothing on the body shell to erase AI-mesh waviness!
  const normAttr = pPost.getAttribute('NORMAL');
  if (normAttr) {
    const nArr = normAttr.getArray();
    const vCnt = pPost.getAttribute('POSITION').getCount();
    const pArr = fPosMeasure;
    // Spatial weld buckets for shared vertex normals across UV seams
    const bMap = new Map();
    for (let i = 0; i < vCnt; i++) {
      const k = `${Math.round(pArr[i*3]*500)},${Math.round(pArr[i*3+1]*500)},${Math.round(pArr[i*3+2]*500)}`;
      let list = bMap.get(k);
      if (!list) { list = []; bMap.set(k, list); }
      list.push(i);
    }
    const outN = new Float32Array(nArr.length);
    for (const list of bMap.values()) {
      if (list.length === 1) {
        const i = list[0];
        outN[i*3] = nArr[i*3]; outN[i*3+1] = nArr[i*3+1]; outN[i*3+2] = nArr[i*3+2];
        continue;
      }
      // Average only co-facing normals (preserve crisp 90° wedge creases!)
      for (const i of list) {
        let sx = nArr[i*3], sy = nArr[i*3+1], sz = nArr[i*3+2];
        for (const j of list) {
          if (i === j) continue;
          const dot = nArr[i*3]*nArr[j*3] + nArr[i*3+1]*nArr[j*3+1] + nArr[i*3+2]*nArr[j*3+2];
          if (dot > 0.62) {
            sx += nArr[j*3]; sy += nArr[j*3+1]; sz += nArr[j*3+2];
          }
        }
        const len = Math.hypot(sx, sy, sz) || 1;
        outN[i*3] = sx / len; outN[i*3+1] = sy / len; outN[i*3+2] = sz / len;
      }
    }
    normAttr.setArray(outN);
  }

  // Keep high-res 2048px textures for sharp panel seams and trim!
  await doc.transform(
    prune(),
    textureCompress({
      encoder: sharp,
      targetFormat: 'jpeg',
      quality: 92,
      resize: [2048, 2048],
    })
  );

  const pFinal = root.listMeshes()[0].listPrimitives()[0];
  const outVerts = pFinal.getAttribute('POSITION').getCount();
  const outTris = pFinal.getIndices().getCount() / 3;

  // Target real-world length: 4.38 m (classic wedge supercar)
  const rawLength = maxZ - minZ;
  const scaleFactor = 4.38 / rawLength;

  // After rotating 180° around Y: (x, y, z) -> (-x, y - minY, -z) * scaleFactor
  // In Three.js (-Z forward): left = -X, right = +X
  const wheelsGame = WHEELS_RAW.map((w) => {
    const gx = Number(((-w.xCenter) * scaleFactor).toFixed(4));
    const gz = Number(((-w.z) * scaleFactor).toFixed(4));
    const isFront = gz < 0;
    const isLeft = gx < 0;
    return {
      id: `${isFront ? 'f' : 'r'}${isLeft ? 'l' : 'r'}`,
      isFront,
      isLeft,
      x: gx,
      y: Number(((w.y - minY) * scaleFactor).toFixed(4)),
      z: gz,
      radius: Number((w.tireR * scaleFactor).toFixed(4)),
      rimRadius: Number((w.rimR * scaleFactor).toFixed(4)),
      width: Number((w.width * scaleFactor).toFixed(4)),
    };
  });

  await io.write(OUT_GLB, doc);
  const outSize = fs.statSync(OUT_GLB).size;

  const meta = {
    sourceFile: SRC,
    origVerts,
    origTris,
    outVerts,
    outTris,
    removedWheelTris: removedTris,
    outSizeBytes: outSize,
    scaleFactor: Number(scaleFactor.toFixed(5)),
    rotateY: Math.PI,
    groundOffsetY: Number((-minY * scaleFactor).toFixed(5)),
    rearFaceZ: Number(((-rearFaceRawZ) * scaleFactor).toFixed(4)),
    rawBounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    dimensions: {
      width: Number(((maxX - minX) * scaleFactor).toFixed(3)),
      height: Number(((maxY - minY) * scaleFactor).toFixed(3)),
      length: Number(((maxZ - minZ) * scaleFactor).toFixed(3)),
    },
    wheels: wheelsGame,
  };
  fs.writeFileSync(OUT_META, JSON.stringify(meta, null, 2));
  console.log(`Optimized GLB: ${outVerts} verts, ${outTris} tris, ${(outSize / 1024 / 1024).toFixed(2)} MB (removed ${removedTris} wheel tris)`);
  console.log('Wheels (game -Z fwd coords):', JSON.stringify(wheelsGame, null, 2));

  // Verify compacted geometry side view!
  const fPos = pFinal.getAttribute('POSITION').getArray();
  const fIdx = pFinal.getIndices().getArray();
  const W = 768, H = 300;
  const img = Buffer.alloc(W * H * 3, 20);
  for (let i = 0; i < fIdx.length; i++) {
    const vi = fIdx[i];
    const x = fPos[vi*3], y = fPos[vi*3+1], z = fPos[vi*3+2];
    if (x < 0) continue;
    const px = Math.round((z + 0.96) / 1.92 * (W - 1));
    const py = Math.round((0.30 - y) / 0.62 * (H - 1));
    if (px >= 0 && px < W && py >= 0 && py < H) {
      const o = (py * W + px) * 3;
      const shade = Math.min(255, Math.max(70, Math.round((x / 0.45) * 240)));
      img[o] = shade; img[o+1] = Math.round(shade * 0.22); img[o+2] = Math.round(shade * 0.18);
    }
  }
  await sharp(img, { raw: { width: W, height: H, channels: 3 } }).png().toFile(`${SCRATCH}/car_cut_compact.png`);
}

main().catch((err) => { console.error(err); process.exit(1); });
