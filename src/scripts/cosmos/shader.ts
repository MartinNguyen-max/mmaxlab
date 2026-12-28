/**
 * Full-screen WebGL2 shader: "the singularity".
 *
 * Scene timeline (driven by `uLaunch`, 0 → 1 while scrolling the hero + launch section).
 * Everything follows the scroll position, so scrolling slowly plays it in slow motion:
 *   0.00–0.30  stars stream past from the first pixel; matter spirals into the restless black hole
 *   0.05–0.30  a meteor streaks in from the top right, speeding up
 *   0.30       impact: camera shake, a flash at the point of contact, cracks run out from it
 *   0.32–0.80  a fireball bursts out and cools; the rock pieces tumble towards the camera, backlit by it,
 *              while dust, colour gas and a shockwave reveal the far side
 *   0.80–1.00  a green planet rises from below: the landing zone (the game section fades in on it)
 * The camera rolls and flies forward towards a wandering vanishing point; after the launch, `uAfter`
 * (viewports scrolled past it) keeps that flight going and brings planets past on either side.
 * `uDrift` (whole-page progress) raises a planet horizon at the very end of the page.
 *
 * One program with all of this froze Windows browsers for ~25 s while Direct3D compiled it. So:
 *   - the timeline is split into three programs (`SCENES`); each contains only what its range shows
 *   - the motion of the rock pieces is worked out on the CPU (pieces.ts)
 *   - noise reads its lattice values from a texture (noiseTexture.ts) instead of hashing them
 * Keep the ranges disjoint and the effects inside their `#if SCENE` blocks.
 */

import { MAX_EDGES, PIECES } from './pieces.ts';

/** Order matters: the index is the value of `SCENE` in the shader. */
export const SCENES = ['hole', 'blast', 'far'] as const;
export type Scene = (typeof SCENES)[number];

/** `uLaunch` range each scene can draw. The cuts sit just before the impact and after the last debris. */
export const SCENE_RANGE: Record<Scene, readonly [number, number]> = {
  hole: [0, 0.2995],
  blast: [0.2995, 0.8],
  far: [0.8, 1],
};

export function sceneAt(launch: number): Scene {
  if (launch < SCENE_RANGE.hole[1]) return 'hole';
  return launch < SCENE_RANGE.blast[1] ? 'blast' : 'far';
}

export const VERTEX_SHADER = /* glsl */ `#version 300 es
void main() {
  // One oversized triangle covering the viewport; no buffers needed.
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

export const fragmentShader = (scene: Scene): string => `#version 300 es
#define SCENE ${SCENES.indexOf(scene)}
${FRAGMENT_BODY}`;

const FRAGMENT_BODY = /* glsl */ `
#define HOLE 0
#define BLAST 1
#define FAR 2
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uNoise; // each texel holds the hashes of its cell's four corners

uniform vec2 uRes;
uniform float uTime;
uniform float uLaunch;
uniform float uDrift;
uniform vec2 uMouse;
uniform float uSingularity;
uniform vec2 uFocus; // where the hole sits at rest (uv units), measured from the page title
uniform float uBoost; // 0..1 from scroll velocity
uniform float uAfter; // viewport heights scrolled past the launch sequence

out vec4 outColor;

const float TAU = 6.28318530718;

// ---------- noise ----------
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec4 k = texelFetch(uNoise, (ivec2(i) + 128) & 255, 0);
  vec2 m = mix(k.xz, k.yw, u.x);
  return mix(m.x, m.y, u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = m * p;
    a *= 0.5;
  }
  return v;
}

mat2 rot(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, s, -s, c);
}

// Soft rainbow, desaturated a little so it sits with the brand orange.
vec3 spectrum(float x) {
  return mix(vec3(0.7), 0.5 + 0.5 * cos(TAU * (x + vec3(0.0, 0.33, 0.67))), 0.8);
}

// ---------- stars ----------
vec3 starLayer(vec2 uv, float scale, float seed, float t) {
  vec2 g = uv * scale + seed * 17.0;
  vec2 id = floor(g);
  vec2 f = fract(g) - 0.5;
  float h = hash12(id + seed);
  vec2 o = hash22(id + seed * 3.0) - 0.5;
  float d = length(f - o * 0.7);
  float b = pow(max(h - 0.78, 0.0) / 0.22, 2.6);
  float twinkle = 0.6 + 0.4 * sin(t * (0.6 + h * 2.5) + h * 40.0);
  float core = smoothstep(0.07, 0.0, d);
  float halo = exp(-d * 16.0) * 0.18;
  vec3 tint = mix(vec3(1.0, 0.78, 0.55), vec3(0.85, 0.9, 1.0), hash12(id + 7.0));
  return tint * b * twinkle * (core + halo);
}

// Radial streaks in polar "tunnel" space; length grows with warp.
vec3 warpStreaks(vec2 uv, float t, float warp, float colorful) {
  float r = length(uv);
  float a = atan(uv.y, uv.x) / TAU + 0.5;
  vec3 col = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float div = 110.0 + fi * 70.0;
    float sa = a * div;
    float cellA = floor(sa);
    float fa = fract(sa) - 0.5;
    float h = hash12(vec2(cellA, fi * 13.0 + 1.0));
    float speed = (0.25 + warp * 6.0) * (0.7 + h * 0.6);
    float depth = log(r + 1e-3) * 2.2 - t * speed + h * 10.0;
    float cellD = floor(depth);
    float fd = fract(depth);
    float on = step(0.72, hash12(vec2(cellA, cellD + fi * 7.0)));
    float len = 0.015 + warp * 0.75;
    float streak = smoothstep(0.0, 0.015, fd) * exp(-fd / len) ;
    float width = smoothstep(0.5, 0.0, abs(fa)) ;
    width = pow(width, 10.0 - warp * 4.0);
    float fade = smoothstep(0.02, 0.35, r);
    vec3 tint = mix(vec3(1.0, 0.92, 0.82), vec3(1.0, 0.5, 0.15), fd);
    tint = mix(tint, spectrum(h * 3.7 + fi * 0.3) * 1.2, colorful * 0.7);
    col += tint * on * streak * width * fade * (0.6 + 0.8 * h);
  }
  return col;
}

