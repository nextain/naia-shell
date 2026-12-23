import { type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import type https from "node:https";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
	assertSafeArtifactFilename,
	buildManagedLlamaServerArgs,
	createBridgeServer,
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
	validateOpenAiEndpoint,
	type HttpsRequestFn,
	type LocalGpuInfo,
	type SpawnLike,
} from "../src/index.js";
import { MANAGED_LOCAL_MODEL_CATALOG, validateManagedCatalogDocument } from "../src/managed-llama-catalog.js";
import { parseArgs, startBridgeServerWithPortFallback } from "../bin/naia-bridge.mjs";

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
	it("generates exact optimal argv for qwen4-35b-a3b-q4km, muse-glimmer-1.5-30b, and qwen35-4b-q4km (standard --fit on)", () => {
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

		const qwen4b = getManagedModelSpec("qwen35-4b-q4km")!;
		const qwen4bArgs = buildManagedLlamaServerArgs(
			qwen4b,
			{ model: "/models/Qwen3.5-4B-Q4_K_M.gguf" },
			{ port: 8082, ctxOverride: 4096 },
		);
		expect(qwen4bArgs).toEqual([
			"--model",
			"/models/Qwen3.5-4B-Q4_K_M.gguf",
			"--alias",
			"Qwen3.5-4B",
			"--host",
			"127.0.0.1",
			"--port",
			"8082",
			"-c",
			"4096",
			"-fa",
			"on",
			"--jinja",
			"--fit",
			"on",
			"--fit-target",
			"512",
		]);
		expect(qwen4bArgs).not.toContain("-ngl");

		expect(() =>
			buildManagedLlamaServerArgs(
				qwen4b,
				{ model: "/models/Qwen3.5-4B-Q4_K_M.gguf" },
				{ host: "0.0.0.0", port: 8080 },
			),
		).toThrow(/non_loopback_bind_forbidden/);
	});

	it("curates 9 models with no gemma3-4b and restores Korean-cleaned fstory97 Qwen4 Q4_K_M", () => {
		expect(MANAGED_LOCAL_MODEL_CATALOG).toHaveLength(9);
		expect(getManagedModelSpec("gemma3-4b")).toBeUndefined();
		const qwen4 = getManagedModelSpec("qwen4-35b-a3b-q4km")!;
		expect(qwen4.label).toBe("Qwen4-35B-A3B (Q4_K_M)");
		expect(qwen4.artifacts).toEqual([
			{
				role: "model",
				filename: "Qwen4-35B-A3B-Unleashed-Q4_K_M.gguf",
				url: "https://huggingface.co/fstory97/Qwen4-35B-A3B-Unleashed-GGUF/resolve/main/Qwen4-35B-A3B-Unleashed-Q4_K_M.gguf",
				expectedBytes: 36_007_915_232,
			},
		]);
		expect(getManagedModelSpec("qwen35-9b-q4km")?.minFreeVramMb).toBe(4800);
		expect(getManagedModelSpec("gemma4-e4b-q4km")?.minFreeVramMb).toBe(4500);
		expect(getManagedModelSpec("qwen35-4b-q4km")?.minFreeVramMb).toBe(3000);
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
		await fsp.writeFile(path.join(modelsDir, "Qwen3.5-4B-Q4_K_M.gguf"), "gguf");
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

		const s1 = await manager.startModel("qwen35-4b-q4km");
		expect(s1.phase).toBe("ready");
		expect(s1.activeModelId).toBe("qwen35-4b-q4km");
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
		await expect(crashingManager.startModel("qwen35-4b-q4km")).rejects.toMatchObject({
			code: "llama_server_exited",
		});
		expect(crashingManager.getStatus().phase).toBe("error");
		expect(crashingManager.getStatus().recentLogs.some((l) => l.includes("CUDA out of memory"))).toBe(true);

		// Test premature exit when selected GPU has memoryFreeMb < minFreeVramMb -> insufficient_vram
		await fsp.writeFile(path.join(modelsDir, "Qwen3.5-9B-Q4_K_M.gguf"), "gguf");
		const lowVramGpu: LocalGpuInfo[] = [
			{
				index: 0,
				name: "RTX 3050 4GB",
				memoryTotalMb: 4096,
				memoryFreeMb: 2048,
				memoryFreeReported: true,
				memoryUsedMb: 2048,
				utilizationPct: 10,
			},
		];
		const lowVramManager = createManagedLlamaManager({
			homeDir,
			modelsDir,
			runtimeDir,
			platform: "linux",
			healthPollIntervalMs: 5,
			healthTimeoutMs: 500,
			detectGpus: async () => lowVramGpu,
			spawnImpl: crashingSpawn,
			fetchImpl: async () => new Response("booting", { status: 503 }),
			allocatePort: async () => 18082,
		});
		await expect(lowVramManager.startModel("qwen35-9b-q4km", { gpuIndex: 0 })).rejects.toMatchObject({
			code: "insufficient_vram",
			message: expect.stringContaining("Insufficient GPU memory on GPU 0 (2.0 GB free, ~4.7 GB required for Qwen3.5-9B)"),
		});
		expect(lowVramManager.getStatus().phase).toBe("error");
		expect(lowVramManager.getStatus().lastError?.code).toBe("insufficient_vram");
		expect(lowVramManager.getStatus().recentLogs.some((l) => l.includes("CUDA out of memory"))).toBe(true);
		await lowVramManager.dispose();

		const catalog = await manager.getCatalogWithInstallStatus(gpus);
		expect(catalog.recommendedTier).toBe("24gb_plus");
		expect(catalog.recommendedModelId).toBe("qwen4-35b-a3b-q4km");
		expect(catalog.models.find((c) => c.spec.id === "qwen35-4b-q4km")?.installed).toBe(true);
		expect(catalog.models.find((c) => c.spec.id === "muse-glimmer-1.5-30b")?.installed).toBe(false);

		await manager.dispose();
		await crashingManager.dispose();
	});
});

