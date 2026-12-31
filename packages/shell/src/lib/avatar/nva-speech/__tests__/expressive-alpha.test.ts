import { expect, it } from "vitest";
import { validateExpressiveAlpha } from "../expressive-core";

it("rejects both sparse and evenly translucent mouth impostors", () => {
  const dot = new Uint8ClampedArray(4 * 4 * 4);
  dot[23] = 254;
  expect(() => validateExpressiveAlpha(dot, 4, 4, true, 0)).toThrow();
  const flat = new Uint8ClampedArray(128 * 80 * 4);
  for (let y = 10; y < 70; y++) for (let x = 20; x < 108; x++) flat[(128 * y + x) * 4 + 3] = 128;
  flat[(128 * 11 + 21) * 4 + 3] = 127;
  flat[(128 * 11 + 22) * 4 + 3] = 129;
  expect(() => validateExpressiveAlpha(flat, 128, 80, true, 12)).toThrow();
});

it("allows a one-pixel gradient on a large ellipse", () => {
  const image = new Uint8ClampedArray(200 * 160 * 4);
  for (let y = 0; y < 160; y++) for (let x = 0; x < 200; x++) {
    const r = Math.hypot((x - 99.5) / 99.5, (y - 79.5) / 79.5);
    image[(200 * y + x) * 4 + 3] = Math.max(0, Math.min(255, (1 - r) * 79.5 * 255));
  }
  expect(() => validateExpressiveAlpha(image, 200, 160, true, 1)).not.toThrow();
});
