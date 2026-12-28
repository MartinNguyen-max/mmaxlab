import { hash12 } from './noiseTexture.ts';

/**
 * The rock pieces of the shattering, worked out on the CPU: which cells touch each other (fixed) and
 * where each piece is (once per frame). The shader used to redo all of this for every pixel.
 */
export const PIECES = 40;
/** Texels per piece in the edge texture; unused ones are zero. */
export const MAX_EDGES = 12;

const TAU = Math.PI * 2;
/** Same as IMPACT_DIR in the shader. */
const IMPACT = [0.8115, 0.5843] as const;
type Vec2 = readonly [number, number];

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function normalize(x: number, y: number): Vec2 {
  const l = Math.max(Math.hypot(x, y), 1e-6);
  return [x / l, y / l];
}

/**
 * Piece centres in units of the body radius. The first 12 cluster around the impact point, the rest
 * follow a jittered golden-angle spiral, so cells are irregular but never degenerate.
 */
export const SEEDS: readonly Vec2[] = Array.from({ length: PIECES }, (_, i) => {
  const h = hash12(i, 3.7);
  const h2 = hash12(i, 8.1);
  if (i < 12) {
    const spread = 0.45 * Math.sqrt(h2);
    const x = IMPACT[0] * 0.8 + Math.cos(h * TAU) * spread;
    const y = IMPACT[1] * 0.8 + Math.sin(h * TAU) * spread;
    const l = Math.max(Math.hypot(x, y), 1e-4);
    const k = Math.min(l, 0.93) / l;
    return [x * k, y * k];
  }
  const k = i - 12;
  const r = Math.sqrt((k + 0.5) / 28) * 0.95 + (h2 - 0.5) * 0.08;
  const a = k * 2.39996 + (h - 0.5) * 0.7;
  return [Math.cos(a) * r, Math.sin(a) * r];
});

/** Half-plane [nx, ny, offset]: a point is on the cell's side when dot(p, n) > offset. */
export type Edge = readonly [number, number, number];

function bisector(a: Vec2, b: Vec2): Edge {
  const [nx, ny] = normalize(a[0] - b[0], a[1] - b[1]);
  return [nx, ny, (nx * (a[0] + b[0]) + ny * (a[1] + b[1])) / 2];
}

/** The edges that actually bound a cell: bisectors with a visible stretch inside the body. */
export function cellEdges(i: number, seeds: readonly Vec2[] = SEEDS): Edge[] {
  const self = seeds[i];
  if (!self) return [];
  const all = seeds.filter((_, j) => j !== i).map((other) => bisector(self, other));
  return all.filter((edge) => {
    const [nx, ny, offset] = edge;
    // Walk along the bisector, p = n·offset + t·(-ny, nx), and clip t: first to the body…
    const reach = 1.15 ** 2 - offset ** 2;
    if (reach <= 0) return false;
    let from = -Math.sqrt(reach);
    let to = -from;
    // …then to our side of every other bisector.
    for (const other of all) {
      if (other === edge) continue;
      const [mx, my, limit] = other;
      const slope = my * nx - mx * ny;
      const gap = limit - offset * (nx * mx + ny * my);
      if (Math.abs(slope) < 1e-9) {
        if (gap > 0) return false;
      } else if (slope > 0) from = Math.max(from, gap / slope);
      else to = Math.min(to, gap / slope);
      if (from > to) return false;
    }
    return true;
  });
}

/** RGBA float texels, MAX_EDGES wide and PIECES high: (nx, ny, offset, 1), zero = no more edges. */
export function createEdgeData(): Float32Array {
  const data = new Float32Array(MAX_EDGES * PIECES * 4);
  for (let i = 0; i < PIECES; i++) {
    cellEdges(i)
      .slice(0, MAX_EDGES)
      .forEach((edge, k) => data.set([...edge, 1], (i * MAX_EDGES + k) * 4));
  }
  return data;
}

const TRAITS = SEEDS.map(([x, y], i) => {
  const h = hash12(i, 1.3);
  const h2 = hash12(i, 7.7);
  const h3 = hash12(i, 4.1);
  const near = 1 - smoothstep(0, 1.1, Math.hypot(x - IMPACT[0] * 0.9, y - IMPACT[1] * 0.9));
  // Thrown away from the impact, carrying some of the meteor's momentum.
  const out = normalize(x - IMPACT[0] * 0.3 + 1e-4, y - IMPACT[1] * 0.3 + 1e-4);
  const v = normalize(out[0] - IMPACT[0] * 0.45, out[1] - IMPACT[1] * 0.45);
  return { h, h2, h3, near, v, seed: [x, y] as const };
});

/**
 * Fills `place` with (centre.xy, size, squash) and `inverse` with the 2×2 matrix (column-major) that
 * takes a screen offset from the centre back to the body. The body sits in the middle of the screen
 * by the time it breaks.
 */
export function placePieces(
  e: number,
  radius: number,
  place: Float32Array,
  inverse: Float32Array,
): void {
  TRAITS.forEach(({ h, h2, h3, near, v, seed }, i) => {
    const fly = e * (0.45 + h * 1.3 + near * 0.7);
    const grow = 1 + e * e * (0.5 + h2 * h2 * 4.5);
    const spin = e * (h3 - 0.5) * 4;
    const phi = e * (h2 - 0.5) * 8; // tumble around an in-plane axis
    const ax = Math.cos(h * TAU);
    const ay = Math.sin(h * TAU);
    const squash = Math.max(Math.abs(Math.cos(phi)), 0.2);
    place.set(
      [
        seed[0] * radius + v[0] * fly,
        seed[1] * radius + v[1] * fly - e * e * 0.12 * h3,
        grow,
        squash,
      ],
      i * 4,
    );
    // stretch(axis) · rot(-spin) / (grow · radius), with the shader's rot(a) = [c -s; s c] columns.
    const c = Math.cos(spin);
    const s = Math.sin(spin);
    const k = 1 / squash - 1;
    const m = 1 / (grow * radius);
    const column = (x: number, y: number): Vec2 => {
      const along = (x * ax + y * ay) * k;
      return [(x + ax * along) * m, (y + ay * along) * m];
    };
    inverse.set([...column(c, -s), ...column(s, c)], i * 4);
  });
}
