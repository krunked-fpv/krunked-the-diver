/**
 * Modular GLSL shaders, procedural seamless DataTextures, and 3D stylized
 * geometry builders for the Three.js WebGL2 perspective renderer.
 *
 * Strict boundaries:
 * - ZERO src/data/ imports.
 * - ZERO embedded binary assets or data URIs (all textures generated procedurally).
 * - One-time startup/layout-build allocation only; hot frame updates mutate uniforms only.
 */
import * as THREE from "three";

export interface TopCapCausticUniforms {
  readonly uTime: { value: number };
  readonly uCausticStrength: { value: number };
  readonly uCausticColor: { value: THREE.Color };
}

export interface MergedRockBuffers {
  readonly pos: number[];
  readonly norm: number[];
  readonly uv: number[];
  readonly col: number[];
  readonly topIdx: number[];
  readonly sideIdx: number[];
  readonly botIdx: number[];
}

export interface RGBTuple {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export function hashDet(a: number, b: number, c = 0): number {
  let n = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 2147483647);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 0x100000000;
}

function tileNoise2D(u: number, v: number, periodX: number, periodY: number, seed: number): number {
  const x = u * periodX;
  const y = v * periodY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const ix0 = ((x0 % periodX) + periodX) % periodX;
  const ix1 = (ix0 + 1) % periodX;
  const iy0 = ((y0 % periodY) + periodY) % periodY;
  const iy1 = (iy0 + 1) % periodY;
  const n00 = hashDet(ix0, iy0, seed);
  const n10 = hashDet(ix1, iy0, seed);
  const n01 = hashDet(ix0, iy1, seed);
  const n11 = hashDet(ix1, iy1, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function makeTiledTexture(size: number, data: Uint8Array, srgb = false): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Seamless stratified sedimentary limestone/basalt albedo grain map centered around ~0.86 brightness. */
export function createRockWallTexture(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const warp = (tileNoise2D(u, v, 4, 4, 11) - 0.5) * 0.14;
      const strata = tileNoise2D(u, v + warp, 2, 12, 23);
      const med = tileNoise2D(u, v, 8, 8, 37);
      const grain = tileNoise2D(u, v, 24, 24, 59);
      const crackWave = Math.abs(Math.sin((v + warp * 0.85) * Math.PI * 6.0));
      const crevice = crackWave < 0.08 ? 0.72 + (crackWave / 0.08) * 0.28 : 1.0;
      const h = (0.68 + strata * 0.22 + med * 0.11 + (grain - 0.5) * 0.09) * crevice;
      const r = Math.max(0, Math.min(255, Math.round(h * 240)));
      const g = Math.max(0, Math.min(255, Math.round(h * 248)));
      const b = Math.max(0, Math.min(255, Math.round(h * 252)));
      const idx = (y * size + x) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 255;
    }
  }
  return makeTiledTexture(size, data, true);
}

/** Seamless pale sandy reef terrace cap map with soft current ripples and travertine flecks. */
export function createSandyCapTexture(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const drift = tileNoise2D(u, v, 4, 4, 71) * 0.55;
      const ripple = 0.5 + 0.5 * Math.sin((u * 4.0 + v * 2.0 + drift) * Math.PI * 2.0);
      const patch = tileNoise2D(u, v, 6, 6, 83);
      const speck = tileNoise2D(u, v, 32, 32, 97);
      const shell = speck > 0.87 ? 0.08 : 0.0;
      const h = 0.82 + ripple * 0.08 + (patch - 0.5) * 0.10 + (speck - 0.5) * 0.06 + shell;
      const idx = (y * size + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(h * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(h * 250)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(h * 238)));
      data[idx + 3] = 255;
    }
  }
  return makeTiledTexture(size, data, true);
}

/** Seamless varnished timber plank map for izakaya deck, hinoki counter, and boat teak deck. */
export function createWoodPlankTexture(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const planks = 6;
  for (let y = 0; y < size; y++) {
    const v = y / size;
    const plankF = v * planks;
    const plankId = Math.floor(plankF);
    const localV = plankF - plankId;
    const seamY = localV < 0.055 || localV > 0.945 ? 0.42 : 1.0;
    const plankTone = 0.88 + hashDet(plankId, 13, 109) * 0.18;
    const jointU = hashDet(plankId, 29, 131);
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const grain = tileNoise2D(u, v + plankId * 0.17, 3, 28, 149);
      const fine = tileNoise2D(u, v, 16, 48, 163);
      const seamX = Math.abs(((u - jointU + 1.5) % 1) - 0.5) < 0.008 ? 0.48 : 1.0;
      const h = plankTone * (0.82 + grain * 0.15 + (fine - 0.5) * 0.06) * Math.min(seamY, seamX);
      const idx = (y * size + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(h * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(h * 242)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(h * 224)));
      data[idx + 3] = 255;
    }
  }
  return makeTiledTexture(size, data, true);
}

const COLORBLIND_GLSL = /* glsl */ `
vec3 applyColorblind(vec3 c, int mode) {
  if (mode == 1) {
    return vec3(
      dot(c, vec3(0.625, 0.375, 0.0)),
      dot(c, vec3(0.70, 0.30, 0.0)),
      dot(c, vec3(0.0, 0.30, 0.70))
    );
  }
  if (mode == 2) {
    return vec3(
      dot(c, vec3(0.567, 0.433, 0.0)),
      dot(c, vec3(0.558, 0.442, 0.0)),
      dot(c, vec3(0.0, 0.242, 0.758))
    );
  }
  if (mode == 3) {
    return vec3(
      dot(c, vec3(0.95, 0.05, 0.0)),
      dot(c, vec3(0.0, 0.433, 0.567)),
      dot(c, vec3(0.0, 0.475, 0.525))
    );
  }
  return c;
}
`;

