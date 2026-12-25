import * as THREE from 'three';

export interface PbrTextureSet {
  map: THREE.Texture;
  roughnessMap: THREE.Texture;
  normalMap: THREE.Texture;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

// Fast deterministic tileable hash noise
function hash2(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let n = x * 374761393 + y * 668265263 + seed * 1442695041;
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function valueNoiseTile(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, period, seed);
  const b = hash2(ix + 1, iy, period, seed);
  const c = hash2(ix, iy + 1, period, seed);
  const d = hash2(ix + 1, iy + 1, period, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function fbmTile(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoiseTile(u, v, p, seed + i * 31) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

/**
 * Generates a TRUE 16-bit floating-point (RGBA16F / HalfFloatType) tangent-space normal map
 * from a Float32 heightfield — zero 8-bit contour banding on grazing wet reflections!
 */
function heightToHalfFloatNormalTexture(
  height: Float32Array,
  size: number,
  strength: number,
  anisotropy = 8
): THREE.DataTexture {
  const data = new Uint16Array(size * size * 4);
  const toH = THREE.DataUtils.toHalfFloat;
  const oneH = toH(1.0);

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      // Sobel gradient filter for cleaner micro-relief normals
      const tl = height[ym * size + xm], tc = height[ym * size + x], tr = height[ym * size + xp];
      const ml = height[y * size + xm], mr = height[y * size + xp];
      const bl = height[yp * size + xm], bc = height[yp * size + x], br = height[yp * size + xp];
      let nx = ((tl + 2 * ml + bl) - (tr + 2 * mr + br)) * 0.25 * strength;
      let ny = ((tl + 2 * tc + tr) - (bl + 2 * bc + br)) * 0.25 * strength;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen; ny *= invLen; nz *= invLen;

      const o = (y * size + x) * 4;
      data[o] = toH(nx * 0.5 + 0.5);
      data[o + 1] = toH(ny * 0.5 + 0.5);
      data[o + 2] = toH(nz * 0.5 + 0.5);
      data[o + 3] = oneH;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = anisotropy;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a TRUE 16-bit floating-point (RGBA16F) linear roughness map from a Float32 array.
 */
function arrayToHalfFloatRoughnessTexture(
  rough: Float32Array,
  size: number,
  anisotropy = 8
): THREE.DataTexture {
  const data = new Uint16Array(size * size * 4);
  const toH = THREE.DataUtils.toHalfFloat;
  const oneH = toH(1.0);
  for (let i = 0; i < size * size; i++) {
    const h = toH(Math.max(0.02, Math.min(1.0, rough[i])));
    const o = i * 4;
    data[o] = h;
    data[o + 1] = h;
    data[o + 2] = h;
    data[o + 3] = oneH;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = anisotropy;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 1024x1024 gritty European macadam/gravel forest road PBR set with 16-bit float normal & roughness maps.
 * Tactile crushed-granite aggregate pebbles (matte roughness 0.85-0.96 outside puddles — ZERO smooth ice look!)
 * with subtly compacted wheel ruts (0.68-0.78) and crisp mineral grit bleeding onto the edges.
 */
export function createAsphaltPbr(): PbrTextureSet {
  const size = 1024;
  const [dc, dCtx] = makeCanvas(size, size);
  const dImg = dCtx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const dd = dImg.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const o = idx * 4;

      const macro = fbmTile(u, v, 8, 3, 17);
      const med = fbmTile(u, v, 32, 3, 41);
      const fine = fbmTile(u, v, 128, 2, 53);
      // High-frequency crushed-gravel pebble cells (sharp discrete stones!)
      const pCellX = Math.floor(x / 3);
      const pCellY = Math.floor(y / 3);
      const stoneA = hash2(pCellX, pCellY, Math.ceil(size / 3), 71);
      const stoneB = hash2(x >> 1, y >> 1, size >> 1, 89);
      const grit = hash2(x, y, size, 97);
      const pebble = (stoneA > 0.62 ? (stoneA - 0.62) * 1.85 : 0) + (stoneB > 0.72 ? (stoneB - 0.72) * 1.15 : 0);
      const h = macro * 0.14 + med * 0.22 + fine * 0.24 + grit * 0.18 + Math.min(0.65, pebble * 0.62);
      height[idx] = h;

      // Subtle worn wheel tracks inside left & right lanes
      const rut1 = Math.exp(-((u - 0.22) ** 2) / 0.0024);
      const rut2 = Math.exp(-((u - 0.37) ** 2) / 0.0024);
      const rut3 = Math.exp(-((u - 0.63) ** 2) / 0.0024);
      const rut4 = Math.exp(-((u - 0.78) ** 2) / 0.0024);
      const rut = Math.min(1, rut1 + rut2 + rut3 + rut4);

      const edgeDist = Math.min(u, 1 - u);
      const gravelVerge = Math.max(0, Math.min(1, (0.088 - edgeDist) / 0.068));

      // Dark crushed basalt/slate wet asphalt — fine tactile grain without distracting high-contrast pepper noise
      let base = 19 + macro * 10 + (med - 0.5) * 12 + (fine - 0.5) * 13 + (grit - 0.5) * 11;
      if (stoneA > 0.78) base += 10 + (stoneA - 0.78) * 52;
      else if (stoneA < 0.22) base -= 5;
      if (stoneB > 0.84) base += 8;
      base *= 1.0 - rut * 0.22;

      let r = base * 0.94;
      let g = base * 0.98;
      let b = base * 1.05;

      // Loose crushed gravel shoulder edge bleeding naturally into paved road margins
      if (gravelVerge > 0) {
        const gTone = 27 + stoneA * 22 + (grit - 0.5) * 15 + med * 10;
        r = r * (1 - gravelVerge * 0.88) + (gTone * 1.03) * (gravelVerge * 0.88);
        g = g * (1 - gravelVerge * 0.88) + (gTone * 0.98) * (gravelVerge * 0.88);
        b = b * (1 - gravelVerge * 0.88) + (gTone * 0.90) * (gravelVerge * 0.88);
        height[idx] = Math.min(1.0, height[idx] + gravelVerge * stoneA * 0.30);
      }

      // Varied damp asphalt roughness: compacted wheel ruts stay subtly smoother (0.56-0.66),
      // surrounding tarmac stays diffuse (0.76-0.88), gravel verges matte (0.90-0.97).
      // Smooth mirror water lives ONLY inside the shader's scattered shallow puddle basins!
      let rv = 0.84 - rut * 0.24 + (macro - 0.5) * 0.08 + (grit - 0.5) * 0.06 + gravelVerge * 0.11;
      if (stoneA > 0.80) rv -= 0.04;
      rv = Math.max(0.54, Math.min(0.97, rv));
      rough[idx] = rv;

      dd[o] = Math.max(0, Math.min(255, Math.round(r)));
      dd[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      dd[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
      dd[o + 3] = 255;
    }
  }
  dCtx.putImageData(dImg, 0, 0);

  // Subtle sealed tar cracks snaking organically across old macadam
  dCtx.strokeStyle = 'rgba(10, 12, 15, 0.72)';
  for (let k = 0; k < 6; k++) {
    let cx = (0.12 + (k * 0.17) % 0.78) * size;
    let cy = hash2(k, 3, 32, 99) * size;
    dCtx.lineWidth = 1.6;
    dCtx.beginPath();
    dCtx.moveTo(cx, cy);
    for (let s = 0; s < 16; s++) {
      cx += (hash2(k, s, 99, 41) - 0.5) * 48;
      cy += 20 + hash2(k, s, 99, 73) * 28;
      dCtx.lineTo(cx, cy);
      const px = ((Math.round(cx) % size) + size) % size;
      const py = ((Math.round(cy) % size) + size) % size;
      rough[py * size + px] = Math.min(rough[py * size + px], 0.52);
      height[py * size + px] = Math.max(0, height[py * size + px] - 0.25);
    }
    dCtx.stroke();
  }

  // Weathered yet high-speed-readable European lane markings (matte paint, subtle aggregate wear)
  const paintLine = (x: number, y: number, w: number, h: number, alpha: number) => {
    dCtx.fillStyle = `rgba(196, 198, 190, ${alpha})`;
    dCtx.fillRect(x, y, w, h);
    for (let i = 0; i < 42; i++) {
      const gx = x + hash2(i, Math.round(y), 256, 303) * w;
      const gy = y + hash2(i, Math.round(x), 256, 311) * h;
      dCtx.fillStyle = `rgba(20, 23, 28, ${0.28 + hash2(i, i, 64, 17) * 0.44})`;
      dCtx.fillRect(gx, gy, 2 + (i % 3), 2 + (i % 4));
    }
  };
  paintLine(size * 0.088, 0, 11, size, 0.72);
  paintLine(size * 0.901, 0, 11, size, 0.72);
  for (let y = 24; y < size; y += 256) {
    paintLine(size * 0.492, y, 14, 132, 0.76);
  }

  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const roughnessMap = arrayToHalfFloatRoughnessTexture(rough, size, 8);
  const normalMap = heightToHalfFloatNormalTexture(height, size, 3.2, 8);
  return { map, roughnessMap, normalMap };
}

/**
 * 512x512 dark wet boreal forest soil, moss, fallen pine needles & grit (16-bit normal/roughness).
 */
export function createForestFloorPbr(): PbrTextureSet {
  const size = 512;
  const [dc, dCtx] = makeCanvas(size, size);
  const dImg = dCtx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const o = idx * 4;
      const nMacro = fbmTile(u, v, 5, 4, 101);
      const nClump = fbmTile(u, v, 14, 3, 127);
      const nFine = fbmTile(u, v, 40, 2, 139);
      const grit = hash2(x, y, size, 173);
      // Damp rich loam with clumped humus, pebble pits & dark saturated rain patches
      const pebble = nFine > 0.71 ? (nFine - 0.71) * 2.1 : 0;
      const puddleLo = Math.max(0, Math.min(1, (0.38 - nMacro) * 3.1));
      height[idx] = nMacro * 0.36 + nClump * 0.34 + nFine * 0.18 + grit * 0.12 + pebble * 0.18;

      const moss = Math.max(0, Math.min(1, (nMacro - 0.48) * 2.8)) * (0.55 + nClump * 0.45);
      const mudDark = 1.0 - puddleLo * 0.34;
      const soilR = (31 + nClump * 24 + grit * 9 + pebble * 22) * mudDark;
      const soilG = (23 + nClump * 17 + grit * 7 + pebble * 18) * mudDark;
      const soilB = (16 + nClump * 11 + grit * 6 + pebble * 16) * mudDark;

      const mossR = 16 + nFine * 14;
      const mossG = 35 + nFine * 22;
      const mossB = 18 + nFine * 11;

      dImg.data[o] = Math.min(255, Math.round(soilR * (1 - moss) + mossR * moss));
      dImg.data[o + 1] = Math.min(255, Math.round(soilG * (1 - moss) + mossG * moss));
      dImg.data[o + 2] = Math.min(255, Math.round(soilB * (1 - moss) + mossB * moss));
      dImg.data[o + 3] = 255;

      rough[idx] = Math.max(0.46, 0.94 - puddleLo * 0.38 - pebble * 0.14 - nFine * 0.05);
    }
  }
  dCtx.putImageData(dImg, 0, 0);

  // Scattered damp pebbles, roots & small stones
  for (let i = 0; i < 420; i++) {
    const px = hash2(i, 4, 1024, 59) * size;
    const py = hash2(i, 5, 1024, 67) * size;
    const pr = 1.4 + hash2(i, 6, 1024, 73) * 3.8;
    const shade = 34 + Math.round(hash2(i, 7, 1024, 83) * 38);
    dCtx.fillStyle = `rgba(${shade}, ${shade - 2}, ${shade - 4}, 0.62)`;
    dCtx.beginPath();
    dCtx.ellipse(px, py, pr, pr * 0.72, hash2(i, 8, 1024, 97) * Math.PI, 0, Math.PI * 2);
    dCtx.fill();
  }

  // Layered fallen pine needles, dead russet twigs & moss sprigs
  for (let i = 0; i < 2400; i++) {
    const x = hash2(i, 1, 1024, 19) * size;
    const y = hash2(i, 2, 1024, 29) * size;
    const a = hash2(i, 3, 1024, 37) * Math.PI;
    const len = 7 + hash2(i, 9, 1024, 43) * 11;
    const kind = i % 3;
    dCtx.strokeStyle =
      kind === 0 ? 'rgba(66, 40, 22, 0.56)' : kind === 1 ? 'rgba(26, 46, 23, 0.52)' : 'rgba(54, 44, 26, 0.44)';
    dCtx.lineWidth = kind === 2 ? 1.8 : 1.15;
    dCtx.beginPath();
    dCtx.moveTo(x, y);
    dCtx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    dCtx.stroke();
  }

  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  return {
    map,
    roughnessMap: arrayToHalfFloatRoughnessTexture(rough, size, 8),
    normalMap: heightToHalfFloatNormalTexture(height, size, 4.4, 8),
  };
}

/**
 * 512x512 deeply furrowed wet boreal spruce/pine bark PBR (16-bit normal/roughness).
 */
export function createBarkPbr(): PbrTextureSet {
  const size = 512;
  const [dc, dCtx] = makeCanvas(size, size);
  const dImg = dCtx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const o = idx * 4;
      // Deep vertical furrowed pine bark plates with scaly horizontal cracks, dark wet fissures & moss patches
      const warp = fbmTile(u, v, 8, 3, 211) * 0.16;
      const furrowA = Math.abs(Math.sin((u + warp) * Math.PI * 16.0));
      const furrowB = Math.abs(Math.sin((u * 1.3 - warp * 0.6) * Math.PI * 9.0));
      const furrow = furrowA * 0.68 + furrowB * 0.32;
      const plateNoise = fbmTile(u * 2.4, v * 0.55, 16, 4, 233);
      const scaleBreak = Math.abs(Math.sin((v * 7.5 + plateNoise * 2.4) * Math.PI));
      const fine = fbmTile(u, v, 56, 2, 271);
      const plate = Math.pow(Math.max(0.03, plateNoise * 0.52 + furrow * 0.48), 1.48) * (0.64 + scaleBreak * 0.36);
      const crackAO = Math.min(1.0, 0.22 + plate * 1.05);
      height[idx] = plate * 0.82 + fine * 0.18;

      const rainStreak = Math.max(0, fbmTile(u * 3.4, v * 0.22, 8, 2, 293) - 0.52) * 2.3;
      const moss = Math.max(0, (fbmTile(u, v, 5, 3, 307) - 0.54) * 2.6) * crackAO;
      const lichen = Math.max(0, (fbmTile(u + 0.3, v + 0.2, 12, 2, 317) - 0.68) * 3.2) * plate;
      const baseR = (22 + plate * 48) * crackAO;
      const baseG = (16 + plate * 34) * crackAO;
      const baseB = (12 + plate * 24) * crackAO;
      const wetDark = 1.0 - rainStreak * 0.36;
      const rr = (baseR * wetDark) * (1 - moss) + 26 * moss + lichen * 48;
      const gg = (baseG * wetDark) * (1 - moss) + 48 * moss + lichen * 54;
      const bb = (baseB * wetDark) * (1 - moss) + 24 * moss + lichen * 42;
      dImg.data[o] = Math.min(255, Math.round(rr));
      dImg.data[o + 1] = Math.min(255, Math.round(gg));
      dImg.data[o + 2] = Math.min(255, Math.round(bb));
      dImg.data[o + 3] = 255;

      rough[idx] = Math.max(0.68, 0.90 + (1 - plate) * 0.09 - rainStreak * 0.16);
    }
  }
  dCtx.putImageData(dImg, 0, 0);

  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return {
    map,
    roughnessMap: arrayToHalfFloatRoughnessTexture(rough, size, 8),
    normalMap: heightToHalfFloatNormalTexture(height, size, 6.4, 8),
  };
}

/**
 * 256x256 mottled wet forest granite & lichen rock PBR (16-bit normal/roughness, matte 0.86-0.97).
 */
export function createRockPbr(): PbrTextureSet {
  const size = 256;
  const [dc, dCtx] = makeCanvas(size, size);
  const dImg = dCtx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const o = idx * 4;
      const strata = fbmTile(u, v, 6, 4, 353);
      const chip = fbmTile(u, v, 20, 3, 389);
      const speck = hash2(x, y, size, 401);
      const h = strata * 0.48 + chip * 0.36 + speck * 0.16;
      height[idx] = h;

      const lichen = Math.max(0, (strata - 0.56) * 2.4);
      const shade = 26 + h * 34;
      dImg.data[o] = Math.round(shade * 0.96 * (1 - lichen) + 34 * lichen);
      dImg.data[o + 1] = Math.round(shade * 1.00 * (1 - lichen) + 46 * lichen);
      dImg.data[o + 2] = Math.round(shade * 1.06 * (1 - lichen) + 32 * lichen);
      dImg.data[o + 3] = 255;

      rough[idx] = 0.86 + (1 - chip) * 0.11;
    }
  }
  dCtx.putImageData(dImg, 0, 0);

  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return {
    map,
    roughnessMap: arrayToHalfFloatRoughnessTexture(rough, size, 4),
    normalMap: heightToHalfFloatNormalTexture(height, size, 3.8, 4),
  };
}

/**
 * REDESIGNED 512x512 lush overlapping Norway Spruce conifer bough texture.
 * Thick dense overlapping wet pine needle fronds so canopies stay FULL at all distances/mip levels!
 */
export function createSpruceBoughTexture(): THREE.CanvasTexture {
  const size = 512;
  const [c, ctx] = makeCanvas(size, size);
  ctx.clearRect(0, 0, size, size);

  // Soft dark evergreen occlusion heart so the bough reads lush and dense even across steep viewing angles
  const coreGrad = ctx.createLinearGradient(size * 0.5, size, size * 0.5, 24);
  coreGrad.addColorStop(0, 'rgba(13, 24, 15, 0.94)');
  coreGrad.addColorStop(0.55, 'rgba(18, 34, 21, 0.72)');
  coreGrad.addColorStop(1, 'rgba(20, 38, 23, 0.0)');
  ctx.fillStyle = coreGrad;
  ctx.beginPath();
  ctx.moveTo(size * 0.5, 18);
  ctx.quadraticCurveTo(size * 0.88, size * 0.45, size * 0.72, size - 6);
  ctx.lineTo(size * 0.28, size - 6);
  ctx.quadraticCurveTo(size * 0.12, size * 0.45, size * 0.5, 18);
  ctx.closePath();
  ctx.fill();

  // Dark inner woody central branch + subtle lichen shadows
  ctx.strokeStyle = '#2b1e14';
  ctx.lineWidth = 15;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(size * 0.5, size - 2);
  ctx.quadraticCurveTo(size * 0.495, size * 0.52, size * 0.5, 20);
  ctx.stroke();

  // Dense multi-tiered lateral conifer shoots (rich wet spruce greens -> pale blue-green tips)
  const rows = 15;
  for (let i = 0; i < rows; i++) {
    const t = i / (rows - 1);
    const sy = size - 20 - t * (size - 52);
    const span = (1 - Math.pow(t, 1.28) * 0.76) * 238 + 26;
    for (const side of [-1, 1]) {
      const ang = side * (0.44 + (1 - t) * 0.62) + (hash2(i, side + 2, 32, 71) - 0.5) * 0.14;
      const len = span * (0.86 + hash2(i, side + 5, 32, 83) * 0.20);
      const ex = size * 0.5 + Math.sin(ang) * len;
      const ey = sy - Math.cos(ang) * len * 0.70;

      // Secondary woody twig spine
      ctx.strokeStyle = `rgba(38, 28, 19, 0.90)`;
      ctx.lineWidth = Math.max(2, 6 * (1 - t * 0.55));
      ctx.beginPath();
      ctx.moveTo(size * 0.5 + side * 4, sy);
      ctx.quadraticCurveTo(size * 0.5 + Math.sin(ang) * len * 0.5, sy - 8, ex, ey);
      ctx.stroke();

      // Thick dark inner needle cushion (mip-resistant silhouette)
      ctx.strokeStyle = `rgba(${13 + Math.round(t * 7)}, ${28 + Math.round(t * 14)}, ${18 + Math.round(t * 9)}, 0.96)`;
      ctx.lineWidth = 38 * (1 - t * 0.38);
      ctx.beginPath();
      ctx.moveTo(size * 0.5 + side * 8, sy);
      ctx.quadraticCurveTo(size * 0.5 + Math.sin(ang) * len * 0.52, sy - 10, ex, ey);
      ctx.stroke();

      // Fine radiating wet pine needles + outer sheen tips
      const count = Math.round(len * 0.68);
      for (let n = 0; n < count; n++) {
        const f = n / Math.max(1, count - 1);
        const bx = size * 0.5 + Math.sin(ang) * len * f;
        const by = sy - Math.cos(ang) * len * 0.70 * f - Math.sin(f * Math.PI) * 9;
        for (const ns of [-1, 1]) {
          const nAng = ang + ns * (0.46 + hash2(n, i, 256, 11) * 0.44);
          const nLen = 16 + (1 - f * 0.32) * 24;
          const lit = 0.44 + f * 0.72 + t * 0.18;
          const varTone = hash2(n, i + 7, 128, 31) * 0.22;
          const rr = Math.min(255, Math.round((15 + (n % 14)) * (lit + varTone * 0.5)));
          const gg = Math.min(255, Math.round((44 + (n % 24)) * (lit + varTone)));
          const bb = Math.min(255, Math.round((28 + (n % 16)) * (lit + varTone * 0.6)));
          ctx.strokeStyle = `rgb(${rr},${gg},${bb})`;
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + Math.sin(nAng) * nLen, by - Math.cos(nAng) * nLen);
          ctx.stroke();
          // Tiny rain-dampened pale outer tip highlight on outer shoots
          if (f > 0.68 && (n % 3 === 0)) {
            ctx.strokeStyle = `rgba(${Math.min(255, rr + 24)},${Math.min(255, gg + 32)},${Math.min(255, bb + 26)},0.65)`;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(bx + Math.sin(nAng) * nLen * 0.62, by - Math.cos(nAng) * nLen * 0.62);
            ctx.lineTo(bx + Math.sin(nAng) * nLen, by - Math.cos(nAng) * nLen);
            ctx.stroke();
          }
        }
      }
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * REDESIGNED 512x512 dense broadleaf deciduous/alder foliage cluster texture
 * (overlapping scalloped wet leaves for natural roadside variety alongside conifers!).
 */
export function createLeafClusterTexture(): THREE.CanvasTexture {
  const size = 512;
  const [c, ctx] = makeCanvas(size, size);
  ctx.clearRect(0, 0, size, size);

  // Subtle dark central twig fork
  ctx.strokeStyle = '#241c15';
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.moveTo(size * 0.5, size - 16);
  ctx.lineTo(size * 0.5, size * 0.42);
  ctx.stroke();

  // Dense organic overlapping wet leaf blades radiating cleanly inside circular alpha cluster
  const leafCount = 220;
  for (let i = 0; i < leafCount; i++) {
    const a = hash2(i, 1, 512, 601) * Math.PI * 2;
    const rad = Math.pow(hash2(i, 2, 512, 613), 0.58) * 194;
    const lx = size * 0.5 + Math.cos(a) * rad;
    const ly = size * 0.5 + Math.sin(a) * rad;
    const rot = a + (hash2(i, 3, 512, 619) - 0.5) * 1.1;
    const lw = 13 + hash2(i, 4, 512, 631) * 15;
    const ll = 24 + hash2(i, 5, 512, 641) * 22;
    const depthShade = 0.36 + (rad / 194) * 0.64;
    const warmAut = (i % 9 === 0) ? 16 : 0;
    const r = Math.round((20 + (i % 18) + warmAut) * depthShade);
    const g = Math.round((46 + (i % 26) + Math.round(warmAut * 0.4)) * depthShade);
    const b = Math.round((22 + (i % 13)) * depthShade);

    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(rot);
    const lg = ctx.createLinearGradient(0, -ll * 0.5, 0, ll * 0.5);
    lg.addColorStop(0, `rgb(${Math.min(255, r + 10)},${Math.min(255, g + 14)},${Math.min(255, b + 8)})`);
    lg.addColorStop(1, `rgb(${Math.max(4, r - 8)},${Math.max(6, g - 10)},${Math.max(4, b - 6)})`);
    ctx.fillStyle = lg;
    ctx.beginPath();
    ctx.moveTo(0, -ll * 0.5);
    ctx.quadraticCurveTo(lw, -ll * 0.08, 0, ll * 0.5);
    ctx.quadraticCurveTo(-lw, -ll * 0.08, 0, -ll * 0.5);
    ctx.fill();
    // Crisp leaf midrib + faint lateral veins
    ctx.strokeStyle = `rgba(10, 20, 10, 0.40)`;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(0, -ll * 0.42);
    ctx.lineTo(0, ll * 0.42);
    ctx.stroke();
    if (i % 2 === 0) {
      ctx.strokeStyle = `rgba(92, 118, 92, 0.18)`;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(-lw * 0.25, -ll * 0.25);
      ctx.quadraticCurveTo(0, -ll * 0.42, lw * 0.28, -ll * 0.22);
      ctx.stroke();
    }
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}



/**
 * 256x256 wet dark-olive sedge/fern grass clump alpha card (dark base -> moody green tips, NO neon specks!).
 */
export function createGrassClumpTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size, size);
  ctx.clearRect(0, 0, size, size);

  const blades = 38;
  for (let i = 0; i < blades; i++) {
    const t = i / (blades - 1);
    const bx = 28 + t * (size - 56) + (hash2(i, 1, 64, 701) - 0.5) * 14;
    const h = 95 + hash2(i, 2, 64, 709) * 125;
    const bend = (t - 0.5) * 86 + (hash2(i, 3, 64, 719) - 0.5) * 44;
    const w = 5.5 + hash2(i, 4, 64, 727) * 4.5;

    const grad = ctx.createLinearGradient(bx, size, bx + bend, size - h);
    grad.addColorStop(0, 'rgb(12, 18, 10)');
    grad.addColorStop(0.55, `rgb(${24 + (i % 10)}, ${40 + (i % 14)}, ${20 + (i % 8)})`);
    grad.addColorStop(1, `rgb(${38 + (i % 12)}, ${56 + (i % 14)}, ${28 + (i % 8)})`);

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(bx - w * 0.5, size);
    ctx.quadraticCurveTo(bx + bend * 0.42 - w * 0.28, size - h * 0.58, bx + bend, size - h);
    ctx.quadraticCurveTo(bx + bend * 0.42 + w * 0.28, size - h * 0.58, bx + w * 0.5, size);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}



/**
 * 512x512 stitched matte automotive leather grain PBR (16-bit normal/roughness).
 */
export function createLeatherPbr(): PbrTextureSet {
  const size = 512;
  const [dc, dCtx] = makeCanvas(size, size);
  const dImg = dCtx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const o = idx * 4;
      const p1 = fbmTile(u, v, 32, 3, 409);
      const p2 = hash2(x >> 1, y >> 1, size >> 1, 439);
      const h = p1 * 0.72 + p2 * 0.28;
      height[idx] = h;

      const shade = 20 + h * 16;
      dImg.data[o] = Math.round(shade);
      dImg.data[o + 1] = Math.round(shade * 1.02);
      dImg.data[o + 2] = Math.round(shade * 1.06);
      dImg.data[o + 3] = 255;

      rough[idx] = 0.74 + (1 - h) * 0.16;
    }
  }
  dCtx.putImageData(dImg, 0, 0);

  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  return {
    map,
    roughnessMap: arrayToHalfFloatRoughnessTexture(rough, size, 4),
    normalMap: heightToHalfFloatNormalTexture(height, size, 1.8, 4),
  };
}

/**
 * 256x256 directional brushed anodized aluminum map for cockpit trim & steering spokes.
 */
export function createBrushedAluTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size, size);
  ctx.fillStyle = '#5a616b';
  ctx.fillRect(0, 0, size, size);
  for (let y = 0; y < size; y++) {
    const v = 78 + Math.round((hash2(0, y, size, 811) - 0.5) * 34);
    ctx.fillStyle = `rgb(${v},${v + 4},${v + 10})`;
    ctx.fillRect(0, y, size, 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * 256x256 authentic 2x2 diagonal twill woven carbon fiber PBR set (16-bit normal/roughness).
 */
export function createCarbonFiberPbr(): PbrTextureSet {
  const size = 256;
  const [dc, dCtx] = makeCanvas(size, size);
  const dImg = dCtx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const cell = 8; // 32 cells across tile
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const o = idx * 4;
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      const fx = (x % cell) / cell;
      const fy = (y % cell) / cell;
      // 2x2 twill pattern
      const warp = ((cx + cy) & 3) < 2;
      const arch = warp ? Math.sin(fy * Math.PI) : Math.sin(fx * Math.PI);
      const strand = warp
        ? Math.sin(fx * Math.PI * 3.0) * 0.14
        : Math.sin(fy * Math.PI * 3.0) * 0.14;
      const h = Math.max(0, Math.min(1, 0.25 + arch * 0.60 + strand));
      height[idx] = h;
      const shade = warp ? 18 + arch * 34 : 11 + arch * 22;
      dImg.data[o] = Math.round(shade * 0.96);
      dImg.data[o + 1] = Math.round(shade);
      dImg.data[o + 2] = Math.round(shade * 1.07);
      dImg.data[o + 3] = 255;
      rough[idx] = warp ? 0.24 + (1 - arch) * 0.16 : 0.34 + (1 - arch) * 0.18;
    }
  }
  dCtx.putImageData(dImg, 0, 0);

  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return {
    map,
    roughnessMap: arrayToHalfFloatRoughnessTexture(rough, size, 8),
    normalMap: heightToHalfFloatNormalTexture(height, size, 2.2, 8),
  };
}