describe("slice-2 managed-llama fixes & features", () => {
	it("stopModel() immediately interrupts in-flight /health polling without deadlock and clears lastError", async () => {
		const homeDir = await makeTempDir("naia-stop-");
		const modelsDir = path.join(homeDir, ".naia", "models");
		const runtimeDir = path.join(homeDir, ".naia", "llama-runtime");
		await fsp.mkdir(modelsDir, { recursive: true });
		await fsp.mkdir(runtimeDir, { recursive: true });
		await fsp.writeFile(path.join(runtimeDir, "llama-server"), "#!/bin/sh\n", { mode: 0o755 });
		await fsp.writeFile(path.join(modelsDir, "Qwen3.5-4B-Q4_K_M.gguf"), "gguf");

		const manager = createManagedLlamaManager({
			homeDir,
			modelsDir,
			runtimeDir,
			platform: "linux",
			arch: "x64",
			healthPollIntervalMs: 50,
			healthTimeoutMs: 30_000,
			stopGraceMs: 20,
			detectGpus: async () => [],
			spawnImpl: () => new MockChildProcess(7001, true) as unknown as ChildProcess,
			fetchImpl: async () => new Response("booting", { status: 503 }),
			allocatePort: async () => 18090,
		});

		const startPromise = manager.startModel("qwen35-4b-q4km");
		await new Promise((r) => setTimeout(r, 30));

		const stopped = await manager.stopModel();
		expect(stopped.phase).toBe("idle");
		expect(stopped.lastError).toBeNull();
		await expect(startPromise).rejects.toMatchObject({ code: "start_aborted" });
		await manager.dispose();
	});

	it("discovers nested llama-server inside runtimeDir/llama-b13638/ and builds LD_LIBRARY_PATH with shared lib subdirs", async () => {
		const homeDir = await makeTempDir("naia-nested-");
		const runtimeDir = path.join(homeDir, ".naia", "llama-runtime");
		const modelsDir = path.join(homeDir, ".naia", "models");
		const nestedBinDir = path.join(runtimeDir, "llama-b13638");
		const cudartDir = path.join(runtimeDir, "cudart-12.8");
		await fsp.mkdir(nestedBinDir, { recursive: true });
		await fsp.mkdir(cudartDir, { recursive: true });
		await fsp.mkdir(modelsDir, { recursive: true });

		const nestedBin = path.join(nestedBinDir, "llama-server");
		await fsp.writeFile(nestedBin, "#!/bin/sh\n", { mode: 0o755 });
		await fsp.writeFile(path.join(cudartDir, "libcudart.so.12"), "so");
		await fsp.writeFile(path.join(modelsDir, "Qwen3.5-4B-Q4_K_M.gguf"), "gguf");

		const found = await discoverExistingLlamaServerBinary({
			runtimeDir,
			homeDir,
			env: {},
			platform: "linux",
		});
		expect(found).toBe(nestedBin);

		let capturedEnv: NodeJS.ProcessEnv | undefined;
		const manager = createManagedLlamaManager({
			homeDir,
			modelsDir,
			runtimeDir,
			platform: "linux",
			arch: "x64",
			healthPollIntervalMs: 5,
			detectGpus: async () => [],
			spawnImpl: (_cmd, _args, opts) => {
				capturedEnv = opts.env;
				return new MockChildProcess(7002, true) as unknown as ChildProcess;
			},
			fetchImpl: async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
			allocatePort: async () => 18091,
		});

		await manager.startModel("qwen35-4b-q4km");
		expect(capturedEnv?.LD_LIBRARY_PATH).toContain(nestedBinDir);
		expect(capturedEnv?.LD_LIBRARY_PATH).toContain(runtimeDir);
		expect(capturedEnv?.LD_LIBRARY_PATH).toContain(cudartDir);
		await manager.dispose();
	});

	it("cancels response.body on post-header insufficient_disk_space", async () => {
		const dir = await makeTempDir("naia-cancel-body-");
		let cancelled = false;
		const bodyStream = new ReadableStream({
			pull(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3]));
			},
			cancel() {
				cancelled = true;
			},
		});

		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/big.gguf",
				destPath: path.join(dir, "big.gguf"),
				fetchImpl: async () =>
					new Response(bodyStream, {
						status: 200,
						headers: { "content-length": "5000000000" },
					}),
				statfsImpl: async () => ({ bavail: 100, bsize: 4096 }),
			}),
		).rejects.toMatchObject({ code: "insufficient_disk_space" });
		expect(cancelled).toBe(true);
	});

	it("resolves live-verified b13638 asset URLs for Linux CUDA 12/13, macOS arm64, Windows CUDA 12/13 & CPU", () => {
		expect(resolveLlamaCppAssetUrls("linux", "x64", true, 12)).toEqual([
			`https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-ubuntu-cuda-12.8-x64.tar.gz`,
			`https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}/cudart-llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-ubuntu-cuda-12.8-x64.tar.gz`,
		]);
		expect(resolveLlamaCppAssetUrls("linux", "x64", true, 13)).toEqual([
			`https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-ubuntu-cuda-13.5-x64.tar.gz`,
			`https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}/cudart-llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-ubuntu-cuda-13.5-x64.tar.gz`,
		]);
		expect(resolveLlamaCppAssetUrls("linux", "x64", false)).toEqual([
			`https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-ubuntu-x64.tar.gz`,
		]);
		expect(resolveLlamaCppAssetUrls("darwin", "arm64", false)).toEqual([
			`https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-macos-arm64.tar.gz`,
		]);
		expect(resolveLlamaCppAssetUrls("win32", "x64", true, 12)).toEqual([
			`https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-win-cuda-12.4-x64.zip`,
			`https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}/cudart-llama-bin-win-cuda-12.4-x64.zip`,
		]);
		expect(resolveLlamaCppAssetUrls("win32", "x64", true, 13)).toEqual([
			`https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-win-cuda-13.5-x64.zip`,
			`https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}/cudart-llama-bin-win-cuda-13.5-x64.zip`,
		]);
		expect(resolveLlamaCppAssetUrls("win32", "x64", false)).toEqual([
			`https://github.com/ggml-org/llama.cpp/releases/download/${MANAGED_LLAMA_RELEASE_TAG}/llama-${MANAGED_LLAMA_RELEASE_TAG}-bin-win-cpu-x64.zip`,
		]);
	});

	it("downloads all shards for multi-shard GGUF qwen4-35b-a3b-iq2xs and passes shard 1 to llama-server", async () => {
		const homeDir = await makeTempDir("naia-shard-");
		const modelsDir = path.join(homeDir, ".naia", "models");
		const runtimeDir = path.join(homeDir, ".naia", "llama-runtime");
		await fsp.mkdir(runtimeDir, { recursive: true });
		await fsp.writeFile(path.join(runtimeDir, "llama-server"), "#!/bin/sh\n", { mode: 0o755 });

		const downloadedUrls: string[] = [];
		let spawnedArgs: readonly string[] = [];

		const manager = createManagedLlamaManager({
			homeDir,
			modelsDir,
			runtimeDir,
			platform: "linux",
			arch: "x64",
			healthPollIntervalMs: 5,
			detectGpus: async () => [
				{
					index: 0,
					name: "RTX 4080",
					memoryTotalMb: 16384,
					memoryFreeMb: 15500,
					memoryFreeReported: true,
					memoryUsedMb: 884,
					utilizationPct: 0,
				},
			],
			statfsImpl: async () => ({ bavail: 100_000_000, bsize: 4096 }),
			fetchImpl: async (input) => {
				const url = String(input);
				if (url.endsWith("/health")) {
					return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
				}
				downloadedUrls.push(url);
				return new Response("shard-bytes", {
					status: 200,
					headers: { "content-length": "11" },
				});
			},
			spawnImpl: (_cmd, args) => {
				spawnedArgs = args;
				return new MockChildProcess(7003, true) as unknown as ChildProcess;
			},
			allocatePort: async () => 18092,
		});

		const st = await manager.startModel("qwen4-35b-a3b-iq2xs");
		expect(st.phase).toBe("ready");
		expect(downloadedUrls).toHaveLength(2);
		expect(downloadedUrls[0]).toContain("00001-of-00002.gguf");
		expect(downloadedUrls[1]).toContain("00002-of-00002.gguf");
		expect(spawnedArgs).toContain(path.join(modelsDir, "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf"));
		expect(spawnedArgs).toContain("per_layer_token_embd=CPU");

		const snap = await manager.getCatalogWithInstallStatus();
		const entry = snap.models.find((m) => m.spec.id === "qwen4-35b-a3b-iq2xs");
		expect(entry?.installed).toBe(true);
		expect(entry?.missingArtifacts).toEqual([]);
		await manager.dispose();
	});

	it("validates remote catalog updates, caches to disk, and falls back cleanly on errors", async () => {
		const stateDir = await makeTempDir("naia-cat-");
		const validRemoteCatalog = {
			schemaVersion: 1,
			catalogVersion: "2026.12.24",
			updatedAt: "2026-12-24T00:00:00.000Z",
			models: [
				{
					id: "qwen4-7b-preview",
					alias: "Qwen4-7B",
					label: "Qwen4 7B Preview",
					tier: "8gb_fallback",
					llamaArgsProfile: "standard",
					defaultForTier: true,
					minFreeVramMb: 5000,
					minTotalVramMb: 8000,
					minSystemRamGb: 8,
					multimodal: false,
					speculativeDflash: false,
					numCtx: 8192,
					summary: "Remote preview model",
					artifacts: [
						{
							role: "model",
							filename: "Qwen4-7B-Q4_K_M.gguf",
							url: "https://huggingface.co/Qwen/Qwen4-7B-GGUF/resolve/main/Qwen4-7B-Q4_K_M.gguf",
							expectedBytes: 4_500_000_000,
						},
					],
				},
			],
		};

		expect(() =>
			validateManagedCatalogDocument({
				...validRemoteCatalog,
				models: [
					{
						...validRemoteCatalog.models[0],
						artifacts: [
							{
								role: "model",
								filename: "../escape.gguf",
								url: "https://huggingface.co/Qwen/a.gguf",
								expectedBytes: 100,
							},
						],
					},
				],
			}),
		).toThrow(/unsafe_artifact_filename/);

		expect(() =>
			validateManagedCatalogDocument({
				...validRemoteCatalog,
				models: [
					{
						...validRemoteCatalog.models[0],
						artifacts: [
							{
								role: "model",
								filename: "a.gguf",
								url: "https://evil.example.com/a.gguf",
								expectedBytes: 100,
							},
						],
					},
				],
			}),
		).toThrow(/not in allowlist/);

		expect(() =>
			validateManagedCatalogDocument({
				...validRemoteCatalog,
				models: [{ ...validRemoteCatalog.models[0], llamaArgsProfile: "bad_profile" }],
			}),
		).toThrow(/invalid_catalog_args_profile/);

		let failNetwork = false;
		const mgr = createManagedLlamaManager({
			stateDir,
			catalogUrl: "https://www.naia.land/api/managed-llm-catalog.json",
			detectGpus: async () => [],
			fetchImpl: async () => {
				if (failNetwork) throw new Error("network_down");
				return new Response(JSON.stringify(validRemoteCatalog), { status: 200 });
			},
		});

		const refreshed = await mgr.refreshCatalog();
		expect(refreshed.source).toBe("remote");
		expect(refreshed.catalogVersion).toBe("2026.12.24");
		expect(mgr.getModelSpec("qwen4-7b-preview")?.alias).toBe("Qwen4-7B");
		expect(fs.existsSync(path.join(stateDir, "managed-llm-catalog.json"))).toBe(true);

		// Reloading a new manager reads from disk cache
		failNetwork = true;
		const mgr2 = createManagedLlamaManager({
			stateDir,
			catalogUrl: "https://www.naia.land/api/managed-llm-catalog.json",
			detectGpus: async () => [],
			fetchImpl: async () => {
				throw new Error("network_down");
			},
		});
		const fallback = await mgr2.refreshCatalog();
		expect(fallback.source).toBe("cache");
		expect(fallback.error).toContain("network_down");
		expect(mgr2.getModelSpec("qwen4-7b-preview")?.alias).toBe("Qwen4-7B");

		await mgr.dispose();
		await mgr2.dispose();
	});

	it("wires /v1/control/managed-llm/*, /v1/local-llm/managed/*, and auto-routes local-openai", async () => {
		const stateDir = await makeTempDir("naia-srv-");
		const modelsDir = path.join(stateDir, "models");
		const runtimeDir = path.join(stateDir, "runtime");
		await fsp.mkdir(modelsDir, { recursive: true });
		await fsp.mkdir(runtimeDir, { recursive: true });
		await fsp.writeFile(path.join(runtimeDir, "llama-server"), "#!/bin/sh\n", { mode: 0o755 });
		await fsp.writeFile(path.join(modelsDir, "Qwen3.5-4B-Q4_K_M.gguf"), "gguf");

		const manager = createManagedLlamaManager({
			stateDir,
			modelsDir,
			runtimeDir,
			platform: "linux",
			arch: "x64",
			healthPollIntervalMs: 5,
			detectGpus: async () => [],
			spawnImpl: () => new MockChildProcess(7004, true) as unknown as ChildProcess,
			fetchImpl: async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
			allocatePort: async () => 18093,
		});

		const controlToken = "test-control-token-123";
		const server = await createBridgeServer({
			stateDir,
			port: 0,
			controlToken,
			managedLlama: manager,
			fetchImpl: async (input) => {
				const u = String(input);
				if (u === "http://127.0.0.1:18093/v1/models") {
					return new Response(JSON.stringify({ data: [{ id: "Qwen3.5-4B" }] }), { status: 200 });
				}
				return new Response("not found", { status: 404 });
			},
		});

		const base = `http://127.0.0.1:${server.port}`;
		const { token } = await server.pairingStore.exchangeCode(server.pairingCode, "test-client");

		// Control API catalog + start
		const catRes = await fetch(`${base}/v1/control/managed-llm/catalog`, {
			headers: { "x-naia-control-token": controlToken },
		});
		expect(catRes.status).toBe(200);
		const catJson = (await catRes.json()) as { models: unknown[] };
		expect(catJson.models.length).toBe(9);

		const badStart = await fetch(`${base}/v1/local-llm/managed/start`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ modelId: "does-not-exist" }),
		});
		expect(badStart.status).toBe(400);

		const startRes = await fetch(`${base}/v1/local-llm/managed/start`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ modelId: "qwen35-4b-q4km" }),
		});
		expect(startRes.status).toBe(202);

		// Wait briefly for mock health check to mark ready
		for (let i = 0; i < 40; i++) {
			if (manager.getStatus().phase === "ready") break;
			await new Promise((r) => setTimeout(r, 10));
		}
		expect(manager.getStatus().phase).toBe("ready");

		// Auto-routing /v1/models?adapter=local-openai without explicit endpoint
		const modelsRes = await fetch(`${base}/v1/models?adapter=local-openai`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(modelsRes.status).toBe(200);
		const modelsJson = (await modelsRes.json()) as { models: Array<{ id: string }> };
		expect(modelsJson.models.some((m) => m.id === "Qwen3.5-4B")).toBe(true);

		const stopRes = await fetch(`${base}/v1/control/managed-llm/stop`, {
			method: "POST",
			headers: { "x-naia-control-token": controlToken },
		});
		expect(stopRes.status).toBe(200);
		expect(manager.getStatus().phase).toBe("idle");

		await server.close();
	});

	it("normalizes bare loopback URLs in validateOpenAiEndpoint and rejects non-loopback bare hosts / unsafe schemes", async () => {
		const v1 = await validateOpenAiEndpoint("127.0.0.1:11434/v1");
		expect(v1.ok).toBe(true);
		if (v1.ok) expect(v1.url.toString()).toBe("http://127.0.0.1:11434/v1");

		const v2 = await validateOpenAiEndpoint("localhost:8080/v1", {
			dnsLookup: async () => [{ address: "127.0.0.1", family: 4 }],
		});
		expect(v2.ok).toBe(true);
		if (v2.ok) expect(v2.url.toString()).toBe("http://localhost:8080/v1");

		const badRemote = await validateOpenAiEndpoint("example.com:8080/v1");
		expect(badRemote.ok).toBe(false);

		const badScheme = await validateOpenAiEndpoint("file:///etc/passwd");
		expect(badScheme.ok).toBe(false);
	});

	it("supports --catalog-url and auto-port fallback on EADDRINUSE when --port is unset", async () => {
		const parsed = parseArgs(["--allow-exec", "--catalog-url", "https://www.naia.land/catalog.json"]);
		expect(parsed.catalogUrl).toBe("https://www.naia.land/catalog.json");

		const attempts: number[] = [];
		let stderrOutput = "";
		const fallbackHandle = await startBridgeServerWithPortFallback(
			async (opts: { port: number }) => {
				attempts.push(opts.port);
				if (opts.port === 3940) {
					const err = new Error("in use") as NodeJS.ErrnoException;
					err.code = "EADDRINUSE";
					throw err;
				}
				return { host: "127.0.0.1", port: opts.port };
			},
			{ port: 3940 },
			{
				explicitPort: false,
				stderr: {
					write: (chunk: string) => {
						stderrOutput += chunk;
						return true;
					},
				} as NodeJS.WriteStream,
			},
		);
		expect(attempts).toEqual([3940, 3941]);
		expect(fallbackHandle.port).toBe(3941);
		expect(stderrOutput).toContain("Port 3940 is already in use; switched to http://127.0.0.1:3941");

		await expect(
			startBridgeServerWithPortFallback(
				async () => {
					const err = new Error("in use") as NodeJS.ErrnoException;
					err.code = "EADDRINUSE";
					throw err;
				},
				{ port: 3940 },
				{ explicitPort: true },
			),
		).rejects.toThrow("in use");
	});

	it("returns phase: 'starting' immediately on 202 start (and 'stopping'/'starting' on switch), never stale idle/error", async () => {
		const stateDir = await makeTempDir("naia-immediate-start-");
		const modelsDir = path.join(stateDir, "models");
		const runtimeDir = path.join(stateDir, "runtime");
		await fsp.mkdir(modelsDir, { recursive: true });
		await fsp.mkdir(runtimeDir, { recursive: true });
		await fsp.writeFile(path.join(runtimeDir, "llama-server"), "#!/bin/sh\n", { mode: 0o755 });
		const qwen4bSpec = getManagedModelSpec("qwen35-4b-q4km")!;
		const qwen9bSpec = getManagedModelSpec("qwen35-9b-q4km")!;
		await fsp.writeFile(path.join(modelsDir, qwen4bSpec.artifacts[0]!.filename), "gguf");
		await fsp.writeFile(path.join(modelsDir, qwen9bSpec.artifacts[0]!.filename), "gguf");

		let releaseDetect!: () => void;
		const detectGate = new Promise<void>((resolve) => {
			releaseDetect = resolve;
		});

		const manager = createManagedLlamaManager({
			stateDir,
			modelsDir,
			runtimeDir,
			platform: "linux",
			arch: "x64",
			healthPollIntervalMs: 5,
			detectGpus: async () => {
				await detectGate;
				return [];
			},
			spawnImpl: () => new MockChildProcess(7010, true) as unknown as ChildProcess,
			fetchImpl: async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
			allocatePort: async () => 18094,
		});

		const controlToken = "test-control-token-immediate";
		const server = await createBridgeServer({
			stateDir,
			port: 0,
			controlToken,
			managedLlama: manager,
		});
		const base = `http://127.0.0.1:${server.port}`;
		const { token } = await server.pairingStore.exchangeCode(server.pairingCode, "test-client");

		// Control endpoint returns phase: "starting" immediately while detectGpus is still pending
		const res1 = await fetch(`${base}/v1/control/managed-llm/start`, {
			method: "POST",
			headers: { "x-naia-control-token": controlToken, "Content-Type": "application/json" },
			body: JSON.stringify({ modelId: "qwen35-4b-q4km" }),
		});
		expect(res1.status).toBe(202);
		const json1 = (await res1.json()) as { ok: boolean; status: { phase: string; activeModelId: string | null } };
		expect(json1.status.phase).toBe("starting");
		expect(json1.status.activeModelId).toBe("qwen35-4b-q4km");

		releaseDetect();
		for (let i = 0; i < 40; i++) {
			if (manager.getStatus().phase === "ready") break;
			await new Promise((r) => setTimeout(r, 10));
		}
		expect(manager.getStatus().phase).toBe("ready");

		// Switching model via paired endpoint returns "stopping" or "starting", never stale "idle"/"error"
		const res2 = await fetch(`${base}/v1/local-llm/managed/start`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({ modelId: "qwen35-9b-q4km" }),
		});
		expect(res2.status).toBe(202);
		const json2 = (await res2.json()) as { ok: boolean; status: { phase: string } };
		expect(["stopping", "starting"]).toContain(json2.status.phase);

		for (let i = 0; i < 40; i++) {
			if (manager.getStatus().phase === "ready" && manager.getStatus().activeModelId === "qwen35-4b-q4km") break;
			await new Promise((r) => setTimeout(r, 10));
		}
		expect(manager.getStatus().phase).toBe("ready");
		expect(manager.getStatus().activeModelId).toBe("qwen35-9b-q4km");

		await server.close();
	});

	it("does not split multi-shard GGUF across partial external bench dir and modelsDir", async () => {
		const homeDir = await makeTempDir("naia-shard-coloc-");
		const stateDir = path.join(homeDir, ".naia");
		const modelsDir = path.join(stateDir, "models");
		const runtimeDir = path.join(stateDir, "runtime");
		const benchModelsDir = path.join(homeDir, "local-llm-bench-1223", "models");
		await fsp.mkdir(modelsDir, { recursive: true });
		await fsp.mkdir(runtimeDir, { recursive: true });
		await fsp.mkdir(benchModelsDir, { recursive: true });
		await fsp.writeFile(path.join(runtimeDir, "llama-server"), "#!/bin/sh\n", { mode: 0o755 });

		// Put only shard 1 in external benchModelsDir (missing shard 2 and 3)
		const spec = getManagedModelSpec("qwen4-35b-a3b-iq2xs")!;
		await fsp.writeFile(path.join(benchModelsDir, spec.artifacts[0]!.filename), "bench-shard-1");

		let spawnedArgs: string[] = [];
		const downloadedFiles: string[] = [];
		const manager = createManagedLlamaManager({
			homeDir,
			stateDir,
			modelsDir,
			runtimeDir,
			platform: "linux",
			arch: "x64",
			healthPollIntervalMs: 5,
			detectGpus: async () => [],
			statfsImpl: async () => ({ bavail: 100_000_000, bsize: 4096 }),
			fetchImpl: async (input) => {
				const u = String(input);
				if (u.startsWith("http://127.0.0.1:")) {
					return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
				}
				const fname = path.basename(new URL(u).pathname);
				downloadedFiles.push(fname);
				const data = Buffer.from(`data-for-${fname}`);
				return new Response(data, {
					status: 200,
					headers: { "content-length": String(data.length) },
				});
			},
			spawnImpl: (_cmd, args) => {
				spawnedArgs = [...args];
				return new MockChildProcess(7011, true) as unknown as ChildProcess;
			},
			allocatePort: async () => 18095,
		});

		const status = await manager.startModel("qwen4-35b-a3b-iq2xs");
		expect(status.phase).toBe("ready");

		// All 3 shards must be downloaded into modelsDir so llama-server never sees split dirs
		const modelIdx = spawnedArgs.indexOf("--model");
		expect(modelIdx).toBeGreaterThanOrEqual(0);
		expect(spawnedArgs[modelIdx + 1]).toBe(path.join(modelsDir, spec.artifacts[0]!.filename));
		for (const artifact of spec.artifacts) {
			expect(downloadedFiles).toContain(artifact.filename);
			expect(fs.existsSync(path.join(modelsDir, artifact.filename))).toBe(true);
		}
		await manager.dispose();
	});

	it("rejects truncated HTTP 200 stream with incomplete_download and preserves .part file", async () => {
		const dir = await makeTempDir("naia-eof-guard-");
		const destPath = path.join(dir, "truncated.gguf");
		const partPath = `${destPath}.part`;

		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3, 4]));
				controller.close();
			},
		});

		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/test/model/resolve/main/truncated.gguf",
				destPath,
				statfsImpl: async () => ({ bavail: 100_000_000, bsize: 4096 }),
				fetchImpl: async () =>
					new Response(stream, {
						status: 200,
						headers: { "content-length": "100" },
					}),
			}),
		).rejects.toThrow(/incomplete_download: expected 100 bytes, got 4/);

		expect(fs.existsSync(destPath)).toBe(false);
		expect(fs.existsSync(partPath)).toBe(true);
		expect(fs.readFileSync(partPath)).toEqual(Buffer.from([1, 2, 3, 4]));
	});

	it("rejects invalid or non-allowlisted --catalog-url at CLI parse time", () => {
		expect(() => parseArgs(["--catalog-url", "http://evil.example/cat.json"])).toThrow(/invalid_catalog_url|only HTTPS/i);
		expect(() => parseArgs(["--catalog-url", "https://evil.example/cat.json"])).toThrow(/disallowed_catalog_host/i);
		const valid = parseArgs(["--catalog-url", "https://www.naia.land/catalog.json"]);
		expect(valid.catalogUrl).toBe("https://www.naia.land/catalog.json");
	});
});