/** Moody sky + depth-interpolated underwater vertical dome plane (zero harsh caustics). */
export function createOceanBackdropMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    depthWrite: false,
    depthTest: true,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uCamPos: { value: new THREE.Vector3() },
      uWaterTop: { value: new THREE.Color("#2c8ea5") },
      uWaterMid: { value: new THREE.Color("#1f7a91") },
      uWaterBot: { value: new THREE.Color("#135266") },
      uSkyZenith: { value: new THREE.Color("#2e79b8") },
      uSkyMid: { value: new THREE.Color("#73b9d9") },
      uSkyHorizon: { value: new THREE.Color("#d9edf2") },
      uSunCol: { value: new THREE.Color("#fff3d1") },
      uSunStrength: { value: 1.0 },
      uShaftStrength: { value: 1.0 },
      uDanger: { value: 0 },
      uHitPulse: { value: 0 },
      uNightDive: { value: 0 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uCamPos;
      uniform vec3 uWaterTop;
      uniform vec3 uWaterMid;
      uniform vec3 uWaterBot;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHorizon;
      uniform vec3 uSunCol;
      uniform float uSunStrength;
      uniform float uShaftStrength;
      uniform float uDanger;
      uniform float uHitPulse;
      uniform float uNightDive;
      uniform int uColorblind;
      varying vec3 vWorldPos;
      varying vec2 vUv;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise2(p);
          p = p * 2.03 + vec2(17.1, 9.2);
          a *= 0.5;
        }
        return v;
      }

      vec3 toSrgb(vec3 c) {
        return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
      }

      ${COLORBLIND_GLSL}

      void main() {
        vec3 waterTop = toSrgb(uWaterTop);
        vec3 waterMid = toSrgb(uWaterMid);
        vec3 waterBot = toSrgb(uWaterBot);
        vec3 skyZenith = toSrgb(uSkyZenith);
        vec3 skyMid = toSrgb(uSkyMid);
        vec3 skyHorizon = toSrgb(uSkyHorizon);
        vec3 sunCol = toSrgb(uSunCol);
        vec3 col;
        float wy = vWorldPos.y;
        float underwaterMask = smoothstep(-2.0, -10.5, uCamPos.y);
        float skyMix = step(0.0, wy) * (1.0 - underwaterMask);
        if (skyMix > 0.001) {
          float h = clamp(wy / 34.0, 0.0, 1.0);
          vec3 skyCol = mix(skyHorizon, skyMid, smoothstep(0.0, 0.34, h));
          skyCol = mix(skyCol, skyZenith, smoothstep(0.28, 1.0, h));

          // Soft radiant sun disk & warm atmospheric scattering corona in open azure sky
          vec2 sunPos = vec2(-13.8, 12.6);
          float sd = length((vWorldPos.xy - sunPos) * vec2(0.78, 1.0));
          float halo = exp(-sd * 0.085) * 0.44 * uSunStrength;
          float core = smoothstep(3.1, 1.2, sd) * 0.80 * uSunStrength;
          skyCol += sunCol * (halo + core);

          // Layered painterly coastal cumulus cloud bands receding softly toward horizon
          vec2 cuv = vec2(vWorldPos.x * 0.024 + uTime * 0.0055, (wy - 3.0) * 0.085);
          float cloudBand = smoothstep(0.04, 0.24, h) * (1.0 - smoothstep(0.56, 0.90, h));
          float cShape = fbm(cuv);
          float cMask = smoothstep(0.51, 0.74, cShape) * cloudBand;
          float cShade = fbm(cuv + vec2(0.18, -0.22));
          vec3 cloudShadow = mix(skyMid, vec3(0.76, 0.87, 0.92), 0.58);
          vec3 cloudLit = mix(vec3(0.95, 0.98, 0.99), sunCol, 0.26 * uSunStrength);
          vec3 cloudCol = mix(cloudShadow, cloudLit, smoothstep(0.36, 0.72, cShade));
          col = mix(skyCol, cloudCol, cMask * 0.72);
        }
        if (skyMix < 0.999) {
          // Moody underwater teal-slate depth gradient anchored smoothly around camera vertical span
          float relY = clamp((wy - uCamPos.y) / 30.0 * 0.5 + 0.5, 0.0, 1.0);
          vec3 uwCol = mix(waterBot, waterMid, smoothstep(0.0, 0.52, relY));
          uwCol = mix(uwCol, waterTop, smoothstep(0.48, 1.0, relY));

          float depth = max(0.0, -wy);
          // Subtle glowing backlit sinkhole throat near center in Shallows & upper Medium Depth
          float centerGlow = exp(-pow(vWorldPos.x * 0.036, 2.0));
          float surfWindow = exp(-depth * 0.024) * centerGlow * mix(1.0, 0.16, uNightDive);
          uwCol += vec3(0.13, 0.30, 0.33) * surfWindow * (0.45 + 0.55 * relY);

          // Broad, quiet diagonal sunlit volumetric god-ray shafts (never busy sine stripes)
          if (uShaftStrength > 0.005) {
            float skewX = vWorldPos.x - depth * 0.26;
            float rayA = smoothstep(0.42, 0.94, 0.5 + 0.5 * sin(skewX * 0.19 + uTime * 0.16));
            float rayB = smoothstep(0.48, 0.96, 0.5 + 0.5 * sin(skewX * 0.11 - 1.4 - uTime * 0.10));
            float ray = (rayA * 0.62 + rayB * 0.38) * exp(-depth * 0.021) * exp(-pow(vWorldPos.x * 0.032, 2.0));
            uwCol += vec3(0.24, 0.44, 0.44) * ray * 0.28 * uShaftStrength;
          }

          // Subtle soft pelagic haze near outer bottom depth edge
          float distShade = smoothstep(0.0, 0.95, abs(vUv.x - 0.5) * 1.45);
          uwCol *= mix(1.0, 0.80, distShade * 0.65);
          col = skyMix > 0.001 ? mix(uwCol, col, skyMix) : uwCol;
        }

        // Crisp subtle edge danger / damage vignette feedback
        vec2 edge = (vUv - 0.5) * 2.0;
        float vig = smoothstep(0.58, 1.32, length(edge));
        col *= mix(1.0, 0.78, vig * 0.45);
        float alert = max(uHitPulse * 0.55, uDanger * (0.18 + 0.12 * sin(uTime * 6.5)));
        col = mix(col, vec3(0.72, 0.08, 0.14), clamp(vig * alert, 0.0, 0.62));

        gl_FragColor = vec4(applyColorblind(col, uColorblind), 1.0);
      }
    `,
  });
}

/** Translucent animated 3D coastal sea plane with specular glint, foam wake, and cross-section crest line. */
export function createOceanSurfaceMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uDeepCol: { value: new THREE.Color("#135c73") },
      uShallowCol: { value: new THREE.Color("#298fa6") },
      uSkyReflect: { value: new THREE.Color("#a8d9e8") },
      uSunCol: { value: new THREE.Color("#fff5d6") },
      uSunStrength: { value: 1.0 },
      uBoatWakeX: { value: 0 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vWorldPos;
      varying float vWaveH;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float w1 = sin(wp.x * 0.28 + uTime * 1.35 + wp.z * 0.14) * 0.16;
        float w2 = cos(wp.x * 0.52 - uTime * 1.05 - wp.z * 0.32) * 0.09;
        float w3 = sin(wp.z * 0.46 + uTime * 0.85) * 0.07;
        float damp = smoothstep(54.0, 12.0, abs(wp.z));
        float h = (w1 + w2 + w3) * damp;
        wp.y += h;
        vWaveH = h;
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uDeepCol;
      uniform vec3 uShallowCol;
      uniform vec3 uSkyReflect;
      uniform vec3 uSunCol;
      uniform float uSunStrength;
      uniform float uBoatWakeX;
      uniform int uColorblind;
      varying vec3 vWorldPos;
      varying float vWaveH;

      ${COLORBLIND_GLSL}

      void main() {
        vec3 deepCol = pow(max(uDeepCol, vec3(0.0)), vec3(1.0 / 2.2));
        vec3 shallowCol = pow(max(uShallowCol, vec3(0.0)), vec3(1.0 / 2.2));
        vec3 skyReflect = pow(max(uSkyReflect, vec3(0.0)), vec3(1.0 / 2.2));
        vec3 sunCol = pow(max(uSunCol, vec3(0.0)), vec3(1.0 / 2.2));
        float zDist = clamp(-vWorldPos.z / 52.0, 0.0, 1.0);
        vec3 base = mix(shallowCol, deepCol, smoothstep(0.0, 0.58, zDist));

        // Perturbed gentle ocean swell normal
        float nx = cos(vWorldPos.x * 0.55 + uTime * 1.65 + vWorldPos.z * 0.28) * 0.10
                 + cos(vWorldPos.x * 1.45 - uTime * 2.1 + vWorldPos.z * 0.92) * 0.045;
        float nz = sin(vWorldPos.z * 0.72 + uTime * 1.25 - vWorldPos.x * 0.22) * 0.11
                 + sin(vWorldPos.z * 1.95 + uTime * 1.85) * 0.045;
        vec3 N = normalize(vec3(-nx, 1.0, -nz));
        vec3 V = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);
        vec3 col = mix(base, skyReflect, clamp(fresnel * 0.72 + zDist * 0.34, 0.0, 0.88));

        // Subtle sunlit specular sparkle path
        vec3 L = normalize(vec3(-0.36, 0.42, -0.83));
        vec3 H = normalize(L + V);
        float specBroad = pow(max(dot(N, H), 0.0), 28.0) * 0.30 * uSunStrength;
        float specTight = pow(max(dot(N, H), 0.0), 160.0) * 0.85 * uSunStrength;
        col += sunCol * (specBroad + specTight);

        // Soft animated elliptical foam ring around the floating dive trawler hull
        vec2 wakeP = vec2((vWorldPos.x - uBoatWakeX) / 6.3, (vWorldPos.z + 0.15) / 2.25);
        float wd = length(wakeP);
        float rippleRing = smoothstep(0.09, 0.0, abs(wd - (1.03 + 0.04 * sin(uTime * 2.4 + vWorldPos.x * 0.8))));
        float innerFoam = smoothstep(1.02, 0.82, wd) * smoothstep(0.55, 0.86, wd) * 0.55;
        float foam = clamp(rippleRing * 0.78 + innerFoam, 0.0, 0.92);

        // Delicate backlit crest highlights along gentle swells and soft feathered foreground cut
        float crest = smoothstep(0.16, 0.29, vWaveH) * (1.0 - zDist) * 0.30;
        float waveCutZ = 2.0 + sin(vWorldPos.x * 0.42 + uTime * 1.3) * 0.35;
        float cutLine = smoothstep(0.65, 0.0, abs(vWorldPos.z - waveCutZ)) * 0.38;
        float frontFade = smoothstep(3.6, 1.2, vWorldPos.z);
        foam = clamp(foam + crest + cutLine, 0.0, 0.90);
        col = mix(col, vec3(0.89, 0.96, 0.98), foam);

        float alpha = mix(0.42, 0.96, smoothstep(-0.2, 0.36, zDist)) * frontFade;
        alpha = max(alpha, foam * 0.84 * frontFade);
        // Translucent luminous sunlit teal portal when viewed from beneath during diving
        if (cameraPosition.y < -0.5) {
          col = mix(vec3(0.18, 0.56, 0.67), vec3(0.48, 0.84, 0.89), clamp(fresnel * 0.40 + crest + specBroad * 0.6, 0.0, 1.0));
          alpha = mix(0.32, 0.64, zDist);
        }

        gl_FragColor = vec4(applyColorblind(col, uColorblind), alpha);
      }
    `,
  });
}

