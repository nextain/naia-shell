import {
	type MemoStore,
	makeBuiltinSkillsExecutor,
} from "@naia-agent/adapters/builtin-skills.js";
import { makeCompositeToolExecutor } from "@naia-agent/adapters/composite-tool-executor.js";
import type { ToolExecutorPort } from "@naia-agent/ports/uc1.js";
import {
	AX_DASHBOARD_TOOLS,
	AX_TOOL_NAMES,
	executeAxTool,
} from "../src/apps/ax-dashboard/ax-tools";
import {
	type WebFsDirectoryHandle,
	createOpfsWebFs,
} from "../src/lib/web-runtime/web-fs";
import type { OpfsDirectoryHandleLike } from "./opfs-read-fs";

/**
 * Web registration of the app's own model-facing tools (get_time, get_weather,
 * memo_*, skill_ax_*). Same module, tool names and argument shapes as the app
 * agent (`adapters/builtin-skills.ts`); the MemoStore backend uses OPFS and
 * `get_weather` calls the public Open-Meteo API directly from the web worker.
 */
export const WEB_APP_TOOL_NAMES = [
	"get_time",
	"get_weather",
	"memo_list",
	"memo_get",
	"memo_save",
	...AX_TOOL_NAMES,
] as const;

const WEB_BUILTIN_TOOL_SET = new Set<string>([
	"get_time",
	"get_weather",
	"memo_list",
	"memo_get",
	"memo_save",
]);

export const WEB_PC_ONLY_NOTICE =
	"현재 앱에서는 되고 웹버전 통합 진행중입니다.";

/**
 * Model-facing tools of the app that need a local process / OS API (PC-only)
 * or a not-yet-integrated backend. Not listed in specs(); if the model calls
 * one anyway, answer with the single notice above.
 */
export const WEB_NOT_YET_TOOL_NAMES: ReadonlySet<string> = new Set([
	"skill_memory_recall",
	"skill_knowledge_search",
	"skill_knowledge_ask",
	"skill_knowledge_scope",
	"skill_knowledge_graph",
	"skill_knowledge_store",
	"skill_browser_navigate",
	"skill_browser_back",
	"skill_browser_forward",
	"skill_browser_reload",
	"skill_browser_click",
	"skill_browser_fill",
	"skill_browser_scroll",
	"skill_browser_press",
	"skill_browser_snapshot",
	"skill_browser_get_text",
	"skill_browser_eval",
	"skill_tab_screenshot",
	"skill_workspace_get_sessions",
	"skill_workspace_open_file",
	"skill_workspace_get_open_file",
	"skill_workspace_edit_open_file",
	"skill_workspace_close_file",
	"skill_workspace_set_surface",
	"skill_workspace_focus_space",
	"skill_workspace_terminal_exec",
	"skill_workspace_get_terminal_output",
	"delegate_agent",
]);

export const WEB_MEMO_FILE = "naia-memos.json";

interface OpfsWritableLike {
	write(data: string): Promise<void>;
	close(): Promise<void>;
}
interface OpfsRootLike extends OpfsDirectoryHandleLike {
	getFileHandle(
		name: string,
		opts?: { create?: boolean },
	): Promise<
		Awaited<ReturnType<OpfsDirectoryHandleLike["getFileHandle"]>> & {
			createWritable?: () => Promise<OpfsWritableLike>;
		}
	>;
}

/**
 * MemoStore (same interface the app uses) backed by one OPFS JSON file.
 * The interface is synchronous, so the map is the source of truth and writes
 * are queued; `ready` resolves once the stored memos have been loaded.
 */
export function makeOpfsMemoStore(getRoot: () => Promise<OpfsRootLike>): {
	store: MemoStore;
	ready: Promise<void>;
} {
	const m = new Map<string, string>();
	const ready = (async () => {
		try {
			const root = await getRoot();
			const file = await (await root.getFileHandle(WEB_MEMO_FILE)).getFile();
			const parsed: unknown = JSON.parse(await file.text());
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				for (const [k, v] of Object.entries(parsed as Record<string, unknown>))
					if (typeof v === "string") m.set(k, v);
			}
		} catch {
			// no file yet / unreadable → start empty (same degrade as the app store)
		}
	})();
	let queue: Promise<void> = Promise.resolve();
	const persist = () => {
		const body = JSON.stringify(Object.fromEntries(m));
		queue = queue
			.then(async () => {
				const root = await getRoot();
				const handle = await root.getFileHandle(WEB_MEMO_FILE, {
					create: true,
				});
				if (!handle.createWritable) return;
				const w = await handle.createWritable();
				await w.write(body);
				await w.close();
			})
			.catch(() => {});
	};
	return {
		ready,
		store: {
			save: (t, c) => {
				m.set(t, c);
				persist();
			},
			list: () => [...m.keys()],
			get: (t) => m.get(t) ?? null,
		},
	};
}

