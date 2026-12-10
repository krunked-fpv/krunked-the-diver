/**
 * GLSL ES 3.00 shader suite for Krunked the Diver.
 *
 * Strictly pure string constants — ZERO DOM or src/data/ imports.
 */

export const BACKDROP_VERT = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

export const BACKDROP_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec4 uCam;          // camX, camY, halfW, halfH
uniform float uTime;
uniform float uMaxDepth;
uniform float uMood;        // 0 = sunny day, 1 = rain/overcast, 2 = evening lantern dusk, 3 = warm night izakaya interior
uniform float uDanger;      // 0..1 combined pressure & urgent O2 pulse
uniform float uReduced;     // 0 = full animation, 1 = reduced motion
uniform int uColorblind;    // 0 none, 1 deuteranopia, 2 protanopia, 3 tritanopia

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float ridge(float x, float freq, float seed) {
  float sx = x * freq + seed;
  float i = floor(sx);
  float f = fract(sx);
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), f);
}

vec3 applyColorblind(vec3 c, int mode) {
  if (mode == 1) {
    return clamp(vec3(
      c.r * 0.625 + c.g * 0.375,
      c.r * 0.700 + c.g * 0.300,
      c.g * 0.300 + c.b * 0.700
    ), 0.0, 1.0);
  }
  if (mode == 2) {
    return clamp(vec3(
      c.r * 0.567 + c.g * 0.433,
      c.r * 0.558 + c.g * 0.442,
      c.g * 0.242 + c.b * 0.758
    ), 0.0, 1.0);
  }
  if (mode == 3) {
    return clamp(vec3(
      c.r * 0.950 + c.g * 0.050,
      c.g * 0.433 + c.b * 0.567,
      c.g * 0.475 + c.b * 0.525
    ), 0.0, 1.0);
  }
  return c;
}

