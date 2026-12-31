// Shared by the Studio preview and the Naia shell. Keep both copies byte-identical.
// Coordinates are always pixels of the original canvas, measured from its top left.
export const EXPRESSIVE_UNITS = [
  "sil", "closed", "alveolar", "postalveolar", "palatal", "velar", "glottal",
  "vowel-open", "vowel-mid", "vowel-spread", "vowel-round",
] as const;
type Unit = (typeof EXPRESSIVE_UNITS)[number];
type Rect = readonly [number, number, number, number];
type Fields = Record<string, unknown>;
type Asset = {
  path: string;
  hash: string;
  width: number;
  height: number;
  role: "anchor" | "base" | Unit;
  emotion: string;
};
export interface ExpressiveSpec {
  width: number;
  height: number;
  base: Rect;
  mouth: Rect;
  feather: number;
  files: readonly Asset[];
}
function check(valid: unknown, reason: string): asserts valid {
  if (!valid) throw new Error("Invalid NVA speech_expressive v1 — " + reason);
}
function fields(value: unknown): Fields {
  check(value && typeof value === "object" && !Array.isArray(value), "expected object");
  return value as Fields;
}
function rect(value: unknown, parent: Rect): Rect {
  check(Array.isArray(value) && value.length === 4 && value.every(Number.isSafeInteger), "rectangle");
  const [x, y, w, h] = value;
  check(x >= parent[0] && y >= parent[1] && w > 0 && h > 0 &&
    x + w <= parent[0] + parent[2] && y + h <= parent[1] + parent[3], "bounds");
  return [x, y, w, h];
}
export function expressiveSpec(input: unknown): ExpressiveSpec | null {
  const m = fields(input);
  if (m.speech_motion || m.speech_tier !== "expressive_sprites") return null;
  const spec = fields(m.speech_expressive);
  check(m.nva_version === "0.2" && spec.version === 1, "version");
  check(spec.coordinate_origin === "top-left" && spec.coordinate_space === "canvas_px", "coordinate system");
  if ("source_sha256" in spec) {
    check(typeof spec.source_sha256 === "string" && spec.source_sha256.length === 64 &&
      /^[a-f0-9]{64}$/i.test(spec.source_sha256), "source SHA-256");
  }
  const canvas = fields(m.canvas);
  const size = spec.canvas_size;
  check(Array.isArray(size) && size.length === 2, "canvas size");
  const [width, height] = size;
  const ratio = height === 960 ? "3:4" : "9:16";
  check(width === 720 && (height === 960 || height === 1280) &&
    width === canvas.width && height === canvas.height &&
    (m.aspect_ratio === undefined || m.aspect_ratio === ratio), "canvas mismatch");
  const base = rect(spec.base_rect, [0, 0, width, height]);
  const mouth = rect(spec.mouth_roi, base);
  check(mouth[2] < width && mouth[3] < height && mouth[2] * mouth[3] <= width * height / 2,
    "mouth must be localized");
  check(typeof spec.feather_px === "number" && Number.isSafeInteger(spec.feather_px) &&
    spec.feather_px >= 0, "feather");
  const units = spec.units;
  check(Array.isArray(units) && units.length === EXPRESSIVE_UNITS.length &&
    units.every((unit, n) => unit === EXPRESSIVE_UNITS[n]), "unit list");
  const fallback = fields(spec.en_fallbacks);
  check(Object.keys(fallback).length === 2 && fallback.labiodental === "closed" &&
    fallback.dental === "alveolar", "fallback");
  const emotions = fields(spec.emotions);
  check(Object.prototype.hasOwnProperty.call(emotions, "neutral") && typeof spec.default_emotion === "string" &&
    Object.prototype.hasOwnProperty.call(emotions, spec.default_emotion), "neutral or default missing");
  const files: Asset[] = [];
  const add = (role: Asset["role"], name: unknown, hash: unknown, emotion = "") => {
    check(typeof name === "string" && !/[\r\n]/.test(name), "asset name");
    if (role === "anchor") {
      check(/^(?:speech_expressive\/)?anchor\.(?:png|webp)$/.test(name), "anchor path");
    } else {
      const stem = "speech_expressive/" + emotion + "/" + role;
      check(name === stem + ".png" || name === stem + ".webp", "asset path");
    }
    check(typeof hash === "string" && /^[0-9a-f]{64}$/i.test(hash) && hash.length === 64, "SHA-256");
    const [w, h] = role === "anchor" ? [width, height] : (role === "base" ? base : mouth).slice(2);
    files.push({ role, emotion, path: name, hash: hash.toLowerCase(), width: w, height: h });
  };
  add("anchor", spec.anchor, spec.anchor_sha256);
  for (const [emotion, data] of Object.entries(emotions)) {
    check(/^[a-z0-9_-]+$/i.test(emotion) && !/[\r\n]/.test(emotion), "emotion");
    const entry = fields(data);
    const shapes = fields(entry.visemes);
    const hashes = fields(entry.sha256);
    check(Object.keys(shapes).length === 11 && Object.keys(hashes).length === 12, "asset count");
    add("base", entry.base, hashes.base, emotion);
    for (const key of EXPRESSIVE_UNITS) add(key, shapes[key], hashes[key], emotion);
  }
  return { width, height, base, mouth, feather: spec.feather_px, files };
}

