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

      // Dark crushed basalt/granite asphalt with distinct crisp light & dark aggregate stones
      let base = 26 + macro * 13 + (med - 0.5) * 16 + (fine - 0.5) * 20 + (grit - 0.5) * 18;
      if (stoneA > 0.74) base += 18 + (stoneA - 0.74) * 95;
      else if (stoneA < 0.22) base -= 9;
      if (stoneB > 0.80) base += 16;
      base *= 1.0 - rut * 0.18;

      let r = base * 0.96;
      let g = base * 0.98;
      let b = base * 1.02;

      // Loose crushed gravel shoulder edge bleeding naturally into paved road margins
      if (gravelVerge > 0) {
        const gTone = 34 + stoneA * 30 + (grit - 0.5) * 22 + med * 14;
        r = r * (1 - gravelVerge * 0.85) + (gTone * 1.02) * (gravelVerge * 0.85);
        g = g * (1 - gravelVerge * 0.85) + (gTone * 0.98) * (gravelVerge * 0.85);
        b = b * (1 - gravelVerge * 0.85) + (gTone * 0.90) * (gravelVerge * 0.85);
        height[idx] = Math.min(1.0, height[idx] + gravelVerge * stoneA * 0.35);
      }

      // Strictly matte gritty tarmac (0.84-0.96); only slightly compacted in wheel ruts (0.68-0.78).
      // Smooth mirror water lives ONLY inside the shader's localized puddle basins!
      let rv = 0.89 - rut * 0.13 + (grit - 0.5) * 0.08 + gravelVerge * 0.06;
      if (stoneA > 0.78) rv -= 0.05; // tiny glint flecks on exposed quartz facets only
      rv = Math.max(0.66, Math.min(0.97, rv));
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

  // Weathered chipped European lane paint (strictly matte!)
  const paintLine = (x: number, y: number, w: number, h: number, alpha: number) => {
    dCtx.fillStyle = `rgba(176, 178, 170, ${alpha})`;
    dCtx.fillRect(x, y, w, h);
    for (let i = 0; i < 64; i++) {
      const gx = x + hash2(i, Math.round(y), 256, 303) * w;
      const gy = y + hash2(i, Math.round(x), 256, 311) * h;
      dCtx.fillStyle = `rgba(28, 31, 35, ${0.35 + hash2(i, i, 64, 17) * 0.55})`;
      dCtx.fillRect(gx, gy, 2 + (i % 4), 2 + (i % 5));
    }
  };
  paintLine(size * 0.088, 0, 9, size, 0.52);
  paintLine(size * 0.903, 0, 9, size, 0.52);
  for (let y = 32; y < size; y += 256) {
    paintLine(size * 0.493, y, 12, 108, 0.58);
  }

  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const roughnessMap = arrayToHalfFloatRoughnessTexture(rough, size, 8);
  const normalMap = heightToHalfFloatNormalTexture(height, size, 3.85, 8);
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
      const n1 = fbmTile(u, v, 8, 4, 101);
      const n2 = fbmTile(u, v, 32, 2, 139);
      const grit = hash2(x, y, size, 173);
      height[idx] = n1 * 0.5 + n2 * 0.35 + grit * 0.15;

      const moss = Math.max(0, Math.min(1, (n1 - 0.44) * 2.2));
      const r = (22 + n2 * 14 + grit * 8) * (1 - moss) + (16 + n2 * 10) * moss;
      const g = (19 + n2 * 12 + grit * 7) * (1 - moss) + (28 + n2 * 16) * moss;
      const b = (15 + n2 * 9 + grit * 5) * (1 - moss) + (15 + n2 * 8) * moss;

      dImg.data[o] = Math.round(r);
      dImg.data[o + 1] = Math.round(g);
      dImg.data[o + 2] = Math.round(b);
      dImg.data[o + 3] = 255;

      rough[idx] = 0.84 + (1 - n1) * 0.13;
    }
  }
  dCtx.putImageData(dImg, 0, 0);

  for (let i = 0; i < 1600; i++) {
    const x = hash2(i, 1, 1024, 19) * size;
    const y = hash2(i, 2, 1024, 29) * size;
    const a = hash2(i, 3, 1024, 37) * Math.PI;
    dCtx.strokeStyle = i % 2 === 0 ? 'rgba(48, 32, 20, 0.52)' : 'rgba(26, 38, 22, 0.50)';
    dCtx.lineWidth = 1.25;
    dCtx.beginPath();
    dCtx.moveTo(x, y);
    dCtx.lineTo(x + Math.cos(a) * 9, y + Math.sin(a) * 9);
    dCtx.stroke();
  }

  const map = new THREE.CanvasTexture(dc);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  return {
    map,
    roughnessMap: arrayToHalfFloatRoughnessTexture(rough, size, 4),
    normalMap: heightToHalfFloatNormalTexture(height, size, 3.0, 4),
  };
}