/** Velvety moonlit night bay sky backdrop for the open-air seaside sushi bar. */
export function createNightBayBackdropMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    depthWrite: false,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform int uColorblind;
      varying vec3 vWorldPos;

      float hash21(vec2 p) {
        p = fract(p * vec2(234.34, 435.345));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }

      ${COLORBLIND_GLSL}

      void main() {
        float h = clamp((vWorldPos.y + 1.0) / 17.5, 0.0, 1.0);
        vec3 zenith = vec3(0.024, 0.055, 0.125);
        vec3 mid = vec3(0.058, 0.132, 0.248);
        vec3 horizon = vec3(0.118, 0.238, 0.365);
        vec3 col = mix(horizon, mid, smoothstep(0.0, 0.42, h));
        col = mix(col, zenith, smoothstep(0.36, 1.0, h));

        // Faint warm coastal sky glow mirrored subtly behind the moonlit veranda
        col += vec3(0.08, 0.045, 0.02) * exp(-h * 5.0) * 0.45;

        // Luminous full moon framed cleanly inside the wide unobstructed central bay span
        vec2 moonPos = vec2(2.4, 3.25);
        float md = length(vWorldPos.xy - moonPos);
        col += vec3(0.38, 0.56, 0.78) * exp(-md * 0.14) * 0.34;
        col += vec3(0.95, 0.92, 0.80) * exp(-md * 0.52) * 0.52;
        float disk = smoothstep(1.62, 1.44, md);
        float mare = smoothstep(0.35, 0.85, sin(vWorldPos.x * 1.9) * cos(vWorldPos.y * 2.1 + 0.6));
        vec3 moonCol = mix(vec3(0.99, 0.96, 0.86), vec3(0.86, 0.84, 0.76), mare * 0.24);
        col = mix(col, moonCol, disk);

        // Crisp subtle twinkling stars scattered above the horizon mist
        if (vWorldPos.y > 0.6) {
          vec2 cell = floor(vWorldPos.xy * 1.65);
          vec2 f = fract(vWorldPos.xy * 1.65) - 0.5;
          float r = hash21(cell);
          if (r > 0.925) {
            vec2 jitter = vec2(hash21(cell + 7.1), hash21(cell + 19.3)) - 0.5;
            float d = length(f - jitter * 0.55);
            float twinkle = 0.62 + 0.38 * sin(uTime * (1.8 + r * 3.5) + r * 40.0);
            float star = smoothstep(0.11, 0.015, d) * twinkle * smoothstep(0.6, 4.2, vWorldPos.y) * smoothstep(1.8, 3.2, md);
            col += mix(vec3(0.78, 0.90, 1.0), vec3(1.0, 0.94, 0.80), fract(r * 13.7)) * star * 0.9;
          }
        }

        // Wispy translucent night sea clouds drifting softly past moon halo
        float cloud = sin(vWorldPos.x * 0.18 + uTime * 0.05) * cos(vWorldPos.x * 0.09 - vWorldPos.y * 0.32);
        float cMask = smoothstep(0.45, 0.92, cloud) * smoothstep(0.8, 3.5, vWorldPos.y) * (1.0 - smoothstep(5.5, 9.0, vWorldPos.y));
        col = mix(col, vec3(0.20, 0.34, 0.49) + vec3(0.18, 0.17, 0.13) * exp(-md * 0.22), cMask * 0.24);

        gl_FragColor = vec4(applyColorblind(col, uColorblind), 1.0);
      }
    `,
  });
}

/** Animated moonlit ocean bay water plane stretching outward behind the sushi veranda railing. */
export function createNightBayWaterMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    depthWrite: true,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform int uColorblind;
      varying vec3 vWorldPos;

      ${COLORBLIND_GLSL}

      void main() {
        float dist = clamp((-vWorldPos.z - 3.5) / 40.0, 0.0, 1.0);
        vec3 nearCol = vec3(0.032, 0.092, 0.165);
        vec3 farCol = vec3(0.088, 0.188, 0.305);
        vec3 col = mix(nearCol, farCol, smoothstep(0.0, 0.85, dist));

        float waveA = sin(vWorldPos.z * 2.1 - uTime * 1.45 + sin(vWorldPos.x * 0.42) * 1.6);
        float waveB = cos(vWorldPos.z * 4.4 + uTime * 1.15 - vWorldPos.x * 0.85);
        float shimmer = smoothstep(0.18, 0.92, waveA * 0.6 + waveB * 0.4);

        // Silver-ivory shimmering moonpath stretching across the dark bay
        float moonX = 2.4 + sin(vWorldPos.z * 0.35 + uTime * 0.7) * 0.35;
        float pathW = mix(3.6, 1.4, dist);
        float moonBand = exp(-pow((vWorldPos.x - moonX) / pathW, 2.0));
        col += vec3(0.88, 0.91, 0.82) * moonBand * (0.20 + 0.68 * shimmer);

        // Subtle distant aqua ripple glints across the wider bay
        col += vec3(0.16, 0.36, 0.50) * shimmer * 0.14;

        // Warm golden lantern reflections pooled gently along the near pier edge
        float nearEdge = exp(-max(0.0, -vWorldPos.z - 3.8) * 0.24);
        float lanternPool = 0.55 + 0.45 * cos(vWorldPos.x * 1.42);
        col += vec3(0.96, 0.58, 0.20) * nearEdge * lanternPool * (0.20 + 0.18 * shimmer);

        gl_FragColor = vec4(applyColorblind(col, uColorblind), 1.0);
      }
    `,
  });
}