export const OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
export const OPEN_METEO_TIMEOUT_MS = 10_000;

export type WeatherFetchLike = (
	input: string,
	init?: { signal?: AbortSignal },
) => Promise<{
	ok: boolean;
	status: number;
	json(): Promise<unknown>;
}>;

/**
 * Fetch current temperature and WMO weather code from the public Open-Meteo
 * forecast endpoint. Forwards caller AbortSignal and enforces a timeout.
 */
export async function fetchOpenMeteoWeather(
	lat: number,
	lon: number,
	signal?: AbortSignal,
	fetchImpl?: WeatherFetchLike,
	timeoutMs = OPEN_METEO_TIMEOUT_MS,
): Promise<{ tempC: number; code: number }> {
	const doFetch = fetchImpl ?? (globalThis.fetch as unknown as WeatherFetchLike);
	if (typeof doFetch !== "function") {
		throw new Error("fetch unavailable");
	}
	const url = `${OPEN_METEO_FORECAST_URL}?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&current=temperature_2m,weather_code&timezone=auto`;
	const controller = new AbortController();
	const onAbort = () => controller.abort(signal?.reason);
	if (signal) {
		if (signal.aborted) {
			controller.abort(signal.reason);
		} else {
			signal.addEventListener("abort", onAbort, { once: true });
		}
	}
	const timer = setTimeout(() => {
		controller.abort(new Error(`open-meteo timeout after ${timeoutMs}ms`));
	}, timeoutMs);
	try {
		const res = await doFetch(url, { signal: controller.signal });
		if (!res.ok) {
			throw new Error(`open-meteo HTTP ${res.status}`);
		}
		let body: unknown;
		try {
			body = await res.json();
		} catch (err) {
			throw new Error(
				`open-meteo invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
		const current =
			body && typeof body === "object" && !Array.isArray(body)
				? (body as { current?: unknown }).current
				: undefined;
		const tempC =
			current && typeof current === "object" && !Array.isArray(current)
				? (current as { temperature_2m?: unknown }).temperature_2m
				: undefined;
		const code =
			current && typeof current === "object" && !Array.isArray(current)
				? (current as { weather_code?: unknown }).weather_code
				: undefined;
		if (
			typeof tempC !== "number" ||
			!Number.isFinite(tempC) ||
			typeof code !== "number" ||
			!Number.isFinite(code)
		) {
			throw new Error("open-meteo malformed weather payload");
		}
		return { tempC, code };
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
	}
}

/** Wrap `base` with get_time / get_weather / memo_* / skill_ax_* and the PC-only notice. Not for kiosk. */
export function withWebAppTools(
	base: ToolExecutorPort,
	deps: {
		getRoot: () => Promise<OpfsRootLike>;
		clock?: () => Date;
		fetchImpl?: WeatherFetchLike;
	},
): ToolExecutorPort {
	const { store, ready } = makeOpfsMemoStore(deps.getRoot);
	const builtin = makeBuiltinSkillsExecutor({
		clock: deps.clock ?? (() => new Date()),
		memo: store,
		fetchWeather: (lat: number, lon: number, signal?: AbortSignal) =>
			fetchOpenMeteoWeather(lat, lon, signal, deps.fetchImpl),
	});
	const app: ToolExecutorPort = {
		specs: () =>
			builtin.specs().filter((s) => WEB_BUILTIN_TOOL_SET.has(s.name)),
		execute: async (call, opts) => {
			await ready;
			return builtin.execute(call, opts);
		},
	};
	const axFs = createOpfsWebFs(
		() => deps.getRoot() as unknown as Promise<WebFsDirectoryHandle>,
	);
	const axTools: ToolExecutorPort = {
		specs: () =>
			AX_DASHBOARD_TOOLS.map((tool) => ({
				name: tool.name,
				description: tool.description,
				parameters: tool.parameters,
			})),
		execute: async (call) =>
			executeAxTool(
				call.name,
				call.args && typeof call.args === "object"
					? (call.args as Record<string, unknown>)
					: {},
				{ fs: axFs, clock: deps.clock },
			),
	};
	const composite = makeCompositeToolExecutor([base, app, axTools]);
	return {
		specs: () => composite.specs(),
		execute: async (call, opts) =>
			WEB_NOT_YET_TOOL_NAMES.has(call.name)
				? { output: WEB_PC_ONLY_NOTICE }
				: composite.execute(call, opts),
	};
}

export const WEB_TIME_TOOL_NAME = "get_time";

/** The app's get_time alone (builtin-skills clock), for the kiosk tool set. */
export function makeWebTimeExecutor(): ToolExecutorPort {
	const builtin = makeBuiltinSkillsExecutor({
		clock: () => new Date(),
	});
	return {
		specs: () => builtin.specs().filter((s) => s.name === WEB_TIME_TOOL_NAME),
		execute: (call, opts) => builtin.execute(call, opts),
	};
}
