/** Match the legacy player draw contract without changing vendored player bytes.
 * One save/restore group contains the neutral head and up to two speech layers.
 * Fade that group once, never the body or each transition layer independently.
 */
export function wholeHeadCanvas(canvas: HTMLCanvasElement, manifest: unknown): HTMLCanvasElement {
  const motion = (manifest as { speech_motion?: {
    representation?: string;
    region?: number[];
    ditto_region?: { display_feather_px?: number; fit?: { shoulder_row_px?: number } };
  } } | null)?.speech_motion;
  const region = motion?.region;
  const crop = motion?.ditto_region;
  // Fitted players clear the body above the shoulder. Fading there would cut holes.
  if (motion?.representation !== "whole-head-layer" || crop?.display_feather_px ||
      crop?.fit?.shoulder_row_px || !Array.isArray(region) || region.length !== 4 ||
      !region.every(Number.isSafeInteger) || region[0] < 0 || region[1] < 0 ||
      region[2] !== 512 || region[3] !== 512) return canvas;
  const [x, y, w, h] = region;
  const target = canvas.getContext("2d");
  if (!target || typeof target.createLinearGradient !== "function") return canvas;
  const layer = document.createElement("canvas");
  layer.width = w;
  layer.height = h;
  const ctx = layer.getContext("2d");
  if (!ctx) return canvas;
  const sides = ctx.createLinearGradient(.5, 0, w - .5, 0);
  const bottom = ctx.createLinearGradient(0, h - 16.5, 0, h - .5);
  for (const [t, opacity] of [[0, 0], [.25, .15625], [.5, .5], [.75, .84375], [1, 1]]) {
    const color = `rgba(0,0,0,${opacity})`;
    sides.addColorStop(t * 16 / w, color);
    sides.addColorStop(1 - t * 16 / w, color);
    bottom.addColorStop(1 - t, color);
  }
  let grouped = false;
  let staging = false;
  let needsMask: boolean | undefined;
  const draw = (image: CanvasImageSource, ...args: number[]) => {
    if (grouped && needsMask !== false && args.length === 4 &&
        args[0] === x && args[1] === y && args[2] === w && args[3] === h) {
      if (!staging) ctx.clearRect(0, 0, w, h);
      ctx.globalAlpha = target.globalAlpha;
      ctx.drawImage(image, 0, 0, w, h);
      if (needsMask === undefined) {
        // Inspect the neutral PNG once. Preserve existing soft/transparent cuts.
        try {
          const row = ctx.getImageData(0, h - 1, w, 1).data;
          needsMask = row.some((a, i) => i % 4 === 3 && a >= 240);
        } catch { needsMask = false; }
      }
      if (needsMask) { staging = true; return; }
    }
    (target.drawImage as (...a: unknown[]) => void)(image, ...args);
  };
  const restore = () => {
    if (staging) {
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = sides;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = bottom;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "source-over";
      target.globalAlpha = 1;
      target.drawImage(layer, x, y);
    }
    staging = grouped = false;
    target.restore();
  };
  const context = new Proxy(target, {
    get(obj, key) {
      if (key === "drawImage") return draw;
      if (key === "save") return () => { grouped = true; obj.save(); };
      if (key === "restore") return restore;
      const v = Reflect.get(obj, key, obj);
      return typeof v === "function" ? v.bind(obj) : v;
    },
    set: (obj, key, value) => Reflect.set(obj, key, value, obj),
  });
  return new Proxy(canvas, {
    get(obj, key) {
      if (key === "getContext") return () => context;
      const v = Reflect.get(obj, key, obj);
      return typeof v === "function" ? v.bind(obj) : v;
    },
    set: (obj, key, value) => Reflect.set(obj, key, value, obj),
  });
}