/** Soft Fresnel-feathered additive 3D volumetric cone beam for the diver headlamp below 130m. */
export function createHeadlampConeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    fog: false,
    toneMapped: false,
    uniforms: {
      uColor: { value: new THREE.Color("#ffeab8") },
      uIntensity: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vAlong;
      void main() {
        // ConeGeometry apex is at y = +0.5, base rim at y = -0.5
        vAlong = clamp(0.5 - position.y, 0.0, 1.0);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vAlong;
      void main() {
        float edge = pow(abs(dot(normalize(vViewNormal), normalize(vViewDir))), 1.45);
        float axial = smoothstep(0.0, 0.07, vAlong) * pow(1.0 - vAlong, 1.35);
        float alpha = edge * axial * uIntensity * 0.58;
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
  });
}

/**
 * Top-cap sandstone/silt Lambert material injecting subtle soft dual-layer cellular
 * caustic shimmer strictly onto upward-facing rock ledges (zero spaghetti sine waves).
 */
export function createTopCapRockMaterial(
  map: THREE.DataTexture,
  uniforms: TopCapCausticUniforms,
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    map,
    vertexColors: true,
  });
  mat.customProgramCacheKey = () => "krunked_top_cap_caustics_v1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uTime"] = uniforms.uTime;
    shader.uniforms["uCausticStrength"] = uniforms.uCausticStrength;
    shader.uniforms["uCausticColor"] = uniforms.uCausticColor;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        varying vec3 vCapWorldPos;
        varying vec3 vCapWorldNormal;
        `,
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        vec4 capWp = modelMatrix * vec4(transformed, 1.0);
        vCapWorldPos = capWp.xyz;
        vCapWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        `,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        uniform float uTime;
        uniform float uCausticStrength;
        uniform vec3 uCausticColor;
        varying vec3 vCapWorldPos;
        varying vec3 vCapWorldNormal;

        float capSoftCell(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          float minD = 1.0;
          for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
              vec2 g = vec2(float(x), float(y));
              vec2 h = fract(sin(vec2(dot(i + g, vec2(127.1, 311.7)), dot(i + g, vec2(269.5, 183.3)))) * 43758.5453);
              vec2 o = 0.5 + 0.38 * sin(uTime * 0.9 + 6.2831 * h);
              float d = length(g + o - f);
              minD = min(minD, d);
            }
          }
          return smoothstep(0.28, 0.78, minD);
        }
        `,
      )
      .replace(
        "#include <emissivemap_fragment>",
        /* glsl */ `
        #include <emissivemap_fragment>
        float upMask = smoothstep(0.55, 0.90, vCapWorldNormal.y);
        float depthFade = exp(-max(0.0, -vCapWorldPos.y) * 0.017);
        if (upMask > 0.01 && depthFade > 0.02 && uCausticStrength > 0.005) {
          vec2 cp = vCapWorldPos.xz * 0.46;
          float c1 = capSoftCell(cp + vec2(uTime * 0.14, uTime * 0.08));
          float c2 = capSoftCell(cp.yx * 1.24 - vec2(uTime * 0.11, -uTime * 0.09));
          float caustic = smoothstep(0.24, 0.84, c1 * 0.58 + c2 * 0.42);
          totalEmissiveRadiance += uCausticColor * caustic * upMask * depthFade * uCausticStrength * 0.36;
        }
        `,
      );
  };
  return mat;
}

/** Instanced gently swaying 3D kelp frond material with directional lighting and exponential fog. */
export function createKelpMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    vertexColors: true,
    fog: false,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.28, 0.88, 0.38).normalize() },
      uFogColor: { value: new THREE.Color("#1f7a91") },
      uFogDensity: { value: 0.0175 },
      uLightScale: { value: 1.0 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vColor;
      varying vec3 vNormalW;
      varying float vFogDepth;
      varying float vHeightT;
      void main() {
        vHeightT = clamp(position.y, 0.0, 1.0);
        vec3 instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        float phase = instOrigin.x * 0.47 + instOrigin.y * 0.31 + instOrigin.z * 0.53;
        float sway = sin(uTime * 1.55 + phase + vHeightT * 2.4) * 0.28
                   + cos(uTime * 0.92 + phase * 1.7 + vHeightT * 3.8) * 0.10;
        vec3 p = position;
        float flex = pow(vHeightT, 1.45);
        p.x += sway * flex;
        p.z += cos(uTime * 1.15 + phase + vHeightT * 2.1) * 0.12 * flex;
        vec4 worldPos = modelMatrix * instanceMatrix * vec4(p, 1.0);
        vec4 mvPos = viewMatrix * worldPos;
        vFogDepth = -mvPos.z;
        vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        #ifdef USE_INSTANCING_COLOR
          vColor = color * instanceColor;
        #else
          vColor = color;
        #endif
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uLightScale;
      uniform int uColorblind;
      varying vec3 vColor;
      varying vec3 vNormalW;
      varying float vFogDepth;
      varying float vHeightT;

      ${COLORBLIND_GLSL}

      void main() {
        vec3 n = gl_FrontFacing ? vNormalW : -vNormalW;
        float ndl = dot(normalize(n), uSunDir) * 0.5 + 0.5;
        float lit = (0.44 + 0.56 * ndl) * (0.76 + 0.30 * vHeightT) * uLightScale;
        vec3 col = vColor * lit;
        // Convert lit color toward exact sRGB fog mix matching scene mood
        vec3 fogSrgb = pow(max(uFogColor, vec3(0.0)), vec3(1.0 / 2.2));
        float fogF = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
        col = mix(col, fogSrgb, clamp(fogF, 0.0, 0.96));
        gl_FragColor = vec4(applyColorblind(col, uColorblind), 1.0);
      }
    `,
  });
}

