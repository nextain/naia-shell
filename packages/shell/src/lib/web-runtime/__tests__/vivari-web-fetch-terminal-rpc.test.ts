import { describe, expect, it, vi } from "vitest";
import { buildVivariCodexDeveloperInstructions } from "../vivari-adk-skills";
import { runVivariTerminalCommand } from "../vivari-codex-engine";
import {
	TERMINAL_EXEC_MAX_OUTPUT_BYTES,
	createTerminalExecScheduler,
	executeTerminalExec,
	executeWebFetch,
	parseWebFetchRequest,
} from "../vivari-terminal-service";
import { createVivariWorkspaceHandler } from "../vivari-workspace-rpc";
import { createMemoryWebFs } from "../web-fs";

const authorizeWrite = async () => true;

function bffJson(body: unknown, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
	};
}

function webFetchHandler(fetchImpl: (...args: never[]) => Promise<never>) {
	return createVivariWorkspaceHandler({
		fs: createMemoryWebFs(),
		authorizeWrite,
		fetch: fetchImpl as unknown as typeof fetch,
	});
}

describe("track2 web_fetch workspace RPC", () => {
	it("rejects non-http(s) schemes, missing urls, and out-of-range maxChars", async () => {
		const handle = webFetchHandler(vi.fn() as unknown as (...a: never[]) => Promise<never>);
		for (const url of [
			"ftp://example.org/file.txt",
			"file:///etc/passwd",
			"data:text/plain,hi",
			"javascript:alert(1)",
			"",
			"   ",
			"example.org/no-scheme",
		]) {
			await expect(
				handle({ operation: "web_fetch", url, maxChars: 120 }),
			).rejects.toThrow("vivari_workspace_invalid_request");
		}
		await expect(handle({ operation: "web_fetch" })).rejects.toThrow(
			"vivari_workspace_invalid_request",
		);
		await expect(
			handle({ operation: "web_fetch", url: "https://example.org/", maxChars: 0 }),
		).rejects.toThrow("vivari_workspace_invalid_request");
		await expect(
			handle({
				operation: "web_fetch",
				url: "https://example.org/",
				maxChars: 24001,
			}),
		).rejects.toThrow("vivari_workspace_invalid_request");
	});

	it("posts to the same-origin BFF with credentials, signal, and defaults", async () => {
		const fetchMock = vi.fn(async () =>
			bffJson({
				ok: true,
				url: "https://example.org/a",
				finalUrl: "https://example.org/a",
				status: 200,
				contentType: "text/html",
				title: "A",
				text: "hello world",
				truncated: false,
			}),
		);
		const controller = new AbortController();
		const handle = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
			fetch: fetchMock as unknown as typeof fetch,
			signal: controller.signal,
		});
		const result = (await handle({
			operation: "web_fetch",
			url: "https://example.org/a",
		})) as Record<string, unknown>;
		expect(fetchMock).toHaveBeenCalledOnce();
		const [fetchUrl, init] = fetchMock.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(fetchUrl).toBe("/api/tools/web-fetch");
		expect(init.method).toBe("POST");
		expect(init.credentials).toBe("same-origin");
		expect(init.signal).toBe(controller.signal);
		expect(JSON.parse(String(init.body))).toEqual({
			url: "https://example.org/a",
			maxChars: 12000,
		});
		expect(result).toMatchObject({
			ok: true,
			text: "hello world",
			untrusted: true,
			source: "external_web",
		});
	});

	it("caps oversized BFF text at maxChars and keeps trust markers", async () => {
		const fetchMock = vi.fn(async () =>
			bffJson({
				ok: true,
				url: "https://example.org/big",
				finalUrl: "https://example.org/big",
				status: 200,
				contentType: "text/plain",
				title: "",
				text: "x".repeat(5000),
				truncated: false,
				untrusted: false,
				source: "other",
			}),
		);
		const handle = webFetchHandler(fetchMock as unknown as (...a: never[]) => Promise<never>);
		const result = (await handle({
			operation: "web_fetch",
			url: "https://example.org/big",
			maxChars: 100,
		})) as Record<string, unknown>;
		expect(result.untrusted).toBe(true);
		expect(result.source).toBe("external_web");
		expect(String(result.text)).toHaveLength(100);
		expect(result.truncated).toBe(true);
	});

	it("maps BFF HTTP failures to stable error codes", async () => {
		const cases: Array<[number, string]> = [
			[401, "login_required"],
			[429, "rate_limited"],
			[400, "url_blocked"],
			[403, "url_blocked"],
			[413, "response_too_large"],
			[415, "unsupported_content"],
			[504, "fetch_timeout"],
			[502, "upstream_unavailable"],
			[500, "upstream_unavailable"],
		];
		for (const [status, code] of cases) {
			const fetchMock = vi.fn(async () => bffJson({ ok: false }, status));
			const handle = webFetchHandler(fetchMock as unknown as (...a: never[]) => Promise<never>);
			const result = (await handle({
				operation: "web_fetch",
				url: "https://example.org/page",
			})) as Record<string, unknown>;
			expect(result.ok).toBe(false);
			expect(result.error).toBe(code);
			expect(result.untrusted).toBe(true);
			expect(result.source).toBe("external_web");
		}
	});

	it("never fetches the target url directly and reports transport failures in-band", async () => {
		const seen: unknown[] = [];
		const fetchMock = vi.fn(async (url: unknown) => {
			seen.push(url);
			throw new Error("boom");
		});
		const handle = webFetchHandler(fetchMock as unknown as (...a: never[]) => Promise<never>);
		const target = "https://example.org/direct";
		const result = (await handle({
			operation: "web_fetch",
			url: target,
		})) as Record<string, unknown>;
		expect(seen).toHaveLength(1);
		expect(seen[0]).toBe("/api/tools/web-fetch");
		expect(result.ok).toBe(false);
		expect(result.error).toBe("fetch_failed");
	});

	it("returns fetch_aborted without calling fetch when already aborted", async () => {
		const fetchMock = vi.fn(async () => bffJson({ ok: true }));
		const handle = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
			fetch: fetchMock as unknown as typeof fetch,
			signal: AbortSignal.abort(),
		});
		const result = (await handle({
			operation: "web_fetch",
			url: "https://example.org/a",
		})) as Record<string, unknown>;
		expect(fetchMock).not.toHaveBeenCalled();
		expect(result).toMatchObject({ ok: false, error: "fetch_aborted" });
	});

	it("honors a relative custom endpoint and rejects absolute bypass endpoints", async () => {
		const fetchMock = vi.fn(async (_url: unknown, _init?: unknown) =>
			bffJson({ ok: true, text: "t", finalUrl: "https://example.org/" }),
		);
		const handle = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
			fetch: fetchMock as unknown as typeof fetch,
			webFetchUrl: "/api/custom/web-fetch",
		});
		await handle({ operation: "web_fetch", url: "https://example.org/" });
		expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/custom/web-fetch");

		const bad = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
			fetch: fetchMock as unknown as typeof fetch,
			webFetchUrl: "https://other.example/web-fetch",
		});
		await expect(
			bad({ operation: "web_fetch", url: "https://example.org/" }),
		).rejects.toThrow("vivari_workspace_invalid_request");
	});

	it("exposes parse/execute helpers with the BFF contract", () => {
		expect(parseWebFetchRequest({ url: "https://example.org/", maxChars: 500 })).toEqual({
			url: "https://example.org/",
			maxChars: 500,
		});
		expect(parseWebFetchRequest({ url: "http://example.org/" })).toMatchObject({
			maxChars: 12000,
		});
		expect(() =>
			parseWebFetchRequest({ url: "ftp://example.org/" }),
		).toThrow("vivari_workspace_invalid_request");
		return expect(executeWebFetch).toBeTypeOf("function");
	});
});

