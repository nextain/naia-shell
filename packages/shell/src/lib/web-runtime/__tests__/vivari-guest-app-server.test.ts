import { describe, expect, it } from "vitest";
import {
	createVivariGuestAppServer,
	type GuestProcessLike,
	type GuestVmLike,
} from "../vivari-guest-app-server";
import type { VerifiedGuestAssets } from "../vivari-guest-assets";
import type { CodexEvent } from "../vivari-codex-engine";

const assets: VerifiedGuestAssets = {
	manifest: { version: 1, base: "/app/", files: [] },
	guest: new TextEncoder().encode("guest"),
	harnessJs: new TextEncoder().encode("harness"),
	harnessWasm: new Uint8Array([0, 97, 115, 109]),
	vivariIndexUrl: "/app/codex-guest/vivari/index.js",
};

type Frame = Record<string, unknown>;

function fakeGuest(options?: {
	onRequest?: (frame: Frame, emit: (frame: Frame) => void) => boolean | void;
	autoReady?: boolean;
}) {
	const written: string[] = [];
	const files = new Map<string, Uint8Array | string>();
	const spawned: Array<{ command: string; args: string[]; cwd?: string }> = [];
	const early: string[] = [];
	let push: (chunk: string) => void = (chunk) => {
		early.push(chunk);
	};
	let close: () => void = () => {};
	let resolveExit: (code: number) => void = () => {};
	const emit = (frame: Frame) => push(`${JSON.stringify(frame)}\n`);
	const process: GuestProcessLike = {
		stdout: {
			getReader() {
				const queue: string[] = [...early];
				early.length = 0;
				let waiting: ((value: { done: boolean; value?: string }) => void) | null = null;
				let closed = false;
				push = (chunk) => {
					if (waiting) {
						const resolve = waiting;
						waiting = null;
						resolve({ done: false, value: chunk });
					} else queue.push(chunk);
				};
				close = () => {
					closed = true;
					if (waiting) waiting({ done: true });
				};
				return {
					read() {
						if (queue.length) return Promise.resolve({ done: false, value: queue.shift() });
						if (closed) return Promise.resolve({ done: true });
						return new Promise((resolve) => {
							waiting = resolve;
						});
					},
				};
			},
		},
		input: {
			getWriter() {
				return {
					async write(chunk: string) {
						written.push(chunk);
						for (const line of chunk.split("\n").filter(Boolean)) {
							const frame = JSON.parse(line) as Frame;
							if (options?.onRequest?.(frame, emit)) continue;
							if (frame.method === "guest/shutdown") {
								emit({ id: frame.id, result: {} });
								close();
								resolveExit(0);
							} else if (frame.method === "guest/initialize") {
								emit({ id: frame.id, result: {} });
							} else if (frame.method === "thread/start") {
								emit({ id: frame.id, result: { thread: { id: "th-1" } } });
							} else if (frame.method === "turn/start") {
								emit({ id: frame.id, result: { turn: { id: "tu-1" } } });
							} else {
								emit({ id: frame.id, result: {} });
							}
						}
					},
				};
			},
		},
		exit: new Promise<number>((resolve) => {
			resolveExit = resolve;
		}),
	};
	const vm: GuestVmLike = {
		fs: {
			async writeFile(path, data) {
				files.set(path, data);
			},
		},
		async spawn(command, args, opts) {
			spawned.push({ command, args, cwd: opts?.cwd });
			if (options?.autoReady !== false) {
				queueMicrotask(() =>
					emit({ method: "guest/ready", params: { pid: 7, protocol: 1 } }),
				);
			}
			return process;
		},
	};
	return { vm, written, files, spawned, emit, close: () => close(), resolveExit: (code: number) => resolveExit(code) };
}

function frames(written: string[]): Frame[] {
	return written
		.join("")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Frame);
}

function build(guest: ReturnType<typeof fakeGuest>, overrides?: { isolated?: () => boolean }) {
	return createVivariGuestAppServer({
		token: "tok-abc",
		assets,
		getVm: async () => guest.vm,
		isolated: overrides?.isolated ?? (() => true),
		responsesUrl: "/relay/responses",
	});
}

