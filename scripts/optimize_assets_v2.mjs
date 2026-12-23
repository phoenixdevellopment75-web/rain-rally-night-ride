import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize, quantize, prune, weld } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import fs from 'node:fs';

await MeshoptSimplifier.ready;

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

function countStats(doc) {
  let tris = 0, verts = 0, meshes = 0;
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

function simplifyPrimitive(prim, ratio, errorLimit, lockBorder = false) {
  const posAttr = prim.getAttribute('POSITION');
  if (!posAttr) return;
  let idxAttr = prim.getIndices();
  const vCount = posAttr.getCount();
  if (!idxAttr || vCount < 60) return;

  const origIdx = new Uint32Array(idxAttr.getArray());
  const posArr = new Float32Array(posAttr.getArray());
  if (origIdx.length < 180) return;

  let target = Math.floor((origIdx.length * ratio) / 3) * 3;
  target = Math.max(36, Math.min(origIdx.length, target));
  if (target >= origIdx.length) return;

  const flags = lockBorder ? ['LockBorder'] : [];
  const [newIdx] = MeshoptSimplifier.simplify(
    origIdx,
    posArr,
    3,
    target,
    errorLimit,
    flags
  );

  if (newIdx && newIdx.length >= 36 && newIdx.length < origIdx.length) {
    // Remap tightly so unused vertices don't bloat file
    const remap = new Int32Array(vCount).fill(-1);
    const remappedIdx = new Uint32Array(newIdx.length);
    let nextV = 0;
    for (let i = 0; i < newIdx.length; i++) {
      const o = newIdx[i];
      if (remap[o] === -1) remap[o] = nextV++;
      remappedIdx[i] = remap[o];
    }
    for (const sem of prim.listSemantics()) {
      const attr = prim.getAttribute(sem);
      if (!attr) continue;
      const es = attr.getElementSize();
      const src = attr.getArray();
      const Ctor = src.constructor;
      const dst = new Ctor(nextV * es);
      for (let o = 0; o < vCount; o++) {
        const n = remap[o];
        if (n === -1) continue;
        for (let k = 0; k < es; k++) dst[n * es + k] = src[o * es + k];
      }
      attr.setArray(dst);
    }
    idxAttr.setArray(remappedIdx);
  }
}

// 1. Optimize corvette.glb preserving every distinct material name & interior node names
{
  const src = 'public/models/corvette.glb';
  const doc = await io.read(src);
  const before = countStats(doc);
  await doc.transform(dequantize(), weld({ tolerance: 0.0005 }));

  for (const node of doc.getRoot().listNodes()) {
    const nm = node.getName();
    const mesh = node.getMesh();
    if (!mesh) continue;
    // Keep steering wheel / seats / shell lightly simplified so cockpit silhouettes stay clean
    const isInterior = /Interior_/i.test(nm);
    for (const prim of mesh.listPrimitives()) {
      const matName = (prim.getMaterial()?.getName() || '').toLowerCase();
      let ratio = 0.42;
      let err = 0.015;
      if (matName.includes('plastic_black_bumpy')) {
        ratio = 0.09; // 176k -> ~16k (tiny unseen grille bumps)
        err = 0.08;
      } else if (matName.includes('side_light_bulb')) {
        ratio = 0.14;
        err = 0.05;
      } else if (matName.includes('rubber') || matName.includes('car_painnt_black')) {
        ratio = 0.24;
        err = 0.03;
      } else if (matName.includes('car_paint_main') || matName.includes('car_paint_secondary')) {
        ratio = 0.56; // keep body panels super smooth for crisp reflections!
        err = 0.006;
      } else if (isInterior) {
        ratio = 0.45;
        err = 0.01;
      } else if (matName.includes('glass')) {
        ratio = 0.45;
        err = 0.008;
      } else {
        ratio = 0.28;
        err = 0.025;
      }
      simplifyPrimitive(prim, ratio, err);
    }
  }

  await doc.transform(prune(), quantize());
  const out = 'public/models/corvette.opt.glb';
  await io.write(out, doc);
  const after = countStats(doc);
  console.log('corvette.glb:', before, '->', after, 'sizeMB:', +(fs.statSync(out).size / 1048576).toFixed(2));
  fs.renameSync(out, src);
}

// 2. Optimize wheel.glb (~30.7k -> ~5.5k tris per wheel!)
{
  const src = 'public/models/wheel.glb';
  const doc = await io.read(src);
  const before = countStats(doc);
  await doc.transform(dequantize(), weld({ tolerance: 0.0004 }));
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const nm = node.getName().toLowerCase();
    const ratio = nm.includes('bolt') || nm.includes('cap') ? 0.15 : 0.20;
    for (const prim of mesh.listPrimitives()) {
      simplifyPrimitive(prim, ratio, 0.025);
    }
  }
  await doc.transform(prune(), quantize());
  const out = 'public/models/wheel.opt.glb';
  await io.write(out, doc);
  const after = countStats(doc);
  console.log('wheel.glb:', before, '->', after, 'sizeKB:', Math.round(fs.statSync(out).size / 1024));
  fs.renameSync(out, src);
}

// 3. Optimize poles.glb (Single_arm 10.9k -> ~2k tris!)
{
  const src = 'public/models/poles.glb';
  const doc = await io.read(src);
  const before = countStats(doc);
  await doc.transform(dequantize(), weld({ tolerance: 0.0005 }));
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    for (const prim of mesh.listPrimitives()) {
      simplifyPrimitive(prim, 0.22, 0.03);
    }
  }
  await doc.transform(prune(), quantize());
  const out = 'public/models/poles.opt.glb';
  await io.write(out, doc);
  const after = countStats(doc);
  console.log('poles.glb:', before, '->', after, 'sizeKB:', Math.round(fs.statSync(out).size / 1024));
  fs.renameSync(out, src);
}