#if SCENE == HOLE
// Matter spiralling into the hole while we approach it.
vec3 infall(vec2 p, float R, float t) {
  float r = length(p) / R;
  if (r < 1.0 || r > 9.0) return vec3(0.0);
  const float N = 48.0;
  float a = atan(p.y, p.x) / TAU;
  float u = a * N + log(r) * 7.0 + t * 0.35;
  float cell = mod(floor(u), N); // the atan seam shifts u by exactly N, so this stays continuous
  float fu = fract(u) - 0.5;
  float h = hash12(vec2(cell, 5.0));
  float depth = log(r) * 4.0 + t * (1.4 + h * 1.6) + h * 20.0;
  float on = step(0.62, hash12(vec2(cell, floor(depth))));
  float fd = fract(depth);
  float streak = smoothstep(0.0, 0.04, fd) * (1.0 - smoothstep(0.04, 0.7, fd));
  float width = pow(1.0 - smoothstep(0.0, 0.5, abs(fu)), 8.0);
  float fade = smoothstep(1.0, 1.35, r) * (1.0 - smoothstep(3.0, 9.0, r));
  vec3 tint = mix(vec3(1.0, 0.92, 0.8), vec3(1.0, 0.45, 0.1), fd);
  return tint * on * streak * width * fade;
}
#endif

// Distant spiral galaxies, one per (rare) grid cell.
vec3 galaxies(vec2 p, float t) {
  vec2 g = p * 3.2;
  vec2 id = floor(g);
  float h = hash12(id + 41.0);
  if (h < 0.7) return vec3(0.0);
  vec2 q = fract(g) - 0.5 - (hash22(id + 5.0) - 0.5) * 0.5;
  float size = mix(0.06, 0.15, hash12(id + 11.0));
  q = rot(hash12(id + 9.0) * TAU) * q;
  q.y /= mix(0.3, 0.9, hash12(id + 3.0));
  float r = length(q) / size;
  if (r > 1.6) return vec3(0.0);
  float th = atan(q.y, q.x);
  float arms = pow(0.5 + 0.5 * cos(2.0 * th - log(r + 0.04) * 5.0 + t * 0.05 + h * 20.0), 3.0);
  float disk = exp(-r * 3.0);
  float core = exp(-r * 14.0);
  vec3 tint = spectrum(hash12(id + 17.0));
  return (tint * disk * (0.2 + arms * 1.2) + vec3(1.0, 0.93, 0.85) * core * 1.4) * 0.5;
}

#if SCENE == FAR
// A lit sphere with banded, slowly rotating clouds and an atmosphere.
// Composite as col * (1 - cover) + result.
vec3 planet(vec2 uv, vec2 c, float r, vec3 L, vec3 base1, vec3 base2, vec3 atm, float bands,
            float seed, float t, out float cover) {
  cover = 0.0;
  vec2 q = (uv - c) / r;
  float d = length(q);
  if (d > 1.8) return vec3(0.0);
  vec2 qn = q / max(d, 1e-4);
  float litRim = max(dot(qn, L.xy), 0.0);
  vec3 col = atm * exp(-max(d - 1.0, 0.0) * r * 42.0) * step(1.0, d) * (0.06 + litRim * 0.9);
  if (d < 1.0) {
    float z = sqrt(1.0 - d * d);
    vec3 n = vec3(q, z);
    float ndl = dot(n, L);
    float lon = atan(q.x, z);
    vec2 st = vec2(lon * 1.3 + t * 0.012 + seed, q.y * bands);
    float w = fbm(st * vec2(1.0, 0.4) + seed * 3.0);
    float tex = fbm(vec2(st.x * 1.6, st.y + w * 2.2));
    vec3 surf = mix(base1, base2, smoothstep(0.25, 0.8, tex));
    vec3 disc = surf * (max(ndl, 0.0) * 0.95 + 0.012);
    disc += atm * pow(1.0 - z, 3.0) * (0.04 + smoothstep(-0.1, 0.5, ndl) * 1.1);
    float aa = 1.5 / (uRes.y * r);
    cover = 1.0 - smoothstep(1.0 - aa, 1.0, d);
    col = mix(col, disc, cover);
  }
  return col;
}

// Planetary rings in a tilted plane; front tells which half passes in front of the planet.
vec4 rings(vec2 uv, vec2 c, float r, out float front) {
  vec2 q = rot(-0.38) * ((uv - c) / r);
  front = step(q.y, 0.0);
  vec2 e = vec2(q.x, q.y / 0.2);
  float rr = length(e);
  float band = smoothstep(1.3, 1.42, rr) * (1.0 - smoothstep(2.15, 2.35, rr));
  float gap = smoothstep(0.015, 0.05, abs(rr - 1.83));
  float stripes = 0.45 + 0.55 * noise(vec2(rr * 26.0, 1.0));
  vec3 tint = mix(vec3(0.85, 0.62, 0.95), vec3(1.0, 0.82, 0.62), noise(vec2(rr * 7.0, 3.0)));
  float light = 0.35 + 0.65 * (1.0 - smoothstep(-0.4, 0.6, q.x / 2.3));
  return vec4(tint * light, band * gap * stripes * 0.75);
}
#endif

