import type { CodexAppServerLike, CodexEvent } from "./vivari-codex-engine";
import type { VerifiedGuestAssets } from "./vivari-guest-assets";

export interface GuestProcessLike {
	stdout: {
		getReader(): { read(): Promise<{ done: boolean; value?: string }> };
	};
	input: { getWriter(): { write(chunk: string): Promise<unknown> | unknown } };
	exit: Promise<number>;
}

export interface GuestVmLike {
	fs: { writeFile(path: string, data: Uint8Array | string): Promise<unknown> };
	spawn(
		command: string,
		args: string[],
		options?: { cwd?: string },
	): Promise<GuestProcessLike>;
	teardown?: () => unknown;
}

export interface VivariGuestAppServerDeps {
	token: string;
	assets: VerifiedGuestAssets;
	getVm: () => Promise<GuestVmLike>;
	isolated: () => boolean;
	responsesUrl: string;
}

const GUEST_DIR = "/tmp/codex";
const GUEST_ENTRY = `${GUEST_DIR}/guest.mjs`;

interface Pending {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
}

interface GuestFrame {
	id?: number | string | null;
	method?: string;
	params?: Record<string, unknown>;
	result?: unknown;
	error?: { code?: string; message?: string };
}

export function createVivariGuestAppServer(
	deps: VivariGuestAppServerDeps,
): CodexAppServerLike {
	let handler: ((event: CodexEvent) => void) | null = null;
	let closed = false;
	let nextId = 0;
	let booted: Promise<void> | null = null;
	let write: ((chunk: string) => Promise<unknown> | unknown) | null = null;
	let vm: GuestVmLike | null = null;
	let exited = false;
	const pending = new Map<number, Pending>();
	let readyResolve: () => void = () => {};
	let readyReject: (error: Error) => void = () => {};
	const ready = new Promise<void>((resolve, reject) => {
		readyResolve = resolve;
		readyReject = reject;
	});
	ready.catch(() => undefined);

	function failAll(error: Error): void {
		const waiting = [...pending.values()];
		pending.clear();
		for (const entry of waiting) entry.reject(error);
		readyReject(error);
	}

	function dispatch(frame: GuestFrame): void {
		if (frame.method === "guest/ready" && frame.id === undefined) {
			readyResolve();
			return;
		}
		if (frame.id === undefined) {
			if (frame.method) {
				handler?.({ method: frame.method, params: frame.params ?? {} });
			}
			return;
		}
		if (frame.id === null) {
			if (frame.error) {
				handler?.({
					method: "guest/error",
					params: {
						code: frame.error.code ?? "guest_error",
						message: frame.error.message ?? "",
					},
				});
			}
			return;
		}
		const entry = pending.get(Number(frame.id));
		if (!entry) return;
		pending.delete(Number(frame.id));
		if (frame.error) {
			entry.reject(
				new Error(
					`${frame.error.code ?? "guest_error"}: ${frame.error.message ?? ""}`,
				),
			);
		} else {
			entry.resolve(frame.result);
		}
	}

	async function pump(reader: {
		read(): Promise<{ done: boolean; value?: string }>;
	}): Promise<void> {
		let buffer = "";
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			buffer += chunk.value ?? "";
			let newline = buffer.indexOf("\n");
			while (newline >= 0) {
				const line = buffer.slice(0, newline).trim();
				buffer = buffer.slice(newline + 1);
				newline = buffer.indexOf("\n");
				if (!line) continue;
				try {
					dispatch(JSON.parse(line) as GuestFrame);
				} catch {
					handler?.({
						method: "guest/error",
						params: { code: "invalid_frame", message: line.slice(0, 200) },
					});
				}
			}
		}
		exited = true;
		failAll(new Error("vivari_codex_guest_exited"));
	}

	function send(method: string, params: Record<string, unknown>): Promise<unknown> {
		if (!write) return Promise.reject(new Error("vivari_codex_guest_exited"));
		nextId += 1;
		const id = nextId;
		const result = new Promise<unknown>((resolve, reject) => {
			pending.set(id, { resolve, reject });
		});
		const framed = `${JSON.stringify({ id, method, params })}\n`;
		Promise.resolve(write(framed)).catch((error) => {
			const entry = pending.get(id);
			if (!entry) return;
			pending.delete(id);
			entry.reject(error instanceof Error ? error : new Error(String(error)));
		});
		return result;
	}

	async function boot(): Promise<void> {
		if (!deps.isolated()) throw new Error("vivari_codex_isolation_required");
		vm = await deps.getVm();
		await vm.fs.writeFile(GUEST_ENTRY, deps.assets.guest);
		await vm.fs.writeFile(
			`${GUEST_DIR}/codex_wasm_harness.js`,
			deps.assets.harnessJs,
		);
		await vm.fs.writeFile(
			`${GUEST_DIR}/codex_wasm_harness_bg.wasm`,
			deps.assets.harnessWasm,
		);
		const proc = await vm.spawn("node", [GUEST_ENTRY], { cwd: GUEST_DIR });
		const writer = proc.input.getWriter();
		write = (chunk) => writer.write(chunk);
		void pump(proc.stdout.getReader()).catch((error) =>
			failAll(error instanceof Error ? error : new Error(String(error))),
		);
		void proc.exit.then(() => {
			if (exited) return;
			exited = true;
			failAll(new Error("vivari_codex_guest_exited"));
		});
		await ready;
		await send("guest/initialize", {
			apiKey: deps.token,
			responsesUrl: deps.responsesUrl,
		});
	}

	return {
		async request(req) {
			if (closed) throw new Error("vivari_codex_server_closed");
			booted ??= boot();
			await booted;
			if (closed) throw new Error("vivari_codex_server_closed");
			const params =
				req.method === "thread/start"
					? { ...(req.params ?? {}), ephemeral: true }
					: (req.params ?? {});
			return send(req.method, params);
		},
		setEventHandler(next) {
			handler = next;
		},
		setSessionOptions() {},
		set_code_executor() {},
		free() {
			if (closed) return;
			closed = true;
			const started = booted;
			if (!started) return;
			void started.then(
				async () => {
					try {
						if (!exited) await send("guest/shutdown", {});
					} catch {
						// guest already gone
					}
					try {
						vm?.teardown?.();
					} catch {
						// already torn down
					}
				},
				() => undefined,
			);
		},
	};
}
