import { deflateSync } from "node:zlib";
import type { MockUser } from "../types.ts";

/**
 * Builds a distinct passport-style photo for each mock user: a coloured
 * portrait (colour picked from the user's sub) with their initials, as a PNG.
 * Real eFaas returns the citizen's ID card photo; a per-user picture makes it
 * easy to see that the right photo reached the right account.
 */

const WIDTH = 240;
const HEIGHT = 300;

/** 5×7 bitmap glyphs, one string of 5 bits per row. */
const GLYPHS: Record<string, string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "10001", "11001", "10101", "10011", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "10101", "01010"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "?": ["01110", "10001", "00001", "00010", "00100", "00000", "00100"],
};

/** Muted, photo-like background colours. */
const BACKGROUNDS: [number, number, number][] = [
  [52, 101, 164],
  [46, 125, 98],
  [156, 84, 58],
  [111, 76, 155],
  [176, 128, 38],
  [40, 116, 136],
  [150, 62, 98],
  [86, 99, 112],
];

function hash(text: string): number {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

export function initialsOf(
  user: Pick<MockUser, "first_name" | "last_name">,
): string {
  const pick = (s: string) => s.trim().charAt(0).toUpperCase();
  const letters = [pick(user.first_name), pick(user.last_name)]
    .filter(Boolean)
    .map((c) => (GLYPHS[c] ? c : "?"));
  return letters.join("") || "?";
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function encodePng(rgb: Uint8Array, width: number, height: number): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0; // filter: none
    rgb.subarray(y * width * 3, (y + 1) * width * 3).forEach((v, i) => {
      raw[y * (width * 3 + 1) + 1 + i] = v;
    });
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array()),
  ]);
}

const cache = new Map<string, string>();

/** The user's photo as base64 PNG, the way eFaas returns it. */
export function photoBase64(user: MockUser): string {
  const initials = initialsOf(user);
  const key = `${user.sub}:${initials}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const [r, g, b] = BACKGROUNDS[hash(user.sub) % BACKGROUNDS.length] as [
    number,
    number,
    number,
  ];
  const pixels = new Uint8Array(WIDTH * HEIGHT * 3);

  // Background with a soft top-to-bottom shade, like a studio backdrop.
  for (let y = 0; y < HEIGHT; y++) {
    const shade = 1.15 - (0.3 * y) / HEIGHT;
    for (let x = 0; x < WIDTH; x++) {
      const i = (y * WIDTH + x) * 3;
      pixels[i] = Math.min(255, r * shade);
      pixels[i + 1] = Math.min(255, g * shade);
      pixels[i + 2] = Math.min(255, b * shade);
    }
  }

  // Initials in white, centred.
  const scale = 14;
  const gap = 2;
  const textWidth =
    initials.length * 5 * scale + (initials.length - 1) * gap * scale;
  const left = Math.floor((WIDTH - textWidth) / 2);
  const top = Math.floor((HEIGHT - 7 * scale) / 2);
  [...initials].forEach((letter, n) => {
    const rows = GLYPHS[letter] ?? (GLYPHS["?"] as string[]);
    const originX = left + n * (5 + gap) * scale;
    rows.forEach((row, gy) => {
      [...row].forEach((bit, gx) => {
        if (bit !== "1") return;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const i =
              ((top + gy * scale + dy) * WIDTH + originX + gx * scale + dx) * 3;
            pixels[i] = 255;
            pixels[i + 1] = 255;
            pixels[i + 2] = 255;
          }
        }
      });
    });
  });

  const base64 = encodePng(pixels, WIDTH, HEIGHT).toString("base64");
  cache.set(key, base64);
  return base64;
}