/**
 * 256x256 matte soft-nap Alcantara / suede PBR for upper dash glare shield, A-pillars & wheel grips.
 */
export function createAlcantaraPbr(): PbrTextureSet {
  const size = 256;
  const [dc, dCtx] = makeCanvas(size, size);
  const dImg = dCtx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const o = idx * 4;
      // Rich brushed suede/microfiber nap + fine woven cross-thread backing
      const nap = fbmTile(u, v, 10, 4, 919);
      const weaveX = Math.sin(x * Math.PI * 0.5) * 0.5 + 0.5;
      const weaveY = Math.sin(y * Math.PI * 0.5) * 0.5 + 0.5;
      const clothWeave = ((x + y) & 1) === 0 ? weaveX : weaveY;
      const fiber = hash2(x, y, size, 947);
      const h = nap * 0.42 + clothWeave * 0.24 + fiber * 0.34;
      height[idx] = h;
      const shade = 20 + nap * 18 + clothWeave * 7 + fiber * 5;
      dImg.data[o] = Math.round(shade * 0.96);
      dImg.data[o + 1] = Math.round(shade * 0.98);
      dImg.data[o + 2] = Math.round(shade * 1.05);
      dImg.data[o + 3] = 255;
      rough[idx] = 0.89 + (1 - clothWeave) * 0.10;
    }
  }
  dCtx.putImageData(dImg, 0, 0);

  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return {
    map,
    roughnessMap: arrayToHalfFloatRoughnessTexture(rough, size, 4),
    normalMap: heightToHalfFloatNormalTexture(height, size, 2.15, 4),
  };
}

