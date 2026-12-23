import { type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
	assertSafeArtifactFilename,
	buildManagedLlamaServerArgs,
	createManagedLlamaManager,
	discoverExistingLlamaServerBinary,
	discoverExistingModelFile,
	downloadFileResumable,
	getManagedModelSpec,
	isAllowedDownloadHost,
	MANAGED_LLAMA_RELEASE_TAG,
	ManagedDownloadError,
	ManagedLlamaError,
	resolveLlamaCppAssetUrls,
	resolveSafeChildPath,
	selectBestGpuForModel,
	type LocalGpuInfo,
	type SpawnLike,
} from "../src/index.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "naia-managed-llama-"): Promise<string> {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		await fsp.rm(dir, { recursive: true, force: true });
	}
});

class MockChildProcess extends EventEmitter {
	readonly pid: number;
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly killedSignals: Array<NodeJS.Signals | number | undefined> = [];
	private autoExitOnSigterm: boolean;

	constructor(pid = 4242, autoExitOnSigterm = true) {
		super();
		this.pid = pid;
		this.autoExitOnSigterm = autoExitOnSigterm;
	}

	kill(signal?: NodeJS.Signals | number): boolean {
		this.killedSignals.push(signal);
		if (signal === "SIGTERM" && this.autoExitOnSigterm) {
			queueMicrotask(() => {
				this.stdout.end();
				this.stderr.end();
				this.emit("exit", 0, "SIGTERM");
				this.emit("close", 0, "SIGTERM");
			});
		} else if (signal === "SIGKILL") {
			queueMicrotask(() => {
				this.stdout.end();
				this.stderr.end();
				this.emit("exit", null, "SIGKILL");
				this.emit("close", null, "SIGKILL");
			});
		}
		return true;
	}
}