/** Crisp NearestFilter 3D plane sprite batch shader with hit-flash, subtle rim light, headlamp lift, and soft fog tinting. */
export function createSpriteBatchMaterial(atlasTex: THREE.DataTexture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
    uniforms: {
      uAtlas: { value: atlasTex },
      uFogSrgb: { value: new THREE.Color("#1f7a91") },
      uRimColor: { value: new THREE.Color("#bcecf5") },
      uRimStrength: { value: 0.24 },
      uLampPos: { value: new THREE.Vector2() },
      uLampDir: { value: new THREE.Vector3(1, 0, 0) },
      uAmbientLift: { value: 1.0 },
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aColor;
      attribute vec4 aMeta; // flash, fogAmt, localU, localV
      varying vec2 vUv;
      varying vec4 vColor;
      varying vec4 vMeta;
      varying vec2 vWorldXY;
      void main() {
        vUv = uv;
        vColor = aColor;
        vMeta = aMeta;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldXY = wp.xy;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAtlas;
      uniform vec3 uFogSrgb;
      uniform vec3 uRimColor;
      uniform float uRimStrength;
      uniform vec2 uLampPos;
      uniform vec3 uLampDir;
      uniform float uAmbientLift;
      uniform int uColorblind;
      varying vec2 vUv;
      varying vec4 vColor;
      varying vec4 vMeta;
      varying vec2 vWorldXY;

      ${COLORBLIND_GLSL}

      void main() {
        vec4 tex = texture2D(uAtlas, vUv);
        float alpha = tex.a * vColor.a;
        if (alpha < 0.03) discard;

        vec3 col = tex.rgb * vColor.rgb;
        float topRim = smoothstep(0.45, 0.02, vMeta.w) * uRimStrength;
        col = mix(col, uRimColor, topRim * 0.45);

        // Headlamp illumination lift in deep abyssal waters (>=130m or night dive)
        float lampBoost = 0.0;
        if (uLampDir.z > 0.01) {
          vec2 delta = vWorldXY - uLampPos;
          float dist = length(delta);
          vec2 dir = dist > 0.001 ? delta / dist : uLampDir.xy;
          float cone = smoothstep(0.68, 0.94, dot(dir, normalize(uLampDir.xy)));
          float reach = 1.0 - smoothstep(2.0, 20.0, dist);
          float halo = exp(-dist * 0.24) * 0.65;
          lampBoost = (cone * reach + halo) * uLampDir.z;
          col += vec3(0.28, 0.25, 0.17) * lampBoost;
        }
        col *= clamp(uAmbientLift + lampBoost * 0.42, 0.52, 1.15);

        float flash = vMeta.x;
        if (flash > 0.0) {
          col = mix(col, vec3(1.0, 0.99, 0.94), clamp(flash, 0.0, 1.0));
        } else if (flash < 0.0) {
          col = mix(col, vec3(1.0, 0.20, 0.26), clamp(-flash, 0.0, 1.0));
        }

        float fogAmt = clamp(vMeta.y * (1.0 - lampBoost * 0.55), 0.0, 0.72);
        vec3 fogCol = pow(max(uFogSrgb, vec3(0.0)), vec3(1.0 / 2.2));
        col = mix(col, fogCol, fogAmt);

        gl_FragColor = vec4(applyColorblind(col, uColorblind), alpha);
      }
    `,
  });
}

/** Dynamic batched primitive/VFX quad shader (clean bubbles, orbs, rings, slashes, capsules, UI bars). */
export function createPrimBatchMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
    uniforms: {
      uColorblind: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aColor;
      attribute float aMode;
      varying vec2 vLocal;
      varying vec4 vColor;
      varying float vMode;
      void main() {
        vLocal = uv; // -1..+1
        vColor = aColor;
        vMode = aMode;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform int uColorblind;
      varying vec2 vLocal;
      varying vec4 vColor;
      varying float vMode;

      ${COLORBLIND_GLSL}

      void main() {
        int mode = int(vMode + 0.5);
        vec3 col = vColor.rgb;
        float a = vColor.a;
        float r = length(vLocal);

        if (mode == 1) {
          // Soft radial orb glow
          float fall = smoothstep(1.0, 0.0, r);
          a *= fall * fall;
        } else if (mode == 2) {
          // Crisp gleaming turquoise underwater bubble
          if (r > 1.0) discard;
          float rim = smoothstep(0.46, 0.88, r) * (1.0 - smoothstep(0.88, 1.0, r));
          float fill = (1.0 - smoothstep(0.0, 0.92, r)) * 0.22;
          float spec = smoothstep(0.28, 0.06, length(vLocal - vec2(-0.34, 0.34)));
          col = mix(col, vec3(0.92, 1.0, 1.0), clamp(rim * 0.5 + spec, 0.0, 1.0));
          a *= clamp(rim * 0.95 + fill + spec * 0.95, 0.0, 1.0);
        } else if (mode == 3) {
          // Luminous tapered crescent knife slash arc
          float outer = smoothstep(1.0, 0.72, r);
          float inner = smoothstep(0.44, 0.76, length(vLocal - vec2(-0.28, 0.0)));
          float arc = outer * inner * smoothstep(-0.2, 0.35, vLocal.x);
          col = mix(col, vec3(1.0), arc * 0.45);
          a *= arc;
        } else if (mode == 7) {
          // Smooth vertical gradient (top opaque -> bottom transparent)
          a *= clamp(vLocal.y * 0.5 + 0.5, 0.0, 1.0);
        } else if (mode == 8) {
          // Clean anti-aliased ring
          float ring = 1.0 - smoothstep(0.09, 0.21, abs(r - 0.78));
          a *= ring;
        } else if (mode == 11) {
          // Rounded pill/capsule plate
          vec2 q = abs(vLocal) - vec2(0.56, 0.52);
          float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.44;
          a *= 1.0 - smoothstep(-0.06, 0.05, d);
        }

        if (a < 0.012) discard;
        gl_FragColor = vec4(applyColorblind(col, uColorblind), a);
      }
    `,
  });
}

// ---------------------------------------------------------------------------
// Stylized 3D Geometry Builders
// ---------------------------------------------------------------------------