// ---------- the shattering ----------
// The body breaks along a jittered Voronoi pattern: denser (smaller pieces) around the impact point,
// with cracks warped by noise so the edges are jagged. Cracks run outwards from the impact first,
// then the pieces fly off, tumble in 3D and grow as they come towards the camera. For every pixel we
// undo each nearby piece's motion and test whether the point lands inside that piece's cell.
// The pieces are near-black rock, lit mostly from behind by the fireball, so their edges catch the
// light while their faces stay dark; fresh fracture faces glow and cool down.

const int NF = ${PIECES};
const int MAX_EDGES = ${MAX_EDGES};
const vec2 IMPACT_DIR = vec2(0.8115, 0.5843); // normalize(1.0, 0.72): where the meteor comes from

// Colour of hot matter: deep red → orange → yellow → white as t goes 0 → 1.
vec3 blackbody(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c = mix(vec3(0.4, 0.03, 0.005), vec3(1.0, 0.27, 0.035), smoothstep(0.0, 0.35, t));
  c = mix(c, vec3(1.0, 0.66, 0.28), smoothstep(0.3, 0.7, t));
  return mix(c, vec3(1.0, 0.95, 0.86), smoothstep(0.7, 1.0, t));
}

#if SCENE == BLAST
uniform sampler2D uEdges; // per piece, the half-planes that bound its cell: (normal, offset)
uniform vec2 uSeeds[NF]; // piece centres in the intact body, in units of its radius
uniform vec4 uPlace[NF]; // where each piece is now: centre, size, squash from tumbling
uniform vec4 uInverse[NF]; // 2x2 matrix from a screen offset back to the intact body

// Jagged cracks: the cell test runs in a noise-warped space (a function of position only,
// so neighbouring pieces still agree on their shared edge).
vec2 crackWarp(vec2 q) {
  return q + (vec2(noise(q * 4.0 + 1.7), noise(q * 4.0 + 8.3)) - 0.5) * 0.16
           + (vec2(noise(q * 13.0 + 3.1), noise(q * 13.0 + 5.9)) - 0.5) * 0.05;
}

float relief(vec2 q) {
  return noise(q * 7.0) * 0.6 + noise(q * 19.0) * 0.25 + noise(q * 47.0) * 0.1;
}