describe("managed-llama-catalog", () => {
	it("generates exact optimal argv for qwen4-35b-a3b-q4km, muse-glimmer-1.5-30b, and gemma3-4b", () => {
		const qwen = getManagedModelSpec("qwen4-35b-a3b-q4km")!;
		expect(qwen).toBeDefined();
		const qwenArgs = buildManagedLlamaServerArgs(
			qwen,
			{ model: "/models/Qwen4-35B-A3B-Unleashed-Q4_K_M.gguf" },
			{ port: 8080 },
		);
		expect(qwenArgs).toEqual([
			"--model",
			"/models/Qwen4-35B-A3B-Unleashed-Q4_K_M.gguf",
			"--alias",
			"Qwen4-35B-A3B",
			"--host",
			"127.0.0.1",
			"--port",
			"8080",
			"-c",
			"16384",
			"-fa",
			"on",
			"--jinja",
			"--load-mode",
			"mmap",
			"-ot",
			"per_layer_token_embd=CPU",
			"-ngl",
			"99",
		]);

		const muse = getManagedModelSpec("muse-glimmer-1.5-30b")!;
		expect(muse.multimodal).toBe(true);
		expect(muse.speculativeDflash).toBe(true);
		const museArgs = buildManagedLlamaServerArgs(
			muse,
			{
				model: "/models/Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
				mmproj: "/models/mmproj-Muse-Glimmer-1.5-30B-INT4.gguf",
				draft: "/models/dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
			},
			{ port: 8081 },
		);
		expect(museArgs).toEqual([
			"--model",
			"/models/Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
			"--alias",
			"Muse-Glimmer-1.5-30B",
			"--host",
			"127.0.0.1",
			"--port",
			"8081",
			"--mmproj",
			"/models/mmproj-Muse-Glimmer-1.5-30B-INT4.gguf",
			"--image-max-tokens",
			"4096",
			"--model-draft",
			"/models/dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
			"--spec-type",
			"draft-dflash",
			"--spec-draft-n-max",
			"15",
			"-ngld",
			"999",
			"-ngl",
			"999",
			"-fa",
			"on",
			"-c",
			"16384",
			"--jinja",
		]);

		const gemma = getManagedModelSpec("gemma3-4b")!;
		const gemmaArgs = buildManagedLlamaServerArgs(
			gemma,
			{ model: "/models/gemma-3-4b-it-Q4_K_M.gguf" },
			{ port: 8082, ctxOverride: 4096 },
		);
		expect(gemmaArgs).toEqual([
			"--model",
			"/models/gemma-3-4b-it-Q4_K_M.gguf",
			"--alias",
			"Gemma-3-4B",
			"--host",
			"127.0.0.1",
			"--port",
			"8082",
			"-c",
			"4096",
			"-fa",
			"on",
			"--jinja",
			"-ngl",
			"99",
		]);

		expect(() =>
			buildManagedLlamaServerArgs(
				gemma,
				{ model: "/models/gemma-3-4b-it-Q4_K_M.gguf" },
				{ host: "0.0.0.0", port: 8080 },
			),
		).toThrow(/non_loopback_bind_forbidden/);
	});

	it("rejects path traversal in artifact filenames and resolves llama.cpp release URLs", () => {
		expect(() => assertSafeArtifactFilename("../evil.gguf")).toThrow(/unsafe_artifact_filename/);
		expect(() => assertSafeArtifactFilename("sub/dir.gguf")).toThrow(/unsafe_artifact_filename/);
		expect(() => resolveSafeChildPath("/tmp/models", "..\\evil")).toThrow(/unsafe_artifact_filename/);

		const linuxCuda = resolveLlamaCppAssetUrls("linux", "x64", true, 12);
		expect(linuxCuda).toHaveLength(2);
		expect(linuxCuda[0]).toContain(MANAGED_LLAMA_RELEASE_TAG);
		expect(linuxCuda[0]).toContain("cuda-12.8");
		expect(resolveLlamaCppAssetUrls("darwin", "arm64", false)).toHaveLength(1);
		expect(resolveLlamaCppAssetUrls("win32", "x64", true, 12)).toHaveLength(2);
	});

	it("discovers existing llama-server binary and models in local-llm-bench-1223 without re-downloading", async () => {
		const homeDir = await makeTempDir("naia-home-");
		const runtimeDir = path.join(homeDir, ".naia", "llama-runtime");
		const modelsDir = path.join(homeDir, ".naia", "models");
		const benchBinDir = path.join(homeDir, "local-llm-bench-1223", "bin");
		const benchModelsDir = path.join(homeDir, "local-llm-bench-1223", "models");
		await fsp.mkdir(benchBinDir, { recursive: true });
		await fsp.mkdir(benchModelsDir, { recursive: true });

		const benchBin = path.join(benchBinDir, "llama-server");
		await fsp.writeFile(benchBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		const benchModel = path.join(benchModelsDir, "Qwen4-35B-A3B-Unleashed-Q4_K_M.gguf");
		await fsp.writeFile(benchModel, "gguf-stub");

		const discoveredBin = await discoverExistingLlamaServerBinary({
			runtimeDir,
			homeDir,
			env: {},
			platform: "linux",
		});
		expect(discoveredBin).toBe(benchBin);

		const discoveredModel = discoverExistingModelFile(
			"Qwen4-35B-A3B-Unleashed-Q4_K_M.gguf",
			[modelsDir],
			{ homeDir },
		);
		expect(discoveredModel).toBe(benchModel);
	});
});

describe("managed-llama-downloader", () => {
	const okStatfs = async () => ({ bavail: 100_000_000, bsize: 4096 });

	it("enforces HTTPS host allowlist and blocks SSRF redirects to disallowed hosts", async () => {
		expect(isAllowedDownloadHost("huggingface.co")).toBe(true);
		expect(isAllowedDownloadHost("cas-bridge.xethub.hf.co")).toBe(true);
		expect(isAllowedDownloadHost("evil-huggingface.co")).toBe(false);

		const dir = await makeTempDir();
		await expect(
			downloadFileResumable({
				url: "http://huggingface.co/file.gguf",
				destPath: path.join(dir, "file.gguf"),
				statfsImpl: okStatfs,
			}),
		).rejects.toMatchObject({ code: "invalid_download_url" });

		await expect(
			downloadFileResumable({
				url: "https://169.254.169.254/latest/meta-data",
				destPath: path.join(dir, "file.gguf"),
				statfsImpl: okStatfs,
			}),
		).rejects.toMatchObject({ code: "disallowed_download_host" });

		const redirectFetch: typeof fetch = async () =>
			new Response(null, {
				status: 302,
				headers: { location: "https://127.0.0.1:9999/secret" },
			});

		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/model.gguf",
				destPath: path.join(dir, "model.gguf"),
				fetchImpl: redirectFetch,
				statfsImpl: okStatfs,
			}),
		).rejects.toMatchObject({ code: "disallowed_download_host" });
	});

	it("resumes 206 Partial Content from .part and falls back cleanly on 200 OK", async () => {
		const dir = await makeTempDir();
		const destPath = path.join(dir, "model.gguf");
		const partPath = `${destPath}.part`;

		await fsp.writeFile(partPath, "hello ");

		let seenRange: string | null = null;
		const resumeFetch: typeof fetch = async (_input, init) => {
			const h = init?.headers as Record<string, string> | undefined;
			seenRange = h?.Range ?? null;
			return new Response("world!", {
				status: 206,
				headers: {
					"content-range": "bytes 6-11/12",
					"content-length": "6",
				},
			});
		};

		const result = await downloadFileResumable({
			url: "https://huggingface.co/org/repo/resolve/main/model.gguf",
			destPath,
			fetchImpl: resumeFetch,
			statfsImpl: okStatfs,
		});

		expect(seenRange).toBe("bytes=6-");
		expect(result.resumedFromBytes).toBe(6);
		expect(result.downloadedBytes).toBe(12);
		expect(await fsp.readFile(destPath, "utf8")).toBe("hello world!");
		expect(fs.existsSync(partPath)).toBe(false);

		// Now test 200 OK fallback restart when server ignores Range
		const dest2 = path.join(dir, "model2.gguf");
		await fsp.writeFile(`${dest2}.part`, "stale-partial");
		const fullFetch: typeof fetch = async () =>
			new Response("fresh-content", {
				status: 200,
				headers: { "content-length": "13" },
			});
		const res2 = await downloadFileResumable({
			url: "https://huggingface.co/org/repo/resolve/main/model2.gguf",
			destPath: dest2,
			fetchImpl: fullFetch,
			statfsImpl: okStatfs,
		});
		expect(res2.resumedFromBytes).toBe(0);
		expect(await fsp.readFile(dest2, "utf8")).toBe("fresh-content");
	});

	it("fails pre-check on insufficient disk space, rejects SHA-256 mismatch, and supports AbortSignal", async () => {
		const dir = await makeTempDir();
		const lowDiskStatfs = async () => ({ bavail: 100, bsize: 4096 }); // 400 KiB free

		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/huge.gguf",
				destPath: path.join(dir, "huge.gguf"),
				expectedBytes: 1_000_000_000,
				statfsImpl: lowDiskStatfs,
			}),
		).rejects.toMatchObject({ code: "insufficient_disk_space" });

		const badShaFetch: typeof fetch = async () =>
			new Response("payload", { status: 200, headers: { "content-length": "7" } });
		const expectedWrongSha = crypto.createHash("sha256").update("other").digest("hex");
		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/bad.gguf",
				destPath: path.join(dir, "bad.gguf"),
				sha256: expectedWrongSha,
				fetchImpl: badShaFetch,
				statfsImpl: okStatfs,
			}),
		).rejects.toMatchObject({ code: "sha256_mismatch" });
		expect(fs.existsSync(path.join(dir, "bad.gguf.part"))).toBe(false);

		const controller = new AbortController();
		controller.abort();
		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/abort.gguf",
				destPath: path.join(dir, "abort.gguf"),
				signal: controller.signal,
				statfsImpl: okStatfs,
			}),
		).rejects.toBeInstanceOf(ManagedDownloadError);
	});
});