export interface SpeechExpression {
  emotion?: string;
  intensity?: number;
}

const expressionSets = [
  ["neutral"], ["happy", "joy"], ["angry", "anger"],
  ["sad", "sadness"], ["surprised", "surprise"],
];

export function selectExpression(available: ReadonlySet<string>, input: SpeechExpression = {}) {
  const strength = input.intensity ?? 1;
  const group = expressionSets.find(keys => keys.includes(input.emotion ?? ""));
  const key = Number.isFinite(strength) && strength > 0
    ? group?.find(name => available.has(name)) ?? "neutral" : "neutral";
  return { key, intensity: key === "neutral" ? 1 : Math.min(strength, 1) };
}

type Events = readonly { unit: string; start_us: number; end_us: number }[];
export function expressiveUnitAt(events: Events, seconds: number): Unit {
  if (!Number.isFinite(seconds) || seconds < 0) return "sil";
  const us = Math.round(seconds * 1e6);
  const key = events.find((it) => it.start_us <= us && us < it.end_us)?.unit;
  if (key === "labiodental") return "closed";
  if (key === "dental") return "alveolar";
  return EXPRESSIVE_UNITS.find((unit) => unit === key) ?? "sil";
}

export async function verifySpriteHash(blob: Blob, expected: string): Promise<void> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
  const actual = Array.from(digest, (v) => v.toString(16).padStart(2, "0")).join("");
  check(expected === actual, "asset hash mismatch");
}

/** Reject sparse or rectangular overlays even when their bytes match the manifest. */
export function validateExpressiveAlpha(
  rgba: Uint8ClampedArray, width: number, height: number, patch: boolean, feather: number,
) {
  let visible = 0, solid = 0, opaque = 0, clear = 0, edge = 0, clearEdge = 0;
  let low = 0, high = 0, mid = 0, jumps = 0, foregroundEdges = 0, firstRing = 0, ring = 0;
  const levels = new Set<number>();
  const dim = Math.min(width, height);
  const radius = Math.min(feather, Math.max(1, Math.floor(dim / 2) - 1));
  const pixels = width * height;
  check(rgba.length === 4 * pixels && dim >= 1, "alpha dimensions");
  for (let i = 3; i < rgba.length; i += 4) {
    const a = rgba[i];
    const pos = i >>> 2, x = pos % width, y = Math.floor(pos / width);
    const border = Math.min(x, y, width - x - 1, height - y - 1);
    if (a >= 16) visible++;
    if (a >= 240) solid++;
    if (a >= (dim < 6 ? 64 : 192)) opaque++;
    if (a === 0) clear++;
    if (border === 0) { edge++; if (a < 16) clearEdge++; }
    if (!patch || !feather) continue;
    if (a > 0 && a < 255) {
      mid++;
      levels.add(a);
      if (a < 128) low++;
      if (a > 128) high++;
    }
    if (border === 1) { firstRing += a; ring++; }
    if (x) {
      if (Math.abs(a - rgba[i - 4]) >= 160) jumps++;
      if ((a >= 160) !== (rgba[i - 4] >= 160)) foregroundEdges++;
    }
    if (y) {
      if (Math.abs(a - rgba[i - 4 * width]) >= 160) jumps++;
      if ((a >= 160) !== (rgba[i - 4 * width] >= 160)) foregroundEdges++;
    }
  }
  check(visible >= pixels * .05 && clear >= pixels * .02, "invalid transparency layer");
  check(clearEdge >= edge * (patch ? .5 : .1), "missing transparent border");
  if (!patch) { check(solid >= pixels * .02, "empty cutout"); return; }
  check(dim >= 3 && visible >= 4, "sparse mouth");
  if (radius <= 0) return;
  check(opaque >= 4 && mid >= Math.min(.02 * pixels, .6 * radius * (width + height)), "mouth feather");
  if (radius >= 3) check(levels.size >= 3 && Math.min(low, high) >=
    Math.max(2, Math.floor(dim / 4)), "mouth gradient");
  if (radius >= 2 && dim >= 8) {
    check(firstRing <= ring * Math.min(160, 510 / radius), "abrupt transition");
    check(jumps <= .2 * Math.max(1, foregroundEdges), "hard edge");
  }
}