describe("track2 terminal_exec workspace RPC", () => {
	it("runs through the injected runner and reports start/complete events", async () => {
		const events: Array<Record<string, unknown>> = [];
		const handle = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
			runTerminalCommand: async (command: string, opts: { cwd: string }) => ({
				output: `ran ${command} @ ${opts.cwd}`,
				cwd: opts.cwd,
			}),
			onTerminalExecEvent: (event) => {
				events.push(event as unknown as Record<string, unknown>);
			},
		});
		const result = (await handle({
			operation: "terminal_exec",
			command: "ls -la",
			cwd: "/workspace",
		})) as Record<string, unknown>;
		expect(result).toMatchObject({
			output: "ran ls -la @ /workspace",
			isError: false,
			cwd: "/workspace",
			truncated: false,
		});
		expect(typeof result.durationMs).toBe("number");
		expect(events.map((e) => e.phase)).toEqual(["start", "complete"]);
	});

	it("rejects cwd escapes and defaults to /workspace", async () => {
		const seen: string[] = [];
		const handle = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
			runTerminalCommand: async (_command: string, opts: { cwd: string }) => {
				seen.push(opts.cwd);
				return { output: "ok", cwd: opts.cwd };
			},
		});
		for (const cwd of ["..", "/workspace/../etc", "/etc", "/workspace/docs/../../.."]) {
			await expect(
				handle({ operation: "terminal_exec", command: "pwd", cwd }),
			).rejects.toThrow(/vivari_mount_denied|vivari_workspace_invalid_request/);
		}
		await expect(
			handle({ operation: "terminal_exec", command: "" }),
		).rejects.toThrow("vivari_workspace_invalid_request");
		const res = (await handle({
			operation: "terminal_exec",
			command: "pwd",
		})) as Record<string, unknown>;
		expect(res.cwd).toBe("/workspace");
		expect(seen).toContain("/workspace");
	});

	it("truncates utf-8 output at 64KiB without splitting characters", async () => {
		const handle = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
			runTerminalCommand: async () => ({ output: "한".repeat(30000) }),
		});
		const result = (await handle({
			operation: "terminal_exec",
			command: "cat big",
		})) as Record<string, unknown>;
		expect(result.truncated).toBe(true);
		const bytes = new TextEncoder().encode(String(result.output)).byteLength;
		expect(bytes).toBeLessThanOrEqual(TERMINAL_EXEC_MAX_OUTPUT_BYTES);
		expect(new TextEncoder().encode("한").byteLength).toBe(3);
	});

	it("strips ansi escapes and masks secrets", async () => {
		const handle = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
			runTerminalCommand: async () => ({
				output: "\u001b[31mred\u001b[0m Bearer abcDEF123456 api_key=super-secret-value",
			}),
		});
		const result = (await handle({
			operation: "terminal_exec",
			command: "env",
		})) as Record<string, unknown>;
		const output = String(result.output);
		expect(output).not.toContain("\u001b");
		expect(output).toContain("red");
		expect(output).not.toContain("abcDEF123456");
		expect(output).not.toContain("super-secret-value");
		expect(output).toContain("[REDACTED]");
	});

	it("times out long runs and serializes concurrent executions", async () => {
		const order: string[] = [];
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const handle = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
			terminalTimeoutMs: 40,
			runTerminalCommand: async (command: string) => {
				order.push(`start:${command}`);
				if (command === "first") await gate;
				order.push(`end:${command}`);
				return { output: command };
			},
		});
		const p1 = handle({ operation: "terminal_exec", command: "first" });
		const p2 = handle({ operation: "terminal_exec", command: "second" });
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(order).toEqual(["start:first"]);
		release();
		const [r1, r2] = (await Promise.all([p1, p2])) as Array<Record<string, unknown>>;
		expect(r1.output).toBe("first");
		expect(r2.output).toBe("second");
		expect(order).toEqual(["start:first", "end:first", "start:second", "end:second"]);

		const hanging = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
			terminalTimeoutMs: 40,
			runTerminalCommand: () => new Promise<{ output: string }>(() => {}),
		});
		const timed = (await hanging({
			operation: "terminal_exec",
			command: "sleep 999",
		})) as Record<string, unknown>;
		expect(timed.isError).toBe(true);
		expect(String(timed.output)).toMatch(/timed out/i);
		expect(Number(timed.durationMs)).toBeLessThan(5000);
	});

	it("cancels quickly on an aborted signal without running", async () => {
		const runner = vi.fn(async () => ({ output: "nope" }));
		const handle = createVivariWorkspaceHandler({
			fs: createMemoryWebFs(),
			authorizeWrite,
			runTerminalCommand: runner,
			signal: AbortSignal.abort(),
		});
		const result = (await handle({
			operation: "terminal_exec",
			command: "ls",
		})) as Record<string, unknown>;
		expect(runner).not.toHaveBeenCalled();
		expect(result.isError).toBe(true);
		expect(String(result.output)).toMatch(/cancel/i);
	});

	it("provides a serial scheduler primitive", async () => {
		const schedule = createTerminalExecScheduler();
		const order: string[] = [];
		await Promise.all([
			schedule(async () => {
				order.push("a");
			}),
			schedule(async () => {
				order.push("b");
			}),
		]);
		expect(order).toEqual(["a", "b"]);
		expect(executeTerminalExec).toBeTypeOf("function");
	});
});