function pushFacetQuad(
  out: MergedRockBuffers,
  idxTarget: number[],
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  p2: readonly [number, number, number],
  p3: readonly [number, number, number],
  uvScale: number,
  color: RGBTuple,
  uvMode: "xy" | "xz" | "zy",
): void {
  const e1x = p1[0] - p0[0];
  const e1y = p1[1] - p0[1];
  const e1z = p1[2] - p0[2];
  const e2x = p2[0] - p0[0];
  const e2y = p2[1] - p0[1];
  const e2z = p2[2] - p0[2];
  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return;
  nx /= len;
  ny /= len;
  nz /= len;

  const base = out.pos.length / 3;
  const pts = [p0, p1, p2, p3] as const;
  for (let i = 0; i < 4; i++) {
    const p = pts[i]!;
    out.pos.push(p[0], p[1], p[2]);
    out.norm.push(nx, ny, nz);
    if (uvMode === "xz") out.uv.push(p[0] * uvScale, p[2] * uvScale);
    else if (uvMode === "zy") out.uv.push(p[2] * uvScale, p[1] * uvScale);
    else out.uv.push(p[0] * uvScale, p[1] * uvScale);
    out.col.push(color.r, color.g, color.b);
  }
  idxTarget.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/**
 * Append a 3D chamfered beveled canyon stone prism (top cap, 45° beveled rim collars,
 * vertical rock front/side faces, and shadowed underside soffit) into grouped index lists.
 * Outer buried faces can be skipped via flags to cut triangle count and avoid internal seams.
 */
export function appendBeveledPrism(
  out: MergedRockBuffers,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  bevel: number,
  topCol: RGBTuple,
  bevelTopCol: RGBTuple,
  sideCol: RGBTuple,
  innerSideCol: RGBTuple,
  botCol: RGBTuple,
  openLeft: boolean,
  openRight: boolean,
  openTop: boolean,
  openBot: boolean,
  seedId: number,
): void {
  const bX = Math.min(bevel, (x1 - x0) * 0.26);
  const bY = Math.min(bevel, (y1 - y0) * 0.24);
  const bZ = Math.min(bevel, (z1 - z0) * 0.22);

  const bxL = openLeft ? bX : 0;
  const bxR = openRight ? bX : 0;
  const byT = openTop ? bY : 0;
  const byB = openBot ? bY : 0;
  const bzF = bZ;
  const uvScale = 0.16;

  // Deterministic subtle organic edge offset on exposed inner corners (breaks ruler-straight stack edges)
  const jTopL = openLeft && openTop ? (hashDet(seedId, 3, 7) - 0.5) * 0.14 : 0;
  const jTopR = openRight && openTop ? (hashDet(seedId, 5, 11) - 0.5) * 0.14 : 0;
  const jBotL = openLeft && openBot ? (hashDet(seedId, 13, 17) - 0.5) * 0.14 : 0;
  const jBotR = openRight && openBot ? (hashDet(seedId, 19, 23) - 0.5) * 0.14 : 0;

  // Front plane outer-inset ring (at z = z1)
  const fTL: [number, number, number] = [x0 + bxL + jTopL, y1 - byT, z1];
  const fTR: [number, number, number] = [x1 - bxR + jTopR, y1 - byT, z1];
  const fBL: [number, number, number] = [x0 + bxL + jBotL, y0 + byB, z1];
  const fBR: [number, number, number] = [x1 - bxR + jBotR, y0 + byB, z1];

  // Recessed main body mid-ring just behind the front bevel (at z = z1 - bzF)
  const zM = z1 - bzF;
  const mTTL: [number, number, number] = [x0 + bxL + jTopL, y1, zM];
  const mTTR: [number, number, number] = [x1 - bxR + jTopR, y1, zM];
  const mTLL: [number, number, number] = [x0, y1 - byT, zM];
  const mTRR: [number, number, number] = [x1, y1 - byT, zM];
  const mBBL: [number, number, number] = [x0 + bxL + jBotL, y0, zM];
  const mBBR: [number, number, number] = [x1 - bxR + jBotR, y0, zM];
  const mBLL: [number, number, number] = [x0, y0 + byB, zM];
  const mBRR: [number, number, number] = [x1, y0 + byB, zM];

  // Back plane matching body cross-section (at z = z0)
  const kTTL: [number, number, number] = [x0 + bxL, y1, z0];
  const kTTR: [number, number, number] = [x1 - bxR, y1, z0];
  const kTLL: [number, number, number] = [x0, y1 - byT, z0];
  const kTRR: [number, number, number] = [x1, y1 - byT, z0];
  const kBBL: [number, number, number] = [x0 + bxL, y0, z0];
  const kBBR: [number, number, number] = [x1 - bxR, y0, z0];
  const kBLL: [number, number, number] = [x0, y0 + byB, z0];
  const kBRR: [number, number, number] = [x1, y0 + byB, z0];

  // 1. Front vertical rock face (+Z)
  pushFacetQuad(out, out.sideIdx, fBL, fBR, fTR, fTL, uvScale, sideCol, "xy");

  // 2. Top sunlit sandy cap (+Y) + front/side chamfer strips
  if (openTop) {
    pushFacetQuad(out, out.topIdx, mTTL, mTTR, kTTR, kTTL, uvScale, topCol, "xz");
    pushFacetQuad(out, out.topIdx, fTL, fTR, mTTR, mTTL, uvScale, bevelTopCol, "xz");
    if (openLeft) {
      pushFacetQuad(out, out.topIdx, mTLL, mTTL, kTTL, kTLL, uvScale, bevelTopCol, "xz");
      const base = out.pos.length / 3;
      out.pos.push(...mTLL, ...fTL, ...mTTL);
      out.norm.push(-0.577, 0.577, 0.577, -0.577, 0.577, 0.577, -0.577, 0.577, 0.577);
      out.uv.push(mTLL[0] * uvScale, mTLL[2] * uvScale, fTL[0] * uvScale, fTL[2] * uvScale, mTTL[0] * uvScale, mTTL[2] * uvScale);
      out.col.push(bevelTopCol.r, bevelTopCol.g, bevelTopCol.b, bevelTopCol.r, bevelTopCol.g, bevelTopCol.b, bevelTopCol.r, bevelTopCol.g, bevelTopCol.b);
      out.topIdx.push(base, base + 1, base + 2);
    }
    if (openRight) {
      pushFacetQuad(out, out.topIdx, mTTR, mTRR, kTRR, kTTR, uvScale, bevelTopCol, "xz");
      const base = out.pos.length / 3;
      out.pos.push(...fTR, ...mTRR, ...mTTR);
      out.norm.push(0.577, 0.577, 0.577, 0.577, 0.577, 0.577, 0.577, 0.577, 0.577);
      out.uv.push(fTR[0] * uvScale, fTR[2] * uvScale, mTRR[0] * uvScale, mTRR[2] * uvScale, mTTR[0] * uvScale, mTTR[2] * uvScale);
      out.col.push(bevelTopCol.r, bevelTopCol.g, bevelTopCol.b, bevelTopCol.r, bevelTopCol.g, bevelTopCol.b, bevelTopCol.r, bevelTopCol.g, bevelTopCol.b);
      out.topIdx.push(base, base + 1, base + 2);
    }
  }

  // 3. Underside shadowed overhang soffit (-Y) + front/side dark bevels
  if (openBot) {
    pushFacetQuad(out, out.botIdx, kBBL, kBBR, mBBR, mBBL, uvScale, botCol, "xz");
    pushFacetQuad(out, out.botIdx, mBBL, mBBR, fBR, fBL, uvScale, botCol, "xz");
    if (openLeft) {
      pushFacetQuad(out, out.botIdx, kBLL, kBBL, mBBL, mBLL, uvScale, botCol, "xz");
      const base = out.pos.length / 3;
      out.pos.push(...mBLL, ...mBBL, ...fBL);
      out.norm.push(-0.577, -0.577, 0.577, -0.577, -0.577, 0.577, -0.577, -0.577, 0.577);
      out.uv.push(mBLL[0] * uvScale, mBLL[2] * uvScale, mBBL[0] * uvScale, mBBL[2] * uvScale, fBL[0] * uvScale, fBL[2] * uvScale);
      out.col.push(botCol.r, botCol.g, botCol.b, botCol.r, botCol.g, botCol.b, botCol.r, botCol.g, botCol.b);
      out.botIdx.push(base, base + 1, base + 2);
    }
    if (openRight) {
      pushFacetQuad(out, out.botIdx, kBBR, kBRR, mBRR, mBBR, uvScale, botCol, "xz");
      const base = out.pos.length / 3;
      out.pos.push(...mBBR, ...mBRR, ...fBR);
      out.norm.push(0.577, -0.577, 0.577, 0.577, -0.577, 0.577, 0.577, -0.577, 0.577);
      out.uv.push(mBBR[0] * uvScale, mBBR[2] * uvScale, mBRR[0] * uvScale, mBRR[2] * uvScale, fBR[0] * uvScale, fBR[2] * uvScale);
      out.col.push(botCol.r, botCol.g, botCol.b, botCol.r, botCol.g, botCol.b, botCol.r, botCol.g, botCol.b);
      out.botIdx.push(base, base + 1, base + 2);
    }
  }

  // 4. Left exposed vertical canyon cliff face (-X)
  if (openLeft) {
    pushFacetQuad(out, out.sideIdx, kBLL, mBLL, mTLL, kTLL, uvScale, innerSideCol, "zy");
    pushFacetQuad(out, out.sideIdx, mBLL, fBL, fTL, mTLL, uvScale, innerSideCol, "zy");
  }

  // 5. Right exposed vertical canyon cliff face (+X)
  if (openRight) {
    pushFacetQuad(out, out.sideIdx, mBRR, kBRR, kTRR, mTRR, uvScale, innerSideCol, "zy");
    pushFacetQuad(out, out.sideIdx, fBR, mBRR, mTRR, fTR, uvScale, innerSideCol, "zy");
  }
}

export function finalizeMergedRockGeometry(buf: MergedRockBuffers): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(buf.pos, 3));
  geom.setAttribute("normal", new THREE.Float32BufferAttribute(buf.norm, 3));
  geom.setAttribute("uv", new THREE.Float32BufferAttribute(buf.uv, 2));
  geom.setAttribute("color", new THREE.Float32BufferAttribute(buf.col, 3));
  const combined = new Uint32Array(buf.topIdx.length + buf.sideIdx.length + buf.botIdx.length);
  combined.set(buf.topIdx, 0);
  combined.set(buf.sideIdx, buf.topIdx.length);
  combined.set(buf.botIdx, buf.topIdx.length + buf.sideIdx.length);
  geom.setIndex(new THREE.BufferAttribute(combined, 1));
  geom.addGroup(0, buf.topIdx.length, 0);
  geom.addGroup(buf.topIdx.length, buf.sideIdx.length, 1);
  geom.addGroup(buf.topIdx.length + buf.sideIdx.length, buf.botIdx.length, 2);
  geom.computeBoundingSphere();
  return geom;
}