void main() {
  float t = uReduced > 0.5 ? uTime * 0.12 : uTime;
  float worldX = uCam.x + (vUv.x * 2.0 - 1.0) * uCam.z;
  float worldY = uCam.y - (vUv.y * 2.0 - 1.0) * uCam.w;

  // Animated sea-surface wave contour centered near worldY = 0
  float wave = sin(worldX * 0.52 + t * 2.1) * 0.24
             + sin(worldX * 1.18 - t * 1.55) * 0.11
             + cos(worldX * 0.23 + t * 0.85) * 0.14;

  vec3 col;

  if (uMood >= 2.5) {
    // Warm lantern-lit coastal night izakaya interior with parallax twilight harbor view
    float pxFar = worldX - uCam.x * 0.56;
    float pxMid = worldX - uCam.x * 0.24;
    float lanternSpacing = 4.2;
    float cellIdx = floor((pxMid + lanternSpacing * 0.5) / lanternSpacing);
    float lx = mod(pxMid + lanternSpacing * 0.5, lanternSpacing) - lanternSpacing * 0.5;
    float sway = sin(t * 1.45 + cellIdx * 1.7) * 0.08;
    float ly = -3.45 + cos(lx * 0.72) * 0.14;
    vec2 lVec = vec2((lx - sway) * 1.28, (worldY - ly) * 0.92);
    float lDist = length(lVec);

    if (worldY < -4.25) {
      // Dark espresso cedar ceiling eaves and cross-rafters
      col = vec3(0.085, 0.045, 0.032);
      float rafter = smoothstep(0.18, 0.04, abs(fract(pxMid * 0.36 + 0.5) - 0.5));
      col = mix(col, vec3(0.15, 0.08, 0.05), rafter * 0.75);
      float eavesShadow = smoothstep(-6.4, -4.25, worldY);
      col *= 0.62 + 0.38 * eavesShadow;
    } else if (worldY < -0.95) {
      // Shoji lattice panels alternating with moonlit night harbor ocean windows
      float panelCoord = pxFar * 0.16;
      float panelFrac = fract(panelCoord);
      bool isWindow = panelFrac > 0.26 && panelFrac < 0.76;
      if (isWindow) {
        float wy = clamp((worldY + 4.25) / 3.3, 0.0, 1.0);
        if (wy < 0.62) {
          vec3 nightTop = vec3(0.035, 0.065, 0.155);
          vec3 nightHoriz = vec3(0.14, 0.21, 0.38);
          col = mix(nightTop, nightHoriz, pow(wy / 0.62, 0.85));
          // Twinkling distant harbor stars
          float starCell = hash11(floor(pxFar * 3.6) * 19.3 + floor(worldY * 3.6) * 41.7);
          if (starCell > 0.968) {
            float tw = 0.55 + 0.45 * sin(t * 3.2 + starCell * 90.0);
            col += vec3(0.95, 0.96, 1.0) * tw * 0.75;
          }
          // Glowing warm moon disc framing the center bay window
          vec2 moonPos = vec2(uCam.x * 0.44 + 1.8, -3.15);
          float md = length(vec2(worldX, worldY) - moonPos);
          col += vec3(1.0, 0.92, 0.74) * exp(-md * 1.15) * 0.48;
          col = mix(col, vec3(1.0, 0.96, 0.84), smoothstep(0.54, 0.38, md));
        } else {
          // Moonlit midnight sea shimmer rippling beyond the counter glass
          float sy = (wy - 0.62) / 0.38;
          col = mix(vec3(0.06, 0.16, 0.30), vec3(0.03, 0.09, 0.19), sy);
          float shimmerX = worldX - (uCam.x * 0.44 + 1.8);
          float ripple = sin(worldY * 26.0 - t * 3.4 + sin(worldX * 2.1)) * 0.5 + 0.5;
          col += vec3(0.98, 0.84, 0.56) * exp(-abs(shimmerX) * 0.68) * pow(ripple, 2.2) * 0.48;
        }
        // Subtle vertical kumiko window mullions
        float mullionX = smoothstep(0.035, 0.01, abs(fract(pxFar * 0.64) - 0.5));
        float mullionY = smoothstep(0.04, 0.012, abs(worldY + 2.18));
        col = mix(col, vec3(0.14, 0.075, 0.042), max(mullionX, mullionY) * 0.88);
      } else {
        // Warm illuminated rice-paper shoji wall panels
        float wy = clamp((worldY + 4.25) / 3.3, 0.0, 1.0);
        col = mix(vec3(0.42, 0.25, 0.13), vec3(0.28, 0.16, 0.085), wy);
        float paperGrain = ridge(pxFar * 2.4, 1.2, floor(worldY * 5.0)) * 0.04;
        col += vec3(paperGrain, paperGrain * 0.75, paperGrain * 0.4);
        float gx = smoothstep(0.06, 0.015, abs(fract(pxFar * 1.28) - 0.5));
        float gy = smoothstep(0.07, 0.018, abs(fract(worldY * 1.15) - 0.5));
        col = mix(col, vec3(0.16, 0.082, 0.042), max(gx, gy) * 0.84);
      }
      // Thick framing cedar pillars dividing panels
      float pillar = smoothstep(0.045, 0.015, abs(panelFrac - 0.26))
                   + smoothstep(0.045, 0.015, abs(panelFrac - 0.76));
      col = mix(col, vec3(0.15, 0.075, 0.038), clamp(pillar, 0.0, 1.0));
      // Fluttering indigo noren valance across upper eaves
      float norenBottom = -3.72 + sin(pxMid * 2.1 + t * 1.8) * 0.045;
      float norenSlit = step(0.06, fract(pxMid * 0.62));
      if (worldY < norenBottom && norenSlit > 0.5) {
        vec3 indigo = mix(vec3(0.09, 0.14, 0.30), vec3(0.15, 0.23, 0.44), smoothstep(-4.25, norenBottom, worldY));
        float hem = smoothstep(0.08, 0.02, norenBottom - worldY);
        col = mix(indigo, vec3(0.95, 0.84, 0.62), hem * 0.45);
      }
    } else if (worldY < 2.2) {
      // Cozy plastered amber-cedar kitchen backwall + backlit sake shelf ledge
      float by = clamp((worldY + 0.95) / 3.15, 0.0, 1.0);
      col = mix(vec3(0.25, 0.135, 0.074), vec3(0.155, 0.082, 0.044), by);
      float slat = sin(pxMid * 11.5) * 0.5 + 0.5;
      col *= 0.92 + 0.11 * slat;
      // Glowing recessed wall shelf strip with subtle warm amber indirect strip light
      float shelfGlow = exp(-abs(worldY + 0.38) * 6.5);
      col += vec3(0.46, 0.26, 0.09) * shelfGlow * 0.68;
      if (abs(worldY + 0.12) < 0.09) {
        col = vec3(0.13, 0.064, 0.032);
      }
      // Subtle top wooden beam trim separating windows from backwall
      if (worldY < -0.78) {
        col = vec3(0.16, 0.082, 0.042);
      }
    } else {
      // Rich varnished walnut plank floor catching flickering golden lantern pools
      float fy = clamp((worldY - 2.2) / 4.2, 0.0, 1.0);
      col = mix(vec3(0.125, 0.068, 0.038), vec3(0.068, 0.036, 0.020), fy);
      float plankY = smoothstep(0.06, 0.01, abs(fract(pow(fy, 0.78) * 6.2) - 0.5));
      float plankX = smoothstep(0.025, 0.005, abs(fract(worldX * 0.24 + floor(fy * 6.0) * 0.37) - 0.5));
      col *= 1.0 - max(plankY * 0.42, plankX * 0.28);
      // Warm glossy specular puddle directly below each hanging chochin lantern
      float sheen = exp(-pow((lx - sway * 0.5) * 0.78, 2.0)) * (0.24 + 0.05 * sin(t * 3.1 + cellIdx));
      col += vec3(0.88, 0.50, 0.18) * sheen * (1.0 - fy * 0.42);
    }

    // Horizontal lantern cord line draped gracefully beneath eaves
    float cordY = -4.08 + cos(lx * 0.72) * 0.16;
    col = mix(col, vec3(0.06, 0.03, 0.02), smoothstep(0.055, 0.015, abs(worldY - cordY)) * 0.85);

    // Wide atmospheric radial warm lantern glow bathing the whole izakaya
    float flicker = 0.94 + 0.06 * sin(t * 4.7 + cellIdx * 2.3);
    vec3 glowTint = uDanger > 0.01
      ? mix(vec3(1.0, 0.60, 0.22), vec3(1.0, 0.34, 0.20), uDanger * (0.5 + 0.5 * sin(t * 5.8)))
      : vec3(1.0, 0.62, 0.24);
    col += glowTint * exp(-lDist * 0.48) * 0.44 * flicker;
    col += vec3(1.0, 0.86, 0.52) * exp(-lDist * 1.45) * 0.40 * flicker;

    // Crisp ribbed vermilion-amber chochin paper lantern silhouette
    if (lDist < 0.46) {
      float rib = 0.88 + 0.12 * cos((worldY - ly) * 26.0);
      vec3 core = vec3(1.0, 0.94, 0.68);
      vec3 rim = mod(cellIdx, 2.0) < 1.0 ? vec3(0.94, 0.31, 0.14) : vec3(0.96, 0.56, 0.14);
      vec3 lCol = mix(core, rim, smoothstep(0.08, 0.44, lDist)) * rib * flicker;
      col = mix(col, lCol, smoothstep(0.46, 0.39, lDist));
    }
    // Lacquer wooden lantern end-caps
    bool capBand = abs(lx - sway) < 0.17 && (abs(worldY - (ly - 0.47)) < 0.065 || abs(worldY - (ly + 0.47)) < 0.065);
    if (capBand) {
      col = vec3(0.11, 0.05, 0.03);
    }

    // Warm intimate framing vignette (subtle crimson-amber rush tint during Last Spurt)
    vec2 centered = vUv * 2.0 - 1.0;
    float edge = smoothstep(0.62, 1.44, length(centered));
    col *= 1.0 - edge * 0.38;
    if (uDanger > 0.001) {
      float pulse = 0.55 + 0.45 * sin(uTime * 6.0);
      col = mix(col, vec3(0.82, 0.18, 0.14), edge * uDanger * pulse * 0.35);
    }
  } else if (worldY < wave) {
    // Above-water sunlit sky / dusk horizon
    float skyH = clamp((wave - worldY) / 11.5, 0.0, 1.0);
    vec3 dayHoriz = vec3(0.76, 0.95, 1.00);
    vec3 dayZenith = vec3(0.14, 0.58, 0.89);
    vec3 rainHoriz = vec3(0.55, 0.69, 0.78);
    vec3 rainZenith = vec3(0.20, 0.34, 0.48);
    vec3 duskHoriz = vec3(0.99, 0.57, 0.34);
    vec3 duskZenith = vec3(0.13, 0.17, 0.38);

    vec3 skyDay = mix(dayHoriz, dayZenith, pow(skyH, 0.78));
    vec3 skyRain = mix(rainHoriz, rainZenith, pow(skyH, 0.85));
    vec3 skyDusk = mix(duskHoriz, duskZenith, pow(skyH, 0.72));
    col = uMood < 1.0
      ? mix(skyDay, skyRain, clamp(uMood, 0.0, 1.0))
      : mix(skyRain, skyDusk, clamp(uMood - 1.0, 0.0, 1.0));

    // Warm sun / low evening lantern sun disc
    vec2 sunWorld = vec2(uCam.x * 0.85 + 9.5, uMood > 1.2 ? -2.2 : -6.2);
    float sd = length((vec2(worldX, worldY) - sunWorld) * vec2(0.72, 1.0));
    vec3 sunCol = uMood > 1.2 ? vec3(1.0, 0.78, 0.42) : vec3(1.0, 0.97, 0.82);
    col += sunCol * exp(-sd * 0.24) * (uMood > 0.6 && uMood < 1.3 ? 0.25 : 0.62);
    col = mix(col, sunCol, smoothstep(1.9, 1.35, sd) * (uMood > 0.6 && uMood < 1.3 ? 0.3 : 0.92));

    // Layered crisp drifting cloud banks
    float cBand = exp(-pow((worldY + 5.6) * 0.42, 2.0));
    float cNoise = ridge(worldX + t * 0.45, 0.14, 3.1) * 0.65 + ridge(worldX + t * 0.7, 0.31, 9.7) * 0.35;
    float cloudMask = smoothstep(0.56, 0.76, cNoise) * cBand;
    vec3 cloudCol = uMood > 1.2 ? vec3(1.0, 0.76, 0.60) : vec3(0.95, 0.99, 1.0);
    col = mix(col, cloudCol, cloudMask * 0.68);

    // Distant volcanic island silhouette hugging the horizon
    float isl = ridge(worldX * 0.18, 0.65, 17.4) * 2.4 + ridge(worldX * 0.42, 0.7, 2.3) * 0.8;
    float islMask = step(wave - isl * smoothstep(2.0, 18.0, abs(worldX - uCam.x * 0.8 + 4.0)), worldY);
    vec3 islCol = uMood > 1.2 ? vec3(0.18, 0.19, 0.34) : vec3(0.24, 0.54, 0.68);
    col = mix(col, islCol, islMask * 0.55);
  } else {
    // Beer-Lambert depth color grading spanning Shallows (0–50m), Medium (50–130m) & Depths (130–260m)
    float depth = max(0.0, worldY - wave);
    float dNorm = clamp(depth / max(1.0, uMaxDepth), 0.0, 1.0);

    vec3 cTop = uMood > 1.2 ? vec3(0.11, 0.38, 0.56) : vec3(0.28, 0.80, 0.90);
    vec3 cShallowBot = uMood > 1.2 ? vec3(0.04, 0.18, 0.37) : vec3(0.02, 0.46, 0.68);
    vec3 cMediumBot = vec3(0.02, 0.11, 0.28);
    vec3 cAbyss = vec3(0.005, 0.014, 0.045);

    col = depth < 50.0
      ? mix(cTop, cShallowBot, clamp(depth / 50.0, 0.0, 1.0))
      : depth < 130.0
        ? mix(cShallowBot, cMediumBot, clamp((depth - 50.0) / 80.0, 0.0, 1.0))
        : mix(cMediumBot, cAbyss, clamp((depth - 130.0) / max(40.0, uMaxDepth - 130.0), 0.0, 1.0));

    // Multi-plane parallax underwater cathedral walls & sunken coral ridges
    float pxFar = worldX - uCam.x * 0.72;
    float pyFar = worldY - uCam.y * 0.52;
    float farArch = ridge(pyFar, 0.16, 4.2) * 14.0 + 18.0;
    float farPillar = sin(pxFar * 0.11 + 0.7) * 0.5 + 0.5;
    float farMask = smoothstep(farArch - 1.5, farArch + 2.5, abs(pxFar))
                  + smoothstep(0.92, 0.98, farPillar * (0.45 + 0.55 * ridge(pyFar, 0.25, 11.0))) * 0.55;
    float farRidgeY = (uMaxDepth - 8.0) - ridge(pxFar, 0.12, 8.8) * 11.0;
    farMask = clamp(max(farMask, smoothstep(farRidgeY - 0.6, farRidgeY + 0.8, worldY)), 0.0, 1.0);
    col = mix(col, col * vec3(0.56, 0.72, 0.86) + vec3(0.0, 0.01, 0.028) * (1.0 - dNorm * 0.75), farMask * 0.52);

    float pxMid = worldX - uCam.x * 0.44;
    float pyMid = worldY - uCam.y * 0.26;
    float midWall = ridge(pyMid, 0.22, 21.5) * 9.5 + 22.0;
    float midMask = smoothstep(midWall - 0.8, midWall + 1.2, abs(pxMid));
    float midShelf = (uMaxDepth - 3.5) - ridge(pxMid, 0.19, 31.2) * 7.2 - ridge(pxMid, 0.58, 5.4) * 1.4;
    midMask = clamp(max(midMask, smoothstep(midShelf - 0.35, midShelf + 0.45, worldY)), 0.0, 1.0);
    col = mix(col, col * vec3(0.38, 0.56, 0.70) + vec3(0.003, 0.012, 0.025) * (1.0 - dNorm * 0.8), midMask * 0.68);

    // Animated slanting volumetric surface god-rays
    float slantX = worldX * 0.86 - depth * 0.38;
    float rayA = pow(max(0.0, sin(slantX * 0.52 + t * 0.58) * 0.5 + 0.5), 4.2);
    float rayB = pow(max(0.0, sin(slantX * 1.13 - t * 0.41 + 1.9) * 0.5 + 0.5), 5.5);
    float rayFade = exp(-depth * 0.046) * smoothstep(0.0, 0.9, depth);
    float sunAtten = uMood > 1.2 ? 0.32 : (uMood > 0.5 ? 0.48 : 1.0);
    vec3 rayCol = uMood > 1.2 ? vec3(0.95, 0.74, 0.56) : vec3(0.68, 0.98, 1.00);
    col += rayCol * (rayA * 0.26 + rayB * 0.20) * rayFade * sunAtten;

    // Gentle shimmering caustic interference lattice near the sunlit surface
    float caust1 = sin(worldX * 1.45 + depth * 0.65 + t * 2.2);
    float caust2 = sin(worldX * 1.92 - depth * 0.88 - t * 1.7 + 1.3);
    float caust = pow(clamp((caust1 * caust2) * 0.5 + 0.5, 0.0, 1.0), 6.0);
    col += vec3(0.55, 0.96, 1.0) * caust * exp(-depth * 0.095) * 0.30 * sunAtten;

    // Bright sea-foam & Snell's window underside rim
    float foam = exp(-depth * 3.8);
    col = mix(col, vec3(0.86, 0.99, 1.0), foam * 0.82);

    // Warm sandy reef seabed shimmer at worldMaxDepthMeters
    float sandLine = uMaxDepth - 0.9 + sin(worldX * 0.65) * 0.22;
    if (worldY > sandLine) {
      float st = clamp((worldY - sandLine) / 1.4, 0.0, 1.0);
      vec3 sandTop = vec3(0.70, 0.62, 0.42) * mix(0.65, 0.32, dNorm);
      vec3 sandBot = vec3(0.26, 0.22, 0.16);
      float ripple = sin(worldX * 3.8 + worldY * 6.0) * 0.04;
      col = mix(col, mix(sandTop, sandBot, st) + ripple, smoothstep(0.0, 0.35, st));
    }

    // Subtle deep-water edge vignette + danger pressure / low-O2 pulse
    vec2 centered = vUv * 2.0 - 1.0;
    float edge = smoothstep(0.52, 1.38, length(centered));
    col *= 1.0 - edge * mix(0.18, 0.48, dNorm);
    if (uDanger > 0.001) {
      float pulse = 0.62 + 0.38 * sin(uTime * 6.5);
      col = mix(col, vec3(0.88, 0.12, 0.18), edge * uDanger * pulse * 0.58);
    }
  }

  fragColor = vec4(applyColorblind(col, uColorblind), 1.0);
}
`;

export const SPRITE_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec2 aFx; // x: flash (-1 crimson .. 0 none .. +1 white), y: depthFogMix

uniform vec4 uCam; // camX, camY, invHalfW, invHalfH

out vec2 vUv;
out vec4 vColor;
out vec2 vFx;

void main() {
  float nx = (aPos.x - uCam.x) * uCam.z;
  float ny = -(aPos.y - uCam.y) * uCam.w;
  gl_Position = vec4(nx, ny, 0.0, 1.0);
  vUv = aUv;
  vColor = aColor;
  vFx = aFx;
}
`;

