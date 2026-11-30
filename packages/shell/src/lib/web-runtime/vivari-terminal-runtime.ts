import { notifyAxWorkspaceChanged } from "../../apps/ax-dashboard/ax-store";
import { importVivariSdkWithRetry } from "./vivari-codex-assets";
import type { VivariGuestLike } from "./vivari-codex-engine";
import { loadVerifiedGuestAssets } from "./vivari-guest-assets";
import { VIVARI_MOUNTS } from "./vivari-mount";
import {
	type VivariPreviewBridgeHandle,
	type VivariPreviewPort,
	type VivariPreviewVmLike,
	attachVivariPreviewBridge,
} from "./vivari-preview-bridge";
import { webAdkOpfsPath } from "./web-adk-path";
import { type WebFs, getWebFs } from "./web-fs";

export const SERVE_SCRIPT_PATH = "/tmp/__naia_serve.mjs";

export const STATIC_SERVE_SCRIPT = `import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(process.argv[2] || process.cwd());
const port = Number(process.argv[3] || 3000);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
  let rel = decodeURIComponent(reqUrl.pathname).replace(/^\\/+/, "");
  let filePath = path.resolve(rootDir, rel);
  if (!filePath.startsWith(rootDir)) {
    res.writeHead(403, { "content-type": "text/plain" });
    res.end("Forbidden");
    return;
  }
  try {
    const st = fs.statSync(filePath);
    if (st.isDirectory()) filePath = path.join(filePath, "index.html");
    const data = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not Found");
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log("Serving " + rootDir + " on http://localhost:" + port);
});
`;

const MAX_SYNC_FILES = 600;
const MAX_SYNC_FILE_BYTES = 5 * 1024 * 1024;
const SKIP_DIR_NAMES = new Set(["node_modules", "__pycache__", ".cache"]);
const SENTINEL_PREFIX = "__VV_CWD__=";

function formatSyncError(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

function isBenignMkdirError(err: unknown): boolean {
	const msg = formatSyncError(err);
	const code =
		typeof err === "object" && err !== null && "code" in err
			? String((err as { code?: unknown }).code)
			: "";
	return code === "EEXIST" || /\bEEXIST\b/i.test(msg);
}

function isBenignRemoveError(err: unknown): boolean {
	const msg = formatSyncError(err);
	const code =
		typeof err === "object" && err !== null && "code" in err
			? String((err as { code?: unknown }).code)
			: "";
	return code === "ENOENT" || /\bENOENT\b/i.test(msg);
}

export function createCwdSentinelPrefix(): string {
	let nonce = "";
	if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
		const bytes = new Uint8Array(6);
		crypto.getRandomValues(bytes);
		nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
	} else {
		nonce = Math.random().toString(16).slice(2, 14).padEnd(12, "0");
	}
	return `__VV_CWD_${nonce}__=`;
}

export interface VivariRuntimeDirEntry {
	name: string;
	isDirectory(): boolean;
	isFile(): boolean;
}

export interface VivariRuntimeFsLike {
	mkdir?(path: string, options?: { recursive?: boolean }): Promise<unknown>;
	writeFile(path: string, data: Uint8Array | string): Promise<unknown>;
	readFile(path: string): Promise<Uint8Array | string>;
	readdir(
		path: string,
		options?: { withFileTypes?: boolean },
	): Promise<Array<VivariRuntimeDirEntry | string>>;
	rm?(
		path: string,
		options?: { recursive?: boolean; force?: boolean },
	): Promise<unknown>;
}

export interface VivariRuntimeProcessLike {
	stdout?: {
		getReader(): { read(): Promise<{ done: boolean; value?: string | Uint8Array }> };
	};
	stderr?: {
		getReader(): { read(): Promise<{ done: boolean; value?: string | Uint8Array }> };
	};
	output?: {
		getReader(): { read(): Promise<{ done: boolean; value?: string | Uint8Array }> };
	};
	exit: Promise<number>;
	kill?(): void;
}

export interface VivariRuntimeVmLike extends VivariPreviewVmLike {
	fs: VivariRuntimeFsLike;
	spawn?(
		command: string,
		args?: string[],
		options?: {
			cwd?: string;
			env?: Record<string, string>;
			signal?: AbortSignal;
		},
	): Promise<VivariRuntimeProcessLike>;
	teardown?(): void;
}

export interface VivariTerminalRuntimeDeps {
	bootVm?: () => Promise<VivariRuntimeVmLike>;
	isIsolated?: () => boolean;
	notifyChange?: typeof notifyAxWorkspaceChanged;
}