function mergeSimpleGeometries(parts: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const g of parts) {
    totalVerts += g.getAttribute("position").count;
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const indices: number[] = [];
  let vertOffset = 0;

  for (const src of parts) {
    const g = src.index ? src : src;
    const pos = g.getAttribute("position");
    const norm = g.getAttribute("normal");
    const col = g.getAttribute("color");
    for (let i = 0; i < pos.count; i++) {
      const dst = (vertOffset + i) * 3;
      positions[dst] = pos.getX(i);
      positions[dst + 1] = pos.getY(i);
      positions[dst + 2] = pos.getZ(i);
      normals[dst] = norm ? norm.getX(i) : 0;
      normals[dst + 1] = norm ? norm.getY(i) : 1;
      normals[dst + 2] = norm ? norm.getZ(i) : 0;
      colors[dst] = col ? col.getX(i) : 1;
      colors[dst + 1] = col ? col.getY(i) : 1;
      colors[dst + 2] = col ? col.getZ(i) : 1;
    }
    if (g.index) {
      for (let i = 0; i < g.index.count; i++) {
        indices.push(g.index.getX(i) + vertOffset);
      }
    } else {
      for (let i = 0; i < pos.count; i++) {
        indices.push(vertOffset + i);
      }
    }
    vertOffset += pos.count;
    src.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  merged.setIndex(indices);
  merged.computeBoundingSphere();
  return merged;
}

function paintGeometryTint(g: THREE.BufferGeometry, topShade: number, botShade: number, yMin: number, yMax: number): void {
  const pos = g.getAttribute("position");
  const col = new Float32Array(pos.count * 3);
  const span = Math.max(0.001, yMax - yMin);
  for (let i = 0; i < pos.count; i++) {
    const t = Math.max(0, Math.min(1, (pos.getY(i) - yMin) / span));
    const s = botShade + (topShade - botShade) * t;
    col[i * 3] = s;
    col[i * 3 + 1] = s;
    col[i * 3 + 2] = s;
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
}

/** Sculpted fluted horizontal saucer disc for tiered 3D mushroom plate corals. */
function makeFlutedPlate(radiusX: number, radiusZ: number, thickness: number, cupY: number, waveFreq: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(1.0, 0.56, thickness, 14, 1, false);
  const pos = g.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ang = Math.atan2(z, x);
    const r = Math.hypot(x, z);
    const flute = 1.0 + Math.sin(ang * waveFreq + 0.6) * 0.14 + Math.cos(ang * (waveFreq - 2)) * 0.07;
    const sx = x * radiusX * flute;
    const sz = z * radiusZ * flute;
    const dish = r > 0.25 ? (r * r) * cupY + Math.sin(ang * waveFreq) * 0.045 * r : 0;
    pos.setXYZ(i, sx, y + dish, sz);
  }
  g.computeVertexNormals();
  paintGeometryTint(g, 1.08, 0.58, -thickness * 0.5, thickness * 0.5 + Math.abs(cupY));
  return g;
}

/** Instanced 3D tiered plate-coral cluster (3 staggered fluted horizontal mushroom discs on stalks). */
export function createPlateCoralGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const specs: ReadonlyArray<readonly [number, number, number, number, number, number, number]> = [
    [0.0, 0.22, 0.0, 1.02, 0.84, 0.16, 5],
    [-0.48, 0.52, 0.16, 0.72, 0.60, 0.13, 6],
    [0.44, 0.68, -0.10, 0.56, 0.48, 0.12, 5],
  ];
  for (const [ox, oy, oz, rx, rz, th, freq] of specs) {
    const stem = new THREE.CylinderGeometry(rx * 0.20, rx * 0.30, oy + 0.08, 7);
    stem.translate(ox * 0.68, (oy - 0.06) * 0.5, oz * 0.68);
    paintGeometryTint(stem, 0.68, 0.40, 0, oy);
    parts.push(stem);

    const disc = makeFlutedPlate(rx, rz, th, 0.11, freq);
    disc.rotateZ(ox * -0.11);
    disc.translate(ox, oy, oz);
    parts.push(disc);
  }
  return mergeSimpleGeometries(parts);
}