export async function loadExpressiveFrames(
  spec: ExpressiveSpec, read: (path: string) => Promise<Blob>, signal: AbortSignal,
) {
  const images = new Map<string, ImageBitmap>();
  const available = new Set(spec.files.filter(f => f.role === "base").map(f => f.emotion));
  const keep = new Set(expressionSets.map(([emotion]) => selectExpression(available, { emotion }).key));
  const probe = document.createElement("canvas");
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  check(ctx, "canvas unavailable");
  let remaining = 160 * 1024 * 1024;
  let last = "";
  let decodedBytes = 0;
  let disposed = false;
  const dispose = () => {
    disposed = true;
    probe.width = probe.height = 0;
    signal.removeEventListener("abort", dispose);
    for (const bitmap of images.values()) bitmap.close();
    images.clear();
  };
  signal.addEventListener("abort", dispose, { once: true });
  try {
    for (const file of spec.files) {
      signal.throwIfAborted();
      const blob = await read(file.path);
      remaining -= blob.size;
      check(blob.size > 0 && remaining >= 0, "invalid asset size");
      await verifySpriteHash(blob, file.hash);
      signal.throwIfAborted();
      const bitmap = await createImageBitmap(blob);
      let retained = false;
      try {
        signal.throwIfAborted();
        check(bitmap.width === file.width && bitmap.height === file.height, "image dimensions");
        probe.width = bitmap.width;
        probe.height = bitmap.height;
        ctx.drawImage(bitmap, 0, 0);
        const rgba = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
        validateExpressiveAlpha(rgba, file.width, file.height,
          file.role !== "anchor" && file.role !== "base", spec.feather);
        // Validate every declared file, but only retain playable expressions.
        if (file.role === "anchor" || (keep.has(file.emotion) &&
          !(file.emotion === "neutral" && file.role === "base"))) {
          decodedBytes += bitmap.width * bitmap.height * 4;
          check(decodedBytes <= 160 * 1024 * 1024, "decoded asset size");
          images.set(file.emotion + "/" + file.role, bitmap);
          retained = true;
        }
      } finally {
        if (!retained) bitmap.close();
      }
    }
    signal.throwIfAborted();
  } catch (error) {
    dispose();
    throw error;
  } finally {
    probe.width = probe.height = 0;
  }
  return {
    dispose,
    paint(target: CanvasRenderingContext2D, unit: Unit, force = false, expression?: SpeechExpression) {
      const { key, intensity } = selectExpression(available, expression);
      const frame = key + "/" + intensity + "/" + unit;
      if (disposed || (last === frame && !force)) return;
      const anchor = images.get("/anchor");
      const patch = images.get(key + "/" + unit);
      const base = images.get(key + "/base");
      check(anchor && patch && (key === "neutral" || base), "missing expression asset");
      const { width, height } = target.canvas;
      target.save();
      try {
        target.setTransform(width / spec.width, 0, 0, height / spec.height, 0, 0);
        target.clearRect(0, 0, spec.width, spec.height);
        const full = base && base.width === spec.width && base.height === spec.height;
        const draw = (layer: CanvasRenderingContext2D) => {
          if (!full) layer.drawImage(anchor, 0, 0);
          if (base) layer.drawImage(base, ...spec.base);
          layer.drawImage(patch, ...spec.mouth);
        };
        if (intensity < 1) {
          // Blend two complete poses in premultiplied space. Fading the mouth
          // and the base separately would duplicate the outline and lip edges.
          const neutral = images.get("neutral/" + unit);
          check(neutral, "missing neutral patch");
          if (probe.width !== spec.width) probe.width = spec.width;
          if (probe.height !== spec.height) probe.height = spec.height;
          ctx.clearRect(0, 0, spec.width, spec.height);
          ctx.drawImage(anchor, 0, 0);
          ctx.drawImage(neutral, ...spec.mouth);
          target.globalAlpha = 1 - intensity;
          target.drawImage(probe, 0, 0);
          ctx.clearRect(0, 0, spec.width, spec.height);
          draw(ctx);
          target.globalCompositeOperation = "lighter";
          target.globalAlpha = intensity;
          target.drawImage(probe, 0, 0);
        } else {
          draw(target);
        }
        last = frame;
      } finally {
        target.restore();
      }
    },
  };
}
