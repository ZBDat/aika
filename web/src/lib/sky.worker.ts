// Generate the sky once per aspect ratio off the interaction thread. Only
// the two translucent layers move. No graph coordinates or note text enter here.
export {};

let seed = 341;
function random() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed / 4294967296;
}
const table = Float32Array.from({ length: 65536 }, random);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const bell = (x: number) => Math.exp(-x * x);

function noise(x: number, y: number) {
  const i = Math.floor(x),
    j = Math.floor(y);
  const a = x - i,
    b = y - j,
    u = a * a * (3 - 2 * a),
    v = b * b * (3 - 2 * b);
  const x0 = i & 255,
    x1 = (i + 1) & 255,
    y0 = (j & 255) << 8,
    y1 = ((j + 1) & 255) << 8;
  return mix(
    mix(table[y0 + x0], table[y0 + x1], u),
    mix(table[y1 + x0], table[y1 + x1], u),
    v,
  );
}

function turbulence(x: number, y: number, n: number) {
  let total = 0,
    amp = 0.53;
  for (let i = 0; i < n; i++) {
    total += amp * noise(x, y);
    const k = 1.78 * x - 1.09 * y + 9.32;
    y = 1.09 * x + 1.78 * y + 11.2;
    x = k;
    amp *= 0.5;
  }
  return total;
}

function density(u: number, v: number, aspect: number) {
  const x = u * aspect * 3.6,
    y = v * 3.6;
  const warp = turbulence(x * 0.79 + 6, y * 0.79, 5) - 0.48;
  const curl = turbulence(x * 1.24 + warp * 2.2, y * 1.24 + 15, 6) - 0.5;
  const z = turbulence(x * 2.3 + warp * 5, y * 2.3 + curl * 3, 7);
  const s =
    v + 0.66 * u - 0.83 + Math.sin(7 * u) * 0.045 + 0.51 * warp + 0.17 * curl;
  const lane =
    bell(s * 6.1) + 0.46 * bell((s - 0.19) * 9) + 0.45 * bell((s + 0.125) * 16);
  const knots =
    bell((u - 0.24) * 6) * bell((v - 0.31) * 4.8) +
    bell((u - 0.8) * 5.9) * bell((v - 0.55) * 5);
  const gas =
    (lane + 0.62 * knots) * Math.min(1, Math.max(0, (z - 0.18) * 2.22)) ** 2.15;
  const strands =
    bell((s + 0.03 + 0.12 * (z - 0.5)) * 30) * 0.33 +
    bell((s - 0.153) * 40) * 0.21;
  const shadow = 1 - 0.92 * bell((s - 0.048 + z * 0.028) * 26);
  return shadow * (gas + strands) * (0.55 + z * 0.68);
}

self.onmessage = ({
  data: { width, height },
}: MessageEvent<{ width: number; height: number }>) => {
  const aspect = Math.max(0.6, Math.min(2.3, width / height));
  const sky = new ImageData(width, height);
  const stars = new ImageData(width, height);
  seed = 611;
  for (let i = 0; i < width * height; i++) {
    const gas = density(
      (i % width) / width,
      Math.floor(i / width) / height,
      aspect,
    );
    const brightness = gas * (27 + random() * 8);
    const j = 4 * i;
    sky.data[j] = 135;
    sky.data[j + 1] = 186;
    sky.data[j + 2] = 253;
    sky.data[j + 3] = brightness * 1.5;
    if (random() < 0.005 + 0.045 * gas) {
      stars.data[j] = 195;
      stars.data[j + 1] = 218;
      stars.data[j + 2] = 255;
      stars.data[j + 3] = 38 + 160 * random() ** 4;
    }
  }
  self.postMessage(
    { sky, stars },
    { transfer: [sky.data.buffer, stars.data.buffer] },
  );
};