/**
 * 256x256 woven automotive herringbone / rally cloth fabric PBR (steering grips, door inserts, knee bolsters).
 */
export function createClothWeavePbr(): PbrTextureSet {
  const size = 256;
  const [dc, dCtx] = makeCanvas(size, size);
  const dImg = dCtx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const o = idx * 4;
      // Tight herringbone twill pattern typical of motorsport cockpit cloth
      const chev = ((x >> 2) % 2 === 0) ? (x + y) : (x - y + size);
      const threadA = ((chev % 6) < 3) ? 1.0 : 0.0;
      const subU = ((x % 4) / 4);
      const subV = ((y % 4) / 4);
      const crown = threadA > 0.5 ? Math.sin(subV * Math.PI) : Math.sin(subU * Math.PI);
      const fuzz = hash2(x, y, size, 1201) * 0.18;
      const h = 0.22 + crown * 0.58 + fuzz;
      height[idx] = h;
      const shade = 20 + threadA * 10 + crown * 12 + fuzz * 14;
      dImg.data[o] = Math.round(shade * 0.96);
      dImg.data[o + 1] = Math.round(shade * 0.98);
      dImg.data[o + 2] = Math.round(shade * 1.06);
      dImg.data[o + 3] = 255;
      rough[idx] = 0.86 + (1 - crown) * 0.12;
    }
  }
  dCtx.putImageData(dImg, 0, 0);

  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return {
    map,
    roughnessMap: arrayToHalfFloatRoughnessTexture(rough, size, 4),
    normalMap: heightToHalfFloatNormalTexture(height, size, 2.6, 4),
  };
}

