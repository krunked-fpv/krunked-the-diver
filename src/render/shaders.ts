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
uniform float uMood;        // 0 = sunny day, 1 = rain/overcast, 2 = evening lantern dusk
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

  if (worldY < wave) {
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
    // Beer-Lambert depth color grading (Blue Hole Shallows 0m -> 50m)
    float depth = max(0.0, worldY - wave);
    float dNorm = clamp(depth / max(1.0, uMaxDepth), 0.0, 1.0);

    vec3 cTop = uMood > 1.2 ? vec3(0.11, 0.38, 0.56) : vec3(0.28, 0.80, 0.90);
    vec3 cMid = uMood > 1.2 ? vec3(0.04, 0.18, 0.37) : vec3(0.01, 0.52, 0.74);
    vec3 cDeep = vec3(0.015, 0.15, 0.37);
    vec3 cAbyss = vec3(0.01, 0.07, 0.20);

    col = dNorm < 0.42
      ? mix(cTop, cMid, dNorm / 0.42)
      : dNorm < 0.82
        ? mix(cMid, cDeep, (dNorm - 0.42) / 0.40)
        : mix(cDeep, cAbyss, (dNorm - 0.82) / 0.18);

    // Multi-plane parallax underwater cathedral walls & sunken coral ridges
    float pxFar = worldX - uCam.x * 0.72;
    float pyFar = worldY - uCam.y * 0.52;
    float farArch = ridge(pyFar, 0.16, 4.2) * 14.0 + 18.0;
    float farPillar = sin(pxFar * 0.11 + 0.7) * 0.5 + 0.5;
    float farMask = smoothstep(farArch - 1.5, farArch + 2.5, abs(pxFar))
                  + smoothstep(0.92, 0.98, farPillar * (0.45 + 0.55 * ridge(pyFar, 0.25, 11.0))) * 0.55;
    float farRidgeY = 42.0 - ridge(pxFar, 0.12, 8.8) * 11.0;
    farMask = clamp(max(farMask, smoothstep(farRidgeY - 0.6, farRidgeY + 0.8, worldY)), 0.0, 1.0);
    col = mix(col, col * vec3(0.56, 0.72, 0.86) + vec3(0.0, 0.02, 0.05), farMask * 0.52);

    float pxMid = worldX - uCam.x * 0.44;
    float pyMid = worldY - uCam.y * 0.26;
    float midWall = ridge(pyMid, 0.22, 21.5) * 9.5 + 22.0;
    float midMask = smoothstep(midWall - 0.8, midWall + 1.2, abs(pxMid));
    float midShelf = 46.5 - ridge(pxMid, 0.19, 31.2) * 7.2 - ridge(pxMid, 0.58, 5.4) * 1.4;
    midMask = clamp(max(midMask, smoothstep(midShelf - 0.35, midShelf + 0.45, worldY)), 0.0, 1.0);
    col = mix(col, col * vec3(0.38, 0.56, 0.70) + vec3(0.005, 0.025, 0.045), midMask * 0.68);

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
