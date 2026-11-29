import { afterEach, describe, expect, it, vi } from "vitest";
import { runVivariTerminalCommand } from "../vivari-codex-engine";
import {
	resetVivariGitTokensForTests,
	runVivariGitCommand,
} from "../vivari-git";
import { createMemoryWebFs } from "../web-fs";

describe("Browser Git CLI over OPFS + GitHub REST API (Item 7)", () => {
	afterEach(() => {
		resetVivariGitTokensForTests();
	});

	it("supports init, config (never persisting or printing github.token), status, add, diff, commit, log, branch, checkout, remote", async () => {
		const fs = createMemoryWebFs();
		const cwd = "/workspace/vibe";
		await fs.writeBytes("naia-adk/work/vibe/index.html", "<h1>v1</h1>\n");

		const initRes = await runVivariTerminalCommand("git init", { fs, cwd });
		expect(initRes.isError).toBeFalsy();
		expect(await fs.readText("naia-adk/work/vibe/.git/HEAD")).toBe("ref: refs/heads/main");

		await runVivariGitCommand('config user.name "Naia Dev"', { fs, cwd });
		await runVivariGitCommand('config user.email "dev@naia.land"', { fs, cwd });
		const tokSet = await runVivariGitCommand("config github.token ghp_supersecret12345", { fs, cwd });
		expect(tokSet.isError).toBeFalsy();
		expect(tokSet.output).not.toContain("ghp_supersecret12345");

		const tokGet = await runVivariGitCommand("config github.token", { fs, cwd });
		expect(tokGet.output).not.toContain("ghp_supersecret12345");

		const cfgText = (await fs.readText("naia-adk/work/vibe/.git/config.json")) ?? "";
		expect(cfgText).not.toContain("ghp_supersecret12345");
		expect(cfgText).not.toContain("github.token");

		const st1 = await runVivariGitCommand("status", { fs, cwd });
		expect(st1.output).toContain("index.html");

		await runVivariGitCommand("add .", { fs, cwd });
		const c1 = await runVivariGitCommand('commit -m "initial commit"', { fs, cwd });
		expect(c1.isError).toBeFalsy();
		expect(c1.output).toMatch(/\[main [0-9a-f]{7}\] initial commit/);

		// Modify file and check diff
		await fs.writeBytes("naia-adk/work/vibe/index.html", "<h1>v2</h1>\n");
		const diffRes = await runVivariGitCommand("diff", { fs, cwd });
		expect(diffRes.output).toContain("-<h1>v1</h1>");
		expect(diffRes.output).toContain("+<h1>v2</h1>");

		await runVivariGitCommand("add index.html", { fs, cwd });
		await runVivariGitCommand('commit -m "update v2"', { fs, cwd });

		const logRes = await runVivariGitCommand("log --oneline", { fs, cwd });
		expect(logRes.output).toContain("update v2");
		expect(logRes.output).toContain("initial commit");

		// Branch and checkout
		const brRes = await runVivariGitCommand("checkout -b feat", { fs, cwd });
		expect(brRes.isError).toBeFalsy();
		await fs.writeBytes("naia-adk/work/vibe/feat.txt", "feature work");
		await runVivariGitCommand("add .", { fs, cwd });
		await runVivariGitCommand('commit -m "feat commit"', { fs, cwd });

		const listBr = await runVivariGitCommand("branch", { fs, cwd });
		expect(listBr.output).toContain("* feat");
		expect(listBr.output).toContain("main");

		await runVivariGitCommand("checkout main", { fs, cwd });
		expect(await fs.exists("naia-adk/work/vibe/feat.txt")).toBe(false);
		expect(await fs.readText("naia-adk/work/vibe/index.html")).toBe("<h1>v2</h1>\n");

		// Remote masks embedded credentials
		await runVivariGitCommand(
			"remote add origin https://user:ghp_secret999@github.com/acme/demo.git",
			{ fs, cwd },
		);
		const remV = await runVivariGitCommand("remote -v", { fs, cwd });
		expect(remV.output).toContain("origin");
		expect(remV.output).toContain("github.com/acme/demo.git");
		expect(remV.output).not.toContain("ghp_secret999");
	});

	it("supports mocked-fetch clone, push, and pull via GitHub REST / Git Data API", async () => {
		const fs = createMemoryWebFs();
		const calls: Array<{ url: string; method: string }> = [];
		const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			calls.push({ url, method });

			if (url.endsWith("/repos/acme/demo") && method === "GET") {
				return new Response(JSON.stringify({ default_branch: "main" }), { status: 200 });
			}
			if (url.includes("/git/ref/heads/main") && method === "GET") {
				return new Response(JSON.stringify({ object: { sha: "1111111111111111111111111111111111111111" } }), { status: 200 });
			}
			if (url.includes("/git/trees/1111111111111111111111111111111111111111") && method === "GET") {
				return new Response(
					JSON.stringify({
						tree: [
							{ path: "README.md", type: "blob", sha: "blob-readme" },
						],
					}),
					{ status: 200 },
				);
			}
			if (url.includes("/git/blobs/blob-readme") && method === "GET") {
				return new Response(
					JSON.stringify({ content: btoa("# Hello Demo\n"), encoding: "base64" }),
					{ status: 200 },
				);
			}
			if (url.endsWith("/git/blobs") && method === "POST") {
				return new Response(JSON.stringify({ sha: "new-blob-sha" }), { status: 201 });
			}
			if (url.endsWith("/git/trees") && method === "POST") {
				return new Response(JSON.stringify({ sha: "new-tree-sha" }), { status: 201 });
			}
			if (url.endsWith("/git/commits") && method === "POST") {
				return new Response(JSON.stringify({ sha: "2222222222222222222222222222222222222222" }), { status: 201 });
			}
			if (url.includes("/git/refs/heads/main") && method === "PATCH") {
				return new Response(JSON.stringify({ ref: "refs/heads/main" }), { status: 200 });
			}
			return new Response("not found", { status: 404 });
		}) as unknown as typeof fetch;

		const cloneRes = await runVivariGitCommand(
			"clone https://github.com/acme/demo.git demo",
			{ fs, cwd: "/workspace/vibe", fetchFn: mockFetch },
		);
		expect(cloneRes.isError).toBeFalsy();
		expect(await fs.readText("naia-adk/work/vibe/demo/README.md")).toBe("# Hello Demo\n");

		// Push without token fails clearly
		const noTok = await runVivariGitCommand("push origin main", {
			fs,
			cwd: "/workspace/vibe/demo",
			fetchFn: mockFetch,
		});
		expect(noTok.isError).toBe(true);
		expect(noTok.output).toContain("github.token");

		// Configure token, commit change, push
		await runVivariGitCommand("config github.token ghp_test_token_123", {
			fs,
			cwd: "/workspace/vibe/demo",
		});
		await fs.writeBytes("naia-adk/work/vibe/demo/README.md", "# Updated Demo\n");
		await runVivariGitCommand("add .", { fs, cwd: "/workspace/vibe/demo" });
		await runVivariGitCommand('commit -m "update readme"', { fs, cwd: "/workspace/vibe/demo" });

		const pushRes = await runVivariGitCommand("push origin main", {
			fs,
			cwd: "/workspace/vibe/demo",
			fetchFn: mockFetch,
		});
		expect(pushRes.isError).toBeFalsy();
		expect(calls.some((c) => c.method === "PATCH" && c.url.includes("/git/refs/heads/main"))).toBe(true);

		// Pull
		const pullRes = await runVivariGitCommand("pull origin main", {
			fs,
			cwd: "/workspace/vibe/demo",
			fetchFn: mockFetch,
		});
		expect(pullRes.isError).toBeFalsy();
	});

	it("refuses git checkout when working tree has uncommitted changes unless --force is passed (#2)", async () => {
		const fs = createMemoryWebFs();
		const cwd = "/workspace/vibe";
		await fs.writeBytes("naia-adk/work/vibe/app.txt", "main-v1\n");
		await runVivariGitCommand("init", { fs, cwd });
		await runVivariGitCommand("add .", { fs, cwd });
		await runVivariGitCommand('commit -m "init"', { fs, cwd });
		await runVivariGitCommand("checkout -b feat", { fs, cwd });
		await fs.writeBytes("naia-adk/work/vibe/app.txt", "feat-v1\n");
		await runVivariGitCommand("add .", { fs, cwd });
		await runVivariGitCommand('commit -m "feat"', { fs, cwd });

		// Make uncommitted modification
		await fs.writeBytes("naia-adk/work/vibe/app.txt", "dirty-work\n");
		const blocked = await runVivariGitCommand("checkout main", { fs, cwd });
		expect(blocked.isError).toBe(true);
		expect(blocked.output).toMatch(/local changes|--force/i);
		expect(await fs.readText("naia-adk/work/vibe/app.txt")).toBe("dirty-work\n");

		// --force overrides guard and switches branch
		const forced = await runVivariGitCommand("checkout --force main", { fs, cwd });
		expect(forced.isError).toBeFalsy();
		expect(await fs.readText("naia-adk/work/vibe/app.txt")).toBe("main-v1\n");
	});
});
