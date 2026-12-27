// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ExpressiveSpeechStage } from "../nva-speech/expressive-stage";
import type { NvaManifest } from "../../nva";
import type { SpeechPlan } from "../nva-speech/speech-timing";

const { paint, load } = vi.hoisted(() => ({ paint: vi.fn(), load: vi.fn() }));
vi.mock("../nva-speech/expressive-core", () => ({
  expressiveSpec: () => ({ width: 720, height: 960 }),
  loadExpressiveFrames: load,
  expressiveUnitAt: () => "closed",
}));
const plan: SpeechPlan = {
  version:"1", text:"아", quality_mode:"browser-timed", audio:{duration_us:250000},
  events:[{start_us:0,end_us:250000,unit:"closed"}],
};
function stage() {
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(Object.create(null));
  vi.stubGlobal("requestAnimationFrame",vi.fn(()=>7));
  vi.stubGlobal("cancelAnimationFrame",vi.fn());
  load.mockResolvedValue({ paint });
  return new ExpressiveSpeechStage({
    manifest: {} as NvaManifest, host:document.createElement("video"), loadAsset:vi.fn(),
  });
}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.clearAllMocks()});
it("settles prewarm and pending preparation when switching characters during load", async () => {
  const s = stage();
  load.mockImplementationOnce(async (_spec, _read, signal: AbortSignal) => {
    await Promise.resolve();
    signal.throwIfAborted();
    return { paint };
  });
  const warming = s.warmAssets();
  const queued = s.prepare(plan, { emotion: "happy" });
  s.dispose();
  await expect(warming).resolves.toBeUndefined();
  expect(await queued).toBeNull();
  expect(s.assetsLoaded).toBe(false);
  expect(load).toHaveBeenCalledTimes(1);
  expect(paint).not.toHaveBeenCalled();
});
it("still rejects an error from a live loader and allows a new load", async () => {
  const s = stage();
  const error = new Error("asset hash mismatch");
  load.mockRejectedValueOnce(error);
  await expect(s.warmAssets()).rejects.toBe(error);
  expect(s.assetsLoaded).toBe(false);
  await s.warmAssets();
  expect(s.assetsLoaded).toBe(true);
  s.dispose();
});
it("pins a prepared expression before asynchronous loading and plays it once",async()=>{
  const s=stage();
  const options={emotion:"sad",intensity:0.55} as const;
  const pending=s.prepare(plan,options);
  Object.assign(options,{emotion:"angry"});
  const ready=await pending;
  expect(await ready?.play(()=>0)).toBe(true);
  expect(paint.mock.calls[0]?.[3]).toEqual({emotion:"sad",intensity:0.55});
  expect(await ready?.play(()=>0)).toBe(false);
  s.dispose();
});
it("passes immediate timing, drops stale completions, and stops on dispose",async()=>{
  const s=stage();
  const first=await s.prepare(plan,{emotion:"happy"});
  expect(await s.start({plan,clock:()=>0,emotion:"surprised"})).toBe(true);
  expect(paint.mock.calls[0]?.[3]?.emotion).toBe("surprised");
  expect(await first?.play(()=>0)).toBe(false);
  s.dispose();
  expect(s.speaking).toBe(false);
  expect(await s.prepare(plan)).toBeNull();
});