/**
 * 256x256 stippled micro-grain matte ABS automotive plastic PBR (for vents, grilles & console bezel).
 */
export function createPlasticGrainPbr(): PbrTextureSet {
  const size = 256;
  const [dc, dCtx] = makeCanvas(size, size);
  const dImg = dCtx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const o = idx * 4;
      const grain = hash2(x, y, size, 523) * 0.65 + fbmTile(x / size, y / size, 24, 2, 541) * 0.35;
      height[idx] = grain;
      const v = 18 + grain * 10;
      dImg.data[o] = Math.round(v);
      dImg.data[o + 1] = Math.round(v * 1.02);
      dImg.data[o + 2] = Math.round(v * 1.06);
      dImg.data[o + 3] = 255;
      rough[idx] = 0.56 + (1 - grain) * 0.24;
    }
  }
  dCtx.putImageData(dImg, 0, 0);
  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  return {
    map,
    roughnessMap: arrayToHalfFloatRoughnessTexture(rough, size, 4),
    normalMap: heightToHalfFloatNormalTexture(height, size, 1.15, 4),
  };
}

/**
 * High-contrast metallic crossed-flags Corvette emblem for steering wheel airbag hub & exterior badges.
 */
export function createCorvetteEmblemTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size, size);
  ctx.clearRect(0, 0, size, size);

  // Dark metallic shield backing
  ctx.fillStyle = '#181c22';
  ctx.beginPath();
  ctx.arc(128, 128, 118, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#c8d0da';
  ctx.lineWidth = 8;
  ctx.stroke();

  // Left red wing flag
  ctx.fillStyle = '#b91c1c';
  ctx.beginPath();
  ctx.moveTo(126, 152);
  ctx.lineTo(36, 118);
  ctx.lineTo(54, 80);
  ctx.lineTo(126, 112);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#d4dce6';
  ctx.lineWidth = 4;
  ctx.stroke();

  // Right checkered monochrome racing flag
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(130, 152);
  ctx.lineTo(220, 118);
  ctx.lineTo(202, 80);
  ctx.lineTo(130, 112);
  ctx.closePath();
  ctx.clip();
  for (let r = 0; r < 6; r++) {
    for (let k = 0; k < 8; k++) {
      ctx.fillStyle = (r + k) % 2 === 0 ? '#eef2f6' : '#14171d';
      ctx.fillRect(126 + k * 14, 72 + r * 14, 14, 14);
    }
  }
  ctx.restore();
  ctx.strokeStyle = '#d4dce6';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(130, 152);
  ctx.lineTo(220, 118);
  ctx.lineTo(202, 80);
  ctx.lineTo(130, 112);
  ctx.closePath();
  ctx.stroke();

  // Center brushed metallic chevron pin
  ctx.strokeStyle = '#eef2f6';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(128, 168);
  ctx.lineTo(128, 76);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * 256x256 weathered galvanized steel PBR maps for highway W-beam guardrails & I-beam posts!
 */
export function createGalvanizedMetalPbr(): PbrTextureSet {
  const size = 256;
  const [dc, dCtx] = makeCanvas(size, size);
  const dImg = dCtx.createImageData(size, size);
  const dd = dImg.data;
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const spangle = hash2(x >> 2, y >> 2, size >> 2, 41);
      const streak = fbmTile(u, v * 0.25, 10, 3, 53);
      const grime = Math.max(0, 0.35 - Math.abs(v - 0.5)) * fbmTile(u, v, 8, 3, 67);
      height[idx] = spangle * 0.28 + streak * 0.44 + grime * 0.28;
      rough[idx] = Math.max(0.28, Math.min(0.86, 0.42 + spangle * 0.16 + grime * 0.32 - streak * 0.08));
      const base = 112 + spangle * 28 + streak * 22 - grime * 58;
      const o = idx * 4;
      dd[o] = Math.max(0, Math.min(255, Math.round(base * 0.96)));
      dd[o + 1] = Math.max(0, Math.min(255, Math.round(base * 1.00)));
      dd[o + 2] = Math.max(0, Math.min(255, Math.round(base * 1.05)));
      dd[o + 3] = 255;
    }
  }
  dCtx.putImageData(dImg, 0, 0);
  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return {
    map,
    roughnessMap: arrayToHalfFloatRoughnessTexture(rough, size, 4),
    normalMap: heightToHalfFloatNormalTexture(height, size, 1.4, 4),
  };
}

