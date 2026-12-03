import { afterEach, describe, expect, it, vi } from "vitest";

// `@naia-agent/*` resolves only in web mode (NAIA_WEB_AGENT_DIR, see vite.config.ts),
// so the default desktop `vitest run` skips this suite. Run it with:
//   NAIA_WEB_AGENT_DIR=<naia-agent worktree> npx vitest run --mode web web-worker/__tests__/web-app-tools.test.ts
const mod = await import("../web-app-tools").catch(() => null);
const WEB_APP_TOOL_NAMES = mod?.WEB_APP_TOOL_NAMES ?? [];
const WEB_MEMO_FILE = mod?.WEB_MEMO_FILE ?? "";
const WEB_PC_ONLY_NOTICE = mod?.WEB_PC_ONLY_NOTICE ?? "";
const withWebAppTools = mod?.withWebAppTools as NonNullable<
	typeof mod
>["withWebAppTools"];
const fetchOpenMeteoWeather = (
	mod as Record<string, unknown> | null
)?.fetchOpenMeteoWeather as
	| ((
			lat: number,
			lon: number,
			signal?: AbortSignal,
			fetchImpl?: unknown,
			timeoutMs?: number,
	  ) => Promise<{ tempC: number; code: number }>)
	| undefined;
type ToolExecutorPort = ReturnType<typeof withWebAppTools>;

function fakeRoot(initial?: string) {
	const files = new Map<string, string>();
	if (initial !== undefined) files.set(WEB_MEMO_FILE, initial);
	const root = {
		files,
		async getFileHandle(name: string, opts?: { create?: boolean }) {
			if (!files.has(name) && !opts?.create) {
				throw new DOMException("nf", "NotFoundError");
			}
			return {
				async getFile() {
					const text = files.get(name) ?? "";
					return { size: text.length, text: async () => text };
				},
				async createWritable() {
					return {
						async write(d: string) {
							files.set(name, d);
						},
						async close() {},
					};
				},
			};
		},
	};
	return root;
}

const base: ToolExecutorPort = {
	specs: () => [{ name: "read_file", description: "r", parameters: {} }],
	execute: async () => ({ output: "base" }),
};

const call = (name: string, args: Record<string, unknown> = {}) => ({
	id: "c1",
	name,
	args,
});

function make(root = fakeRoot(), extra?: { fetchImpl?: unknown }) {
	const ex = withWebAppTools(base, {
		getRoot: async () => root as never,
		clock: () => new Date("2026-11-14T04:00:00Z"),
		...(extra?.fetchImpl ? { fetchImpl: extra.fetchImpl as never } : {}),
	});
	return { ex, root };
}