export function extractSentinelCwd(
	rawStdout: string,
	sentinelPrefix: string = SENTINEL_PREFIX,
): {
	stdout: string;
	cwd?: string;
} {
	const lines = rawStdout.split(/\r?\n/);
	let cwd: string | undefined;
	const kept: string[] = [];
	for (const line of lines) {
		if (line.startsWith(sentinelPrefix)) {
			const candidate = line.slice(sentinelPrefix.length).trim();
			if (candidate.startsWith("/")) {
				cwd = candidate;
			}
			continue;
		}
		kept.push(line);
	}
	while (kept.length > 0 && kept[kept.length - 1] === "") {
		kept.pop();
	}
	return { stdout: kept.join("\n"), cwd };
}

export async function syncOpfsToVivari(
	fs: WebFs,
	vm: Pick<VivariRuntimeVmLike, "fs">,
	errors?: string[],
): Promise<number> {
	let copied = 0;
	const ensureDir = async (dir: string): Promise<void> => {
		if (!vm.fs.mkdir) return;
		try {
			await vm.fs.mkdir(dir, { recursive: true });
		} catch (err) {
			if (!isBenignMkdirError(err)) {
				errors?.push(`[vivari-sync] mkdir ${dir} failed: ${formatSyncError(err)}`);
			}
		}
	};
	await ensureDir("/workspace");

	const walkOpfs = async (opfsDir: string, vmDir: string): Promise<void> => {
		if (copied >= MAX_SYNC_FILES) return;
		await ensureDir(vmDir);
		const entries = (await fs.listEntries?.(opfsDir)) ?? [];
		for (const name of entries) {
			if (copied >= MAX_SYNC_FILES) return;
			if (SKIP_DIR_NAMES.has(name)) continue;
			const opfsChild = `${opfsDir}/${name}`;
			const vmChild = `${vmDir}/${name}`;
			const bytes = fs.readBytes
				? await fs.readBytes(opfsChild)
				: (() => null)();
			if (bytes !== null) {
				if (bytes.byteLength <= MAX_SYNC_FILE_BYTES) {
					await vm.fs.writeFile(vmChild, bytes);
					copied += 1;
				}
				continue;
			}
			const text = await fs.readText(opfsChild);
			if (text !== null) {
				if (text.length <= MAX_SYNC_FILE_BYTES) {
					await vm.fs.writeFile(vmChild, text);
					copied += 1;
				}
				continue;
			}
			await walkOpfs(opfsChild, vmChild);
		}
	};

	for (const mount of VIVARI_MOUNTS) {
		const opfsRoot = webAdkOpfsPath(mount.hostRelative);
		await ensureDir(mount.guest);
		if (await fs.exists(opfsRoot)) {
			await walkOpfs(opfsRoot, mount.guest);
		}
	}
	return copied;
}

export async function syncVivariToOpfs(
	vm: Pick<VivariRuntimeVmLike, "fs">,
	fs: WebFs,
	options?: { notifyChange?: typeof notifyAxWorkspaceChanged; errors?: string[] },
): Promise<{ docs: number; vibe: number }> {
	const counts = { docs: 0, vibe: 0 };
	const notify = options?.notifyChange ?? notifyAxWorkspaceChanged;
	const errors = options?.errors;
	let totalSynced = 0;

	const walkVm = async (
		vmDir: string,
		opfsDir: string,
		scope: "docs" | "vibe",
	): Promise<void> => {
		if (totalSynced >= MAX_SYNC_FILES) return;
		let entries: Array<VivariRuntimeDirEntry | string>;
		try {
			entries = await vm.fs.readdir(vmDir, { withFileTypes: true });
		} catch (err) {
			if (!isBenignRemoveError(err)) {
				errors?.push(`[vivari-sync] readdir ${vmDir} failed: ${formatSyncError(err)}`);
			}
			return;
		}
		for (const entry of entries) {
			if (totalSynced >= MAX_SYNC_FILES) return;
			const name = typeof entry === "string" ? entry : entry.name;
			if (!name || SKIP_DIR_NAMES.has(name)) continue;
			const isDir = typeof entry === "string" ? false : entry.isDirectory();
			const vmChild = `${vmDir}/${name}`;
			const opfsChild = `${opfsDir}/${name}`;
			if (isDir) {
				await walkVm(vmChild, opfsChild, scope);
				continue;
			}
			try {
				const raw = await vm.fs.readFile(vmChild);
				const byteLen =
					typeof raw === "string" ? raw.length : raw.byteLength;
				if (byteLen > MAX_SYNC_FILE_BYTES) continue;
				await fs.writeBytes(opfsChild, raw);
				counts[scope] += 1;
				totalSynced += 1;
			} catch (err) {
				errors?.push(`[vivari-sync] sync ${vmChild} failed: ${formatSyncError(err)}`);
			}
		}
	};

	for (const mount of VIVARI_MOUNTS) {
		const scope: "docs" | "vibe" = mount.guest.endsWith("/docs")
			? "docs"
			: "vibe";
		const opfsRoot = webAdkOpfsPath(mount.hostRelative);
		await walkVm(mount.guest, opfsRoot, scope);
		if (counts[scope] > 0) {
			try {
				notify({
					scope,
					path: opfsRoot,
					action: "write",
				});
			} catch {
				// Ignore notification errors in non-browser test envs
			}
		}
	}
	return counts;
}

