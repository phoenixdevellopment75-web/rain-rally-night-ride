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

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await MeshoptSimplifier.ready;

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.read(SRC);

  const root = doc.getRoot();
  const meshes = root.listMeshes();
  let origVerts = 0;
  let origTris = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const m of meshes) {
    for (const p of m.listPrimitives()) {
      const pos = p.getAttribute('POSITION');
      const idx = p.getIndices();
      if (pos) {
        origVerts += pos.getCount();
        const mn = pos.getMin([0, 0, 0]);
        const mx = pos.getMax([0, 0, 0]);
        minX = Math.min(minX, mn[0]); minY = Math.min(minY, mn[1]); minZ = Math.min(minZ, mn[2]);
        maxX = Math.max(maxX, mx[0]); maxY = Math.max(maxY, mx[1]); maxZ = Math.max(maxZ, mx[2]);
      }
      if (idx) origTris += idx.getCount() / 3;
    }
  }

  console.log(`Source GLB: ${origVerts} verts, ${origTris} tris`);
  console.log(`Source bounds: X[${minX.toFixed(3)}, ${maxX.toFixed(3)}] Y[${minY.toFixed(3)}, ${maxY.toFixed(3)}] Z[${minZ.toFixed(3)}, ${maxZ.toFixed(3)}]`);

  // Analyze orientation & wheel locations by slicing bottom regions along Z
  const prim0 = meshes[0].listPrimitives()[0];
  const posAttr = prim0.getAttribute('POSITION');
  const posArr = posAttr.getArray();
  const vCount = posAttr.getCount();
  const sizeX = maxX - minX;
  const sizeY = maxY - minY;
  const sizeZ = maxZ - minZ;

  // Determine front vs back by checking hood height (lower side of Z ends is typically front nose on sports cars)
  let negZHighSum = 0, negZHighCnt = 0;
  let posZHighSum = 0, posZHighCnt = 0;
  let negZWidth = 0, posZWidth = 0;
  for (let i = 0; i < vCount; i++) {
    const x = posArr[i * 3];
    const y = posArr[i * 3 + 1];
    const z = posArr[i * 3 + 2];
    const zn = (z - minZ) / sizeZ; // 0..1
    if (zn > 0.08 && zn < 0.25) {
      negZHighSum += y; negZHighCnt++;
      negZWidth = Math.max(negZWidth, Math.abs(x));
    } else if (zn > 0.75 && zn < 0.92) {
      posZHighSum += y; posZHighCnt++;
      posZWidth = Math.max(posZWidth, Math.abs(x));
    }
  }
  const negZMeanY = negZHighSum / Math.max(1, negZHighCnt);
  const posZMeanY = posZHighSum / Math.max(1, posZHighCnt);
  // Check cabin peak Z position (sports cars usually have cabin/roof slightly rearward of center)
  let topZSum = 0, topZCnt = 0;
  for (let i = 0; i < vCount; i++) {
    const y = posArr[i * 3 + 1];
    const z = posArr[i * 3 + 2];
    if (y > minY + sizeY * 0.85) {
      topZSum += z; topZCnt++;
    }
  }
  const roofMeanZ = topZSum / Math.max(1, topZCnt);
  console.log(`Profile: negZMeanY=${negZMeanY.toFixed(4)} posZMeanY=${posZMeanY.toFixed(4)} roofMeanZ=${roofMeanZ.toFixed(4)}`);

  // Detect wheel clusters in the lower 40% height, outer 25% of width, front & rear Z bands
  const wheelClusters = {
    fl: { xs: [], ys: [], zs: [], minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity, maxX: -Infinity, minX: Infinity },
    fr: { xs: [], ys: [], zs: [], minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity, maxX: -Infinity, minX: Infinity },
    rl: { xs: [], ys: [], zs: [], minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity, maxX: -Infinity, minX: Infinity },
    rr: { xs: [], ys: [], zs: [], minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity, maxX: -Infinity, minX: Infinity },
  };
  for (let i = 0; i < vCount; i++) {
    const x = posArr[i * 3];
    const y = posArr[i * 3 + 1];
    const z = posArr[i * 3 + 2];
    const yn = (y - minY) / sizeY;
    const axn = Math.abs(x) / (sizeX * 0.5);
    const zn = (z - minZ) / sizeZ;
    if (yn < 0.25 && axn > 0.62) {
      if (zn > 0.1 && zn < 0.4) {
        const c = x < 0 ? wheelClusters.rl : wheelClusters.rr;
        c.minY = Math.min(c.minY, y); c.maxY = Math.max(c.maxY, y);
        c.minZ = Math.min(c.minZ, z); c.maxZ = Math.max(c.maxZ, z);
        c.minX = Math.min(c.minX, x); c.maxX = Math.max(c.maxX, x);
      } else if (zn > 0.6 && zn < 0.9) {
        const c = x < 0 ? wheelClusters.fl : wheelClusters.fr;
        c.minY = Math.min(c.minY, y); c.maxY = Math.max(c.maxY, y);
        c.minZ = Math.min(c.minZ, z); c.maxZ = Math.max(c.maxZ, z);
        c.minX = Math.min(c.minX, x); c.maxX = Math.max(c.maxX, x);
      }
    }
  }
  const wheelSummary = {};
  for (const [k, c] of Object.entries(wheelClusters)) {
    if (Number.isFinite(c.minZ)) {
      const zCenter = (c.minZ + c.maxZ) * 0.5;
      const xCenter = (c.minX + c.maxX) * 0.5;
      const zRadius = (c.maxZ - c.minZ) * 0.5;
      wheelSummary[k] = {
        xCenter, yBottom: c.minY, zCenter, approxRadius: zRadius,
        minX: c.minX, maxX: c.maxX, minZ: c.minZ, maxZ: c.maxZ,
      };
    }
  }
  console.log('Detected raw tire-contact clusters (pre-orient):', JSON.stringify(wheelSummary, null, 2));

  // Optimize mesh: dedup -> weld -> simplify (~16% of 500k => ~80k tris!) -> compress textures to webp 2048/1024
  await doc.transform(
    dedup(),
    weld({ tolerance: 0.0005 }),
    simplify({ simplifier: MeshoptSimplifier, ratio: 0.14, error: 0.0015 }),
    textureCompress({
      encoder: sharp,
      targetFormat: 'jpeg',
      quality: 88,
      resize: [2048, 2048],
    }),
    prune()
  );

  // Sample average red/body color from diffuse texture for cockpit accent matching
  let diffuseMean = { r: 168, g: 24, b: 28 };
  const texs = root.listTextures();
  for (const t of texs) {
    const nm = t.getName().toLowerCase();
    const imgBytes = t.getImage();
    console.log(`Optimized texture: ${t.getName()} (${t.getMimeType()}) ${(imgBytes.byteLength / 1024).toFixed(1)} KB`);
    if (nm.includes('diffuse') && imgBytes) {
      const stats = await sharp(Buffer.from(imgBytes)).stats();
      diffuseMean = {
        r: Math.round(stats.channels[0].mean),
        g: Math.round(stats.channels[1].mean),
        b: Math.round(stats.channels[2].mean),
      };
    }
  }

  let outVerts = 0;
  let outTris = 0;
  for (const m of root.listMeshes()) {
    for (const p of m.listPrimitives()) {
      const pos = p.getAttribute('POSITION');
      const idx = p.getIndices();
      if (pos) outVerts += pos.getCount();
      if (idx) outTris += idx.getCount() / 3;
    }
  }

  await io.write(OUT_GLB, doc);
  const outSize = fs.statSync(OUT_GLB).size;
  console.log(`Output GLB: ${outVerts} verts, ${outTris} tris, ${(outSize / 1024 / 1024).toFixed(2)} MB`);

  // Save metadata for exact runtime wheel fitting and orientation
  const meta = {
    sourceFile: SRC,
    origVerts,
    origTris,
    outVerts,
    outTris,
    outSizeBytes: outSize,
    bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ], size: [sizeX, sizeY, sizeZ] },
    profile: { negZMeanY, posZMeanY, roofMeanZ, negZWidth, posZWidth },
    wheelClusters: wheelSummary,
    diffuseMean,
  };
  fs.writeFileSync(OUT_META, JSON.stringify(meta, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
