import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, textureCompress, simplify } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

const CORVETTE_SRC = '/home/phoenix/Downloads/Corvette_Stingray_GLB_File.glb';
const TREE_SRC = '/home/phoenix/.gemini/antigravity/brain/61758514-34f8-47f5-a133-710cd504c079/scratch/assets/treee.glb';
const GRASS_SRC = '/home/phoenix/.gemini/antigravity/brain/61758514-34f8-47f5-a133-710cd504c079/.user_uploaded/media_1797934576547_4f8390b8.glb';
const OUT_DIR = path.resolve('public/models');

function countStats(doc) {
  let verts = 0, tris = 0;
  for (const m of doc.getRoot().listMeshes()) {
    for (const p of m.listPrimitives()) {
      const pos = p.getAttribute('POSITION');
      const idx = p.getIndices();
      if (pos) verts += pos.getCount();
      if (idx) tris += idx.getCount() / 3;
      else if (pos) tris += pos.getCount() / 3;
    }
  }
  return { verts, tris: Math.round(tris) };
}

function simplifyPrimitiveInPlace(prim, targetTris, errLimit = 0.008) {
  const posAttr = prim.getAttribute('POSITION');
  const idxAttr = prim.getIndices();
  if (!posAttr || !idxAttr) return;
  const idx = idxAttr.getArray();
  const curTris = Math.floor(idx.length / 3);
  if (curTris <= targetTris) return;

  const posArr = posAttr.getArray();
  const targetIdxCount = Math.max(12, targetTris * 3);
  const [newIdx, error] = MeshoptSimplifier.simplify(
    new Uint32Array(idx),
    new Float32Array(posArr),
    3,
    targetIdxCount,
    errLimit
  );
  if (newIdx.length >= 3 && newIdx.length < idx.length) {
    // Compact vertices referenced by newIdx so file size shrinks massively!
    const oldCount = posAttr.getCount();
    const map = new Int32Array(oldCount).fill(-1);
    let next = 0;
    const remapped = new Uint32Array(newIdx.length);
    for (let i = 0; i < newIdx.length; i++) {
      const ov = newIdx[i];
      let nv = map[ov];
      if (nv === -1) { nv = next++; map[ov] = nv; }
      remapped[i] = nv;
    }
    for (const sem of prim.listSemantics()) {
      const attr = prim.getAttribute(sem);
      const arr = attr.getArray();
      const es = attr.getElementSize();
      const out = new arr.constructor(next * es);
      for (let ov = 0; ov < oldCount; ov++) {
        const nv = map[ov];
        if (nv === -1) continue;
        for (let k = 0; k < es; k++) out[nv * es + k] = arr[ov * es + k];
      }
      attr.setArray(out);
    }
    idxAttr.setArray(remapped);
  }
  void error;
}

async function optimizeCorvette(io) {
  console.log('\n--- Optimizing Corvette Stingray (5.98M tris -> target ~160k tris) ---');
  const doc = await io.read(CORVETTE_SRC);
  const root = doc.getRoot();

  // Remove Shadow_Planes helper node from Blender export
  for (const node of root.listNodes()) {
    if (node.getName() === 'Shadow_Planes') {
      node.dispose();
    }
  }

  // Per-node surgical decimation budget (preserves razor-smooth body, hood, glass, interior!)
  for (const node of root.listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const nm = node.getName();
    const lower = nm.toLowerCase();

    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      if (!idx) continue;
      const tris = Math.floor(idx.getCount() / 3);
      if (tris < 120) continue;

      let target = tris;
      let err = 0.01;
      if (lower.includes('wheelbrake')) {
        target = Math.max(120, Math.round(tris * 0.02));
        err = 0.03;
      } else if (lower.includes('wheel.')) {
        // 971k tris per wheel -> ~10k tris per wheel across its sub-primitives!
        target = Math.max(180, Math.round(tris * 0.011));
        err = 0.025;
      } else if (lower.startsWith('interior')) {
        // Keep interior super crisp for cockpit!
        target = Math.min(tris, Math.max(400, Math.round(tris * 0.65)));
        err = 0.004;
      } else if (lower.includes('tail') || lower.includes('hood') || lower.includes('body') || lower.includes('fender') || lower.includes('roof') || lower.includes('bumber')) {
        target = Math.max(300, Math.round(tris * Math.min(0.35, 6500 / tris)));
        err = 0.006;
      } else {
        target = Math.max(160, Math.round(tris * Math.min(0.25, 3200 / tris)));
        err = 0.012;
      }
      if (target < tris) {
        simplifyPrimitiveInPlace(prim, target, err);
      }
    }
  }

  await doc.transform(dedup(), prune());
  const outPath = path.join(OUT_DIR, 'corvette.glb');
  await io.write(outPath, doc);
  const sz = fs.statSync(outPath).size / 1024 / 1024;
  console.log('Corvette optimized:', countStats(doc), `${sz.toFixed(2)} MB`);
}