describe("track2 built-in curl and wget terminal commands", () => {
	function curlFetch(body: unknown) {
		return vi.fn(async (url: unknown, _init: unknown) => {
			expect(String(url)).toBe("/api/tools/web-fetch");
			return bffJson({
				ok: true,
				url: "https://example.org/note",
				finalUrl: "https://example.org/note",
				status: 200,
				contentType: "text/plain",
				title: "Note",
				text: body,
				truncated: false,
			});
		});
	}

	it("curl prints the fetched summary and body, accepts -L, rejects unknown flags", async () => {
		const fs = createMemoryWebFs();
		const fetchFn = curlFetch("fetched body text") as unknown as typeof fetch;
		const res = await runVivariTerminalCommand("curl https://example.org/note", {
			fs,
			fetchFn,
		});
		expect(res.isError).toBeFalsy();
		expect(res.output).toContain("200");
		expect(res.output).toContain("https://example.org/note");
		expect(res.output).toContain("fetched body text");

		const withL = await runVivariTerminalCommand("curl -L https://example.org/note", {
			fs,
			fetchFn,
		});
		expect(withL.isError).toBeFalsy();

		const badFlag = await runVivariTerminalCommand("curl --json https://example.org/note", {
			fs,
			fetchFn,
		});
		expect(badFlag.isError).toBe(true);

		const missing = await runVivariTerminalCommand("curl", { fs, fetchFn });
		expect(missing.isError).toBe(true);

		const badScheme = await runVivariTerminalCommand("curl ftp://example.org/x", {
			fs,
			fetchFn,
		});
		expect(badScheme.isError).toBe(true);
	});

	it("curl rejects shell metacharacters without fetching", async () => {
		const fs = createMemoryWebFs();
		const fetchFn = curlFetch("x") as unknown as typeof fetch;
		const res = await runVivariTerminalCommand("curl https://example.org/a; rm -rf /", {
			fs,
			fetchFn,
		});
		expect(res.isError).toBe(true);
		expect(fetchFn).not.toHaveBeenCalled();
	});

	it("wget saves with -O through the write approval hook and guards the path", async () => {
		const fs = createMemoryWebFs();
		const approvals: unknown[] = [];
		const fetchFn = curlFetch("saved text") as unknown as typeof fetch;
		const res = await runVivariTerminalCommand("wget https://example.org/note -O /workspace/docs/dl.txt", {
			fs,
			fetchFn,
			authorizeWrite: (async (change: unknown, payload: unknown) => {
				approvals.push([change, payload]);
				return true;
			}) as never,
		});
		expect(res.isError).toBeFalsy();
		expect(approvals).toHaveLength(1);
		expect(await fs.readText("naia-adk/work/docs/dl.txt")).toBe("saved text");

		const denied = await runVivariTerminalCommand(
			"wget https://example.org/note -O /workspace/docs/no.txt",
			{
				fs,
				fetchFn,
				authorizeWrite: (async () => false) as never,
			},
		);
		expect(denied.isError).toBe(true);
		expect(await fs.readText("naia-adk/work/docs/no.txt")).toBeNull();

		const escape = await runVivariTerminalCommand(
			"wget https://example.org/note -O /workspace/../etc/evil.txt",
			{ fs, fetchFn },
		);
		expect(escape.isError).toBe(true);
	});

	it("help separates web built-ins from vm commands and unknown os commands guide to built-ins", async () => {
		const fs = createMemoryWebFs();
		const res = await runVivariTerminalCommand("help", { fs });
		expect(res.output).toContain("curl <url>");
		expect(res.output).toContain("wget <url> [-O <path>]");
		expect(res.output).toMatch(/vm|vivari linux/i);

		const unknown = await runVivariTerminalCommand("apt-get install foo", { fs });
		expect(unknown.isError).toBe(true);
		expect(unknown.output).toMatch(/curl|wget|help/);
	});
});

describe("track2 developer instructions", () => {
	it("documents terminal_exec, web_fetch-first, and untrusted handling", async () => {
		const fs = createMemoryWebFs();
		const instructions = await buildVivariCodexDeveloperInstructions(fs);
		expect(instructions).toContain("terminal_exec");
		expect(instructions).toContain("web_fetch");
		expect(instructions).toContain("curl");
		expect(instructions).toContain("wget");
		expect(instructions).toContain("untrusted");
		expect(instructions).toContain("/workspace");
	});
});