/**
 * High-contrast retroreflective highway curve chevron signboard texture (subtle luminous amber glow at night!).
 */
export function createGlowingChevronTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0d1015';
  ctx.fillRect(0, 0, 256, 256);
  // Crisp thin reflective safety border
  ctx.strokeStyle = 'rgba(255, 190, 68, 0.9)';
  ctx.lineWidth = 10;
  ctx.strokeRect(10, 10, 236, 236);
  // Bold luminous highway chevron arrow '>' pointing +X
  ctx.strokeStyle = '#ffbc38';
  ctx.lineWidth = 44;
  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  ctx.moveTo(76, 40);
  ctx.lineTo(186, 128);
  ctx.lineTo(76, 216);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Seamless 256x256 motorsport radial tire rubber micro-grain PBR set.
 * Tread grooves, directional sipes & moulded sidewall ribs are rendered analytically in
 * wheel-local cylindrical coordinates in carModel.ts so there are zero UV seams at ±π.
 */
export function createTirePbr(): PbrTextureSet {
  const size = 256;
  const [c, ctx] = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const rough = new Float32Array(size * size);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const g1 = fbmTile(u, v, 12, 3, 411);
      const g2 = fbmTile(u, v, 36, 2, 727);
      const h = g1 * 0.6 + g2 * 0.4;
      height[y * size + x] = h;
      // Rich matte vulcanized charcoal rubber (#24282e..#343942) — never featureless pure black!
      const tone = 36 + Math.round(h * 18);
      const o = (y * size + x) * 4;
      img.data[o] = tone;
      img.data[o + 1] = tone + 2;
      img.data[o + 2] = tone + 6;
      img.data[o + 3] = 255;
      rough[y * size + x] = 0.78 + h * 0.14;
    }
  }
  ctx.putImageData(img, 0, 0);
  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(6, 6);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const roughnessMap = arrayToHalfFloatRoughnessTexture(rough, size, 4);
  roughnessMap.repeat.set(6, 6);
  const normalMap = heightToHalfFloatNormalTexture(height, size, 0.85, 4);
  normalMap.repeat.set(6, 6);

  return { map, roughnessMap, normalMap };
}
