import { describe, expect, it } from 'vitest';
import { cellEdges, MAX_EDGES, PIECES, placePieces, SEEDS } from './pieces.ts';

describe('cellEdges', () => {
  it('fits every cell in the edge texture', () => {
    for (let i = 0; i < PIECES; i++) {
      const count = cellEdges(i).length;
      expect(count).toBeGreaterThan(1);
      expect(count).toBeLessThanOrEqual(MAX_EDGES);
    }
  });

  it('puts every point of the body in the cell of its nearest seed', () => {
    const cells = SEEDS.map((_, i) => cellEdges(i));
    for (let x = -1; x <= 1; x += 0.053) {
      for (let y = -1; y <= 1; y += 0.053) {
        if (Math.hypot(x, y) > 1) continue;
        const distances = SEEDS.map(([sx, sy]) => Math.hypot(x - sx, y - sy));
        const nearest = distances.indexOf(Math.min(...distances));
        const inside = cells.flatMap((edges, i) =>
          edges.every(([nx, ny, offset]) => x * nx + y * ny >= offset) ? [i] : [],
        );
        expect(inside).toEqual([nearest]);
      }
    }
  });
});

describe('placePieces', () => {
  it('leaves the body whole before the explosion', () => {
    const place = new Float32Array(PIECES * 4);
    const inverse = new Float32Array(PIECES * 4);
    placePieces(0, 0.2, place, inverse);
    SEEDS.forEach(([x, y], i) => {
      expect(place[i * 4]).toBeCloseTo(x * 0.2);
      expect(place[i * 4 + 1]).toBeCloseTo(y * 0.2);
      expect([...inverse.slice(i * 4, i * 4 + 4)].map((n) => Math.round(n) + 0)).toEqual([
        5, 0, 0, 5,
      ]);
    });
  });
});