describe("vivari guest app server", () => {
	it("mounts the guest files, spawns node and configures the guest after ready", async () => {
		const guest = fakeGuest();
		const server = build(guest);
		await server.request({ method: "thread/start", params: {} });
		expect([...guest.files.keys()].sort()).toEqual([
			"/tmp/codex/codex_wasm_harness.js",
			"/tmp/codex/codex_wasm_harness_bg.wasm",
			"/tmp/codex/guest.mjs",
		]);
		expect(guest.spawned).toEqual([
			{ command: "node", args: ["/tmp/codex/guest.mjs"], cwd: "/tmp/codex" },
		]);
		const sent = frames(guest.written);
		expect(sent[0]).toMatchObject({
			method: "guest/initialize",
			params: { apiKey: "tok-abc", responsesUrl: "/relay/responses" },
		});
		expect(sent[1]).toMatchObject({ method: "thread/start" });
	});

	it("marks threads ephemeral and correlates results by id", async () => {
		const guest = fakeGuest();
		const server = build(guest);
		const thread = await server.request({ method: "thread/start", params: { cwd: "/x" } });
		const turn = await server.request({
			method: "turn/start",
			params: { threadId: "th-1", input: [] },
		});
		expect(thread).toEqual({ thread: { id: "th-1" } });
		expect(turn).toEqual({ turn: { id: "tu-1" } });
		const start = frames(guest.written).find((frame) => frame.method === "thread/start");
		expect(start?.params).toEqual({ cwd: "/x", ephemeral: true });
	});

	it("delivers notifications that arrive before the response, in order", async () => {
		const events: CodexEvent[] = [];
		const guest = fakeGuest({
			onRequest(frame, emit) {
				if (frame.method !== "turn/start") return false;
				emit({ method: "item/agentMessage/delta", params: { delta: "he" } });
				emit({ method: "item/agentMessage/delta", params: { delta: "llo" } });
				emit({ id: frame.id, result: { turn: { id: "tu-1" } } });
				emit({
					method: "turn/completed",
					params: { threadId: "th-1", turn: { id: "tu-1", status: "completed" } },
				});
				return true;
			},
		});
		const server = build(guest);
		server.setEventHandler((event) => events.push(event));
		await server.request({ method: "turn/start", params: { threadId: "th-1", input: [] } });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(events.map((event) => event.method)).toEqual([
			"item/agentMessage/delta",
			"item/agentMessage/delta",
			"turn/completed",
		]);
		expect(events.filter((event) => event.params.delta).map((event) => event.params.delta)).toEqual(["he", "llo"]);
	});

	it("rejects a request when the guest returns an error frame", async () => {
		const guest = fakeGuest({
			onRequest(frame, emit) {
				if (frame.method !== "turn/start") return false;
				emit({ id: frame.id, error: { code: "codex_request_failed", message: "boom" } });
				return true;
			},
		});
		const server = build(guest);
		await expect(
			server.request({ method: "turn/start", params: {} }),
		).rejects.toThrow(/boom/);
	});

	it("forwards uncorrelated error frames as guest/error events", async () => {
		const events: CodexEvent[] = [];
		const guest = fakeGuest();
		const server = build(guest);
		server.setEventHandler((event) => events.push(event));
		await server.request({ method: "thread/start", params: {} });
		guest.emit({ id: null, error: { code: "invalid_json", message: "bad" } });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(events).toEqual([
			{ method: "guest/error", params: { code: "invalid_json", message: "bad" } },
		]);
	});

	it("fails explicitly when the page is not cross-origin isolated", async () => {
		const guest = fakeGuest();
		const server = build(guest, { isolated: () => false });
		await expect(
			server.request({ method: "thread/start", params: {} }),
		).rejects.toThrow(/vivari_codex_isolation_required/);
		expect(guest.spawned).toEqual([]);
	});

	it("rejects pending requests when the guest process exits", async () => {
		const guest = fakeGuest({
			onRequest(frame) {
				return frame.method === "turn/start";
			},
		});
		const server = build(guest);
		const pending = server.request({ method: "turn/start", params: {} });
		await new Promise((resolve) => setTimeout(resolve, 0));
		guest.close();
		await expect(pending).rejects.toThrow(/vivari_codex_guest_exited/);
	});

	it("shuts the guest down on free and refuses later requests", async () => {
		const guest = fakeGuest();
		const server = build(guest);
		await server.request({ method: "thread/start", params: {} });
		server.free();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(frames(guest.written).some((frame) => frame.method === "guest/shutdown")).toBe(true);
		await expect(
			server.request({ method: "thread/start", params: {} }),
		).rejects.toThrow(/vivari_codex_server_closed/);
	});

	it("ignores session options and the code executor", async () => {
		const guest = fakeGuest();
		const server = build(guest);
		server.setSessionOptions({ cwd: "/workspace" });
		server.set_code_executor(async () => "");
		await server.request({ method: "thread/start", params: {} });
		expect(frames(guest.written).map((frame) => frame.method)).toEqual([
			"guest/initialize",
			"thread/start",
		]);
	});
});