// e: 0 → 1 as the pieces fly apart. front: how far the cracks have run from the impact point.
// heat: glow of fresh fracture faces. fire: light from the fireball behind the pieces.
// env: the scene behind this pixel, used as light bouncing in from the surroundings.
vec3 shards(vec2 p, vec2 c0, float R0, float e, float front, float heat, float fire, vec3 env,
            out float cover) {
  cover = 0.0;
  float open = smoothstep(0.0, 0.02, e);
  float bestGrow = -1.0;
  int best = 0;
  float bCover = 0.0, bEdge = 0.0, bCrack = 0.0;
  vec2 bQ = vec2(0.0), bQw = vec2(0.0), bEn = vec2(0.0);

  for (int i = 0; i < NF; i++) {
    vec4 place = uPlace[i];
    float grow = place.z;
    vec2 d = p - place.xy;
    float bound = R0 * 0.85 * grow;
    if (dot(d, d) > bound * bound || grow <= bestGrow) continue;

    // Back to where this point was before the explosion.
    vec4 inv = uInverse[i];
    vec2 qs = uSeeds[i] + inv.xy * d.x + inv.zw * d.y;
    vec2 qw = crackWarp(qs);
    float rq = length(qw);
    vec2 rdir = qw / max(rq, 1e-4);
    float rimEdge = 0.985 + (noise(rdir * 3.0 + 2.0) - 0.5) * 0.05 - rq;
    float aa = 1.5 / (uRes.y * R0 * grow);
    if (rimEdge < -aa) continue;

    float crackEdge = 1e3;
    vec2 en = rdir;
    for (int j = 0; j < MAX_EDGES; j++) {
      vec4 side = texelFetch(uEdges, ivec2(j, i), 0);
      if (side.w < 0.5) break;
      float m = dot(qw, side.xy) - side.z;
      if (m < crackEdge) {
        crackEdge = m;
        if (m < rimEdge) en = -side.xy;
      }
      if (crackEdge < -aa) break;
    }
    float edge = min(rimEdge, crackEdge);
    if (edge < -aa) continue;

    bestGrow = grow;
    // While the pieces still touch, close the anti-aliasing seam between them.
    bCover = smoothstep(-aa, aa, edge + aa * (1.0 - open));
    bEdge = edge * grow * R0 * place.w;
    bCrack = crackEdge;
    bQ = qs;
    bQw = qw;
    bEn = en;
    best = i;
  }
  if (bestGrow < 0.0) return vec3(0.0);

  // Traits of the piece we hit; same formulas as in pieces.ts.
  float bIdx = float(best);
  float h = hash12(vec2(bIdx, 1.3));
  float h2 = hash12(vec2(bIdx, 7.7));
  float h3 = hash12(vec2(bIdx, 4.1));
  vec2 bSeed = uSeeds[best];
  vec2 bNow = uPlace[best].xy;
  float bNear = 1.0 - smoothstep(0.0, 1.1, length(bSeed - IMPACT_DIR * 0.9));
  float bSpin = e * (h3 - 0.5) * 4.0;
  float bPhi = e * (h2 - 0.5) * 8.0;
  vec2 bAx = vec2(cos(h * TAU), sin(h * TAU));
  bEn = rot(bSpin) * bEn;

  // Surface normal: a convex chunk with rocky relief, tumbled and spun into screen space.
  vec2 rq0 = bQ + bIdx * 3.1;
  float b0 = relief(rq0);
  vec2 g = (vec2(relief(rq0 + vec2(0.01, 0.0)), relief(rq0 + vec2(0.0, 0.01))) - b0) / 0.01;
  // While the pieces still touch, the body reads as one sphere; once apart, each is its own chunk.
  float apart = smoothstep(0.0, 0.1, e);
  vec2 bulge = mix(bQ * 0.9 / sqrt(max(1.0 - dot(bQ, bQ) * 0.81, 0.05)), (bQ - bSeed) * 1.3, apart);
  vec3 n = normalize(vec3(bulge - g * 0.07, 1.0));
  vec2 pp = vec2(-bAx.y, bAx.x);
  float a1 = dot(n.xy, bAx);
  float p1 = dot(n.xy, pp);
  float p2 = p1 * cos(bPhi) - n.z * sin(bPhi);
  float z2 = p1 * sin(bPhi) + n.z * cos(bPhi);
  n = vec3(rot(bSpin) * (bAx * a1 + pp * p2), z2);
  if (n.z < 0.0) n = -n; // we see whichever face points at us

  // Lights: the fireball sits behind the pieces (they fly towards us), plus a faint cool fill.
  vec2 toC = c0 - bNow;
  float dC = length(toC);
  vec2 toCd = toC / max(dC, 1e-4);
  vec3 Lk = normalize(vec3(toC, -(0.12 + (bestGrow - 1.0) * 0.3)));
  float atten = fire / (1.0 + dC * dC * 6.0);
  vec3 fireCol = blackbody(0.55 + 0.4 * fire);
  float key = max(dot(n, Lk), 0.0);
  float fill = max(dot(n, normalize(vec3(-0.55, 0.65, 0.5))), 0.0);

  // Near-black basalt with a little grain and the odd glinting fleck.
  vec3 albedo = vec3(0.075, 0.066, 0.062) * (0.55 + 0.9 * noise(bQ * 31.0 + bIdx));
  albedo += vec3(0.12, 0.11, 0.1) * smoothstep(0.86, 0.97, noise(bQ * 70.0 + bIdx * 2.0));
  // The fireball can only reach the front of a piece once there are gaps for its light to pass.
  vec3 envL = env / (1.0 + max(env.r, max(env.g, env.b))) * 1.6 * (0.15 + 0.85 * apart);
  vec3 col = albedo * (fireCol * key * atten * 6.0 * (0.15 + 0.85 * apart)
                       + (vec3(0.5, 0.56, 0.75) * 0.4 + envL * 0.7) * fill + envL * 0.15 + 0.03);

  // Backlit silhouette: edges facing the fireball catch its light, the others pick up the surroundings.
  float facing = max(dot(bEn, toCd), 0.0);
  float px = 1.0 / uRes.y;
  col += fireCol * exp(-bEdge / (px * 3.0)) * (0.25 + 0.75 * facing * facing) * atten * 3.0;
  col += vec3(0.55, 0.5, 0.7) * envL * exp(-bEdge / (px * 1.5)) * 0.6 * apart;

  // Fresh fracture faces glow where the cracks have reached, then cool down.
  float reached = 1.0 - smoothstep(front - 0.3, front, length(bQw - IMPACT_DIR * 0.95));
  float glow = exp(-bCrack / 0.01) * reached * heat;
  col += blackbody(heat * 0.9 + 0.05) * glow * (0.4 + heat * 2.2);
  col += blackbody(heat * 0.45) * exp(-bCrack / 0.035) * reached * heat * 0.35;
  // The rock around the impact point is molten for a moment.
  float melt = bNear * bNear * heat * smoothstep(0.35, 0.75, b0 + bNear * 0.4) * reached;
  col += blackbody(heat * 0.8) * melt * 1.4;

  cover = bCover * (1.0 - smoothstep(0.85, 1.0, e));
  return col;
}

// Dust and embers flung outwards; hot at first, then dark grit backlit by the explosion.
vec4 debris(vec2 pc, float R0, float k, float heat, float fire) {
  float r = length(pc);
  float a = atan(pc.y, pc.x) / TAU + 0.5;
  vec3 emit = vec3(0.0);
  float alpha = 0.0;
  for (int l = 0; l < 3; l++) {
    float fl = float(l);
    float bins = 140.0 + fl * 110.0;
    float sa = a * bins;
    float cell = floor(sa);
    float h1 = hash12(vec2(cell, 21.0 + fl));
    float h2 = hash12(vec2(cell, 37.0 + fl));
    float h3 = hash12(vec2(cell, 53.0 + fl));
    if (h2 < 0.4) continue;
    float pr = R0 * (0.2 + 0.75 * h3) + k * (0.25 + h1 * 1.7) * (1.0 + fl * 0.35);
    float cellW = TAU * r / bins;
    float sz = min((0.0012 + 0.0035 * h3) * (1.0 + k * fl * 1.5), cellW * 0.35);
    vec2 rel = vec2((r - pr) / (1.0 + k * 3.0 * h1), (fract(sa) - 0.2 - h2 * 0.6) * cellW);
    float m = smoothstep(sz, sz * 0.25, length(rel)) * (1.0 - smoothstep(0.75, 1.0, k));
    float hot = heat * (0.5 + 0.5 * h1);
    emit += blackbody(hot) * m * hot * 2.5 + blackbody(0.6) * m * fire * 0.25;
    alpha = max(alpha, m * (1.0 - hot) * 0.85);
  }
  return vec4(emit, alpha);
}
#endif