describe.skipIf(!mod)("web app tools", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("lists the app names including get_weather and keeps base tools", () => {
		const names = make()
			.ex.specs()
			.map((s) => s.name);
		for (const n of WEB_APP_TOOL_NAMES) expect(names).toContain(n);
		expect(names).toContain("read_file");
		expect(names).toContain("get_weather");
		expect(WEB_APP_TOOL_NAMES).toContain("get_weather");
	});

	it("preserves both get_weather and AX dashboard tools without duplicates and excludes get_weather/skill_memory_save from not-yet list", () => {
		const specs = make().ex.specs();
		const names = specs.map((s) => s.name);
		expect(new Set(names).size).toBe(names.length);
		expect(names).toContain("get_weather");
		expect(names.some((n) => n.startsWith("skill_ax_"))).toBe(true);
		const notYet = mod?.WEB_NOT_YET_TOOL_NAMES;
		expect(notYet?.has("get_weather")).toBe(false);
		expect(notYet?.has("skill_memory_save")).toBe(false);
	});

	it("get_weather fetches Open-Meteo via fetchImpl and formats temperature/code", async () => {
		const fetchMock = vi.fn(
			async (_url: string, _init?: { signal?: AbortSignal }) => ({
				ok: true,
				status: 200,
				json: async () => ({
					current: { temperature_2m: 12.3, weather_code: 3 },
				}),
			}),
		);
		const r = await make(fakeRoot(), { fetchImpl: fetchMock }).ex.execute(
			call("get_weather", { latitude: 37.5665, longitude: 126.978 }),
			{},
		);
		expect(r.isError).toBeUndefined();
		expect(r.output).toBe("기온 12.3°C, 코드 3");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [calledUrl, calledInit] = fetchMock.mock.calls[0];
		expect(calledUrl).toBe(
			"https://api.open-meteo.com/v1/forecast?latitude=37.5665&longitude=126.978&current=temperature_2m,weather_code&timezone=auto",
		);
		expect(calledInit?.signal).toBeInstanceOf(AbortSignal);
	});

	it("get_weather returns isError on Open-Meteo HTTP error", async () => {
		const fetchMock = vi.fn(async () => ({
			ok: false,
			status: 503,
			json: async () => ({}),
		}));
		const r = await make(fakeRoot(), { fetchImpl: fetchMock }).ex.execute(
			call("get_weather", { latitude: 37.5665, longitude: 126.978 }),
			{},
		);
		expect(r.isError).toBe(true);
		expect(r.output).toContain("503");
	});

	it("get_weather returns isError on network failure", async () => {
		const fetchMock = vi.fn(async () => {
			throw new Error("network down");
		});
		const r = await make(fakeRoot(), { fetchImpl: fetchMock }).ex.execute(
			call("get_weather", { latitude: 37.5665, longitude: 126.978 }),
			{},
		);
		expect(r.isError).toBe(true);
		expect(r.output).toContain("network down");
	});

	it("get_weather returns isError on malformed payload or invalid JSON", async () => {
		const missingFields = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ current: { temperature_2m: null } }),
		}));
		const r1 = await make(fakeRoot(), {
			fetchImpl: missingFields,
		}).ex.execute(
			call("get_weather", { latitude: 37.5665, longitude: 126.978 }),
			{},
		);
		expect(r1.isError).toBe(true);

		const badJson = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => {
				throw new SyntaxError("Unexpected token");
			},
		}));
		const r2 = await make(fakeRoot(), { fetchImpl: badJson }).ex.execute(
			call("get_weather", { latitude: 37.5665, longitude: 126.978 }),
			{},
		);
		expect(r2.isError).toBe(true);
	});

	it("fetchOpenMeteoWeather aborts request when timeout expires", async () => {
		expect(typeof fetchOpenMeteoWeather).toBe("function");
		const fetchMock = vi.fn(
			async (_url: string, init?: { signal?: AbortSignal }) =>
				new Promise<never>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => {
						reject(init.signal?.reason ?? new Error("aborted"));
					});
				}),
		);
		await expect(
			fetchOpenMeteoWeather!(37.5665, 126.978, undefined, fetchMock, 15),
		).rejects.toThrow("open-meteo timeout");
	});

	it("fetchOpenMeteoWeather forwards caller AbortSignal", async () => {
		expect(typeof fetchOpenMeteoWeather).toBe("function");
		const ac = new AbortController();
		let forwardedSignal: AbortSignal | undefined;
		const fetchMock = vi.fn(
			async (_url: string, init?: { signal?: AbortSignal }) => {
				forwardedSignal = init?.signal;
				return new Promise<never>((_resolve, reject) => {
					init?.signal?.addEventListener("abort", () => {
						reject(new Error("aborted"));
					});
				});
			},
		);
		const p = fetchOpenMeteoWeather!(37.5665, 126.978, ac.signal, fetchMock);
		ac.abort();
		await expect(p).rejects.toThrow("aborted");
		expect(forwardedSignal?.aborted).toBe(true);
	});

	it("get_time answers with the clock", async () => {
		const r = await make().ex.execute(call("get_time"), {});
		expect(r.output).toBe("2026-11-14T04:00:00.000Z");
	});

	it("memo_save requires approval tier like the app", () => {
		const s = make()
			.ex.specs()
			.find((x) => x.name === "memo_save");
		expect(s?.tier).toBe("ask");
	});

	it("memo_save / memo_list / memo_get round-trip and persist to OPFS", async () => {
		const { ex, root } = make();
		const saved = await ex.execute(
			call("memo_save", { title: "t", content: "hello" }),
			{},
		);
		expect(saved.output).toContain("t");
		expect((await ex.execute(call("memo_list"), {})).output).toBe("t");
		expect(
			(await ex.execute(call("memo_get", { title: "t" }), {})).output,
		).toBe("hello");
		await new Promise((r) => setTimeout(r, 0));
		expect(JSON.parse(root.files.get(WEB_MEMO_FILE) ?? "{}")).toEqual({
			t: "hello",
		});
	});

	it("memo_list/get see memos stored before the worker started", async () => {
		const { ex } = make(fakeRoot(JSON.stringify({ old: "v" })));
		expect(
			(await ex.execute(call("memo_get", { title: "old" }), {})).output,
		).toBe("v");
	});

	it("PC-only / not-yet tools answer with the single notice", async () => {
		const { ex } = make();
		for (const n of [
			"skill_workspace_terminal_exec",
			"skill_browser_navigate",
		]) {
			const r = await ex.execute(call(n), {});
			expect(r.output).toBe(WEB_PC_ONLY_NOTICE);
			expect(r.isError).toBeUndefined();
		}
	});

	it("other tools still reach the base executor", async () => {
		expect((await make().ex.execute(call("read_file"), {})).output).toBe(
			"base",
		);
	});

	it("kiosk time executor answers get_time alone like the app", async () => {
		const kiosk = mod?.makeWebTimeExecutor?.();
		if (!kiosk) throw new Error("makeWebTimeExecutor unavailable");
		expect(kiosk.specs().map((s: { name: string }) => s.name)).toEqual([
			"get_time",
		]);
		const r = await kiosk.execute(call("get_time"), {});
		expect(r.output).toBeTruthy();
		expect(Number.isNaN(Date.parse(String(r.output)))).toBe(false);
	});
});
