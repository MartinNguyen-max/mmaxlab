/** Side length of the noise lattice; the shader wraps around it. */
export const NOISE_SIZE = 256;

const fract = (x: number) => x - Math.floor(x);

/** The shader's hash12, so the baked noise looks the same as hashing on the GPU did. */
export function hash12(x: number, y: number): number {
  let a = fract(x * 0.1031);
  let b = fract(y * 0.1031);
  let c = a;
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d;
  b += d;
  c += d;
  return fract((a + b) * c);
}

/**
 * RGBA texels with the hashes of the cell corners (0,0) (1,0) (0,1) (1,1), so the shader needs a
 * single fetch per noise sample and still interpolates at full precision.
 */
export function createNoiseData(): Uint8Array {
  const n = NOISE_SIZE;
  const lattice = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) lattice[y * n + x] = hash12(x - n / 2, y - n / 2) * 255;
  }
  const at = (x: number, y: number) => lattice[(y % n) * n + (x % n)] ?? 0;
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      data.set([at(x, y), at(x + 1, y), at(x, y + 1), at(x + 1, y + 1)], (y * n + x) * 4);
    }
  }
  return data;
}