describe("managed-llama-manager", () => {
	it("selects GPU 1 (24000 MiB free) over occupied GPU 0 (7900 MiB free) and throws insufficient_vram when none fit", () => {
		const gpus: LocalGpuInfo[] = [
			{
				index: 0,
				name: "NVIDIA RTX 4090",
				memoryTotalMb: 24564,
				memoryFreeMb: 7900,
				memoryFreeReported: true,
				memoryUsedMb: 16664,
				utilizationPct: 40,
			},
			{
				index: 1,
				name: "NVIDIA RTX 4090",
				memoryTotalMb: 24564,
				memoryFreeMb: 24000,
				memoryFreeReported: true,
				memoryUsedMb: 564,
				utilizationPct: 0,
			},
		];

		const qwen = getManagedModelSpec("qwen4-35b-a3b-q4km")!;
		const selected = selectBestGpuForModel(gpus, qwen);
		expect(selected.gpu?.index).toBe(1);
		expect(selected.warning).toBeNull();

		const tightGpus: LocalGpuInfo[] = [
			{
				index: 0,
				name: "NVIDIA RTX 4070",
				memoryTotalMb: 12288,
				memoryFreeMb: 8000,
				memoryFreeReported: true,
				memoryUsedMb: 4288,
				utilizationPct: 10,
			},
		];
		expect(() => selectBestGpuForModel(tightGpus, qwen)).toThrow(ManagedLlamaError);
		try {
			selectBestGpuForModel(tightGpus, qwen);
		} catch (err) {
			expect((err as ManagedLlamaError).code).toBe("insufficient_vram");
			expect((err as Error).message).toContain("8000 MiB free");
			expect((err as Error).message).toContain("22000 MiB");
		}
	});

	it("manages startModel -> health ready -> model switch -> stderr on premature exit -> SIGKILL stop & dispose", async () => {
		const homeDir = await makeTempDir("naia-mgr-");
		const modelsDir = path.join(homeDir, ".naia", "models");
		const runtimeDir = path.join(homeDir, ".naia", "llama-runtime");
		await fsp.mkdir(modelsDir, { recursive: true });
		await fsp.mkdir(runtimeDir, { recursive: true });

		const binPath = path.join(runtimeDir, "llama-server");
		await fsp.writeFile(binPath, "#!/bin/sh\n", { mode: 0o755 });
		await fsp.writeFile(path.join(modelsDir, "gemma-3-4b-it-Q4_K_M.gguf"), "gguf");
		await fsp.writeFile(path.join(modelsDir, "Qwen4-35B-A3B-Unleashed-Q4_K_M.gguf"), "gguf");

		const spawned: MockChildProcess[] = [];
		const spawnEnvs: NodeJS.ProcessEnv[] = [];
		let autoExitOnSigterm = true;

		const spawnImpl: SpawnLike = (_cmd, _args, opts) => {
			spawnEnvs.push(opts.env);
			const child = new MockChildProcess(5000 + spawned.length, autoExitOnSigterm);
			spawned.push(child);
			return child as unknown as ChildProcess;
		};

		let healthAttempts = 0;
		const fetchImpl: typeof fetch = async (input) => {
			const url = String(input);
			if (url.endsWith("/health")) {
				healthAttempts++;
				if (healthAttempts === 1) {
					return new Response("loading", { status: 503 });
				}
				return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
			}
			throw new Error(`unexpected fetch: ${url}`);
		};

		const gpus: LocalGpuInfo[] = [
			{
				index: 0,
				name: "GPU0",
				memoryTotalMb: 24564,
				memoryFreeMb: 7900,
				memoryFreeReported: true,
				memoryUsedMb: 16664,
				utilizationPct: 20,
			},
			{
				index: 1,
				name: "GPU1",
				memoryTotalMb: 24564,
				memoryFreeMb: 24000,
				memoryFreeReported: true,
				memoryUsedMb: 564,
				utilizationPct: 0,
			},
		];

		const manager = createManagedLlamaManager({
			homeDir,
			modelsDir,
			runtimeDir,
			platform: "linux",
			arch: "x64",
			healthPollIntervalMs: 5,
			healthTimeoutMs: 2000,
			stopGraceMs: 30,
			detectGpus: async () => gpus,
			spawnImpl,
			fetchImpl,
			allocatePort: async () => 18080,
		});

		const phases: string[] = [];
		manager.subscribe((s) => phases.push(s.phase));

		const s1 = await manager.startModel("gemma3-4b");
		expect(s1.phase).toBe("ready");
		expect(s1.activeModelId).toBe("gemma3-4b");
		expect(s1.endpoint).toBe("http://127.0.0.1:18080/v1");
		expect(s1.gpuIndex).toBe(1);
		expect(spawnEnvs[0]?.CUDA_VISIBLE_DEVICES).toBe("1");
		expect(phases).toContain("starting");
		expect(phases).toContain("ready");

		// Switch model: should stop child[0] before spawning child[1], and test SIGKILL escalation
		autoExitOnSigterm = false;
		const s2 = await manager.startModel("qwen4-35b-a3b-q4km");
		expect(spawned[0]!.killedSignals).toContain("SIGTERM");
		expect(s2.phase).toBe("ready");
		expect(s2.activeModelId).toBe("qwen4-35b-a3b-q4km");

		await manager.stopModel();
		expect(spawned[1]!.killedSignals).toEqual(["SIGTERM", "SIGKILL"]);
		expect(manager.getStatus().phase).toBe("idle");

		// Test premature exit with stderr capture
		const crashingSpawn: SpawnLike = () => {
			const child = new MockChildProcess(6001, true);
			queueMicrotask(() => {
				child.stderr.write("CUDA out of memory\n");
				child.emit("exit", 1, null);
			});
			return child as unknown as ChildProcess;
		};
		const crashingManager = createManagedLlamaManager({
			homeDir,
			modelsDir,
			runtimeDir,
			platform: "linux",
			healthPollIntervalMs: 5,
			healthTimeoutMs: 500,
			detectGpus: async () => gpus,
			spawnImpl: crashingSpawn,
			fetchImpl: async () => new Response("booting", { status: 503 }),
			allocatePort: async () => 18081,
		});
		await expect(crashingManager.startModel("gemma3-4b")).rejects.toMatchObject({
			code: "llama_server_exited",
		});
		expect(crashingManager.getStatus().phase).toBe("error");
		expect(crashingManager.getStatus().recentLogs.some((l) => l.includes("CUDA out of memory"))).toBe(true);

		const catalog = await manager.getCatalogWithInstallStatus(gpus);
		expect(catalog.find((c) => c.spec.id === "gemma3-4b")?.installed).toBe(true);
		expect(catalog.find((c) => c.spec.id === "muse-glimmer-1.5-30b")?.installed).toBe(false);

		await manager.dispose();
		await crashingManager.dispose();
	});
});