async function optimizeTree(io) {
  console.log('\n--- Optimizing uploaded treee.glb ---');
  const doc = await io.read(TREE_SRC);
  // Check bounds
  for (const m of doc.getRoot().listMeshes()) {
    for (const p of m.listPrimitives()) {
      const pos = p.getAttribute('POSITION');
      if (pos) {
        console.log('  tree mesh', m.getName(), 'min:', pos.getMin([0,0,0]).map(v => +v.toFixed(2)), 'max:', pos.getMax([0,0,0]).map(v => +v.toFixed(2)), 'tris:', p.getIndices() ? p.getIndices().getCount()/3 : pos.getCount()/3);
      }
    }
  }
  await doc.transform(
    dedup(),
    simplify({ simplifier: MeshoptSimplifier, ratio: 0.72, error: 0.005 }),
    textureCompress({
      encoder: sharp,
      resize: [1024, 1024],
      quality: 82,
    }),
    prune()
  );
  const outPath = path.join(OUT_DIR, 'tree.glb');
  await io.write(outPath, doc);
  const sz = fs.statSync(outPath).size / 1024 / 1024;
  console.log('Tree optimized:', countStats(doc), `${sz.toFixed(2)} MB`);
}

async function optimizeGrass(io) {
  console.log('\n--- Flattening uploaded grass untitled.glb (5001 nodes -> merged clumps!) ---');
  const doc = await io.read(GRASS_SRC);
  const root = doc.getRoot();

  // Merge all positioned instances into 1 single buffer per material!
  const matBuckets = new Map(); // material -> { pos[], norm[], uv[], idx[] }
  let keptNodes = 0;

  // Compute global node translations & sample every 3rd grass tuft so patch is lush & ultra-fast
  const nodes = root.listNodes();
  for (let ni = 0; ni < nodes.length; ni++) {
    const n = nodes[ni];
    const m = n.getMesh();
    if (!m) continue;
    // Skip tiny daisy duplication spam beyond reasonable tuft density (keep ~1200 blades/tufts for dense 1.5m clump!)
    const nm = n.getName();
    if (nm.includes('Flower_Daisy') && ni % 4 !== 0) continue;

    keptNodes++;
    const mat4 = n.getMatrix();
    for (const p of m.listPrimitives()) {
      const mat = p.getMaterial();
      const matName = mat ? mat.getName() : 'default';
      let bucket = matBuckets.get(matName);
      if (!bucket) {
        bucket = { mat, pos: [], norm: [], idx: [], baseVert: 0 };
        matBuckets.set(matName, bucket);
      }
      const posAttr = p.getAttribute('POSITION');
      if (!posAttr) continue;
      const pArr = posAttr.getArray();
      const normAttr = p.getAttribute('NORMAL');
      const nArr = normAttr ? normAttr.getArray() : null;
      const idxAttr = p.getIndices();
      const vCnt = posAttr.getCount();

      for (let i = 0; i < vCnt; i++) {
        const x = pArr[i*3], y = pArr[i*3+1], z = pArr[i*3+2];
        const wx = mat4[0]*x + mat4[4]*y + mat4[8]*z + mat4[12];
        const wy = mat4[1]*x + mat4[5]*y + mat4[9]*z + mat4[13];
        const wz = mat4[2]*x + mat4[6]*y + mat4[10]*z + mat4[14];
        bucket.pos.push(wx, wy, wz);
        if (nArr) {
          const nx = nArr[i*3], ny = nArr[i*3+1], nz = nArr[i*3+2];
          bucket.norm.push(
            mat4[0]*nx + mat4[4]*ny + mat4[8]*nz,
            mat4[1]*nx + mat4[5]*ny + mat4[9]*nz,
            mat4[2]*nx + mat4[6]*ny + mat4[10]*nz
          );
        } else {
          bucket.norm.push(0, 1, 0);
        }
      }
      if (idxAttr) {
        const iArr = idxAttr.getArray();
        for (let i = 0; i < iArr.length; i++) bucket.idx.push(bucket.baseVert + iArr[i]);
      } else {
        for (let i = 0; i < vCnt; i++) bucket.idx.push(bucket.baseVert + i);
      }
      bucket.baseVert += vCnt;
    }
  }

  // Create a clean merged GLB document with only 1 node per material
  const outDoc = new (doc.constructor)();
  const outBuf = outDoc.createBuffer();
  const outScene = outDoc.createScene('GrassClump');
  let minY = Infinity, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [mName, b] of matBuckets) {
    if (mName.includes('Base_Soil')) continue; // skip floating soil base slab
    for (let i = 0; i < b.pos.length; i += 3) {
      minX = Math.min(minX, b.pos[i]); maxX = Math.max(maxX, b.pos[i]);
      minY = Math.min(minY, b.pos[i+1]);
      minZ = Math.min(minZ, b.pos[i+2]); maxZ = Math.max(maxZ, b.pos[i+2]);
    }
  }
  const cx = Number.isFinite(minX) ? (minX + maxX) * 0.5 : 0;
  const cz = Number.isFinite(minZ) ? (minZ + maxZ) * 0.5 : 0;
  const baseOffsetY = Number.isFinite(minY) ? minY : 0;

  for (const [mName, b] of matBuckets) {
    if (mName.includes('Base_Soil') || b.idx.length === 0) continue;
    const pArr = new Float32Array(b.pos.length);
    for (let i = 0; i < b.pos.length; i += 3) {
      pArr[i] = b.pos[i] - cx;
      pArr[i+1] = b.pos[i+1] - baseOffsetY;
      pArr[i+2] = b.pos[i+2] - cz;
    }
    const posA = outDoc.createAccessor().setType('VEC3').setArray(pArr).setBuffer(outBuf);
    const normA = outDoc.createAccessor().setType('VEC3').setArray(new Float32Array(b.norm)).setBuffer(outBuf);
    const idxA = outDoc.createAccessor().setType('SCALAR').setArray(new Uint32Array(b.idx)).setBuffer(outBuf);
    const mat = outDoc.createMaterial(mName).setDoubleSided(true);
    if (mName.toLowerCase().includes('flower')) {
      mat.setBaseColorFactor([0.28, 0.34, 0.28, 1]);
      mat.setRoughnessFactor(0.85);
    } else {
      mat.setBaseColorFactor([0.10, 0.16, 0.08, 1]);
      mat.setRoughnessFactor(0.68);
    }
    const prim = outDoc.createPrimitive().setAttribute('POSITION', posA).setAttribute('NORMAL', normA).setIndices(idxA).setMaterial(mat);
    const mesh = outDoc.createMesh(mName).addPrimitive(prim);
    const node = outDoc.createNode(mName).setMesh(mesh);
    outScene.addChild(node);
    console.log(`  Merged grass mat ${mName}: ${pArr.length/3} verts, ${b.idx.length/3} tris`);
  }

  const outPath = path.join(OUT_DIR, 'grass.glb');
  await io.write(outPath, outDoc);
  const sz = fs.statSync(outPath).size / 1024;
  console.log(`Grass optimized (from ${keptNodes} nodes):`, countStats(outDoc), `${sz.toFixed(1)} KB`);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  await MeshoptSimplifier.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

  await optimizeCorvette(io);
  await optimizeTree(io);
  await optimizeGrass(io);
}

main().catch((e) => { console.error(e); process.exit(1); });
