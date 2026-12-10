/**
 * GLSL ES 3.00 2.5D pixel-diorama shader suite for Krunked the Diver.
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
uniform float uMood;        // 0 = sunny day, ~0.95 = rain/overcast, 2 = evening dusk, 3 = open-air seaside night izakaya
uniform float uDanger;      // 0..1 steady pressure / urgent O2 / last-spurt pulse
uniform float uHitPulse;    // 0..1 acute creature-bite crimson vignette pulse
uniform float uReduced;     // 0 = full animation, 1 = reduced motion
uniform int uColorblind;    // 0 none, 1 deuteranopia, 2 protanopia, 3 tritanopia
uniform vec2 uLampPos;      // diver headlamp emitter in world coordinates
uniform vec3 uLampDir;      // dirX, dirY, intensity (0..1)

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float ridge(float x, float freq, float seed) {
  float sx = x * freq + seed;
  float i = floor(sx);
  float f = fract(sx);
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), f);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Crisp ridged domain-warped caustic filament webbing (no oval polka-dots)
float causticWeb(vec2 p, float t) {
  vec2 q = p + vec2(sin(p.y * 1.35 + t * 1.15), cos(p.x * 1.2 - t * 0.92)) * 0.34;
  float a = abs(sin(q.x * 2.15 + q.y * 1.45 + t * 1.45));
  float b = abs(sin(q.x * 1.62 - q.y * 2.38 - t * 1.18 + 1.2));
  float c = abs(sin((q.x - q.y) * 2.75 + t * 0.85 + 2.4));
  float net1 = pow(1.0 - min(a, b), 4.6);
  float net2 = pow(1.0 - min(b, c), 5.2);
  return clamp(net1 * 0.72 + net2 * 0.56, 0.0, 1.0);
}

// Stepped vertical-walled limestone karst tower elevation
float karstProfile(float x, float freq, float seed) {
  float raw = ridge(x, freq, seed) * 0.65 + ridge(x, freq * 2.35, seed + 7.1) * 0.35;
  float stepped = floor(raw * 4.2) / 4.2 + smoothstep(0.55, 0.96, fract(raw * 4.2)) / 4.2;
  return stepped;
}

// Sculpted palm tree silhouette (curved trunk + 6 arched swaying fronds)
float palmMask(vec2 p, vec2 base, float h, float lean, float t) {
  vec2 d = p - base;
  float up = -d.y; // worldY increases downward
  if (up < -0.15 || up > h * 1.55 || abs(d.x - lean * 0.65) > h * 1.25) return 0.0;
  float m = 0.0;
  float sway = sin(t * 1.45 + base.x * 0.7) * 0.075 * h;
  if (up >= 0.0 && up <= h) {
    float u = up / h;
    float curveX = lean * u * u + sway * u * u;
    float trunkW = mix(0.115, 0.048, u) * h * 0.42;
    m = max(m, smoothstep(trunkW + 0.035, trunkW - 0.015, abs(d.x - curveX)));
  }
  vec2 crown = base + vec2(lean + sway, -h);
  vec2 cp = p - crown;
  float rad = length(cp);
  float maxLen = h * 0.68;
  if (rad < maxLen) {
    float ang = atan(-cp.y, cp.x);
    for (int i = 0; i < 6; i++) {
      float fi = float(i);
      float baseAng = -0.32 + fi * 0.54 + (fi > 2.5 ? 0.28 : 0.0);
      float targetAng = fi < 3.0 ? mix(0.12, 1.18, fi / 2.0) : mix(1.96, 3.02, (fi - 3.0) / 2.0);
      float side = fi < 3.0 ? 1.0 : -1.0;
      float frondSway = sin(t * 1.85 + fi * 1.3 + base.x) * 0.07;
      float droop = (rad / maxLen) * 0.68 * side;
      float fa = targetAng - droop + frondSway;
      float da = abs(atan(sin(ang - fa), cos(ang - fa)));
      float taper = smoothstep(1.0, 0.08, rad / maxLen) * smoothstep(0.0, 0.16, rad / maxLen);
      float leafW = 0.24 * taper;
      float notch = 0.82 + 0.18 * sin(rad * 14.0 + baseAng * 3.0);
      m = max(m, smoothstep(leafW * notch + 0.05, leafW * notch - 0.02, da));
    }
    m = max(m, smoothstep(h * 0.12, h * 0.05, rad));
  }
  return m;
}

// Sharp pinpoint twinkling night star field (never blocky square pixels)
vec3 starField(vec2 p, float scale, float density, float t) {
  vec2 gp = p * scale;
  vec2 id = floor(gp);
  vec2 gv = fract(gp);
  float rnd = hash21(id);
  if (rnd < density) return vec3(0.0);
  vec2 off = vec2(hash21(id + 17.3), hash21(id + 43.9)) * 0.66 + 0.17;
  float d = length(gv - off);
  float core = smoothstep(0.095, 0.015, d);
  float halo = exp(-d * 10.5) * 0.34;
  float tw = 0.58 + 0.42 * sin(t * (2.1 + fract(rnd * 19.7) * 3.2) + rnd * 95.0);
  float temp = fract(rnd * 71.3);
  vec3 tint = temp < 0.33
    ? vec3(0.76, 0.89, 1.0)
    : temp < 0.72
      ? vec3(0.97, 0.98, 1.0)
      : vec3(1.0, 0.91, 0.74);
  return tint * (core + halo) * tw;
}

// Soft stepped 2.5D underwater canyon wall profile + top horizontal ledge highlight mask
vec2 canyonPlane(float px, float py, float halfGap, float freqY, float seed, float stepSize) {
  float sy = floor(py / stepSize) * stepSize;
  float fy = fract(py / stepSize);
  float nCur = ridge(sy, freqY, seed) * 0.68 + ridge(sy, freqY * 2.1, seed + 13.7) * 0.32;
  float nAbove = ridge(sy - stepSize, freqY, seed) * 0.68 + ridge(sy - stepSize, freqY * 2.1, seed + 13.7) * 0.32;
  float bevel = smoothstep(0.0, 0.16, fy);
  float wallX = halfGap + mix(nAbove, nCur, bevel) * 6.8;
  float edgeX = abs(px) - wallX;
  float inside = smoothstep(-0.32, 0.28, edgeX);
  // Exposed horizontal step terrace facing upward toward sunlight
  float stepOut = max(0.0, nAbove - nCur);
  float topLip = inside * smoothstep(0.28, 0.02, fy) * smoothstep(0.02, 0.16, stepOut + smoothstep(-0.3, 1.6, edgeX) * 0.08);
  return vec2(inside, topLip);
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
  float wave = sin(worldX * 0.48 + t * 2.0) * 0.20
             + sin(worldX * 1.15 - t * 1.48) * 0.09
             + cos(worldX * 0.22 + t * 0.82) * 0.11;

  vec3 col;

  if (uMood >= 2.5) {
    // =========================================================================
    // OPEN-AIR SEASIDE NIGHT IZAKAYA (panoramic moonlit indigo bay & lanterns)
    // =========================================================================
    float pxSky = worldX - uCam.x * 0.78;
    float pxBay = worldX - uCam.x * 0.62;
    float pxMid = worldX - uCam.x * 0.22;

    float lanternSpacing = 4.35;
    float cellIdx = floor((pxMid + lanternSpacing * 0.5) / lanternSpacing);
    float lx = mod(pxMid + lanternSpacing * 0.5, lanternSpacing) - lanternSpacing * 0.5;
    float sway = sin(t * 1.38 + cellIdx * 1.75) * 0.065;
    float sag = (1.0 - cos((lx / (lanternSpacing * 0.5)) * 1.15)) * 0.24;
    float cordY = -4.02 + sag;
    float ly = -3.44 + sag * 0.55;
    vec2 lVec = vec2((lx - sway) * 1.34, (worldY - ly) * 0.94);
    float lDist = length(lVec);
    float flicker = 0.94 + 0.06 * sin(t * 4.4 + cellIdx * 2.41);

    float horizonY = -1.16;
    vec2 moonPos = vec2(uCam.x * 0.72 + 2.85, -2.95);

    if (worldY < -4.08) {
      // Dark roasted-cedar overhanging veranda ceiling with exposed cross-rafters
      col = vec3(0.065, 0.036, 0.026);
      float rafterPos = fract(pxMid * 0.42 + 0.5) - 0.5;
      float rafter = smoothstep(0.17, 0.05, abs(rafterPos));
      float rafterRim = smoothstep(0.05, 0.0, abs(rafterPos - 0.11));
      col = mix(col, vec3(0.135, 0.072, 0.044), rafter * 0.85);
      col += vec3(0.22, 0.12, 0.05) * rafterRim * 0.45;
      // Subtle board planks across underside of overhang
      float slat = smoothstep(0.08, 0.01, abs(fract(worldY * 2.8) - 0.5));
      col *= 1.0 - slat * 0.34;
      float depthShade = smoothstep(-6.35, -4.08, worldY);
      col *= 0.48 + 0.52 * depthShade;
      // Warm upward indirect amber light bounce from hanging paper lanterns
      float upBounce = exp(-abs(lx) * 0.72) * smoothstep(-5.8, -4.1, worldY) * flicker;
      col += vec3(0.58, 0.29, 0.10) * upBounce * 0.46;
      // Sturdy horizontal cedar fascia lintel beam directly above opening
      if (worldY > -4.34) {
        float by = (worldY + 4.34) / 0.26;
        col = mix(vec3(0.12, 0.062, 0.036), vec3(0.075, 0.038, 0.022), by);
        col += vec3(0.42, 0.23, 0.09) * smoothstep(0.76, 1.0, by) * (0.45 + 0.55 * exp(-abs(lx) * 0.8));
      }
    } else if (worldY < 0.62) {
      // Sweeping open-air ocean bay panorama
      if (worldY < horizonY) {
        float sy = clamp((worldY + 4.08) / (horizonY + 4.08), 0.0, 1.0);
        vec3 skyZenith = vec3(0.015, 0.034, 0.108);
        vec3 skyMid = vec3(0.042, 0.088, 0.218);
        vec3 skyHoriz = vec3(0.118, 0.198, 0.372);
        col = sy < 0.55
          ? mix(skyZenith, skyMid, sy / 0.55)
          : mix(skyMid, skyHoriz, pow((sy - 0.55) / 0.45, 0.85));
        // Subtle warm golden skyglow resting along distant populated coastline
        float coastalWarm = exp(-pow((worldY - horizonY) * 2.2, 2.0)) * (0.42 + 0.58 * smoothstep(1.5, 9.5, abs(pxBay)));
        col += vec3(0.24, 0.15, 0.09) * coastalWarm * 0.48;

        // Crisp multi-scale pinpoint twinkling night stars
        float starFade = smoothstep(0.96, 0.18, sy);
        col += starField(vec2(pxSky, worldY), 1.55, 0.905, t) * starFade * 1.05;
        col += starField(vec2(pxSky + 11.4, worldY - 3.7), 3.1, 0.935, t * 1.15) * starFade * 0.68;

        // Drifting moonlit wispy cirrus clouds
        float cloudBand = exp(-pow((worldY + 2.68) * 1.35, 2.0));
        float cn = vnoise(vec2(pxSky * 0.48 + t * 0.055, worldY * 2.6)) * 0.65
                 + vnoise(vec2(pxSky * 1.15 + t * 0.09, worldY * 5.2)) * 0.35;
        float cm = smoothstep(0.56, 0.80, cn) * cloudBand;
        float moonProx = exp(-length(vec2(worldX - moonPos.x, (worldY - moonPos.y) * 1.4)) * 0.32);
        vec3 nightCloud = mix(vec3(0.12, 0.20, 0.36), vec3(0.68, 0.74, 0.84), moonProx * 0.85);
        col = mix(col, nightCloud, cm * 0.44);

        // Luminous warm-cream moon disc & silvery-indigo atmospheric halo
        float md = length(vec2(worldX, worldY) - moonPos);
        col += vec3(0.45, 0.62, 0.92) * exp(-md * 0.48) * 0.36;
        col += vec3(1.0, 0.93, 0.76) * exp(-md * 1.42) * 0.54;
        if (md < 0.58) {
          float mare = vnoise((vec2(worldX, worldY) - moonPos) * 5.2 + 2.1);
          vec3 moonFace = mix(vec3(1.0, 0.97, 0.88), vec3(0.84, 0.80, 0.70), smoothstep(0.46, 0.78, mare) * 0.42);
          col = mix(col, moonFace, smoothstep(0.58, 0.48, md));
        }

        // Far layered hazy dark mountain/island ridge hugging horizon
        float farH = (0.28 + ridge(pxSky, 0.16, 4.7) * 0.78 + ridge(pxSky, 0.42, 12.1) * 0.24)
                   * (0.36 + 0.64 * smoothstep(0.8, 8.8, abs(pxSky - 1.2)));
        if (worldY > horizonY - farH) {
          col = mix(vec3(0.052, 0.088, 0.185), vec3(0.032, 0.056, 0.128), smoothstep(horizonY - farH, horizonY, worldY));
        }

        // Near dark coastal karst headland silhouettes framing left & right bay arms
        float leftArm = smoothstep(-0.6, -5.8, pxBay) * (0.48 + karstProfile(pxBay, 0.24, 9.2) * 1.48);
        float rightArm = smoothstep(2.2, 7.6, pxBay) * (0.42 + karstProfile(pxBay, 0.26, 21.4) * 1.32);
        float midIsle = exp(-pow((pxBay + 0.1) * 0.42, 2.0)) * (0.22 + ridge(pxBay, 0.85, 3.3) * 0.22);
        float coastH = max(max(leftArm, rightArm), midIsle);
        if (worldY > horizonY - coastH) {
          float rimLit = smoothstep(0.09, 0.0, worldY - (horizonY - coastH)) * exp(-abs(worldX - moonPos.x) * 0.18);
          col = vec3(0.020, 0.034, 0.082) + vec3(0.24, 0.34, 0.54) * rimLit * 0.55;
        }

        // Tiny glowing warm golden/amber distant harbor village lights along shoreline
        float lightBand = smoothstep(0.19, 0.03, abs(worldY - (horizonY - 0.065)));
        if (lightBand > 0.01 && coastH > 0.14) {
          float hCell = floor(pxBay * 3.8);
          float hFrac = fract(pxBay * 3.8);
          float hRnd = hash11(hCell * 13.7 + 5.1);
          if (hRnd > 0.48) {
            float hx = 0.25 + fract(hRnd * 17.3) * 0.5;
            float hy = horizonY - 0.035 - fract(hRnd * 29.1) * min(0.16, coastH * 0.32);
            float hd = length(vec2((hFrac - hx) / 3.8, worldY - hy));
            float hTw = 0.74 + 0.26 * sin(t * (2.4 + hRnd * 3.0) + hCell * 4.2);
            vec3 hCol = hRnd > 0.86
              ? vec3(1.0, 0.54, 0.28)
              : hRnd > 0.66
                ? vec3(1.0, 0.80, 0.38)
                : vec3(1.0, 0.92, 0.66);
            col += hCol * (smoothstep(0.055, 0.012, hd) * 1.15 + exp(-hd * 16.0) * 0.55) * hTw;
          }
        }
      } else {
        // Moonlit indigo ocean bay rippling smoothly below the horizon
        float wy = clamp((worldY - horizonY) / (0.62 - horizonY), 0.0, 1.0);
        float persp = 1.0 / (0.16 + wy * 0.84);
        col = mix(vec3(0.058, 0.132, 0.288), vec3(0.016, 0.044, 0.118), pow(wy, 0.68));
        // Dark mirrored silhouettes of flanking coastal headlands on water surface
        float coastDark = max(smoothstep(-0.6, -5.6, pxBay), smoothstep(2.2, 7.4, pxBay)) * (1.0 - wy * 0.55);
        col *= 1.0 - coastDark * 0.42;

        // Perspective-foreshortened gentle night swell highlight strokes
        float rip1 = sin(persp * 9.5 - t * 2.1 + sin(pxBay * 1.65 + t * 0.6) * 1.4);
        float rip2 = sin(persp * 17.0 - t * 2.9 - cos(pxBay * 2.9 - t * 0.45) * 1.1);
        float waveSpark = pow(clamp((rip1 * 0.58 + rip2 * 0.42) * 0.5 + 0.5, 0.0, 1.0), 4.2);
        col += vec3(0.18, 0.34, 0.58) * waveSpark * (0.24 + 0.32 * (1.0 - wy));

        // Shimmering wide silver-gold moonlight glitter pathway trailing across bay
        float mOff = worldX - moonPos.x + sin(persp * 5.2 + t * 1.8) * (0.08 + wy * 0.26);
        float mWidth = 0.52 + wy * 1.45;
        float mPath = exp(-pow(mOff / mWidth, 2.0));
        float mGlint = pow(clamp(rip1 * 0.5 + 0.5, 0.0, 1.0), 2.6) * 0.72 + waveSpark * 0.85;
        col += vec3(0.98, 0.91, 0.70) * mPath * mGlint * (0.58 + 0.35 * (1.0 - wy));
        col += vec3(0.68, 0.78, 0.96) * mPath * 0.14;

        // Vertical trembling golden amber reflections from distant harbor lights
        float hCell = floor((pxBay + sin(persp * 7.5 + t * 2.2) * 0.045) * 3.8);
        float hRnd = hash11(hCell * 13.7 + 5.1);
        float hasCoast = max(smoothstep(-0.8, -4.2, pxBay), smoothstep(2.4, 5.8, pxBay));
        if (hRnd > 0.52 && hasCoast > 0.05) {
          float hFrac = fract((pxBay + sin(persp * 7.5 + t * 2.2) * 0.045) * 3.8);
          float hx = 0.25 + fract(hRnd * 17.3) * 0.5;
          float streak = exp(-abs(hFrac - hx) * 7.5) * exp(-wy * (2.6 + (1.0 - hRnd) * 2.8));
          float hRip = 0.48 + 0.52 * sin(persp * 14.0 - t * 3.2 + hCell * 3.1);
          vec3 rCol = hRnd > 0.84 ? vec3(1.0, 0.52, 0.24) : vec3(1.0, 0.80, 0.36);
          col += rCol * streak * hRip * hasCoast * 0.62;
        }

        // Crisp subtle silver horizon kiss line
        col += vec3(0.42, 0.58, 0.84) * exp(-wy * 28.0) * 0.32;
      }

      // Low open-air slatted cedar veranda safety balustrade just above bar back edge
      if (worldY > -0.02) {
        bool topRail = worldY < 0.11;
        bool lowRail = worldY > 0.46;
        float spindle = smoothstep(0.085, 0.03, abs(fract(pxMid * 1.45) - 0.5));
        if (topRail || lowRail || spindle > 0.01) {
          float mRail = (topRail || lowRail) ? 1.0 : spindle;
          vec3 railCol = topRail
            ? vec3(0.24, 0.13, 0.07) + vec3(0.30, 0.17, 0.06) * smoothstep(0.11, -0.02, worldY)
            : vec3(0.13, 0.068, 0.038);
          col = mix(col, railCol, mRail * 0.94);
        }
      }

      // Slender dark-cedar structural veranda posts spaced widely to preserve open bay vista
      float postDist = min(abs(pxMid + 11.4), min(abs(pxMid + 3.65), min(abs(pxMid - 7.35), abs(pxMid - 11.65))));
      if (postDist < 0.24) {
        float pxShade = postDist / 0.24;
        vec3 postCol = mix(vec3(0.19, 0.10, 0.055), vec3(0.075, 0.038, 0.022), pxShade);
        // Warm amber edge highlight facing nearest lantern
        postCol += vec3(0.32, 0.17, 0.06) * smoothstep(0.55, 0.98, pxShade) * 0.55;
        col = mix(col, postCol, smoothstep(0.24, 0.19, postDist));
      }

      // Fluttering deep-indigo coastal noren valance curtains tucking beneath top beam
      float norenBottom = -3.60 + sin(pxMid * 2.0 + t * 1.65) * 0.04;
      float norenCell = fract(pxMid * 0.56);
      float norenSlit = step(0.065, norenCell);
      if (worldY < norenBottom && norenSlit > 0.5) {
        float ny = smoothstep(-4.08, norenBottom, worldY);
        vec3 indigo = mix(vec3(0.075, 0.125, 0.275), vec3(0.135, 0.215, 0.425), ny);
        float hem = smoothstep(0.075, 0.015, norenBottom - worldY);
        float stripe = smoothstep(0.045, 0.012, abs(ny - 0.72 + sin(norenCell * 6.283) * 0.06));
        indigo = mix(indigo, vec3(0.95, 0.86, 0.66), max(hem * 0.46, stripe * 0.28));
        col = mix(col, indigo, smoothstep(norenBottom + 0.03, norenBottom - 0.02, worldY));
      }
    } else if (worldY < 2.42) {
      // Cozy deep cedar structural recess behind the varnished bar counter
      float by = clamp((worldY - 0.62) / 1.8, 0.0, 1.0);
      col = mix(vec3(0.19, 0.102, 0.052), vec3(0.095, 0.048, 0.025), by);
    } else {
      // Rich varnished walnut plank walkway floor reflecting glowing golden lantern pools
      float fy = clamp((worldY - 2.42) / 3.7, 0.0, 1.0);
      col = mix(vec3(0.145, 0.078, 0.042), vec3(0.062, 0.032, 0.018), pow(fy, 0.82));
      float rowCoord = pow(fy, 0.76) * 6.4;
      float rowId = floor(rowCoord);
      float grain = (vnoise(vec2(worldX * 2.8 + rowId * 7.1, rowCoord * 5.0)) - 0.5) * 0.026;
      col += vec3(grain, grain * 0.68, grain * 0.35);
      float plankY = smoothstep(0.055, 0.01, abs(fract(rowCoord) - 0.5));
      float plankX = smoothstep(0.022, 0.004, abs(fract(worldX * 0.26 + rowId * 0.39) - 0.5));
      col *= 1.0 - max(plankY * 0.48, plankX * 0.30);
      // Warm glossy specular puddle mirrored below every hanging lantern
      float sheen = exp(-pow((lx - sway * 0.5) * 0.72, 2.0)) * (0.28 + 0.05 * sin(t * 2.9 + cellIdx)) * flicker;
      col += vec3(0.95, 0.56, 0.20) * sheen * (1.0 - fy * 0.38);
      // Faint cool moonlight glint sliding between warm amber floor puddles
      float moonSpill = exp(-pow((worldX - moonPos.x) * 0.28, 2.0)) * (0.065 * (1.0 - fy * 0.45));
      col += vec3(0.32, 0.48, 0.78) * moonSpill;
    }

    // Draped braided lantern festoon cord line & short vertical drop wire
    col = mix(col, vec3(0.045, 0.022, 0.015), smoothstep(0.05, 0.014, abs(worldY - cordY)) * 0.9);
    if (worldY > cordY && worldY < ly - 0.44) {
      col = mix(col, vec3(0.05, 0.025, 0.018), smoothstep(0.035, 0.01, abs(lx - sway * 0.5)) * 0.88);
    }

    // Lush warm radial amber pools emitted by hanging paper chochin lanterns
    vec3 glowTint = uDanger > 0.01
      ? mix(vec3(1.0, 0.58, 0.20), vec3(1.0, 0.32, 0.18), uDanger * (0.5 + 0.5 * sin(t * 5.8)))
      : vec3(1.0, 0.60, 0.22);
    col += glowTint * exp(-lDist * 0.45) * 0.40 * flicker;
    col += vec3(1.0, 0.85, 0.48) * exp(-lDist * 1.48) * 0.44 * flicker;

    // Crisp ribbed vermilion-red & golden-amber chochin paper lantern bodies
    if (lDist < 0.47) {
      float rib = 0.86 + 0.14 * cos((worldY - ly) * 28.0);
      vec3 core = vec3(1.0, 0.96, 0.76);
      vec3 rim = mod(abs(cellIdx), 2.0) < 1.0 ? vec3(0.96, 0.28, 0.12) : vec3(0.98, 0.56, 0.12);
      vec3 lCol = mix(core, rim, smoothstep(0.08, 0.43, lDist)) * rib * flicker;
      col = mix(col, lCol, smoothstep(0.47, 0.39, lDist));
    }
    // Lacquer dark timber end-caps & delicate swaying crimson-gold bottom tassel
    bool capBand = abs(lx - sway) < 0.175 && (abs(worldY - (ly - 0.48)) < 0.062 || abs(worldY - (ly + 0.48)) < 0.062);
    if (capBand) {
      col = vec3(0.09, 0.04, 0.025);
    }
    if (worldY > ly + 0.53 && worldY < ly + 0.84) {
      float tu = (worldY - (ly + 0.53)) / 0.31;
      float tx = lx - sway * (1.0 + tu * 0.65);
      col = mix(col, vec3(0.92, 0.42, 0.16), smoothstep(0.036, 0.01, abs(tx)) * (1.0 - tu * 0.25) * 0.85);
    }

    // Subtle cozy framing vignette + gentle Last Spurt amber-crimson edge pulse
    vec2 centered = vUv * 2.0 - 1.0;
    float edge = smoothstep(0.68, 1.46, length(centered));
    col *= 1.0 - edge * 0.34;
    if (uDanger > 0.001) {
      float pulse = 0.55 + 0.45 * sin(uTime * 6.0);
      col = mix(col, vec3(0.84, 0.18, 0.14), edge * uDanger * pulse * 0.32);
    }
  } else if (worldY < wave) {
    // =========================================================================
    // TROPICAL SURFACE & BOAT HORIZON (cyan-to-sunburst sky, karst cliffs, palms, shack)
    // =========================================================================
    float skyH = clamp((wave - worldY) / 9.2, 0.0, 1.0);
    float pxFar = worldX - uCam.x * 0.78;
    float pxMid = worldX - uCam.x * 0.64;
    float pxNear = worldX - uCam.x * 0.48;
    vec2 sunWorld = vec2(uCam.x * 0.84 + 6.9, uMood > 1.2 ? -1.45 : -3.55);
    float sunLat = exp(-pow((worldX - sunWorld.x) * 0.095, 2.0));

    // Lush rich tropical azure -> turquoise -> warm sunlit apricot-cream horizon (kills flat white sky!)
    vec3 dayZenith = vec3(0.05, 0.42, 0.82);
    vec3 dayMid = vec3(0.17, 0.74, 0.93);
    vec3 dayHorizCool = vec3(0.56, 0.92, 0.94);
    vec3 dayHorizWarm = vec3(1.00, 0.91, 0.68);
    vec3 dayHoriz = mix(dayHorizCool, dayHorizWarm, 0.45 + 0.55 * sunLat);
    vec3 skyDay = skyH < 0.38
      ? mix(dayHoriz, dayMid, smoothstep(0.0, 0.38, skyH))
      : mix(dayMid, dayZenith, pow((skyH - 0.38) / 0.62, 0.86));

    vec3 rainHoriz = vec3(0.48, 0.66, 0.76);
    vec3 rainZenith = vec3(0.16, 0.31, 0.46);
    vec3 skyRain = mix(rainHoriz, rainZenith, pow(skyH, 0.82));

    vec3 duskHoriz = vec3(1.00, 0.54, 0.28);
    vec3 duskMid = vec3(0.76, 0.36, 0.48);
    vec3 duskZenith = vec3(0.11, 0.16, 0.39);
    vec3 skyDusk = skyH < 0.42
      ? mix(duskHoriz, duskMid, skyH / 0.42)
      : mix(duskMid, duskZenith, (skyH - 0.42) / 0.58);

    col = uMood < 1.0
      ? mix(skyDay, skyRain, clamp(uMood, 0.0, 1.0))
      : mix(skyRain, skyDusk, clamp(uMood - 1.0, 0.0, 1.0));

    // Soft radial sunburst flare near horizon + delicate fanning diagonal sun rays
    vec2 sVec = vec2(worldX, worldY) - sunWorld;
    float sd = length(sVec * vec2(0.84, 1.0));
    float sAng = atan(sVec.y, sVec.x);
    float sBurst = pow(0.5 + 0.5 * sin(sAng * 10.0 + t * 0.24), 4.0) * 0.6
                 + pow(0.5 + 0.5 * sin(sAng * 6.0 - t * 0.16 + 1.1), 3.0) * 0.4;
    float sunVis = uMood > 0.6 && uMood < 1.3 ? 0.28 : 1.0;
    vec3 sunGlow = uMood > 1.2 ? vec3(1.0, 0.68, 0.30) : vec3(1.0, 0.90, 0.58);
    vec3 sunCore = uMood > 1.2 ? vec3(1.0, 0.90, 0.62) : vec3(1.0, 0.98, 0.86);
    col += sunGlow * exp(-sd * 0.16) * 0.42 * sunVis;
    col += sunGlow * exp(-sd * 0.42) * 0.48 * sunVis;
    col += sunCore * sBurst * exp(-sd * 0.26) * 0.22 * sunVis;
    // Subtle crisp horizon anamorphic sunburst streak
    float horizFlare = exp(-abs(sVec.y) * 1.65) * exp(-abs(sVec.x) * 0.14) * 0.24 * sunVis;
    col += sunCore * horizFlare;
    col = mix(col, sunCore, smoothstep(1.38, 1.06, sd) * (uMood > 0.6 && uMood < 1.3 ? 0.35 : 0.96));

    // Sculpted wide layered tropical cumulus cloud banks (warm sunlit pillow tops, soft aqua bases)
    float cx1 = pxFar * 0.42 + t * 0.08;
    float cBank1 = exp(-pow((pxFar + 4.2) * 0.24, 2.0)) * 0.95
                 + exp(-pow((pxFar + 0.4) * 0.22, 2.0)) * 0.78
                 + exp(-pow((pxFar - 3.6) * 0.28, 2.0)) * 0.62;
    float cDome1 = sin(cx1 * 3.1) * 0.22 + sin(cx1 * 6.4 + 1.4) * 0.14 + ridge(pxFar + t * 0.18, 0.55, 2.7) * 0.44;
    float cBaseY1 = -4.28 + ridge(pxFar + t * 0.18, 0.18, 15.2) * 0.18;
    float cHeight1 = max(0.0, (cBank1 * 0.68 + cDome1 * 0.56 - 0.34)) * 1.48;
    float cTopY1 = cBaseY1 - cHeight1;
    float cMask1 = smoothstep(cTopY1 - 0.14, cTopY1 + 0.16, worldY)
                 * smoothstep(cBaseY1 + 0.10, cBaseY1 - 0.14, worldY)
                 * smoothstep(0.08, 0.38, cHeight1);
    float cShade1 = clamp((worldY - cTopY1) / max(0.28, cBaseY1 - cTopY1), 0.0, 1.0);
    vec3 clTop = uMood > 1.2 ? vec3(1.0, 0.86, 0.68) : vec3(1.0, 0.99, 0.95);
    vec3 clBot = uMood > 1.2 ? vec3(0.58, 0.34, 0.48) : mix(vec3(0.56, 0.86, 0.95), vec3(0.96, 0.86, 0.72), sunLat * 0.58);
    col = mix(col, mix(clTop, clBot, smoothstep(0.26, 0.94, cShade1)), cMask1 * 0.84);

    // Lower delicate horizontal horizon cumulus wisps tucking behind karst towers
    float cBank2 = exp(-pow((pxFar + 6.4) * 0.22, 2.0)) * 0.85
                 + exp(-pow((pxFar - 2.1) * 0.19, 2.0)) * 0.76
                 + exp(-pow((pxFar - 8.2) * 0.24, 2.0)) * 0.70;
    float cDome2 = ridge(pxFar - t * 0.14, 0.48, 31.4) * 0.52 + ridge(pxFar, 1.05, 4.1) * 0.28;
    float cBaseY2 = -2.28 + ridge(pxFar - t * 0.14, 0.22, 9.8) * 0.12;
    float cHeight2 = max(0.0, (cBank2 * 0.62 + cDome2 * 0.48 - 0.36)) * 0.92;
    float cMask2 = smoothstep(cBaseY2 - cHeight2 - 0.12, cBaseY2 - cHeight2 + 0.14, worldY)
                 * smoothstep(cBaseY2 + 0.09, cBaseY2 - 0.10, worldY)
                 * smoothstep(0.05, 0.24, cHeight2);
    col = mix(col, mix(clTop, clBot, 0.34), cMask2 * 0.58);

    vec3 mistCol = uMood > 1.2
      ? vec3(0.92, 0.56, 0.40)
      : mix(vec3(0.62, 0.92, 0.94), vec3(0.99, 0.92, 0.76), 0.38 + 0.48 * sunLat);

    // Layer 1: Far mist-softened limestone karst sea-stacks hugging the distant horizon
    float farEnv = smoothstep(2.6, 8.2, abs(pxFar - 0.5)) * 0.85 + exp(-pow((pxFar + 4.8) * 0.58, 2.0)) * 0.52;
    float farKarst = karstProfile(pxFar, 0.28, 17.3) * 3.15 * farEnv;
    if (worldY > wave - farKarst) {
      float hNorm = clamp((wave - worldY) / max(0.3, farKarst), 0.0, 1.0);
      vec3 kFar = uMood > 1.2 ? vec3(0.28, 0.25, 0.44) : vec3(0.28, 0.64, 0.76);
      float striation = ridge(pxFar, 2.6, 3.4) * 0.08;
      kFar = mix(mistCol, kFar + striation, smoothstep(0.0, 0.72, hNorm) * 0.78);
      col = mix(col, kFar, smoothstep(wave - farKarst - 0.08, wave - farKarst + 0.08, worldY));
    }

    // Layer 2: Mid flanking stepped karst limestone headlands (left & right of the trawler)
    float midLeft = smoothstep(-4.8, -9.6, pxMid) * (1.85 + karstProfile(pxMid, 0.31, 6.4) * 3.65);
    float midRight = smoothstep(5.2, 9.8, pxMid) * (1.65 + karstProfile(pxMid, 0.33, 24.8) * 3.55);
    float midKarst = max(midLeft, midRight);
    if (worldY > wave - midKarst) {
      float hFromTop = worldY - (wave - midKarst);
      float hFromSea = max(0.0, wave - worldY);
      float facet = floor(ridge(pxMid, 1.9, 11.2) * 3.0) / 3.0;
      float sunFace = pxMid < 0.0 ? smoothstep(-10.5, -5.8, pxMid) : smoothstep(10.8, 6.2, pxMid) * 0.55;
      vec3 rockLit = uMood > 1.2 ? vec3(0.46, 0.33, 0.44) : vec3(0.54, 0.69, 0.68);
      vec3 rockShd = uMood > 1.2 ? vec3(0.18, 0.17, 0.33) : vec3(0.18, 0.44, 0.57);
      vec3 kMid = mix(rockShd, rockLit, clamp(facet * 0.58 + sunFace * 0.52, 0.0, 1.0));
      // Lush sage-emerald tropical foliage crown blanketing flat karst tops
      float capDepth = 0.34 + ridge(pxMid, 2.4, 19.1) * 0.38;
      vec3 foliage = uMood > 1.2 ? vec3(0.12, 0.19, 0.28) : mix(vec3(0.13, 0.47, 0.38), vec3(0.30, 0.66, 0.44), sunFace * 0.65 + facet * 0.35);
      kMid = mix(kMid, foliage, smoothstep(capDepth + 0.12, capDepth - 0.1, hFromTop));
      // Soft lagoon atmospheric mist feathering cliff waterline bases
      kMid = mix(mistCol, kMid, smoothstep(0.0, 1.55, hFromSea) * 0.88 + 0.12);
      col = mix(col, kMid, smoothstep(wave - midKarst - 0.06, wave - midKarst + 0.06, worldY));
    }

    // Layer 3: Near deep-toned karst promontories capped with swaying palm silhouettes
    float nearLeft = smoothstep(-8.4, -12.6, pxNear) * (1.25 + karstProfile(pxNear, 0.42, 41.2) * 2.55);
    float nearRight = smoothstep(9.0, 13.0, pxNear) * (0.95 + karstProfile(pxNear, 0.45, 53.7) * 2.15);
    float nearKarst = max(nearLeft, nearRight);
    vec2 pNear = vec2(pxNear, worldY);
    float palms = 0.0;
    palms = max(palms, palmMask(pNear, vec2(-9.65, -1.65), 2.15, 0.88, t));
    palms = max(palms, palmMask(pNear, vec2(-11.2, -2.65), 2.65, 1.05, t + 1.1));
    palms = max(palms, palmMask(pNear, vec2(-12.5, -3.15), 2.05, 0.62, t + 2.3));
    palms = max(palms, palmMask(pNear, vec2(9.85, -1.35), 2.05, -0.82, t + 0.6));
    palms = max(palms, palmMask(pNear, vec2(11.65, -2.25), 2.55, -0.98, t + 1.8));
    if (palms > 0.01) {
      vec3 palmCol = uMood > 1.2 ? vec3(0.09, 0.11, 0.22) : vec3(0.08, 0.30, 0.32);
      col = mix(col, palmCol, palms * 0.90);
    }
    if (nearKarst > 0.01 && worldY > wave - nearKarst) {
      float hTop = worldY - (wave - nearKarst);
      float hSea = max(0.0, wave - worldY);
      float fNear = ridge(pxNear, 3.1, 7.7);
      vec3 kNear = uMood > 1.2 ? vec3(0.11, 0.12, 0.24) : mix(vec3(0.11, 0.32, 0.43), vec3(0.24, 0.49, 0.54), fNear * 0.65);
      vec3 canopy = uMood > 1.2 ? vec3(0.08, 0.14, 0.22) : vec3(0.09, 0.36, 0.31);
      kNear = mix(kNear, canopy, smoothstep(0.46, 0.20, hTop));
      kNear = mix(mistCol, kNear, smoothstep(0.0, 0.85, hSea) * 0.82 + 0.18);
      col = mix(col, kNear, smoothstep(wave - nearKarst - 0.05, wave - nearKarst + 0.05, worldY));
    }

    // Cozy shoreline coastal sushi shack silhouette perched on wooden stilts on the far right
    vec2 sp = vec2(pxNear - 10.65, worldY - wave);
    if (sp.x > -2.3 && sp.x < 2.3 && sp.y > -2.6 && sp.y <= 0.15) {
      vec3 shackDark = uMood > 1.2 ? vec3(0.07, 0.06, 0.14) : vec3(0.10, 0.22, 0.30);
      vec3 shackWood = uMood > 1.2 ? vec3(0.14, 0.09, 0.14) : vec3(0.16, 0.29, 0.35);
      // Dock deck platform & vertical stilts standing cleanly in lagoon water
      if (sp.y > -0.36 && abs(sp.x) < 1.85) {
        if (sp.y < -0.22) col = shackDark;
        else if (abs(mod(sp.x + 1.5, 0.75) - 0.375) < 0.055) col = shackDark;
      }
      // Shack cabin timber wall
      if (abs(sp.x) < 1.28 && sp.y > -1.22 && sp.y <= -0.34) {
        col = shackWood;
        // Two glowing warm amber paper-screen shoji windows
        bool winL = sp.x > -0.96 && sp.x < -0.22 && sp.y > -0.98 && sp.y < -0.52;
        bool winR = sp.x > 0.16 && sp.x < 0.92 && sp.y > -0.98 && sp.y < -0.52;
        if (winL || winR) {
          vec3 winGlow = uMood > 1.2 ? vec3(1.0, 0.72, 0.28) : vec3(1.0, 0.84, 0.44);
          col = mix(col, winGlow, uMood > 1.2 ? 0.96 : 0.84);
          float grid = step(abs(fract(sp.x * 5.2) - 0.5), 0.065) + step(abs(sp.y + 0.75), 0.025);
          if (grid > 0.5) col = shackDark;
        }
      }
      // Traditional curved overhanging coastal gable tiled roof
      float roofU = abs(sp.x) / 1.78;
      if (roofU <= 1.0) {
        float ridgeY = -1.92 + pow(roofU, 1.32) * 0.76 - pow(max(0.0, roofU - 0.72), 2.0) * 0.95;
        float eaveY = -1.16 - pow(max(0.0, roofU - 0.74), 2.0) * 0.82;
        if (sp.y >= ridgeY && sp.y <= eaveY) {
          col = shackDark;
          // Crisp golden rim highlight hugging top sunlit ridge slope
          if (sp.y - ridgeY < 0.075 && sp.x < 0.25) {
            col = mix(col, sunCore, 0.52);
          }
        }
      }
      // Tiny glowing coral-amber porch paper lantern casting warm hospitality cue
      float pld = length(sp - vec2(-1.42, -0.96));
      col += vec3(1.0, 0.62, 0.22) * exp(-pld * 5.8) * 0.65;
      col = mix(col, vec3(1.0, 0.86, 0.48), smoothstep(0.11, 0.05, pld));
    }

    // Horizon warm mist kiss line right where sky meets glossy ocean wave crest
    col = mix(col, mistCol, exp(-max(0.0, wave - worldY) * 2.9) * 0.28);
  } else {
    // =========================================================================
    // UNDERWATER: GLOSSY REFLECTIVE SURFACE + 4-PLANE 2.5D BEVELED CANYON + ABYSS
    // =========================================================================
    float depth = max(0.0, worldY - wave);
    float dNorm = clamp(depth / max(1.0, uMaxDepth), 0.0, 1.0);
    float shallowFrac = clamp(depth / 50.0, 0.0, 1.0);
    float mediumFrac = clamp((depth - 50.0) / 80.0, 0.0, 1.0);
    float abyssFrac = clamp((depth - 130.0) / max(45.0, uMaxDepth - 130.0), 0.0, 1.0);
    float isDeep = smoothstep(116.0, 140.0, depth);
    float sunAtten = uMood > 1.2 ? 0.34 : (uMood > 0.5 ? 0.54 : 1.0);

    vec3 cSurface = uMood > 1.2 ? vec3(0.08, 0.34, 0.54) : vec3(0.07, 0.74, 0.86);
    vec3 cShallowMid = uMood > 1.2 ? vec3(0.04, 0.22, 0.42) : vec3(0.03, 0.50, 0.72);
    vec3 cShallowBot = uMood > 1.2 ? vec3(0.025, 0.14, 0.34) : vec3(0.02, 0.30, 0.56);
    vec3 cMediumBot = vec3(0.015, 0.072, 0.215);
    vec3 cAbyssMid = vec3(0.010, 0.024, 0.082);
    vec3 cAbyssBot = vec3(0.005, 0.011, 0.040);

    vec3 waterFog;
    if (depth < 50.0) {
      waterFog = shallowFrac < 0.48
        ? mix(cSurface, cShallowMid, shallowFrac / 0.48)
        : mix(cShallowMid, cShallowBot, (shallowFrac - 0.48) / 0.52);
    } else if (depth < 130.0) {
      waterFog = mix(cShallowBot, cMediumBot, pow(mediumFrac, 0.88));
    } else {
      waterFog = abyssFrac < 0.5
        ? mix(cMediumBot * vec3(0.85, 0.52, 0.58) + vec3(0.0, 0.0, 0.012), cAbyssMid, abyssFrac * 2.0)
        : mix(cAbyssMid, cAbyssBot, (abyssFrac - 0.5) * 2.0);
    }
    col = waterFog;

    // Subtle deep-water vertical center luminosity column giving authentic blue-hole shaft feel
    float holeCenter = exp(-pow((worldX - uCam.x * 0.55) * 0.085, 2.0));
    col += mix(vec3(0.06, 0.26, 0.34), vec3(0.018, 0.044, 0.125), isDeep) * holeCenter * mix(0.55, 0.42, abyssFrac) * sunAtten;

    // 4 Parallax Depth Planes of stepped 2.5D karst limestone / abyssal basalt canyon walls
    float caustAnim = causticWeb(vec2(worldX * 0.78, depth * 0.56), t);
    vec3 rimSunCol = uMood > 1.2 ? vec3(0.88, 0.66, 0.48) : vec3(0.52, 0.98, 0.96);
    vec3 rimBioCol = vec3(0.10, 0.84, 0.80);

    // Plane 0: Distant abyssal cathedral monolith pillars & spanning natural rock arches
    float px0 = worldX - uCam.x * 0.82;
    float py0 = worldY - uCam.y * 0.72;
    float colWave = ridge(px0, 0.17, 5.1) * 0.6 + ridge(px0, 0.39, 14.3) * 0.4;
    float pillar0 = smoothstep(0.68, 0.74, colWave);
    float archBand = sin(py0 * 0.11 + 0.8) * 0.5 + 0.5;
    float archCurve = smoothstep(0.84, 0.92, archBand - pow(px0 * 0.048, 2.0) * 0.45);
    float m0 = clamp(max(pillar0 * 0.78, archCurve * 0.68), 0.0, 1.0) * smoothstep(2.2, 7.0, depth);
    vec3 col0 = mix(waterFog * vec3(0.66, 0.80, 0.92), vec3(0.008, 0.018, 0.062), isDeep);
    col = mix(col, col0, m0 * 0.52);

    // Plane 1: Far stepped 2.5D canyon mesas & subtle submerged horizontal bridge shelves
    float px1 = worldX - uCam.x * 0.68;
    float py1 = worldY - uCam.y * 0.55;
    vec2 cp1 = canyonPlane(px1, py1, 5.8, 0.14, 9.4, 3.8);
    float farMesaY = floor((py1 + 14.0) / 26.0) * 26.0 - 2.0;
    float mesaTop = farMesaY - karstProfile(px1, 0.22, farMesaY * 0.13) * 3.8;
    float mesaMask = smoothstep(mesaTop - 0.25, mesaTop + 0.25, py1) * smoothstep(farMesaY + 6.5, farMesaY + 2.5, py1) * smoothstep(10.0, 4.0, abs(px1 - sin(farMesaY) * 3.5));
    float mesaLip = smoothstep(0.75, 0.0, abs(py1 - mesaTop)) * mesaMask;
    float m1 = clamp(max(cp1.x, mesaMask * 0.75), 0.0, 1.0) * smoothstep(1.8, 5.2, depth);
    float lip1 = clamp(max(cp1.y, mesaLip), 0.0, 1.0) * smoothstep(1.8, 5.2, depth);
    vec3 col1 = mix(waterFog * vec3(0.48, 0.68, 0.82), vec3(0.006, 0.014, 0.050), isDeep);
    float strata1 = 0.92 + 0.08 * sin(py1 * 2.1);
    col = mix(col, col1 * strata1, m1 * 0.68);
    col += rimSunCol * lip1 * (0.20 + caustAnim * 0.26) * exp(-depth * 0.024) * sunAtten;
    col += vec3(0.08, 0.30, 0.48) * lip1 * isDeep * 0.42;

    // Plane 2: Mid-far sculpted 2.5D beveled canyon terraces + swaying distant kelp silhouettes
    float px2 = worldX - uCam.x * 0.50;
    float py2 = worldY - uCam.y * 0.36;
    vec2 cp2 = canyonPlane(px2, py2, 8.6, 0.19, 23.7, 3.2);
    // Subtle swaying distant sea-fan/kelp fringe sprouting softly off vertical terrace shoulders
    float sway2 = sin(py2 * 1.8 + t * 1.7 + px2 * 0.5) * 0.22;
    vec2 cp2Kelp = canyonPlane(px2 + sway2, py2 + 0.48, 8.25, 0.19, 23.7, 3.2);
    float kelpFringe = max(0.0, cp2Kelp.y * (0.55 + 0.45 * sin(px2 * 6.5 + sway2 * 4.0))) * (1.0 - cp2.x) * (1.0 - isDeep * 0.7);
    float m2 = cp2.x * smoothstep(1.4, 4.2, depth);
    float strata2 = 0.88 + 0.12 * floor(fract(py2 * 0.45) * 3.0) / 2.0;
    float vertBevel2 = 0.86 + 0.14 * ridge(px2, 1.35, 31.0);
    vec3 col2 = mix(waterFog * vec3(0.30, 0.50, 0.66) + vec3(0.008, 0.025, 0.038), vec3(0.004, 0.010, 0.036), isDeep);
    col = mix(col, col2 * 0.95, kelpFringe * 0.46 * smoothstep(1.6, 4.8, depth));
    col = mix(col, col2 * strata2 * vertBevel2, m2 * 0.82);
    col += rimSunCol * cp2.y * (0.30 + caustAnim * 0.42) * exp(-depth * 0.021) * sunAtten * smoothstep(1.4, 4.2, depth);
    // Subtle deep-sea glowing teal bioluminescent spores dotting dark mid-far abyssal ledges
    if (isDeep > 0.02 && cp2.y > 0.15) {
      float bCell = floor(px2 * 2.1) * 19.3 + floor(py2 * 0.8) * 7.7;
      float bRnd = hash11(bCell);
      if (bRnd > 0.62) {
        float bPulse = 0.65 + 0.35 * sin(t * 2.4 + bRnd * 40.0);
        float bDot = smoothstep(0.45, 0.08, abs(fract(px2 * 2.1) - 0.5));
        col += rimBioCol * bDot * cp2.y * isDeep * bPulse * 0.52;
      }
    }

    // Plane 3: Near moody flanking canyon buttress silhouettes anchoring screen edges
    float px3 = worldX - uCam.x * 0.30;
    float py3 = worldY - uCam.y * 0.20;
    vec2 cp3 = canyonPlane(px3, py3, 12.1, 0.24, 47.2, 3.6);
    float m3 = cp3.x * smoothstep(2.2, 5.8, depth);
    vec3 col3 = mix(waterFog * vec3(0.20, 0.36, 0.50), vec3(0.002, 0.006, 0.024), isDeep);
    col = mix(col, col3, m3 * 0.86);
    col += mix(rimSunCol * exp(-depth * 0.025) * sunAtten, rimBioCol * 0.38, isDeep) * cp3.y * 0.36 * m3;

    // Animated diagonal volumetric sunlit god-rays fanning down across Shallows & upper Medium
    float slantX = worldX * 0.76 - depth * 0.44;
    float rayEnv = 0.52 + 0.48 * sin(slantX * 0.19 + t * 0.22);
    float rayA = pow(max(0.0, sin(slantX * 0.48 + t * 0.46) * 0.5 + 0.5), 3.6);
    float rayB = pow(max(0.0, sin(slantX * 1.04 - t * 0.34 + 1.8) * 0.5 + 0.5), 5.2);
    float rayC = pow(max(0.0, sin(slantX * 1.82 + t * 0.58 + 0.6) * 0.5 + 0.5), 6.5);
    float rayFade = exp(-depth * 0.027) * smoothstep(0.0, 1.35, depth) * (1.0 - m2 * 0.45);
    vec3 rayCol = uMood > 1.2
      ? vec3(0.96, 0.72, 0.48)
      : mix(vec3(0.84, 1.00, 0.94), vec3(0.46, 0.90, 1.00), shallowFrac);
    col += rayCol * (rayA * 0.26 + rayB * 0.19 + rayC * 0.11) * rayEnv * rayFade * sunAtten;

    // Delicate lacy underwater caustic webbing shimmering through the sunlit upper lagoon
    float caustFade = exp(-depth * 0.086) * smoothstep(0.05, 0.72, depth) * (1.0 - m2 * 0.42);
    col += mix(vec3(0.76, 1.0, 0.96), vec3(0.42, 0.94, 1.0), shallowFrac) * caustAnim * caustFade * 0.16 * sunAtten;

    // Glossy turquoise-to-cobalt reflective water band & golden wave glitter near surface (0..3.1m)
    if (depth < 3.4) {
      float sf = clamp(depth / 3.4, 0.0, 1.0);
      float pxNearW = worldX - uCam.x * 0.48;
      // Mirror subtle darkened turquoise tint beneath left & right karst headlands
      float cliffRefl = max(smoothstep(-7.6, -11.8, pxNearW), smoothstep(8.2, 12.2, pxNearW)) * (1.0 - sf);
      col = mix(col, vec3(0.04, 0.34, 0.48), cliffRefl * 0.38);
      // Gentle rippling reflective cobalt-turquoise horizontal strata bars
      float perspW = 1.0 / (0.14 + sf * 0.86);
      float wRip = sin(perspW * 6.8 - t * 2.8 + sin(worldX * 1.45 + t * 0.9) * 1.2);
      float wBand = smoothstep(0.32, 0.92, wRip);
      col = mix(col, mix(vec3(0.06, 0.56, 0.78), vec3(0.34, 0.92, 0.98), wBand), (1.0 - sf) * 0.28);
      // Sparkling golden sun-glitter reflection shimmer directly below the sunburst
      float sunX = uCam.x * 0.84 + 6.9;
      float sGlit = exp(-pow((worldX - sunX + sin(perspW * 4.5 + t * 2.0) * 0.35) / (1.4 + sf * 2.4), 2.0));
      float sSpark = pow(max(0.0, wRip), 3.0) * (1.0 - sf * 0.85);
      vec3 gCol = uMood > 1.2 ? vec3(1.0, 0.72, 0.36) : vec3(1.0, 0.97, 0.78);
      col += gCol * sGlit * (0.20 * (1.0 - sf) + sSpark * 0.72) * sunAtten;
      // Soft shimmering warm golden porch-lantern streak beneath far-right shoreline sushi shack
      float shackLX = pxNearW - (10.65 - 1.42) + sin(perspW * 8.0 + t * 2.4) * 0.10;
      col += vec3(1.0, 0.72, 0.28) * exp(-abs(shackLX) * 3.8) * (1.0 - sf) * (0.45 + 0.55 * max(0.0, wRip)) * 0.52;
    }

    // Crisp backlit frothy sea-foam wave crest & aqua Snell's window underside rim
    float foamCore = exp(-depth * 7.5);
    float foamHalo = exp(-depth * 2.4) * (0.55 + 0.45 * sin(worldX * 2.6 + t * 2.7));
    col = mix(col, vec3(0.58, 0.97, 1.0), foamHalo * 0.36);
    col = mix(col, vec3(0.95, 1.0, 1.0), foamCore * 0.90);

    // Diver volumetric headlamp real-time illumination sweeping across abyssal rock planes & fog
    if (uLampDir.z > 0.01) {
      vec2 lv = vec2(worldX, worldY) - uLampPos;
      float lDist = length(lv);
      if (lDist > 0.05 && lDist < 18.5) {
        vec2 ln = lv / lDist;
        float cosA = dot(ln, normalize(uLampDir.xy));
        float outerCone = smoothstep(0.76, 0.96, cosA);
        float innerCone = smoothstep(0.90, 0.992, cosA);
        float distAtt = pow(1.0 - lDist / 18.5, 1.58) * smoothstep(0.1, 0.85, lDist);
        float rockTex = 0.72 + 0.28 * vnoise(vec2(px2 * 1.15, py2 * 1.85)) * strata2;
        float rockMask = clamp(m1 * 0.45 + m2 * 0.78 + m3 * 0.95, 0.0, 1.1);
        float rockCatch = 1.0 + rockMask * rockTex * 0.82 + (cp1.y + cp2.y) * 1.25;
        float shaft = 0.86 + 0.14 * sin(atan(ln.y, ln.x) * 26.0 + t * 1.1);
        vec3 lampTint = mix(vec3(1.0, 0.88, 0.54), vec3(1.0, 0.97, 0.86), innerCone);
        vec3 litTint = mix(lampTint, lampTint * vec3(0.68, 0.78, 0.92), clamp(rockMask * 0.42, 0.0, 0.42));
        col += litTint * (outerCone * 0.24 + innerCone * 0.24) * distAtt * rockCatch * shaft * uLampDir.z;
      }
    }

    // Subtle shader-space suspended micro-motes (aqua dust shallow, faint bioluminescent teal deep)
    float moteDepth = smoothstep(1.5, 5.0, depth);
    if (moteDepth > 0.01) {
      vec2 mp = vec2(worldX * 0.62 + sin(t * 0.35 + worldY * 0.4) * 0.25, worldY * 0.62 - t * 0.14);
      vec2 mid = floor(mp);
      float mr = hash21(mid);
      if (mr > 0.86) {
        vec2 moff = vec2(hash21(mid + 9.2), hash21(mid + 27.4)) * 0.68 + 0.16;
        float md = length(fract(mp) - moff);
        float mDot = smoothstep(0.085, 0.015, md);
        float mPulse = 0.55 + 0.45 * sin(t * 2.2 + mr * 50.0);
        vec3 mCol = mix(vec3(0.78, 0.99, 0.98) * 0.28, vec3(0.18, 0.96, 0.90) * 0.55, isDeep);
        col += mCol * mDot * mPulse * moteDepth;
      }
    }

    // Warm sandy reef / dark basaltic trench seabed at worldMaxDepthMeters
    float sandLine = uMaxDepth - 0.9 + sin(worldX * 0.65) * 0.22;
    if (worldY > sandLine) {
      float st = clamp((worldY - sandLine) / 1.4, 0.0, 1.0);
      vec3 sandTop = mix(vec3(0.74, 0.66, 0.44) * mix(0.72, 0.38, shallowFrac), vec3(0.08, 0.12, 0.22), isDeep);
      vec3 sandBot = mix(vec3(0.26, 0.22, 0.16), vec3(0.025, 0.035, 0.075), isDeep);
      float ripple = sin(worldX * 3.8 + worldY * 6.0) * 0.032;
      col = mix(col, mix(sandTop, sandBot, st) + ripple, smoothstep(0.0, 0.35, st));
    }

    // Sleek cinematic vignette + restrained pressure rim + dramatic crimson bite pulse
    vec2 centered = vUv * 2.0 - 1.0;
    float rCent = length(centered);
    float edge = smoothstep(0.58, 1.42, rCent);
    col *= 1.0 - edge * mix(0.16, 0.42, dNorm);
    if (uDanger > 0.001) {
      float pressureEdge = smoothstep(0.86, 1.54, rCent);
      float pulse = 0.60 + 0.40 * sin(uTime * 5.8);
      col = mix(col, vec3(0.86, 0.14, 0.22), pressureEdge * uDanger * pulse * 0.34);
    }
    if (uHitPulse > 0.001) {
      float biteEdge = smoothstep(0.42, 1.26, rCent);
      col *= 1.0 - biteEdge * uHitPulse * 0.28;
      col = mix(col, vec3(0.96, 0.08, 0.16), biteEdge * uHitPulse * 0.78);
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
layout(location = 3) in vec2 aFx;    // x: flash (-1 crimson .. 0 none .. +1 white), y: depthFogMix
layout(location = 4) in vec2 aLocal; // 0..1 normalized quad coordinate (top=0, bottom=1)

uniform vec4 uCam; // camX, camY, invHalfW, invHalfH

out vec2 vUv;
out vec4 vColor;
out vec2 vFx;
out vec2 vLocal;
out vec2 vWorld;

void main() {
  float nx = (aPos.x - uCam.x) * uCam.z;
  float ny = -(aPos.y - uCam.y) * uCam.w;
  gl_Position = vec4(nx, ny, 0.0, 1.0);
  vUv = aUv;
  vColor = aColor;
  vFx = aFx;
  vLocal = aLocal;
  vWorld = aPos;
}
`;

export const SPRITE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
in vec4 vColor;
in vec2 vFx;
in vec2 vLocal;
in vec2 vWorld;

uniform sampler2D uAtlas;
uniform vec3 uFogColor;
uniform vec4 uRimColor;   // rgb tint + alpha intensity
uniform vec2 uLampPos;
uniform vec3 uLampDir;    // dirX, dirY, intensity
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
  float luma = dot(rgb, vec3(0.299, 0.587, 0.114));
  float nonOutline = smoothstep(0.11, 0.28, luma);

  // Crisp pixel-art contrast & micro-vibrancy punch (preserves razor-sharp dark ink outlines)
  vec3 contrasted = clamp((rgb - 0.46) * 1.11 + 0.48, 0.0, 1.0);
  float cLuma = dot(contrasted, vec3(0.299, 0.587, 0.114));
  contrasted = clamp(mix(vec3(cLuma), contrasted, 1.10), 0.0, 1.0);
  rgb = mix(rgb * 0.90, contrasted, nonOutline);

  // Subtle top directional rim highlight & soft bottom grounding tone
  float topRim = smoothstep(0.38, 0.02, vLocal.y) * nonOutline;
  float botShade = smoothstep(0.66, 1.0, vLocal.y) * nonOutline;
  rgb = mix(rgb, clamp(rgb + uRimColor.rgb * 0.44, 0.0, 1.0), topRim * uRimColor.a);
  rgb *= 1.0 - botShade * 0.11;

  // Warm diver headlamp illumination catching sprites inside the abyssal cone
  float fogMix = clamp(vFx.y, 0.0, 0.72);
  if (uLampDir.z > 0.01) {
    vec2 lv = vWorld - uLampPos;
    float ld = length(lv);
    if (ld < 16.5) {
      float cosA = ld < 0.8 ? 1.0 : dot(lv / ld, normalize(uLampDir.xy));
      float beam = smoothstep(0.76, 0.95, cosA) * pow(1.0 - ld / 16.5, 1.25) * uLampDir.z;
      rgb += vec3(1.0, 0.94, 0.74) * beam * 0.28 * nonOutline;
      fogMix *= 1.0 - beam * 0.65;
    }
  }

  rgb = mix(rgb, uFogColor, fogMix);
  if (vFx.x > 0.001) {
    rgb = mix(rgb, vec3(1.0, 0.99, 0.95), clamp(vFx.x, 0.0, 0.88) * (0.40 + 0.60 * nonOutline));
  } else if (vFx.x < -0.001) {
    rgb = mix(rgb, vec3(1.0, 0.16, 0.22), clamp(-vFx.x, 0.0, 0.60) * (0.30 + 0.70 * nonOutline));
  }
  fragColor = vec4(applyColorblind(rgb, uColorblind), tex.a * vColor.a);
}
`;

export const PRIM_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aLocal;
layout(location = 2) in vec4 aColor;
// aMode:
//  0 solid, 1 soft orb, 2 bubble ring, 3 slash crescent,
//  4 2.5D beveled sculpted rock face, 5 swaying coral fan,
//  6 volumetric headlamp cone, 7 vertical linear fade gradient,
//  8 crisp glowing ellipse ring, 9 swaying kelp blade tuft,
// 10 bioluminescent tube sponge cluster, 11 soft beveled rounded capsule
layout(location = 3) in float aMode;

uniform vec4 uCam;

out vec2 vLocal;
out vec4 vColor;
out float vMode;
out vec2 vWorld;

void main() {
  float nx = (aPos.x - uCam.x) * uCam.z;
  float ny = -(aPos.y - uCam.y) * uCam.w;
  gl_Position = vec4(nx, ny, 0.0, 1.0);
  vLocal = aLocal;
  vColor = aColor;
  vMode = aMode;
  vWorld = aPos;
}
`;

export const PRIM_FRAG = `#version 300 es
precision highp float;

in vec2 vLocal;
in vec4 vColor;
in float vMode;
in vec2 vWorld;

uniform float uTime;
uniform int uColorblind;

out vec4 fragColor;

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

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
  float a = vColor.a;
  vec3 rgb = vColor.rgb;
  int m = int(vMode + 0.5);

  if (m == 1) {
    // Soft radial orb glow
    float r = length(vLocal);
    if (r > 1.0) discard;
    a *= pow(1.0 - r, 1.9);
  } else if (m == 2) {
    // Crisp glossy underwater bubble ring with twin specular glints
    float r = length(vLocal);
    if (r > 1.0) discard;
    float rim = smoothstep(0.46, 0.90, r) * smoothstep(1.0, 0.91, r);
    float specA = smoothstep(0.36, 0.08, length(vLocal - vec2(-0.34, -0.34)));
    float specB = smoothstep(0.20, 0.05, length(vLocal - vec2(0.32, 0.34))) * 0.48;
    rgb = mix(rgb, vec3(1.0), clamp(specA * 0.96 + specB, 0.0, 1.0));
    a *= clamp(0.14 + rim * 0.84 + specA * 0.96 + specB * 0.65, 0.0, 1.0);
  } else if (m == 3) {
    // Crisp dynamic luminous knife slash crescent
    float r = length(vLocal);
    float inner = length(vLocal - vec2(-0.30, 0.0));
    if (r > 1.0 || inner < 0.70 || vLocal.x < -0.12) discard;
    float core = smoothstep(0.70, 0.86, r) * smoothstep(1.0, 0.82, r);
    rgb = mix(rgb, vec3(1.0), core * 0.72);
    a *= smoothstep(1.0, 0.72, r);
  } else if (m == 4) {
    // Chunky 2.5D beveled sculpted limestone / basalt rock terrace slab
    vec2 qp = floor(vWorld * 5.2) / 5.2;
    float chip = (vnoise(qp * 1.35) - 0.5) * 0.055;
    vec2 bq = abs(vLocal) - vec2(0.90 - chip, 0.88 - chip);
    float dist = length(max(bq, 0.0)) + min(max(bq.x, bq.y), 0.0);
    if (dist > 0.115) discard;
    // Stratified geological sedimentary limestone layers + faceted vertical cracks
    float warp = sin(qp.x * 0.95) * 0.38 + cos(qp.x * 2.15 + 1.2) * 0.16;
    float bandRaw = vnoise(vec2(qp.x * 0.55, (qp.y + warp) * 1.45));
    float strata = floor(bandRaw * 4.0) / 3.0;
    float grain = (hash21(qp * 7.3) - 0.5) * 0.075;
    float fissure = smoothstep(0.09, 0.015, abs(fract((qp.y + warp) * 0.48 + bandRaw * 0.22) - 0.5));
    float vertFacet = floor(vnoise(vec2(qp.x * 1.15, floor((qp.y + warp) * 0.95) * 1.7)) * 3.0) / 2.0;
    float shade = 0.74 + strata * 0.24 + vertFacet * 0.16 + grain - fissure * 0.24;
    // Directional 2.5D bevel chamfer (subtle on interior faces so stacked slabs merge into cliff rock)
    float topBevel = smoothstep(-0.68, -0.97, vLocal.y);
    float botShadow = smoothstep(0.50, 0.98, vLocal.y);
    float sideBevel = smoothstep(0.76, 0.99, abs(vLocal.x));
    rgb = rgb * shade;
    vec3 highlightTint = rgb.b > rgb.r * 1.45 && (rgb.r + rgb.g) < 0.24
      ? vec3(0.12, 0.36, 0.50)
      : vec3(0.24, 0.38, 0.36);
    rgb += highlightTint * topBevel * 0.28;
    // Soft subtle caustic ripple dappling across upper sunlit stone strata
    float sunlit = smoothstep(0.28, 0.64, vColor.r + vColor.g);
    if (sunlit > 0.01 && vLocal.y < -0.30) {
      float cw = pow(1.0 - abs(sin(vWorld.x * 2.1 + vWorld.y * 1.3 + uTime * 1.7)), 3.6);
      rgb += vec3(0.42, 0.84, 0.82) * cw * smoothstep(-0.30, -0.96, vLocal.y) * sunlit * 0.18;
    }
    rgb *= 1.0 - botShadow * 0.28;
    rgb *= 1.0 - sideBevel * 0.18;
    // Softened natural rock seam crease framing slab edge without rigid brick-grid feel
    float outline = smoothstep(0.070, 0.112, dist);
    rgb *= 1.0 - outline * 0.26;
    a *= smoothstep(0.115, 0.088, dist);
  } else if (m == 5) {
    // Swaying branching reef coral fan / gorgonian cluster (root at vLocal.y = +1)
    float h = clamp((1.0 - vLocal.y) * 0.5, 0.0, 1.0);
    float sway = sin(uTime * 1.85 + vWorld.x * 0.85) * 0.16 * h * h;
    vec2 p = vec2(vLocal.x - sway, 1.0 - vLocal.y); // p.y in 0..2
    vec2 qp = floor(p * 11.0) / 11.0;
    float dMin = 99.0;
    for (int i = 0; i < 5; i++) {
      float fi = float(i) - 2.0;
      float curve = fi * 0.34 * pow(clamp(qp.y * 0.54, 0.0, 1.2), 0.86) + sin(qp.y * 4.2 + fi * 1.6) * 0.065;
      float bLen = 1.84 - abs(fi) * 0.24;
      float thick = mix(0.145, 0.075, clamp(qp.y / bLen, 0.0, 1.0));
      float segY = max(0.0, qp.y - bLen);
      float db = length(vec2(qp.x - curve, segY)) - thick;
      dMin = min(dMin, db);
      // Secondary fork bud midway up each coral arm
      if (qp.y > 0.58) {
        float side = fi >= 0.0 ? 1.0 : -1.0;
        float forkX = curve + side * (qp.y - 0.58) * 0.42;
        float fLen = bLen - 0.18;
        float df = length(vec2(qp.x - forkX, max(0.0, qp.y - fLen))) - 0.068;
        dMin = min(dMin, df);
      }
    }
    if (dMin > 0.025 || p.y < 0.02) discard;
    float tipGlow = smoothstep(0.28, 0.96, h);
    float rootAo = smoothstep(0.0, 0.34, h);
    rgb = mix(rgb * 0.52, clamp(rgb * 1.26 + vec3(0.16, 0.14, 0.16), 0.0, 1.0), tipGlow) * (0.68 + 0.32 * rootAo);
    float rim = smoothstep(0.022, -0.022, dMin);
    rgb *= 0.72 + 0.28 * rim;
  } else if (m == 6) {
    // Silky volumetric diver headlamp cone (-1 emitter nose -> +1 far reach)
    float u = clamp((vLocal.x + 1.0) * 0.5, 0.0, 1.0);
    float halfSpread = mix(0.055, 1.0, pow(u, 0.88));
    float yNorm = abs(vLocal.y) / halfSpread;
    if (yNorm > 1.0) discard;
    float edgeSoft = pow(1.0 - yNorm * yNorm, 1.75);
    float hotCore = pow(max(0.0, 1.0 - yNorm * 1.85), 2.2);
    float distFade = pow(1.0 - u, 1.48) * smoothstep(0.0, 0.045, u);
    float shafts = 0.84 + 0.16 * sin((vLocal.y / max(0.08, halfSpread)) * 13.0 + uTime * 1.25);
    // Tiny sparkling illuminated floating dust motes caught drifting through the beam
    vec2 dp = vWorld * 1.65 + vec2(-uTime * 0.18, -uTime * 0.24);
    float dr = hash21(floor(dp));
    float mote = dr > 0.89 ? smoothstep(0.18, 0.03, length(fract(dp) - 0.5)) * (0.6 + 0.4 * sin(uTime * 3.8 + dr * 40.0)) : 0.0;
    rgb = mix(rgb, vec3(1.0, 0.99, 0.92), clamp(hotCore * 0.72 + (1.0 - u) * 0.35 + mote, 0.0, 1.0));
    a *= (edgeSoft * 0.72 + hotCore * 0.58 + mote * edgeSoft * 0.55) * distFade * shafts;
  } else if (m == 7) {
    // Smooth vertical linear fade gradient (-1 top opaque -> +1 bottom transparent)
    float u = clamp((vLocal.y + 1.0) * 0.5, 0.0, 1.0);
    a *= (1.0 - u) * (1.0 - u * 0.35);
  } else if (m == 8) {
    // Crisp luminous elliptical ring
    float r = length(vLocal);
    if (r > 1.0) discard;
    float ring = smoothstep(0.54, 0.76, r) * smoothstep(1.0, 0.80, r);
    float hot = smoothstep(0.68, 0.78, r) * smoothstep(0.88, 0.78, r);
    rgb = mix(rgb, vec3(1.0), hot * 0.45);
    a *= ring;
  } else if (m == 9) {
    // Swaying lush layered kelp / seagrass ribbon tuft (root at vLocal.y = +1)
    float h = clamp((1.0 - vLocal.y) * 0.5, 0.0, 1.0);
    float pY = 1.0 - vLocal.y;
    float hit = 0.0;
    float bright = 0.0;
    for (int i = 0; i < 4; i++) {
      float fi = float(i);
      float baseX = -0.46 + fi * 0.31;
      float bladeH = 1.48 + mod(fi * 1.7 + 0.5, 1.0) * 0.50;
      if (pY <= bladeH) {
        float bu = pY / bladeH;
        float wave = sin(bu * 4.4 - uTime * 2.35 + vWorld.x * 0.9 + fi * 1.45) * 0.22 * bu;
        float lean = (fi - 1.5) * 0.14 * bu;
        float w = mix(0.14, 0.02, pow(bu, 1.25));
        float dist = abs(vLocal.x - (baseX + lean + wave));
        float leaf = smoothstep(w + 0.03, w - 0.02, dist);
        if (leaf > hit) {
          hit = leaf;
          bright = 0.56 + bu * 0.48 + (fi * 0.04);
        }
      }
    }
    if (hit < 0.08) discard;
    rgb = clamp(rgb * bright + vec3(0.05, 0.16, 0.10) * h, 0.0, 1.0);
    a *= hit;
  } else if (m == 10) {
    // Abyssal bioluminescent tube sponge cluster (glowing hollow rim openings)
    float pY = 1.0 - vLocal.y; // 0 bottom .. 2 top
    float hit = 0.0;
    float glow = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float bx = fi == 0.0 ? -0.40 : fi == 1.0 ? 0.04 : 0.44;
      float th = fi == 0.0 ? 1.38 : fi == 1.0 ? 1.84 : 1.24;
      float bu = clamp(pY / th, 0.0, 1.0);
      float sway = sin(uTime * 1.3 + vWorld.x + fi * 1.9) * 0.07 * bu * bu;
      float cx = bx + (fi - 1.0) * 0.12 * bu + sway;
      float halfW = mix(0.16, 0.24, sin(bu * 2.55) * 0.5 + 0.5);
      float dx = abs(vLocal.x - cx);
      if (pY <= th + 0.10 && dx < halfW + 0.03) {
        float body = smoothstep(halfW + 0.03, halfW - 0.03, dx) * smoothstep(th + 0.10, th - 0.02, pY);
        float rimLip = smoothstep(0.28, 0.0, abs(pY - th + 0.06));
        float cyl = 0.62 + 0.38 * (1.0 - dx / max(0.08, halfW));
        float mouth = smoothstep(0.10, 0.02, length(vec2((vLocal.x - cx) * 1.35, (pY - th + 0.04) * 2.6)));
        if (body > hit) {
          hit = body;
          glow = clamp(bu * 0.65 * cyl + rimLip * 0.85 - mouth * 0.32, 0.18, 1.35);
        }
      }
    }
    if (hit < 0.08) discard;
    float pulse = 0.86 + 0.14 * sin(uTime * 2.8 + vWorld.x * 1.7);
    vec3 baseCol = rgb * 0.30 + vec3(0.02, 0.05, 0.14);
    vec3 rimCol = clamp(rgb * 1.28 + vec3(0.22, 0.34, 0.36), 0.0, 1.0);
    rgb = mix(baseCol, rimCol, clamp(glow, 0.0, 1.0)) * pulse;
    a *= hit;
  } else if (m == 11) {
    // Crisp soft beveled rounded rectangle / capsule slab
    vec2 bq = abs(vLocal) - vec2(0.76, 0.62);
    float d = length(max(bq, 0.0)) + min(max(bq.x, bq.y), 0.0);
    if (d > 0.28) discard;
    float topHi = smoothstep(0.10, -0.88, vLocal.y) * 0.18;
    float botLo = smoothstep(0.18, 0.92, vLocal.y) * 0.20;
    rgb = clamp(rgb * (1.0 - botLo) + vec3(topHi), 0.0, 1.0);
    a *= smoothstep(0.28, 0.21, d);
  }

  if (a < 0.01) discard;
  fragColor = vec4(applyColorblind(rgb, uColorblind), a);
}
`;