/** Instanced 3D organic rounded coral cluster bouquet (zero flat pasted triangles). */
export function createCoralClusterGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const arms: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
    [0.0, 0.96, 0.17, 0.09, 0.04, 0.02],
    [-0.24, 0.82, 0.14, 0.08, 0.42, 0.14],
    [0.26, 0.78, 0.14, 0.08, -0.46, -0.12],
    [-0.08, 0.72, 0.13, 0.075, 0.18, -0.44],
    [0.10, 0.68, 0.13, 0.075, -0.20, 0.42],
  ];
  for (const [ox, h, rBot, rTop, rz, rx] of arms) {
    const branch = new THREE.CylinderGeometry(rTop, rBot, h, 7, 1);
    branch.translate(0, h * 0.5, 0);
    const tip = new THREE.SphereGeometry(rTop * 1.32, 7, 5);
    tip.translate(0, h, 0);
    branch.rotateZ(rz);
    branch.rotateX(rx);
    branch.translate(ox, 0, 0);
    tip.rotateZ(rz);
    tip.rotateX(rx);
    tip.translate(ox, 0, 0);
    paintGeometryTint(branch, 1.05, 0.52, 0, h);
    paintGeometryTint(tip, 1.18, 0.92, h * 0.6, h + rTop);
    parts.push(branch, tip);
  }
  return mergeSimpleGeometries(parts);
}

/** Instanced sculpted glowing chimney tube sponges for abyssal depths (>=130m). */
export function createTubeSpongeGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const tubes: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [0.0, 0.0, 1.15, 0.18, 0.05],
    [-0.26, 0.12, 0.84, 0.14, 0.24],
    [0.24, -0.08, 0.72, 0.13, -0.22],
  ];
  for (const [ox, oz, h, r, tilt] of tubes) {
    const body = new THREE.CylinderGeometry(r * 1.16, r * 0.72, h, 8, 1, true);
    body.translate(0, h * 0.5, 0);
    body.rotateZ(tilt);
    body.translate(ox, 0, oz);
    paintGeometryTint(body, 1.25, 0.42, 0, h);
    parts.push(body);
  }
  return mergeSimpleGeometries(parts);
}

/** Sculpted curved 3D kelp ribbon stalk with alternating elongated tapered leaf blades (height 0..1). */
export function createKelpFrondGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const pushTri = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number],
    ca: RGBTuple,
    cb: RGBTuple,
    cc: RGBTuple,
  ) => {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c);
    normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    colors.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
    indices.push(base, base + 1, base + 2);
  };

  const shade = (t: number): RGBTuple => ({
    r: 0.46 + t * 0.48,
    g: 0.62 + t * 0.42,
    b: 0.56 + t * 0.34,
  });

  // Gentle waving ribbon stipe
  const segs = 9;
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs;
    const t1 = (i + 1) / segs;
    const x0 = Math.sin(t0 * 4.2) * 0.04;
    const x1 = Math.sin(t1 * 4.2) * 0.04;
    const w0 = 0.045 * (1 - t0 * 0.55);
    const w1 = 0.045 * (1 - t1 * 0.55);
    const c0 = shade(t0);
    const c1 = shade(t1);
    pushTri([x0 - w0, t0, 0], [x0 + w0, t0, 0], [x1 + w1, t1, 0.015], c0, c0, c1);
    pushTri([x0 - w0, t0, 0], [x1 + w1, t1, 0.015], [x1 - w1, t1, 0.015], c0, c1, c1);
  }

  // Alternating rounded diamond/lanceolate leaf blades angled softly out in X & Z
  const bladeCount = 8;
  for (let b = 0; b < bladeCount; b++) {
    const t = 0.12 + (b / (bladeCount - 1)) * 0.80;
    const side = b % 2 === 0 ? 1 : -1;
    const rootX = Math.sin(t * 4.2) * 0.04;
    const bladeLen = (0.28 + (1 - Math.abs(t - 0.54) * 1.4) * 0.18) * side;
    const bladeW = 0.058 + (1 - t) * 0.024;
    const rise = 0.11;
    const zOut = (b % 3 - 1) * 0.085;
    const root: [number, number, number] = [rootX, t, 0];
    const midTop: [number, number, number] = [rootX + bladeLen * 0.52, t + rise * 0.62 + bladeW, zOut * 0.6 + 0.03];
    const midBot: [number, number, number] = [rootX + bladeLen * 0.52, t + rise * 0.25 - bladeW * 0.65, zOut * 0.6 - 0.03];
    const tip: [number, number, number] = [rootX + bladeLen, t + rise, zOut];
    const cRoot = shade(t * 0.9);
    const cMid = shade(Math.min(1, t + 0.14));
    const cTip = shade(Math.min(1, t + 0.28));
    pushTri(root, midBot, midTop, cRoot, cMid, cMid);
    pushTri(midTop, midBot, tip, cMid, cMid, cTip);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(indices);
  g.computeBoundingSphere();
  return g;
}

/** Tapered faceted karst rock monolith column for multi-plane background parallax stacks. */
export function createRockColumnGeometry(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.76, 1.08, 1.0, 8, 5, false);
  const pos = g.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ang = Math.atan2(z, x);
    const ledge = 1.0 + Math.sin(y * 9.5 + ang * 1.5) * 0.12 + Math.cos(ang * 3.0) * 0.14;
    pos.setXYZ(i, x * ledge, y, z * ledge * 0.72);
  }
  const faceted = g.toNonIndexed();
  g.dispose();
  faceted.computeVertexNormals();
  return faceted;
}

/** Sculpted thick natural limestone arch spanning normalized X in [-0.5, +0.5]. */
export function createRockArchGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const segs = 11;
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs;
    const t1 = (i + 1) / segs;
    const tm = (t0 + t1) * 0.5;
    const a0 = Math.PI * (1 - t0);
    const a1 = Math.PI * (1 - t1);
    const x0 = Math.cos(a0) * 0.5;
    const y0 = Math.sin(a0) * 0.38;
    const x1 = Math.cos(a1) * 0.5;
    const y1 = Math.sin(a1) * 0.38;
    const len = Math.hypot(x1 - x0, y1 - y0) * 1.18;
    const thick = 0.13 + Math.abs(tm - 0.5) * 0.14 + (hashDet(i, 7, 211) - 0.5) * 0.03;
    const depth = 0.24 + Math.abs(tm - 0.5) * 0.12;
    const block = new THREE.BoxGeometry(len, thick, depth);
    block.rotateZ(Math.atan2(y1 - y0, x1 - x0));
    block.translate((x0 + x1) * 0.5, (y0 + y1) * 0.5, 0);
    paintGeometryTint(block, 1.08, 0.62, -0.05, 0.45);
    parts.push(block);
  }
  return mergeSimpleGeometries(parts);
}

/** Flattened faceted limestone boulder/pebble grounding shelf flora onto sandy rock caps. */
export function createPebbleGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1.0, 0);
  const pos = g.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    pos.setXYZ(i, x * 1.18, y > 0 ? y * 0.58 : y * 0.28, z * 0.88);
  }
  g.computeVertexNormals();
  paintGeometryTint(g, 1.14, 0.58, -0.3, 0.6);
  return g;
}