export const SPRITE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
in vec4 vColor;
in vec2 vFx;

uniform sampler2D uAtlas;
uniform vec3 uFogColor;
uniform int uColorblind;

out vec4 fragColor;

vec3 applyColorblind(vec3 c, int mode) {
  if (mode == 1) {
    return clamp(vec3(c.r * 0.625 + c.g * 0.375, c.r * 0.700 + c.g * 0.300, c.g * 0.300 + c.b * 0.700), 0.0, 1.0);
  }
  if (mode == 2) {
    return clamp(vec3(c.r * 0.567 + c.g * 0.433, c.r * 0.558 + c.g * 0.442, c.g * 0.242 + c.b * 0.758), 0.0, 1.0);
  }
  if (mode == 3) {
    return clamp(vec3(c.r * 0.950 + c.g * 0.050, c.g * 0.433 + c.b * 0.567, c.g * 0.475 + c.b * 0.525), 0.0, 1.0);
  }
  return c;
}

void main() {
  vec4 tex = texture(uAtlas, vUv);
  if (tex.a < 0.08) discard;
  vec3 rgb = tex.rgb * vColor.rgb;
  rgb = mix(rgb, uFogColor, clamp(vFx.y, 0.0, 0.72));
  if (vFx.x > 0.001) {
    rgb = mix(rgb, vec3(1.0, 0.99, 0.96), clamp(vFx.x, 0.0, 1.0));
  } else if (vFx.x < -0.001) {
    rgb = mix(rgb, vec3(1.0, 0.16, 0.22), clamp(-vFx.x, 0.0, 1.0));
  }
  fragColor = vec4(applyColorblind(rgb, uColorblind), tex.a * vColor.a);
}
`;

export const PRIM_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aLocal;
layout(location = 2) in vec4 aColor;
layout(location = 3) in float aMode; // 0 solid, 1 soft orb, 2 bubble ring, 3 slash crescent

uniform vec4 uCam;

out vec2 vLocal;
out vec4 vColor;
out float vMode;

void main() {
  float nx = (aPos.x - uCam.x) * uCam.z;
  float ny = -(aPos.y - uCam.y) * uCam.w;
  gl_Position = vec4(nx, ny, 0.0, 1.0);
  vLocal = aLocal;
  vColor = aColor;
  vMode = aMode;
}
`;