// ---------- the singularity ----------
#if SCENE == HOLE
vec3 singularity(vec2 p, float R, float t, out float occlusion) {
  float d = length(p);
  float x = (d - R) / R; // 0 at the event horizon

  // Flowing corona. Noise is sampled along the direction vector (not the angle),
  // so there is no seam; sliding the sample point inwards over time makes flames stream outwards.
  vec2 dir = p / max(d, 1e-4);
  float flow = x * 2.4 - t * 0.5;
  float n1 = fbm(dir * 1.9 + dir * flow * 0.9 + 3.1);
  float n2 = fbm(dir * 4.2 + dir * flow * 1.9 + n1 * 1.4 + 7.3);
  float flame = n1 * n2;

  float rim = exp(-abs(x) * mix(55.0, 22.0, n2));
  float corona = exp(-max(x, 0.0) * mix(9.0, 2.2, flame * 1.6)) * smoothstep(-0.015, 0.02, x);
  float rays = pow(fbm(dir * 7.5 + vec2(t * 0.02, -t * 0.015)), 3.0) * exp(-max(x, 0.0) * 1.6) * smoothstep(0.0, 0.1, x);

  vec3 hot = vec3(1.0, 0.94, 0.82);
  vec3 orange = vec3(1.0, 0.44, 0.07);
  vec3 deep = vec3(0.55, 0.07, 0.02);

  vec3 col = hot * rim * 1.7;
  col += mix(deep, orange, smoothstep(0.2, 0.7, n2)) * corona * 1.25;
  col += orange * rays * 0.9;

  // Tilted accretion disk with Doppler-ish brightening on one side.
  float tilt = 0.17;
  vec2 q = vec2(p.x * 0.985 + p.y * 0.17, p.y - p.x * 0.06);
  vec2 qd = vec2(q.x, q.y / tilt);
  float dd = length(qd) / R;
  // Branch cut of atan placed along the back of the disk (+y), which the hole always hides.
  float da = atan(qd.x, -qd.y);
  float band = smoothstep(1.12, 1.4, dd) * smoothstep(3.2, 1.6, dd);
  // Gas: stretched along the orbit (low angular, high radial frequency), sheared over time.
  float swirl = fbm(vec2(da * 2.0 - t * 0.35, dd * 3.0));
  float gas = fbm(vec2(da * 3.0 - t * 0.7 + swirl * 1.2, dd * 16.0 - swirl * 2.0));
  float doppler = 1.0 + 0.7 * (-qd.x / max(length(qd), 1e-3));
  float disk = band * (0.2 + gas * gas * 1.9) * doppler;
  vec3 diskCol = mix(orange, hot, smoothstep(2.1, 1.25, dd) * gas) * disk * 1.1;

  // Back half of the disk is hidden by the hole, the front half passes over it.
  float front = step(0.0, -q.y);
  occlusion = smoothstep(R * 0.985, R * 0.93, d);
  col += diskCol * mix(1.0 - occlusion, 1.0, front);

  // Lensed photon ring hugging the horizon.
  col += hot * exp(-abs(x + 0.03) * 140.0) * 0.9;
  return col;
}
#endif