describe("managed-llama-downloader parallel HTTPS", () => {
	const okStatfs = async () => ({ bavail: 100_000_000, bsize: 4096 });

	function makeMockHttpsRequest(
		handler: (
			url: string,
			options: https.RequestOptions,
			res: PassThrough & { statusCode?: number; headers: http.IncomingHttpHeaders },
			req: EventEmitter & { end: () => void; destroy: () => void; destroyed: boolean },
		) => void,
	): HttpsRequestFn {
		return ((
			url: string | URL,
			options: https.RequestOptions,
			callback?: (res: http.IncomingMessage) => void,
		) => {
			const req = new EventEmitter() as EventEmitter & {
				end: () => void;
				destroy: () => void;
				destroyed: boolean;
			};
			req.destroyed = false;
			const res = new PassThrough() as PassThrough & {
				statusCode?: number;
				headers: http.IncomingHttpHeaders;
			};
			res.headers = {};
			req.destroy = () => {
				req.destroyed = true;
				res.destroy();
			};
			req.end = () => {
				queueMicrotask(() => {
					if (req.destroyed) return;
					handler(url.toString(), options, res, req);
					if (req.destroyed) return;
					callback?.(res as unknown as http.IncomingMessage);
				});
			};
			return req as unknown as http.ClientRequest;
		}) as HttpsRequestFn;
	}

	it("downloads 4-way parallel Range chunks with family: 4, verifies SHA-256, and removes .part.meta.json", async () => {
		const dir = await makeTempDir("naia-parallel-ok-");
		const destPath = path.join(dir, "model.gguf");
		const partPath = `${destPath}.part`;
		const metaPath = `${partPath}.meta.json`;

		const payload = crypto.randomBytes(1024); // 4 x 256-byte chunks
		const expectedSha = crypto.createHash("sha256").update(payload).digest("hex");
		const seenFamilies: Array<number | undefined> = [];
		const seenRanges: string[] = [];

		const mockHttps = makeMockHttpsRequest((_url, options, res) => {
			seenFamilies.push(options.family);
			if (options.method === "HEAD") {
				res.statusCode = 200;
				res.headers = {
					"content-length": String(payload.length),
					"accept-ranges": "bytes",
					etag: '"v1-etag"',
				};
				res.end();
				return;
			}
			const rangeHeader = String((options.headers as Record<string, string>)?.Range ?? "");
			seenRanges.push(rangeHeader);
			const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
			expect(match).not.toBeNull();
			const start = Number(match![1]);
			const end = Number(match![2]);
			res.statusCode = 206;
			res.headers = {
				"content-range": `bytes ${start}-${end}/${payload.length}`,
				"content-length": String(end - start + 1),
			};
			res.end(payload.subarray(start, end + 1));
		});

		const progressEvents: number[] = [];
		const result = await downloadFileResumable({
			url: "https://huggingface.co/org/repo/resolve/main/model.gguf",
			destPath,
			sha256: expectedSha,
			concurrency: 4,
			chunkSizeBytes: 256,
			parallelThresholdBytes: 512,
			progressIntervalMs: 0,
			onProgress: (p) => progressEvents.push(p.downloadedBytes),
			httpsRequestImpl: mockHttps,
			statfsImpl: okStatfs,
		});

		expect(result.destPath).toBe(destPath);
		expect(result.downloadedBytes).toBe(payload.length);
		expect(result.resumedFromBytes).toBe(0);
		expect(fs.readFileSync(destPath)).toEqual(payload);
		expect(fs.existsSync(partPath)).toBe(false);
		expect(fs.existsSync(metaPath)).toBe(false);
		expect(seenFamilies.every((f) => f === 4)).toBe(true);
		expect(seenRanges.sort()).toEqual([
			"bytes=0-255",
			"bytes=256-511",
			"bytes=512-767",
			"bytes=768-1023",
		]);
		expect(progressEvents[progressEvents.length - 1]).toBe(payload.length);
	});

	it("resumes from existing .part and .part.meta.json requesting ONLY missing chunks", async () => {
		const dir = await makeTempDir("naia-parallel-resume-");
		const destPath = path.join(dir, "resumed.gguf");
		const partPath = `${destPath}.part`;
		const metaPath = `${partPath}.meta.json`;

		const payload = crypto.randomBytes(1024); // 4 x 256-byte chunks
		const partialBuf = Buffer.alloc(1024, 0);
		// Pre-populate chunks 0 and 2
		payload.subarray(0, 256).copy(partialBuf, 0);
		payload.subarray(512, 768).copy(partialBuf, 512);
		await fsp.writeFile(partPath, partialBuf);
		await fsp.writeFile(
			metaPath,
			JSON.stringify({
				version: 1,
				url: "https://huggingface.co/org/repo/resolve/main/resumed.gguf",
				totalBytes: 1024,
				chunkSizeBytes: 256,
				completedChunks: [0, 2],
				etag: '"etag-abc"',
			}),
		);

		const seenRanges: string[] = [];
		const mockHttps = makeMockHttpsRequest((_url, options, res) => {
			if (options.method === "HEAD") {
				res.statusCode = 200;
				res.headers = {
					"content-length": "1024",
					"accept-ranges": "bytes",
					etag: '"etag-abc"',
				};
				res.end();
				return;
			}
			const rangeHeader = String((options.headers as Record<string, string>)?.Range ?? "");
			seenRanges.push(rangeHeader);
			const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
			const start = Number(match![1]);
			const end = Number(match![2]);
			res.statusCode = 206;
			res.headers = {
				"content-range": `bytes ${start}-${end}/1024`,
				"content-length": String(end - start + 1),
			};
			res.end(payload.subarray(start, end + 1));
		});

		const result = await downloadFileResumable({
			url: "https://huggingface.co/org/repo/resolve/main/resumed.gguf",
			destPath,
			concurrency: 4,
			chunkSizeBytes: 256,
			parallelThresholdBytes: 512,
			httpsRequestImpl: mockHttps,
			statfsImpl: okStatfs,
		});

		expect(result.resumedFromBytes).toBe(512);
		expect(result.downloadedBytes).toBe(1024);
		expect(seenRanges.sort()).toEqual(["bytes=256-511", "bytes=768-1023"]);
		expect(fs.readFileSync(destPath)).toEqual(payload);
		expect(fs.existsSync(metaPath)).toBe(false);
	});

	it("aborts mid-parallel-download cleanly and preserves or deletes .part and .part.meta.json", async () => {
		const dir = await makeTempDir("naia-parallel-abort-");
		const destPreserve = path.join(dir, "preserve.gguf");
		const ac1 = new AbortController();

		let chunkRequestsStarted = 0;
		const mockHttpsAbort = makeMockHttpsRequest((_url, options, res) => {
			if (options.method === "HEAD") {
				res.statusCode = 200;
				res.headers = { "content-length": "1024", "accept-ranges": "bytes" };
				res.end();
				return;
			}
			chunkRequestsStarted += 1;
			res.statusCode = 206;
			res.headers = { "content-range": "bytes 0-255/1024", "content-length": "256" };
			res.write(Buffer.alloc(64, 1));
			if (chunkRequestsStarted >= 2) {
				setTimeout(() => ac1.abort(), 10);
			}
		});

		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/preserve.gguf",
				destPath: destPreserve,
				signal: ac1.signal,
				deletePartialOnCancel: false,
				concurrency: 4,
				chunkSizeBytes: 256,
				parallelThresholdBytes: 512,
				httpsRequestImpl: mockHttpsAbort,
				statfsImpl: okStatfs,
			}),
		).rejects.toMatchObject({ code: "download_aborted" });

		expect(fs.existsSync(destPreserve)).toBe(false);
		expect(fs.existsSync(`${destPreserve}.part`)).toBe(true);
		expect(fs.existsSync(`${destPreserve}.part.meta.json`)).toBe(true);

		const destDelete = path.join(dir, "delete.gguf");
		const ac2 = new AbortController();
		chunkRequestsStarted = 0;
		const mockHttpsDelete = makeMockHttpsRequest((_url, options, res) => {
			if (options.method === "HEAD") {
				res.statusCode = 200;
				res.headers = { "content-length": "1024", "accept-ranges": "bytes" };
				res.end();
				return;
			}
			chunkRequestsStarted += 1;
			res.statusCode = 206;
			res.headers = { "content-range": "bytes 0-255/1024", "content-length": "256" };
			res.write(Buffer.alloc(64, 1));
			if (chunkRequestsStarted >= 2) {
				setTimeout(() => ac2.abort(), 10);
			}
		});

		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/delete.gguf",
				destPath: destDelete,
				signal: ac2.signal,
				deletePartialOnCancel: true,
				concurrency: 4,
				chunkSizeBytes: 256,
				parallelThresholdBytes: 512,
				httpsRequestImpl: mockHttpsDelete,
				statfsImpl: okStatfs,
			}),
		).rejects.toMatchObject({ code: "download_aborted" });

		expect(fs.existsSync(`${destDelete}.part`)).toBe(false);
		expect(fs.existsSync(`${destDelete}.part.meta.json`)).toBe(false);
	});

	it("rejects non-allowlisted redirect hop in parallel mode", async () => {
		const dir = await makeTempDir("naia-parallel-ssrf-");
		const destPath = path.join(dir, "evil.gguf");

		const mockHttps = makeMockHttpsRequest((_url, _options, res) => {
			res.statusCode = 302;
			res.headers = { location: "https://127.0.0.1:9999/secret" };
			res.end();
		});

		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/evil.gguf",
				destPath,
				concurrency: 4,
				chunkSizeBytes: 256,
				parallelThresholdBytes: 512,
				httpsRequestImpl: mockHttps,
				statfsImpl: okStatfs,
			}),
		).rejects.toMatchObject({ code: "disallowed_download_host" });
	});

	it("retries truncated chunk and fails with incomplete_download without renaming .part when retries exhaust", async () => {
		const dir = await makeTempDir("naia-parallel-trunc-");
		const destPath = path.join(dir, "trunc.gguf");
		let badChunkAttempts = 0;

		const mockHttps = makeMockHttpsRequest((_url, options, res) => {
			if (options.method === "HEAD") {
				res.statusCode = 200;
				res.headers = { "content-length": "1024", "accept-ranges": "bytes" };
				res.end();
				return;
			}
			const rangeHeader = String((options.headers as Record<string, string>)?.Range ?? "");
			const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
			const start = Number(match![1]);
			const end = Number(match![2]);
			res.statusCode = 206;
			res.headers = {
				"content-range": `bytes ${start}-${end}/1024`,
				"content-length": String(end - start + 1),
			};
			if (start === 512) {
				badChunkAttempts += 1;
				// Always truncate chunk 2
				res.end(Buffer.alloc(10, 7));
				return;
			}
			res.end(Buffer.alloc(end - start + 1, 1));
		});

		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/trunc.gguf",
				destPath,
				concurrency: 4,
				chunkSizeBytes: 256,
				parallelThresholdBytes: 512,
				httpsRequestImpl: mockHttps,
				statfsImpl: okStatfs,
			}),
		).rejects.toMatchObject({ code: "incomplete_download" });

		// Initial attempt + 3 retries = 4 attempts
		expect(badChunkAttempts).toBe(4);
		expect(fs.existsSync(destPath)).toBe(false);
		expect(fs.existsSync(`${destPath}.part`)).toBe(true);
		expect(fs.existsSync(`${destPath}.part.meta.json`)).toBe(true);
	});

	it("wires createManagedLlamaManager without fetchImpl to parallel HTTPS downloads for model artifacts", async () => {
		const homeDir = await makeTempDir("naia-mgr-parallel-");
		const modelsDir = path.join(homeDir, "models");
		const runtimeDir = path.join(homeDir, "runtime");
		await fsp.mkdir(modelsDir, { recursive: true });
		await fsp.mkdir(runtimeDir, { recursive: true });
		await fsp.writeFile(path.join(runtimeDir, "llama-server"), "#!/bin/sh\nexit 0\n", {
			mode: 0o755,
		});

		const totalBytes = 32 * 1024 * 1024 + 1; // 32 MiB + 1 byte -> 2 parallel chunks
		const chunk0 = Buffer.alloc(32 * 1024 * 1024, 0x11);
		const chunk1 = Buffer.alloc(1, 0x22);
		const seenMethods: string[] = [];
		const seenRanges: string[] = [];

		const mockHttps = makeMockHttpsRequest((_url, options, res) => {
			seenMethods.push(options.method ?? "GET");
			if (options.method === "HEAD") {
				res.statusCode = 200;
				res.headers = {
					"content-length": String(totalBytes),
					"accept-ranges": "bytes",
				};
				res.end();
				return;
			}
			const rangeHeader = String((options.headers as Record<string, string>)?.Range ?? "");
			seenRanges.push(rangeHeader);
			const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
			expect(match).not.toBeNull();
			const start = Number(match![1]);
			const end = Number(match![2]);
			res.statusCode = 206;
			res.headers = {
				"content-range": `bytes ${start}-${end}/${totalBytes}`,
				"content-length": String(end - start + 1),
			};
			res.end(start === 0 ? chunk0 : chunk1);
		});

		const healthServer = http.createServer((req, res) => {
			if (req.url === "/health") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ status: "ok" }));
				return;
			}
			res.writeHead(404);
			res.end();
		});
		await new Promise<void>((resolve) => healthServer.listen(0, "127.0.0.1", resolve));
		const healthPort = (healthServer.address() as { port: number }).port;

		const manager = createManagedLlamaManager({
			homeDir,
			modelsDir,
			runtimeDir,
			platform: "linux",
			arch: "x64",
			healthPollIntervalMs: 5,
			healthTimeoutMs: 2000,
			stopGraceMs: 30,
			detectGpus: async () => [
				{ index: 0, name: "RTX 4090", memoryTotalMb: 24576, memoryFreeMb: 20000 },
			],
			spawnImpl: () => new MockChildProcess(9001) as unknown as ChildProcess,
			httpsRequestImpl: mockHttps,
			statfsImpl: okStatfs,
			allocatePort: async () => healthPort,
		});

		try {
			const status = await manager.startModel("qwen35-4b-q4km");
			expect(status.phase).toBe("ready");
			expect(seenMethods).toContain("HEAD");
			expect(seenRanges.sort()).toEqual([
				`bytes=0-${32 * 1024 * 1024 - 1}`,
				`bytes=${32 * 1024 * 1024}-${totalBytes - 1}`,
			]);
			const downloadedPath = path.join(modelsDir, "Qwen3.5-4B-Q4_K_M.gguf");
			expect(fs.statSync(downloadedPath).size).toBe(totalBytes);
		} finally {
			await manager.dispose();
			await new Promise<void>((resolve) => healthServer.close(() => resolve()));
		}
	});

	it("falls back from HEAD 403 to GET Range: bytes=0-0 in parallel probe", async () => {
		const dir = await makeTempDir("naia-parallel-head403-");
		const destPath = path.join(dir, "presigned.gguf");
		const payload = crypto.randomBytes(1024);
		const seenProbeRequests: Array<{ method: string; range?: string }> = [];

		const mockHttps = makeMockHttpsRequest((_url, options, res) => {
			const range = (options.headers as Record<string, string>)?.Range;
			if (options.method === "HEAD") {
				seenProbeRequests.push({ method: "HEAD" });
				res.statusCode = 403;
				res.end();
				return;
			}
			if (range === "bytes=0-0") {
				seenProbeRequests.push({ method: "GET", range });
				res.statusCode = 206;
				res.headers = {
					"content-range": `bytes 0-0/${payload.length}`,
					"content-length": "1",
				};
				res.end(payload.subarray(0, 1));
				return;
			}
			const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
			expect(match).not.toBeNull();
			const start = Number(match![1]);
			const end = Number(match![2]);
			res.statusCode = 206;
			res.headers = {
				"content-range": `bytes ${start}-${end}/${payload.length}`,
				"content-length": String(end - start + 1),
			};
			res.end(payload.subarray(start, end + 1));
		});

		const result = await downloadFileResumable({
			url: "https://huggingface.co/org/repo/resolve/main/presigned.gguf",
			destPath,
			concurrency: 4,
			chunkSizeBytes: 256,
			parallelThresholdBytes: 512,
			httpsRequestImpl: mockHttps,
			statfsImpl: okStatfs,
		});

		expect(seenProbeRequests).toEqual([
			{ method: "HEAD" },
			{ method: "GET", range: "bytes=0-0" },
		]);
		expect(result.downloadedBytes).toBe(payload.length);
		expect(fs.readFileSync(destPath)).toEqual(payload);
	});

	it("follows allowlisted 302 redirects on chunk GET and rejects non-allowlisted chunk 302 redirects", async () => {
		const dir = await makeTempDir("naia-parallel-chunk-redir-");
		const destOk = path.join(dir, "ok.gguf");
		const payload = crypto.randomBytes(1024);

		const mockHttpsAllowlisted = makeMockHttpsRequest((url, options, res) => {
			if (options.method === "HEAD") {
				res.statusCode = 200;
				res.headers = { "content-length": String(payload.length), "accept-ranges": "bytes" };
				res.end();
				return;
			}
			if (url.startsWith("https://huggingface.co/")) {
				res.statusCode = 302;
				res.headers = {
					location: "https://cas-bridge.xethub.hf.co/chunks/ok.gguf",
				};
				res.end();
				return;
			}
			expect(url).toBe("https://cas-bridge.xethub.hf.co/chunks/ok.gguf");
			const rangeHeader = String((options.headers as Record<string, string>)?.Range ?? "");
			const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
			const start = Number(match![1]);
			const end = Number(match![2]);
			res.statusCode = 206;
			res.headers = {
				"content-range": `bytes ${start}-${end}/${payload.length}`,
				"content-length": String(end - start + 1),
			};
			res.end(payload.subarray(start, end + 1));
		});

		const okResult = await downloadFileResumable({
			url: "https://huggingface.co/org/repo/resolve/main/ok.gguf",
			destPath: destOk,
			concurrency: 4,
			chunkSizeBytes: 256,
			parallelThresholdBytes: 512,
			httpsRequestImpl: mockHttpsAllowlisted,
			statfsImpl: okStatfs,
		});
		expect(okResult.downloadedBytes).toBe(payload.length);
		expect(fs.readFileSync(destOk)).toEqual(payload);

		const destBad = path.join(dir, "bad.gguf");
		const mockHttpsDisallowed = makeMockHttpsRequest((_url, options, res) => {
			if (options.method === "HEAD") {
				res.statusCode = 200;
				res.headers = { "content-length": String(payload.length), "accept-ranges": "bytes" };
				res.end();
				return;
			}
			res.statusCode = 302;
			res.headers = { location: "https://127.0.0.1:9999/evil-chunk" };
			res.end();
		});

		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/bad.gguf",
				destPath: destBad,
				concurrency: 4,
				chunkSizeBytes: 256,
				parallelThresholdBytes: 512,
				httpsRequestImpl: mockHttpsDisallowed,
				statfsImpl: okStatfs,
			}),
		).rejects.toMatchObject({ code: "disallowed_download_host" });
	});

	it("rejects oversized 206 chunk before overflowing adjacent bytes and rejects premature close", async () => {
		const dir = await makeTempDir("naia-parallel-overflow-close-");
		const destOverflow = path.join(dir, "overflow.gguf");
		const partOverflow = `${destOverflow}.part`;
		const metaOverflow = `${partOverflow}.meta.json`;

		// Pre-populate chunk 1 (bytes 256..511) with 0xaa so we can verify chunk 0 overflow never touches it
		const initialPart = Buffer.alloc(512, 0xaa);
		await fsp.writeFile(partOverflow, initialPart);
		await fsp.writeFile(
			metaOverflow,
			JSON.stringify({
				version: 1,
				url: "https://huggingface.co/org/repo/resolve/main/overflow.gguf",
				totalBytes: 512,
				chunkSizeBytes: 256,
				completedChunks: [1],
			}),
		);

		const mockHttpsOverflow = makeMockHttpsRequest((_url, options, res) => {
			if (options.method === "HEAD") {
				res.statusCode = 200;
				res.headers = { "content-length": "512", "accept-ranges": "bytes" };
				res.end();
				return;
			}
			res.statusCode = 206;
			res.headers = { "content-range": "bytes 0-255/512", "content-length": "300" };
			// Send 300 bytes of 0xbb for a 256-byte chunk
			res.end(Buffer.alloc(300, 0xbb));
		});

		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/overflow.gguf",
				destPath: destOverflow,
				concurrency: 2,
				chunkSizeBytes: 256,
				parallelThresholdBytes: 512,
				httpsRequestImpl: mockHttpsOverflow,
				statfsImpl: okStatfs,
			}),
		).rejects.toMatchObject({ code: "incomplete_download" });

		// Adjacent chunk 1 (bytes 256..511) must remain untouched (0xaa)
		const afterPart = fs.readFileSync(partOverflow);
		expect(afterPart.subarray(256, 512)).toEqual(Buffer.alloc(256, 0xaa));

		// Premature close without 'end' must reject cleanly with incomplete_download
		const destPremature = path.join(dir, "premature.gguf");
		const mockHttpsPremature = makeMockHttpsRequest((_url, options, res) => {
			if (options.method === "HEAD") {
				res.statusCode = 200;
				res.headers = { "content-length": "512", "accept-ranges": "bytes" };
				res.end();
				return;
			}
			res.statusCode = 206;
			res.headers = { "content-range": "bytes 0-255/512", "content-length": "256" };
			res.write(Buffer.alloc(64, 0x33));
			setTimeout(() => {
				// Emit close without end
				res.emit("close");
			}, 5);
		});

		await expect(
			downloadFileResumable({
				url: "https://huggingface.co/org/repo/resolve/main/premature.gguf",
				destPath: destPremature,
				concurrency: 2,
				chunkSizeBytes: 256,
				parallelThresholdBytes: 512,
				httpsRequestImpl: mockHttpsPremature,
				statfsImpl: okStatfs,
			}),
		).rejects.toMatchObject({ code: "incomplete_download" });
	});
});