/**
 * 512x512 furrowed dark wet boreal spruce/pine bark PBR (16-bit normal/roughness).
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
      // Deep vertical furrowed pine bark plates with scaly horizontal cracks & dark wet fissures
      const warp = fbmTile(u, v, 8, 3, 211) * 0.14;
      const furrow = Math.abs(Math.sin((u + warp) * Math.PI * 14.0));
      const plateNoise = fbmTile(u * 2.2, v * 0.65, 16, 4, 233);
      const scaleBreak = fbmTile(u * 1.4, v * 3.8, 12, 2, 257);
      const fine = fbmTile(u, v, 48, 2, 271);
      const plate = Math.pow(Math.max(0.05, plateNoise * 0.65 + furrow * 0.35), 1.35) * (0.72 + scaleBreak * 0.28);
      height[idx] = plate * 0.80 + fine * 0.20;

      const rainStreak = Math.max(0, fbmTile(u * 3.0, v * 0.25, 8, 2, 293) - 0.56) * 2.2;
      const moss = Math.max(0, (fbmTile(u, v, 6, 3, 307) - 0.58) * 2.4);
      const baseR = 20 + plate * 38;
      const baseG = 15 + plate * 27;
      const baseB = 12 + plate * 20;
      const wetDark = 1.0 - rainStreak * 0.36;
      dImg.data[o] = Math.round((baseR * wetDark) * (1 - moss) + 26 * moss);
      dImg.data[o + 1] = Math.round((baseG * wetDark) * (1 - moss) + 42 * moss);
      dImg.data[o + 2] = Math.round((baseB * wetDark) * (1 - moss) + 24 * moss);
      dImg.data[o + 3] = 255;

      rough[idx] = Math.max(0.46, 0.84 + (1 - plate) * 0.14 - rainStreak * 0.32);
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
    normalMap: heightToHalfFloatNormalTexture(height, size, 5.2, 4),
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
          const lit = 0.52 + f * 0.62 + t * 0.14;
          const rr = Math.min(255, Math.round((18 + (n % 12)) * lit));
          const gg = Math.min(255, Math.round((42 + (n % 22)) * lit));
          const bb = Math.min(255, Math.round((27 + (n % 14)) * lit));
          ctx.strokeStyle = `rgb(${rr},${gg},${bb})`;
          ctx.lineWidth = 3.6;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + Math.sin(nAng) * nLen, by - Math.cos(nAng) * nLen);
          ctx.stroke();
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
  const leafCount = 180;
  for (let i = 0; i < leafCount; i++) {
    const a = hash2(i, 1, 512, 601) * Math.PI * 2;
    const rad = Math.pow(hash2(i, 2, 512, 613), 0.58) * 188;
    const lx = size * 0.5 + Math.cos(a) * rad;
    const ly = size * 0.5 + Math.sin(a) * rad;
    const rot = a + (hash2(i, 3, 512, 619) - 0.5) * 1.1;
    const lw = 14 + hash2(i, 4, 512, 631) * 14;
    const ll = 26 + hash2(i, 5, 512, 641) * 20;
    const depthShade = 0.45 + (rad / 188) * 0.55;
    const r = Math.round((22 + (i % 18)) * depthShade);
    const g = Math.round((44 + (i % 24)) * depthShade);
    const b = Math.round((24 + (i % 12)) * depthShade);

    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(rot);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.beginPath();
    ctx.moveTo(0, -ll * 0.5);
    ctx.quadraticCurveTo(lw, 0, 0, ll * 0.5);
    ctx.quadraticCurveTo(-lw, 0, 0, -ll * 0.5);
    ctx.fill();
    // Tiny dark central vein
    ctx.strokeStyle = `rgba(12, 22, 12, 0.35)`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, -ll * 0.42);
    ctx.lineTo(0, ll * 0.42);
    ctx.stroke();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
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