void main() {
  vec2 uv0 = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  float t = uTime;
  float s = clamp(uLaunch, 0.0, 1.0);
  float sing = uSingularity;
  float aspect = uRes.x / uRes.y;

  // ---------- timeline (all scroll-driven; scrolling slowly plays it in slow motion) ----------
  const float IMPACT = 0.3;
  float travel = smoothstep(0.0, 0.3, s);
  float unstable = smoothstep(0.06, 0.3, s);
  // A near-instant cut (hidden by the impact flash): a slow cross-fade would leave a ghost of the
  // cracked rock over the intact hole if you stop scrolling right at the impact.
  float hit = smoothstep(IMPACT - 0.0004, IMPACT + 0.0004, s) * sing;
  float shatter = smoothstep(IMPACT + 0.02, 0.8, s);
  float blast = smoothstep(IMPACT + 0.01, 0.62, s);
  float settle = smoothstep(0.82, 1.0, s);
  float singFade = (1.0 - hit) * sing;
  float infallAmt = smoothstep(0.02, 0.2, s) * (1.0 - hit) * sing;

  // ---------- camera: impact shake, roll, and flying forward towards a wandering vanishing point ----
  float shakeAmt = exp(-pow((s - IMPACT - 0.012) / 0.022, 2.0)) * sing;
  vec2 shake = vec2(sin(t * 71.0), cos(t * 59.0)) * 0.014 * shakeAmt;
  float afterIn = smoothstep(0.0, 0.6, uAfter);
  float roll = sin(s * 5.0) * 0.11 * blast * sing + sin(uAfter * 1.1 + 0.6) * 0.07 * afterIn;
  vec2 uv = rot(roll) * (uv0 + shake);
  float depth = s * 1.4 * sing + uAfter * 0.55;
  float steer = max(smoothstep(0.3, 0.7, s) * sing, 1.0 - sing);
  vec2 vp = vec2(sin(depth * 1.3) * 0.18, sin(depth * 0.9 + 1.0) * 0.08) * steer;

  // Hole geometry: it slides from the title to the middle of the screen as you start scrolling.
  vec2 mouse = uMouse * (1.0 - travel);
  float R = min(0.155, 0.26 * aspect) * (1.0 + 0.45 * unstable);
  vec2 c = uFocus * (1.0 - smoothstep(0.0, 0.3, s)) + mouse * vec2(0.035, 0.025);

  // Gravitational lensing around the hole.
  vec2 pc = uv - c;
  float pl = max(length(pc), 1e-4);
  float lens = (R * R * 1.15) / max(pl, R * 0.6) * singFade;
  vec2 luv = uv - (pc / pl) * lens;

  // Shockwave from the explosion; inside it lies the far side.
  float rl = length(pc);
  vec2 udir = pc / max(rl, 1e-4);
  float ringR = smoothstep(IMPACT + 0.01, 0.86, s) * 2.6;
  float rr = rl + (noise(udir * 4.0 + t * 0.2) - 0.5) * 0.12 * min(ringR, 1.0);
  float reveal = mix(1.0, 1.0 - smoothstep(ringR - 0.45, ringR, rr), sing);

  // Stars stream past from the first pixel; strongest through the explosion; a gentle cruise after.
  float warp = (0.18 + 0.32 * travel + 0.25 * blast) * (1.0 - settle * 0.82) * smoothstep(0.0, 0.03, s) * sing;
  warp = max(warp, uBoost * 0.75 * max(settle, 1.0 - sing));

  // Everything ahead expands as we fly forward into it (each layer at its own depth).
  vec2 fwd = luv - vp;

  // Background: nebula. Home side is ember orange; the far side is violet, teal and magenta.
  vec2 np = fwd * exp(-depth * 0.35) * 1.1 + vec2(0.0, uDrift * 0.3) + uMouse * 0.02;
  float nb = fbm(np * 1.4 + vec2(t * 0.008, 0.0));
  float nb2 = fbm(np * 2.8 - nb * 1.5 + vec2(0.0, t * 0.012));
  vec3 nebula = mix(vec3(0.06, 0.012, 0.03), vec3(0.5, 0.14, 0.03), nb2);
  nebula *= smoothstep(0.3, 0.95, nb) * (0.42 + 0.25 * unstable * sing);
  float ember = pow(max(0.0, 1.0 - length(uv - vec2(0.0, -0.9)) * 0.75), 3.0);
  nebula += vec3(0.35, 0.08, 0.01) * ember * 0.5;
  if (reveal > 0.001) {
    float hueShift = uAfter * 0.08 + s * 0.3;
    vec3 far = mix(vec3(0.2, 0.05, 0.42), vec3(0.02, 0.36, 0.44),
                   smoothstep(0.3, 0.7, nb2 + sin(hueShift * TAU) * 0.15));
    far = mix(far, vec3(0.6, 0.06, 0.32),
              smoothstep(0.55, 0.85, nb + cos(hueShift * TAU) * 0.1) * 0.75);
    far *= smoothstep(0.25, 0.95, nb) * 0.6;
    far += vec3(0.32, 0.09, 0.02) * ember * 0.35;
    nebula = mix(nebula, far, reveal);
  }

  vec3 stars = vec3(0.0);
  stars += starLayer(fwd * exp(-depth * 0.25) + mouse * 0.01, 22.0, 1.0, t) * 0.9;
  stars += starLayer(fwd * exp(-depth * 0.45) + mouse * 0.02, 38.0, 2.0, t) * 0.65;
  stars += starLayer(fwd * exp(-depth * 0.7) + mouse * 0.035, 70.0, 3.0, t) * 0.45;
  stars *= 1.0 - warp * 0.6;
  vec3 streaks = vec3(0.0);
  if (warp > 0.002) {
    streaks = warpStreaks(uv - vp + mouse * 0.02, t, warp, max(reveal, blast * sing)) * (0.25 + warp * 1.4);
  }

  vec3 col = nebula + stars + streaks;
  if (reveal > 0.001) {
    col += galaxies(fwd * exp(-depth * 0.3) + uMouse * 0.015, t) * reveal;
  }

#if SCENE == FAR
  // ---------- the far side: planets we fly past ----------
  if (reveal > 0.001) {
    float edge = 0.5 * aspect;
    float sc = clamp(aspect / 1.4, 0.55, 1.0);
    vec2 par = uMouse * 0.012;
    float cover;
    vec3 pcol;

    // The landing zone: a green, Earth-like planet rising from below at the end of the launch.
    float landing = settle * (1.0 - smoothstep(1.0, 1.6, uAfter)) * sing;
    if (landing > 0.001) {
      float RG = 1.05 * max(1.0, sc);
      vec2 cG = vec2(0.0, mix(-2.5, -1.4, settle) + uAfter * 0.6) + par * 0.5;
      pcol = planet(uv, cG, RG, normalize(vec3(-0.3, 0.8, 0.5)), vec3(0.1, 0.42, 0.18),
                    vec3(0.45, 0.78, 0.32), vec3(0.45, 0.75, 1.0), 4.0, 5.0, t, cover);
      col = col * (1.0 - cover * landing) + pcol * landing;
    }

    // Horizon of a huge planet that rises at the very end of the page, with a sunrise on its limb.
    float RD = 2.2;
    float rise = smoothstep(0.78, 1.0, uDrift);
    vec2 cD = vec2(0.0, mix(-3.4, -2.4, rise)) + par * 0.5;
    if (rise > 0.0) {
      pcol = planet(uv0, cD, RD, normalize(vec3(0.0, 0.35, -1.0)), vec3(0.015, 0.02, 0.05),
                    vec3(0.08, 0.1, 0.2), vec3(0.4, 0.55, 1.0), 9.0, 4.0, t, cover);
      col = col * (1.0 - cover * reveal) + pcol * reveal;
      vec2 sun = vec2(0.0, cD.y + RD);
      vec2 sd = uv0 - sun;
      float sunGlow = exp(-length(sd * vec2(0.5, 1.0)) * 9.0) * 0.9
                    + exp(-abs(sd.y) * 90.0) * exp(-abs(sd.x) * 2.5) * 0.45;
      col += vec3(1.0, 0.6, 0.25) * sunGlow * reveal * smoothstep(-0.5, -0.2, sun.y);
    }

    // Fly-bys: each planet starts small near the vanishing point, grows as we approach and slides
    // out past the edge of the screen. z runs 0 → 1 over ~2.4 screens of scrolling around its anchor.
    // Violet gas giant with rings, passing on the left near the outro.
    float zB = clamp((uAfter - 2.6 + 1.2) / 2.4, 0.0, 1.0);
    if (zB > 0.0 && zB < 1.0) {
      float g = 0.3 + zB * zB * 2.2;
      float RB = 0.2 * sc * g;
      vec2 cB = vp + vec2(-(0.12 + zB * zB * edge * 1.3), 0.06 + zB * 0.25) + par;
      float fadeB = smoothstep(0.0, 0.12, zB);
      float front;
      vec4 rg = rings(uv, cB, RB, front);
      col = mix(col, rg.rgb, rg.a * (1.0 - front) * fadeB);
      pcol = planet(uv, cB, RB, normalize(vec3(-0.7, 0.45, 0.4)), vec3(0.22, 0.07, 0.38),
                    vec3(0.85, 0.48, 0.78), vec3(0.7, 0.45, 1.0), 7.0, 1.0, t, cover);
      col = col * (1.0 - cover * fadeB) + pcol * fadeB;
      col = mix(col, rg.rgb, rg.a * front * fadeB);
    }

    // Teal ice giant passing on the right, behind the project overview, with its small moon.
    vec3 LA = normalize(vec3(0.75, 0.45, 0.35));
    float zA = clamp((uAfter - 1.7 + 1.2) / 2.4, 0.0, 1.0);
    if (zA > 0.0 && zA < 1.0) {
      float g = 0.3 + zA * zA * 2.2;
      float RA = 0.22 * sc * g;
      vec2 cA = vp + vec2(0.14 + zA * zA * edge * 1.3, -0.04 + zA * 0.2) + par;
      float fadeA = smoothstep(0.0, 0.12, zA);
      pcol = planet(uv, cA, RA, LA, vec3(0.04, 0.26, 0.34), vec3(0.4, 0.78, 0.82),
                    vec3(0.3, 0.8, 1.0), 3.0, 2.0, t, cover);
      col = col * (1.0 - cover * fadeA) + pcol * fadeA;
    }
    float zC = clamp((uAfter - 2.0 + 0.8) / 1.6, 0.0, 1.0);
    if (zC > 0.0 && zC < 1.0) {
      float g = 0.3 + zC * zC * 3.0;
      float RC = 0.04 * sc * g;
      vec2 cC = vp + vec2(0.08 + zC * zC * edge * 1.1, -0.1 - zC * 0.25) + par * 2.0;
      float fadeC = smoothstep(0.0, 0.12, zC);
      pcol = planet(uv, cC, RC, LA, vec3(0.2, 0.1, 0.07), vec3(0.75, 0.5, 0.36),
                    vec3(1.0, 0.55, 0.3), 1.5, 3.0, t, cover);
      col = col * (1.0 - cover * fadeC) + pcol * fadeC;
    }
  }
#endif

#if SCENE != HOLE
  // ---------- the explosion: flowing colour gas, shockwave and debris ----------
  float gasAmt = blast * (1.0 - settle * 0.7) * sing;
  if (gasAmt > 0.001) {
    float r = rl;
    vec2 qd = udir;
    // Plumes stream outwards: the sample point slides inwards as you scroll (and slowly over time).
    float flow = r * 1.6 - s * 5.0 - t * 0.04;
    float g1 = fbm(qd * 2.2 + vec2(flow, -flow * 0.6));
    float g2 = fbm(qd * 4.5 + vec2(-flow * 1.3, flow) + g1 * 1.6);
    float plume = smoothstep(0.35, 0.85, g1 * 0.6 + g2 * 0.6);
    float inside = 1.0 - smoothstep(ringR * 0.55, ringR * 1.05, r);
    // Hue varies smoothly with direction (atan would jump at ±180° and leave a seam).
    vec3 gasCol = spectrum(g2 * 0.9 + dot(qd, vec2(0.14, 0.09)) + s * 0.8 + 0.55);
    col += gasCol * plume * inside * gasAmt * 0.75;

    float w = 0.06 + ringR * 0.05;
    float front = exp(-pow((rr - ringR) / w, 2.0));
    float ragged = 0.6 + 0.4 * noise(udir * 10.0 + ringR * 3.0);
    col += spectrum(dot(udir, vec2(0.22, 0.12)) + s) * front * ragged * gasAmt * (1.0 - smoothstep(1.2, 2.4, ringR)) * 0.8;

    for (int i = 0; i < 2; i++) {
      float fi = float(i);
      float sa = (atan(pc.y, pc.x) / TAU + 0.5) * (90.0 + fi * 70.0);
      float cell = floor(sa);
      float hh = hash12(vec2(cell, 3.0 + fi));
      float pr = fract(hh * 7.0 + s * (1.2 + hh) + t * 0.015) * ringR * 1.1;
      float seg = (r - pr) / (0.02 + ringR * 0.06);
      float spark = smoothstep(-1.0, 0.0, seg) * (1.0 - smoothstep(0.0, 0.15, seg));
      float sw = pow(1.0 - smoothstep(0.0, 0.5, abs(fract(sa) - 0.5)), 6.0);
      col += spectrum(hh * 2.3 + fi * 0.4) * spark * sw * step(0.45, hash12(vec2(cell, 9.0 + fi))) * gasAmt * 1.2;
    }
  }
#endif

#if SCENE == HOLE
  // Matter spiralling into the hole from the first scroll.
  if (infallAmt > 0.001) {
    col += infall(pc, R, t) * infallAmt * 1.2;
  }

  // The intact black hole, growing restless until the meteor hits it.
  if (singFade > 0.001) {
    float occ;
    vec3 sh = singularity(pc, R, t + s * 6.0, occ);
    sh *= 1.0 + unstable * 0.6;
    occ *= singFade;
    col = col * (1.0 - occ) + sh * singFade + streaks * occ * 0.85;
  }
#endif

#if SCENE == BLAST
  // ---------- after the impact ----------
  float age = max(s - IMPACT, 0.0);
  float fire = hit * exp(-age / 0.09);
  float heat = hit * exp(-age / 0.06);

  // Fireball: bursts out from the impact side, swells, cools from white to deep red and thins out.
  if (hit > 0.001 && age < 0.5) {
    vec2 fc = c + IMPACT_DIR * R * 0.4 * exp(-age * 10.0);
    float rad = R * (0.6 + 5.5 * sqrt(age / 0.5));
    vec2 fp = uv - fc;
    float fl = length(fp);
    float fr = fl / rad;
    if (fr < 1.6) {
      vec2 fdir = fp / max(fl, 1e-4);
      // Sampled along the direction (no atan seam); sliding inwards makes the gas billow outwards.
      float n1 = fbm(fdir * 2.4 + fdir * (fr * 1.8 - age * 7.0) + 11.0);
      float n2 = fbm(fp / rad * 3.2 + n1 * 1.6 + vec2(age * 2.0, -age));
      float shape = fr + (n1 - 0.5) * 0.75 + (n2 - 0.5) * 0.4;
      float dens = 1.0 - smoothstep(0.3, 1.0, shape);
      float life = exp(-age / 0.11);
      float temp = clamp(life * (1.2 - shape * 0.9) * (0.5 + n2 * 0.8), 0.0, 1.0);
      float fade = 1.0 - smoothstep(0.25, 0.5, age);
      // Soot dims what lies behind the cooling cloud a little.
      col *= 1.0 - dens * (1.0 - life) * 0.35 * fade;
      col += blackbody(temp) * dens * (0.15 + 2.6 * temp * temp) * fade * hit;
    }
  }

  // Dust and embers, then the pieces of the hole flying towards the camera.
  if (hit > 0.001 && shatter < 1.0) {
    vec4 dust = debris(pc, R, shatter, heat, fire);
    col = mix(col, vec3(0.02, 0.018, 0.02) + blackbody(0.6) * fire * 0.15, dust.a) + dust.rgb;

    float cover;
    float front = smoothstep(IMPACT - 0.002, IMPACT + 0.018, s) * 2.3;
    vec3 shard = shards(uv, c, R, shatter, front, heat, fire, col, cover);
    col = mix(col, shard, cover * hit);
  }
#endif

#if SCENE == HOLE
  // The meteor: comes in from the top right, speeding up, with a burning tail.
  float meteorAmt = smoothstep(0.04, 0.09, s) * (1.0 - hit) * sing;
  if (meteorAmt > 0.001) {
    float mt = smoothstep(0.05, IMPACT, s);
    mt *= 0.35 + 0.65 * mt; // speeds up as it closes in
    vec2 from = c + normalize(vec2(1.0, 0.72)) * (0.75 + 0.3 * aspect);
    vec2 mdir = normalize(c - from);
    vec2 mpos = mix(from, c - mdir * R * 0.9, mt);
    vec2 dm = uv - mpos;
    float along = dot(dm, -mdir);
    float perp = abs(dot(dm, vec2(-mdir.y, mdir.x)));
    float tailLen = 0.22 + mt * 0.55;
    float behind = max(along, 0.0); // ahead of the head there is no tail (and no division by ~0)
    float tail = step(0.0, along) * exp(-behind / tailLen) * exp(-perp / (0.006 + behind * 0.07));
    float flick = 0.7 + 0.3 * noise(vec2(behind * 30.0 - t * 25.0, perp * 80.0));
    float head = exp(-length(dm) * 38.0);
    vec3 mcol = vec3(1.0, 0.9, 0.7) * head * 3.5;
    mcol += mix(vec3(1.0, 0.6, 0.2), vec3(0.85, 0.2, 0.05), clamp(behind / tailLen, 0.0, 1.0)) * tail * flick * 1.7;
    mcol += vec3(1.0, 0.5, 0.15) * exp(-length(dm) * 9.0) * 0.3 * (0.3 + mt);
    col += mcol * meteorAmt;
  }
#endif

  // Impact flash at the point of contact: a hot core and a wide warm glow, gone within a moment.
  float flare = exp(-pow((s - IMPACT - 0.004) / 0.016, 2.0)) * sing;
  float fd = length(uv - (c + IMPACT_DIR * R * 0.95));
  col += (vec3(1.0, 0.93, 0.8) * exp(-fd * 30.0) * 2.5 + vec3(1.0, 0.45, 0.12) * exp(-fd * 9.0) * 0.3) * flare;

  // Tone map, vignette, grain
  col = 1.0 - exp(-col * 1.25);
  float vig = 1.0 - 0.6 * pow(length(uv0 * vec2(0.75, 1.0)), 2.2);
  col *= clamp(vig, 0.0, 1.0);
  col += (hash12(gl_FragCoord.xy + fract(t * 7.3) * 113.0) - 0.5) * 0.025;
  outColor = vec4(col, 1.0);
}`;