async function readStreamText(
	stream:
		| {
				getReader(): {
					read(): Promise<{ done: boolean; value?: string | Uint8Array }>;
				};
		  }
		| undefined,
	onChunk?: (chunk: string) => void,
): Promise<string> {
	if (!stream) return "";
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	let out = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (value === undefined) continue;
		const text =
			typeof value === "string"
				? value
				: decoder.decode(value, { stream: true });
		if (text) {
			out += text;
			onChunk?.(text);
		}
	}
	return out;
}

async function defaultBootVivariVm(): Promise<VivariRuntimeVmLike> {
	const assets = await loadVerifiedGuestAssets({
		fetchAsset: (url) => fetch(url),
	});
	const sdk = (await importVivariSdkWithRetry(assets.vivariIndexUrl)) as {
		Vivari?: {
			boot(options: {
				serviceWorkerUrl: false;
				compress: false;
			}): Promise<VivariRuntimeVmLike>;
		};
	};
	if (!sdk.Vivari) throw new Error("vivari_codex_assets_missing");
	return sdk.Vivari.boot({ serviceWorkerUrl: false, compress: false });
}

interface TrackedBgJob {
	pid: number;
	command: string;
	running: boolean;
	stop: () => void;
}

export function createBrowserVivariTerminalGuest(
	fs: WebFs,
	deps?: VivariTerminalRuntimeDeps,
): VivariGuestLike {
	let vm: VivariRuntimeVmLike | null = null;
	let bootPromise: Promise<VivariRuntimeVmLike> | null = null;
	let status: "idle" | "booting" | "ready" | "error" = "idle";
	let previewBridge: VivariPreviewBridgeHandle | null = null;
	const portSubscribers = new Set<(ports: VivariPreviewPort[]) => void>();
	const jobs = new Map<number, TrackedBgJob>();
	let nextPid = 1000;

	const isIsolated =
		deps?.isIsolated ??
		(() =>
			typeof globalThis !== "undefined" &&
			Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated));

	const ensureVm = async (): Promise<VivariRuntimeVmLike> => {
		if (vm) return vm;
		if (bootPromise) return bootPromise;
		if (!isIsolated()) {
			status = "error";
			throw new Error(
				"Vivari Linux VM requires cross-origin isolation (COOP/COEP / SharedArrayBuffer). Open Naia Shell on a cross-origin isolated HTTPS/localhost page.",
			);
		}
		status = "booting";
		bootPromise = (deps?.bootVm ?? defaultBootVivariVm)()
			.then(async (booted) => {
				vm = booted;
				status = "ready";
				previewBridge = attachVivariPreviewBridge(booted, {
					onPortsChange: (ports) => {
						for (const sub of portSubscribers) {
							try {
								sub(ports);
							} catch {
								// Ignore subscriber errors
							}
						}
					},
				});
				await syncOpfsToVivari(fs, booted);
				return booted;
			})
			.catch((err) => {
				vm = null;
				status = "error";
				bootPromise = null;
				throw err;
			});
		return bootPromise;
	};

	return {
		getStatus() {
			return status;
		},

		async ensureReady() {
			await ensureVm();
		},

		async writeFile(path: string, data: string) {
			const activeVm = await ensureVm();
			await activeVm.fs.writeFile(path, data);
		},

		async removeFile(path: string) {
			if (!vm || !vm.fs.rm) return;
			try {
				await vm.fs.rm(path, { force: true });
			} catch (err) {
				if (!isBenignRemoveError(err)) {
					throw err;
				}
			}
		},

		async spawnNode(file: string) {
			const activeVm = await ensureVm();
			if (!activeVm.spawn) {
				throw new Error("Vivari VM does not expose spawn()");
			}
			const proc = await activeVm.spawn("node", [file], { cwd: "/workspace" });
			const [stdout, stderr, exitCode] = await Promise.all([
				readStreamText(proc.stdout),
				readStreamText(proc.stderr),
				proc.exit,
			]);
			return { exitCode, stdout, stderr };
		},

		async execShell(command, options) {
			const activeVm = await ensureVm();
			if (!activeVm.spawn) {
				throw new Error("Vivari VM does not expose spawn()");
			}
			const syncErrors: string[] = [];
			await syncOpfsToVivari(fs, activeVm, syncErrors);
			const targetCwd = options?.cwd || "/workspace";
			if (activeVm.fs.mkdir) {
				try {
					await activeVm.fs.mkdir(targetCwd, { recursive: true });
				} catch (err) {
					if (!isBenignMkdirError(err)) {
						syncErrors.push(
							`[vivari-sync] mkdir ${targetCwd} failed: ${formatSyncError(err)}`,
						);
					}
				}
			}
			const tracksCd = /\bcd\b/.test(command);
			const sentinelPrefix = tracksCd ? createCwdSentinelPrefix() : null;
			const wrapped = sentinelPrefix
				? `${command} && echo "" && echo "${sentinelPrefix}$PWD"`
				: command;
			const proc = await activeVm.spawn("/bin/sh", ["-c", wrapped], {
				cwd: targetCwd,
				env: options?.env,
				signal: options?.signal,
			});

			const streamOut = sentinelPrefix
				? (chunk: string) => {
						if (!options?.onOutput) return;
						const filtered = chunk
							.split(/\r?\n/)
							.filter((line) => !line.startsWith(sentinelPrefix))
							.join("\n");
						if (filtered) options.onOutput(filtered);
					}
				: options?.onOutput;

			const [rawStdout, rawStderr, exitCode] = await Promise.all([
				readStreamText(proc.stdout, streamOut),
				readStreamText(proc.stderr, options?.onOutput),
				proc.exit,
			]);
			const { stdout, cwd } = sentinelPrefix
				? extractSentinelCwd(rawStdout, sentinelPrefix)
				: { stdout: rawStdout, cwd: undefined };
			await syncVivariToOpfs(activeVm, fs, {
				notifyChange: deps?.notifyChange,
				errors: syncErrors,
			});
			const syncErrText = syncErrors.length > 0 ? `${syncErrors.join("\n")}\n` : "";
			if (syncErrText && options?.onOutput) {
				options.onOutput(syncErrText);
			}
			const stderr = rawStderr
				? syncErrText
					? `${rawStderr}\n${syncErrText}`
					: rawStderr
				: syncErrText;
			return { exitCode, stdout, stderr, cwd: cwd ?? targetCwd };
		},

		async spawnBackground(command, options) {
			const activeVm = await ensureVm();
			if (!activeVm.spawn) {
				throw new Error("Vivari VM does not expose spawn()");
			}
			const syncErrors: string[] = [];
			await syncOpfsToVivari(fs, activeVm, syncErrors);
			const targetCwd = options?.cwd || "/workspace";
			if (activeVm.fs.mkdir) {
				try {
					await activeVm.fs.mkdir(targetCwd, { recursive: true });
				} catch (err) {
					if (!isBenignMkdirError(err)) {
						syncErrors.push(
							`[vivari-sync] mkdir ${targetCwd} failed: ${formatSyncError(err)}`,
						);
					}
				}
			}
			if (syncErrors.length > 0 && options?.onOutput) {
				options.onOutput(`${syncErrors.join("\n")}\n`);
			}
			const proc = await activeVm.spawn("/bin/sh", ["-c", command], {
				cwd: targetCwd,
				env: options?.env,
			});
			const pid = ++nextPid;
			const job: TrackedBgJob = {
				pid,
				command,
				running: true,
				stop: () => {
					if (!job.running) return;
					job.running = false;
					try {
						proc.kill?.();
					} catch {
						// Ignore kill errors
					}
				},
			};
			jobs.set(pid, job);
			void readStreamText(proc.stdout, options?.onOutput).catch(() => {});
			void readStreamText(proc.stderr, options?.onOutput).catch(() => {});
			void proc.exit
				.then(() => {
					job.running = false;
				})
				.catch(() => {
					job.running = false;
				});
			return { pid, command, stop: job.stop };
		},

		listBackgroundJobs() {
			return [...jobs.values()].map(({ pid, command, running }) => ({
				pid,
				command,
				running,
			}));
		},

		killJob(pid: number) {
			const job = jobs.get(pid);
			if (!job || !job.running) return false;
			job.stop();
			return true;
		},

		listPorts() {
			return previewBridge?.listPorts() ?? [];
		},

		subscribePorts(listener) {
			portSubscribers.add(listener);
			listener(previewBridge?.listPorts() ?? []);
			return () => {
				portSubscribers.delete(listener);
			};
		},
	};
}

let sharedGuest: VivariGuestLike | null = null;
let sharedGuestFs: WebFs | null = null;

export function getSharedVivariTerminalGuest(fs?: WebFs): VivariGuestLike {
	const resolvedFs = fs ?? getWebFs();
	if (!sharedGuest || sharedGuestFs !== resolvedFs) {
		sharedGuest = createBrowserVivariTerminalGuest(resolvedFs);
		sharedGuestFs = resolvedFs;
	}
	return sharedGuest;
}

export function resetSharedVivariTerminalGuestForTests(): void {
	sharedGuest = null;
	sharedGuestFs = null;
}