describe("managed-llama-manager deleteModel & HTTP routes", () => {
	it("deletes regular artifacts and .part files inside modelsDir, reports freedBytes, and updates catalog installed=false", async () => {
		const homeDir = await makeTempDir("naia-del-basic-");
		const stateDir = path.join(homeDir, ".naia");
		const modelsDir = path.join(stateDir, "models");
		await fsp.mkdir(modelsDir, { recursive: true });

		const modelFile = path.join(modelsDir, "Qwen3.5-4B-Q4_K_M.gguf");
		const partFile = path.join(modelsDir, "Qwen3.5-4B-Q4_K_M.gguf.part");
		await fsp.writeFile(modelFile, Buffer.alloc(120, 0x11));
		await fsp.writeFile(partFile, Buffer.alloc(35, 0x22));

		const manager = createManagedLlamaManager({
			stateDir,
			modelsDir,
			homeDir,
			detectGpus: async () => [],
		});

		const beforeCat = await manager.getCatalogWithInstallStatus([]);
		expect(beforeCat.models.find((m) => m.spec.id === "qwen35-4b-q4km")?.installed).toBe(true);

		const result = await manager.deleteModel("qwen35-4b-q4km");
		expect(result.modelId).toBe("qwen35-4b-q4km");
		expect(result.deletedFiles).toEqual(["Qwen3.5-4B-Q4_K_M.gguf", "Qwen3.5-4B-Q4_K_M.gguf.part"]);
		expect(result.freedBytes).toBe(155);
		expect(result.status.phase).toBe("idle");
		expect(fs.existsSync(modelFile)).toBe(false);
		expect(fs.existsSync(partFile)).toBe(false);

		const afterCat = await manager.getCatalogWithInstallStatus([]);
		expect(afterCat.models.find((m) => m.spec.id === "qwen35-4b-q4km")?.installed).toBe(false);

		await manager.dispose();
	});

	it("refuses deleteModel with 409 model_in_use when model is ready, starting, or downloading", async () => {
		const homeDir = await makeTempDir("naia-del-inuse-");
		const stateDir = path.join(homeDir, ".naia");
		const modelsDir = path.join(stateDir, "models");
		const runtimeDir = path.join(stateDir, "runtime");
		await fsp.mkdir(modelsDir, { recursive: true });
		await fsp.mkdir(runtimeDir, { recursive: true });
		await fsp.writeFile(path.join(runtimeDir, "llama-server"), "#!/bin/sh\n", { mode: 0o755 });
		await fsp.writeFile(path.join(modelsDir, "Qwen3.5-4B-Q4_K_M.gguf"), "gguf");

		const manager = createManagedLlamaManager({
			stateDir,
			modelsDir,
			runtimeDir,
			homeDir,
			platform: "linux",
			arch: "x64",
			healthPollIntervalMs: 5,
			detectGpus: async () => [],
			spawnImpl: () => new MockChildProcess(8010, true) as unknown as ChildProcess,
			fetchImpl: async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
			allocatePort: async () => 18099,
		});

		await manager.startModel("qwen35-4b-q4km");
		expect(manager.getStatus().phase).toBe("ready");

		await expect(manager.deleteModel("qwen35-4b-q4km")).rejects.toMatchObject({
			code: "model_in_use",
			status: 409,
		});
		expect(fs.existsSync(path.join(modelsDir, "Qwen3.5-4B-Q4_K_M.gguf"))).toBe(true);

		await manager.stopModel();
		const deleted = await manager.deleteModel("qwen35-4b-q4km");
		expect(deleted.deletedFiles).toEqual(["Qwen3.5-4B-Q4_K_M.gguf"]);

		await manager.dispose();
	});

	it("rejects unknown_model (404) and path-traversal modelId", async () => {
		const homeDir = await makeTempDir("naia-del-unknown-");
		const manager = createManagedLlamaManager({
			stateDir: path.join(homeDir, ".naia"),
			homeDir,
			detectGpus: async () => [],
		});

		await expect(manager.deleteModel("nonexistent-model")).rejects.toMatchObject({
			code: "unknown_model",
			status: 404,
		});
		await expect(manager.deleteModel("../../etc/passwd")).rejects.toMatchObject({
			code: "unknown_model",
			status: 404,
		});

		await manager.dispose();
	});

	it("unlinks symlink inside modelsDir with freedBytes=0 and leaves external target file untouched", async () => {
		const homeDir = await makeTempDir("naia-del-symlink-");
		const stateDir = path.join(homeDir, ".naia");
		const modelsDir = path.join(stateDir, "models");
		const externalDir = path.join(homeDir, "external-bench");
		await fsp.mkdir(modelsDir, { recursive: true });
		await fsp.mkdir(externalDir, { recursive: true });

		const externalTarget = path.join(externalDir, "Qwen3.5-4B-Q4_K_M.gguf");
		const symlinkPath = path.join(modelsDir, "Qwen3.5-4B-Q4_K_M.gguf");
		await fsp.writeFile(externalTarget, "keep-me-intact");
		await fsp.symlink(externalTarget, symlinkPath);

		const manager = createManagedLlamaManager({
			stateDir,
			modelsDir,
			homeDir,
			detectGpus: async () => [],
		});

		const result = await manager.deleteModel("qwen35-4b-q4km");
		expect(result.deletedFiles).toEqual(["Qwen3.5-4B-Q4_K_M.gguf"]);
		expect(result.freedBytes).toBe(0);
		expect(fs.existsSync(symlinkPath)).toBe(false);
		expect(fs.existsSync(externalTarget)).toBe(true);
		expect(fs.readFileSync(externalTarget, "utf8")).toBe("keep-me-intact");

		await manager.dispose();
	});

	it("handles POST /v1/local-llm/managed/delete and POST /v1/control/managed-llm/delete (200, 400, 404, 409)", async () => {
		const homeDir = await makeTempDir("naia-del-http-");
		const stateDir = path.join(homeDir, ".naia");
		const modelsDir = path.join(stateDir, "models");
		const runtimeDir = path.join(stateDir, "runtime");
		await fsp.mkdir(modelsDir, { recursive: true });
		await fsp.mkdir(runtimeDir, { recursive: true });
		await fsp.writeFile(path.join(runtimeDir, "llama-server"), "#!/bin/sh\n", { mode: 0o755 });
		await fsp.writeFile(path.join(modelsDir, "Qwen3.5-4B-Q4_K_M.gguf"), Buffer.alloc(64, 0xaa));
		await fsp.writeFile(path.join(modelsDir, "Qwen3.5-9B-Q4_K_M.gguf"), Buffer.alloc(96, 0xbb));

		const manager = createManagedLlamaManager({
			stateDir,
			modelsDir,
			runtimeDir,
			homeDir,
			platform: "linux",
			arch: "x64",
			healthPollIntervalMs: 5,
			detectGpus: async () => [],
			spawnImpl: () => new MockChildProcess(8020, true) as unknown as ChildProcess,
			fetchImpl: async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
			allocatePort: async () => 18100,
		});

		const controlToken = "test-control-token-del";
		const server = await createBridgeServer({
			stateDir,
			port: 0,
			controlToken,
			managedLlama: manager,
		});
		const base = `http://127.0.0.1:${server.port}`;
		const { token } = await server.pairingStore.exchangeCode(server.pairingCode, "test-client");

		try {
			// 400 on invalid/empty modelId (both routes)
			const badPaired = await fetch(`${base}/v1/local-llm/managed/delete`, {
				method: "POST",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ modelId: "   " }),
			});
			expect(badPaired.status).toBe(400);
			expect(await badPaired.json()).toMatchObject({ ok: false, error: "invalid_model_id" });

			const badControl = await fetch(`${base}/v1/control/managed-llm/delete`, {
				method: "POST",
				headers: { "x-naia-control-token": controlToken, "Content-Type": "application/json" },
				body: JSON.stringify({}),
			});
			expect(badControl.status).toBe(400);
			expect(await badControl.json()).toMatchObject({ ok: false, error: "invalid_model_id" });

			// 404 on unknown model (both routes)
			const unkPaired = await fetch(`${base}/v1/local-llm/managed/delete`, {
				method: "POST",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ modelId: "no-such-model" }),
			});
			expect(unkPaired.status).toBe(404);
			expect(await unkPaired.json()).toMatchObject({ ok: false, error: "unknown_model" });

			const unkControl = await fetch(`${base}/v1/control/managed-llm/delete`, {
				method: "POST",
				headers: { "x-naia-control-token": controlToken, "Content-Type": "application/json" },
				body: JSON.stringify({ modelId: "../traversal" }),
			});
			expect(unkControl.status).toBe(404);
			expect(await unkControl.json()).toMatchObject({ ok: false, error: "unknown_model" });

			// Start qwen35-4b-q4km -> 409 model_in_use (both routes)
			await manager.startModel("qwen35-4b-q4km");
			const inUsePaired = await fetch(`${base}/v1/local-llm/managed/delete`, {
				method: "POST",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ modelId: "qwen35-4b-q4km" }),
			});
			expect(inUsePaired.status).toBe(409);
			expect(await inUsePaired.json()).toMatchObject({ ok: false, error: "model_in_use" });

			const inUseControl = await fetch(`${base}/v1/control/managed-llm/delete`, {
				method: "POST",
				headers: { "x-naia-control-token": controlToken, "Content-Type": "application/json" },
				body: JSON.stringify({ modelId: "qwen35-4b-q4km" }),
			});
			expect(inUseControl.status).toBe(409);
			expect(await inUseControl.json()).toMatchObject({ ok: false, error: "model_in_use" });

			// 200 delete non-active model via control route
			const okControl = await fetch(`${base}/v1/control/managed-llm/delete`, {
				method: "POST",
				headers: { "x-naia-control-token": controlToken, "Content-Type": "application/json" },
				body: JSON.stringify({ modelId: "qwen35-9b-q4km" }),
			});
			expect(okControl.status).toBe(200);
			expect(await okControl.json()).toMatchObject({
				ok: true,
				modelId: "qwen35-9b-q4km",
				deletedFiles: ["Qwen3.5-9B-Q4_K_M.gguf"],
				freedBytes: 96,
			});

			// Stop active model, then 200 delete via paired route
			await manager.stopModel();
			const okPaired = await fetch(`${base}/v1/local-llm/managed/delete`, {
				method: "POST",
				headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
				body: JSON.stringify({ modelId: "qwen35-4b-q4km" }),
			});
			expect(okPaired.status).toBe(200);
			expect(await okPaired.json()).toMatchObject({
				ok: true,
				modelId: "qwen35-4b-q4km",
				deletedFiles: ["Qwen3.5-4B-Q4_K_M.gguf"],
				freedBytes: 64,
			});
		} finally {
			await server.close();
		}
	});

	it("compensates running model VRAM in getCatalogWithInstallStatus so recommendedTier stays 24gb_plus and sibling 24GB models report fitsGpu=true while detectedGpus keeps raw memoryFreeMb", async () => {
		const homeDir = await makeTempDir("naia-vram-comp-");
		const stateDir = path.join(homeDir, ".naia");
		const modelsDir = path.join(stateDir, "models");
		const runtimeDir = path.join(stateDir, "runtime");
		await fsp.mkdir(modelsDir, { recursive: true });
		await fsp.mkdir(runtimeDir, { recursive: true });
		await fsp.writeFile(path.join(runtimeDir, "llama-server"), "#!/bin/sh\n", { mode: 0o755 });
		await fsp.writeFile(path.join(modelsDir, "Qwen4-35B-A3B-Unleashed-Q4_K_M.gguf"), "gguf");

		// Simulate live state: GPU 0 has 8300 MB free, GPU 1 (24576 MB total) has 2100 MB raw free while Qwen4-35B-A3B is running on GPU 1
		let liveGpus: LocalGpuInfo[] = [
			{
				index: 0,
				name: "RTX 3070",
				memoryTotalMb: 8192,
				memoryFreeMb: 8300,
				memoryUsedMb: 0,
				utilizationPct: 0,
			},
			{
				index: 1,
				name: "RTX 3090",
				memoryTotalMb: 24576,
				memoryFreeMb: 23500,
				memoryUsedMb: 1076,
				utilizationPct: 0,
			},
		];

		const manager = createManagedLlamaManager({
			stateDir,
			modelsDir,
			runtimeDir,
			homeDir,
			platform: "linux",
			arch: "x64",
			healthPollIntervalMs: 5,
			detectGpus: async () => liveGpus,
			spawnImpl: () => new MockChildProcess(8020, true) as unknown as ChildProcess,
			fetchImpl: async () => new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
			allocatePort: async () => 18105,
		});

		await manager.startModel("qwen4-35b-a3b-q4km", { gpuIndex: 1 });
		expect(manager.getStatus().phase).toBe("ready");
		expect(manager.getStatus().gpuIndex).toBe(1);

		// Now GPU 1 reports only 2100 MB raw free because Qwen4-35B-A3B is loaded
		liveGpus = [
			{
				index: 0,
				name: "RTX 3070",
				memoryTotalMb: 8192,
				memoryFreeMb: 8300,
				memoryUsedMb: 0,
				utilizationPct: 0,
			},
			{
				index: 1,
				name: "RTX 3090",
				memoryTotalMb: 24576,
				memoryFreeMb: 2100,
				memoryUsedMb: 22476,
				utilizationPct: 12,
			},
		];

		const catalog = await manager.getCatalogWithInstallStatus();
		// Raw detectedGpus must be preserved unchanged for live UI display
		expect(catalog.detectedGpus[1]?.memoryFreeMb).toBe(2100);
		// Compensated tier and fitsGpu must reflect that stopping the running model frees its VRAM
		expect(catalog.recommendedTier).toBe("24gb_plus");
		expect(catalog.models.find((m) => m.spec.id === "qwen4-35b-a3b-q4km")?.fitsGpu).toBe(true);
		expect(catalog.models.find((m) => m.spec.id === "muse-glimmer-1.5-30b")?.fitsGpu).toBe(true);

		await manager.dispose();
	});
});