export const PRIM_FRAG = `#version 300 es
precision highp float;

in vec2 vLocal;
in vec4 vColor;
in float vMode;

out vec4 fragColor;

void main() {
  float a = vColor.a;
  vec3 rgb = vColor.rgb;
  if (vMode > 0.5 && vMode < 1.5) {
    float r = length(vLocal);
    if (r > 1.0) discard;
    a *= pow(1.0 - r, 1.85);
  } else if (vMode >= 1.5 && vMode < 2.5) {
    float r = length(vLocal);
    if (r > 1.0) discard;
    float rim = smoothstep(0.45, 0.92, r);
    float spec = smoothstep(0.36, 0.08, length(vLocal - vec2(-0.34, -0.34)));
    rgb = mix(rgb, vec3(1.0), spec * 0.95);
    a *= clamp(0.18 + rim * 0.72 + spec * 0.95, 0.0, 1.0);
  } else if (vMode >= 2.5) {
    float r = length(vLocal);
    float inner = length(vLocal - vec2(-0.28, 0.0));
    if (r > 1.0 || inner < 0.72 || vLocal.x < -0.1) discard;
    a *= smoothstep(1.0, 0.72, r);
  }
  if (a < 0.01) discard;
  fragColor = vec4(rgb, a);
}
`;
