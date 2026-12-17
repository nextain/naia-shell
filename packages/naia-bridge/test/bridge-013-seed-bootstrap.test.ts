import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBridgeServer } from "../src/server.js";
import { isDefaultAdkBootstrapWrite } from "../src/server.js";
import { PairingStore } from "../src/pairing.js";
import { DEFAULT_TOKEN_TTL_MS } from "../src/pairing.js";

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tmpDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const d of tmpDirs.splice(0)) {
		fs.rmSync(d, { recursive: true, force: true });
	}
});

async function createPairedServer(opts: {
	workspaceDir?: string;
	workspaceAllow?: string[];
	workspaceSource?: "explicit" | "default";
	requireApproval: boolean;
}): Promise<{ base: string; token: string; close: () => Promise<void> }> {
	const stateDir = makeTmpDir("naia-bridge-013-");
	const handle = await createBridgeServer({
		host: "127.0.0.1",
		port: 0,
		stateDir,
		...(opts.workspaceAllow ? { workspaceAllow: opts.workspaceAllow } : {}),
		...(opts.workspaceDir ? { workspaceDir: opts.workspaceDir } : {}),
		...(opts.workspaceSource ? { workspaceSource: opts.workspaceSource } : {}),
		requireApproval: opts.requireApproval,
	});
	const base = `http://127.0.0.1:${handle.port}`;
	const pairRes = await fetch(`${base}/v1/pair/exchange`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code: handle.pairingCode }),
	});
	if (pairRes.status !== 200) {
		await handle.close();
		throw new Error(`pairing failed: ${pairRes.status}`);
	}
	const pairData = (await pairRes.json()) as { token: string };
	return { base, token: pairData.token, close: () => handle.close() };
}

function jsonWrite(
	base: string,
	token: string,
	body: Record<string, unknown>,
	agent = false,
): Promise<Response> {
	return fetch(`${base}${agent ? "/v1/agent/fs/write" : "/v1/fs/write"}`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(body),
	});
}

describe("GET /health workspaceSource + adkAutoSeedEligible", () => {
	it("defaults to explicit with eligibility false", async () => {
		const ws = makeTmpDir("naia-bridge-013-ws-");
		const srv = await createPairedServer({ workspaceAllow: [ws], requireApproval: false });
		try {
			const res = await fetch(`${srv.base}/health`);
			const json = (await res.json()) as Record<string, unknown>;
			expect(json.workspaceSource).toBe("explicit");
			expect(json.adkAutoSeedEligible).toBe(false);
		} finally {
			await srv.close();
		}
	});

	it("reports default + eligible for an empty default workspace", async () => {
		const ws = makeTmpDir("naia-bridge-013-empty-");
		const srv = await createPairedServer({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});
		try {
			for (const p of ["/health", "/v1/health"]) {
				const res = await fetch(`${srv.base}${p}`);
				const json = (await res.json()) as Record<string, unknown>;
				expect(json.workspaceSource).toBe("default");
				expect(json.adkAutoSeedEligible).toBe(true);
			}
		} finally {
			await srv.close();
		}
	});

	it("is ineligible when .git exists", async () => {
		const ws = makeTmpDir("naia-bridge-013-git-");
		fs.mkdirSync(path.join(ws, ".git"));
		const srv = await createPairedServer({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});
		try {
			const res = await fetch(`${srv.base}/health`);
			const json = (await res.json()) as Record<string, unknown>;
			expect(json.adkAutoSeedEligible).toBe(false);
		} finally {
			await srv.close();
		}
	});

	it("is ineligible when the web-adk marker exists", async () => {
		const ws = makeTmpDir("naia-bridge-013-marker-");
		fs.mkdirSync(path.join(ws, "naia-settings"), { recursive: true });
		fs.writeFileSync(path.join(ws, "naia-settings", ".web-adk-source.json"), "{}");
		const srv = await createPairedServer({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});
		try {
			const res = await fetch(`${srv.base}/health`);
			const json = (await res.json()) as Record<string, unknown>;
			expect(json.adkAutoSeedEligible).toBe(false);
		} finally {
			await srv.close();
		}
	});

	it("is ineligible when AGENTS.md exists", async () => {
		const ws = makeTmpDir("naia-bridge-013-agents-");
		fs.writeFileSync(path.join(ws, "AGENTS.md"), "# x\n");
		const srv = await createPairedServer({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});
		try {
			const res = await fetch(`${srv.base}/health`);
			const json = (await res.json()) as Record<string, unknown>;
			expect(json.adkAutoSeedEligible).toBe(false);
		} finally {
			await srv.close();
		}
	});
});

describe("default-workspace bootstrap exemption (JSON /v1/fs/write)", () => {
	it("allows whitelisted create-only writes without approval in a default empty workspace", async () => {
		const ws = makeTmpDir("naia-bridge-013-seed-");
		const srv = await createPairedServer({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});
		try {
			for (const rel of ["AGENTS.md", "naia-settings/config.json", "work/notes.txt", ".agents/skills/x.md"]) {
				const res = await jsonWrite(srv.base, srv.token, { path: rel, text: "seed" });
				expect(res.status).toBe(200);
			}
			expect(fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8")).toBe("seed");
		} finally {
			await srv.close();
		}
	});

	it("requires approval for non-whitelisted paths and raw octet-stream bootstrap writes", async () => {
		const ws = makeTmpDir("naia-bridge-013-seed2-");
		const srv = await createPairedServer({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});
		try {
			for (const rel of ["evil.sh", ".claude/settings.json", "random/file.txt"]) {
				const res = await jsonWrite(srv.base, srv.token, { path: rel, text: "x" });
				expect(res.status).toBe(202);
			}
			const raw = await fetch(`${srv.base}/v1/fs/write?path=${encodeURIComponent("AGENTS.md")}`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${srv.token}`,
					"Content-Type": "application/octet-stream",
					"Content-Length": "4",
				},
				body: "seed",
			});
			expect(raw.status).toBe(202);
		} finally {
			await srv.close();
		}
	});

	it("never overwrites existing files via the exemption (EEXIST falls back to approval)", async () => {
		const ws = makeTmpDir("naia-bridge-013-seed3-");
		fs.writeFileSync(path.join(ws, "AGENTS.md"), "original");
		const srv = await createPairedServer({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});
		try {
			const res = await jsonWrite(srv.base, srv.token, { path: "AGENTS.md", text: "clobber" });
			expect(res.status).toBe(202);
			expect(fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8")).toBe("original");
		} finally {
			await srv.close();
		}
	});

	it("overwrites existing whitelisted files when approval is not required", async () => {
		const ws = makeTmpDir("naia-bridge-013-seed4-");
		fs.writeFileSync(path.join(ws, "AGENTS.md"), "original");
		const srv = await createPairedServer({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: false,
		});
		try {
			const res = await jsonWrite(srv.base, srv.token, { path: "AGENTS.md", text: "updated" });
			expect(res.status).toBe(200);
			expect(fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8")).toBe("updated");
		} finally {
			await srv.close();
		}
	});

	it("closes the exemption window once the marker is written", async () => {
		const ws = makeTmpDir("naia-bridge-013-seed5-");
		const srv = await createPairedServer({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});
		try {
			const marker = await jsonWrite(srv.base, srv.token, {
				path: "naia-settings/.web-adk-source.json",
				text: "{}",
			});
			expect(marker.status).toBe(200);
			const res = await jsonWrite(srv.base, srv.token, { path: "AGENTS.md", text: "late" });
			expect(res.status).toBe(202);
			expect(fs.existsSync(path.join(ws, "AGENTS.md"))).toBe(false);
		} finally {
			await srv.close();
		}
	});

	it("keeps naia-settings/* normal overwrite behavior", async () => {
		const ws = makeTmpDir("naia-bridge-013-seed6-");
		const srv = await createPairedServer({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});
		try {
			for (const text of ["one", "two"]) {
				const res = await jsonWrite(srv.base, srv.token, {
					path: "naia-settings/config.json",
					text,
				});
				expect(res.status).toBe(200);
			}
			expect(fs.readFileSync(path.join(ws, "naia-settings", "config.json"), "utf8")).toBe("two");
		} finally {
			await srv.close();
		}
	});

	it("refuses the exemption for agent-fs and explicit workspaces", async () => {
		const ws = makeTmpDir("naia-bridge-013-seed7-");
		const srv = await createPairedServer({
			workspaceAllow: [ws],
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});
		try {
			const agentRes = await jsonWrite(srv.base, srv.token, { path: "AGENTS.md", text: "x" }, true);
			expect(agentRes.status).toBe(202);
		} finally {
			await srv.close();
		}
		const ws2 = makeTmpDir("naia-bridge-013-explicit-");
		const srv2 = await createPairedServer({ workspaceAllow: [ws2], requireApproval: true });
		try {
			const res = await jsonWrite(srv2.base, srv2.token, { path: "AGENTS.md", text: "x" });
			expect(res.status).toBe(202);
		} finally {
			await srv2.close();
		}
	});

	it("blocks traversal and symlink escapes with 403 even when approval is required", async () => {
		const ws = makeTmpDir("naia-bridge-013-seed8-");
		const outside = makeTmpDir("naia-bridge-013-outside-");
		fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
		try {
			fs.symlinkSync(outside, path.join(ws, "link"));
		} catch {
			// Windows CI without symlink privilege: traversal cases still run.
		}
		const srv = await createPairedServer({
			workspaceDir: ws,
			workspaceSource: "default",
			requireApproval: true,
		});
		try {
			for (const rel of ["../evil.txt", "a/../../evil.txt", "a\\b.txt", "link/evil.txt"]) {
				const res = await jsonWrite(srv.base, srv.token, { path: rel, text: "x" });
				expect(res.status).toBe(403);
				const agentRes = await jsonWrite(srv.base, srv.token, { path: rel, text: "x" }, true);
				expect(agentRes.status).toBe(403);
			}
		} finally {
			await srv.close();
		}
	});
});

describe("isDefaultAdkBootstrapWrite unit gate", () => {
	const noMarker = () => false;
	it("rejects oversized payloads, backslashes, dot segments and empty names", () => {
		const base = {
			isAgentFs: false,
			workspaceSource: "default" as const,
			dataByteLength: 10,
			markerExists: noMarker,
		};
		expect(isDefaultAdkBootstrapWrite("AGENTS.md", base)).toBe(true);
		expect(isDefaultAdkBootstrapWrite("naia-adk/AGENTS.md", base)).toBe(true);
		expect(isDefaultAdkBootstrapWrite("evil.sh", base)).toBe(false);
		expect(isDefaultAdkBootstrapWrite(".claude/settings.json", base)).toBe(false);
		expect(isDefaultAdkBootstrapWrite("a\\b.txt", base)).toBe(false);
		expect(isDefaultAdkBootstrapWrite("./AGENTS.md", base)).toBe(false);
		expect(isDefaultAdkBootstrapWrite("a//b.txt", base)).toBe(false);
		expect(isDefaultAdkBootstrapWrite("/abs.txt", base)).toBe(false);
		expect(isDefaultAdkBootstrapWrite("naia-adk/", base)).toBe(false);
		expect(
			isDefaultAdkBootstrapWrite("AGENTS.md", { ...base, dataByteLength: 2 * 1024 * 1024 }),
		).toBe(false);
		expect(isDefaultAdkBootstrapWrite("AGENTS.md", { ...base, isAgentFs: true })).toBe(false);
		expect(
			isDefaultAdkBootstrapWrite("AGENTS.md", { ...base, workspaceSource: "explicit" }),
		).toBe(false);
		expect(
			isDefaultAdkBootstrapWrite("AGENTS.md", {
				...base,
				markerExists: () => true,
			}),
		).toBe(false);
	});
});

describe("pairing token TTL is 7 days", () => {
	it("exposes a 7-day DEFAULT_TOKEN_TTL_MS and honors tokenTtlMs overrides", async () => {
		expect(DEFAULT_TOKEN_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
		const stateDir = makeTmpDir("naia-bridge-013-ttl-");
		let now = 1_700_000_000_000;
		const store = await PairingStore.create({ stateDir, now: () => now });
		const { code } = store.generateCode();
		const res = await store.exchangeCode(code, "127.0.0.1");
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.expiresAt).toBe(now + DEFAULT_TOKEN_TTL_MS);
		// Still valid after 24h (old TTL) but expired after 7 days.
		now += 24 * 60 * 60 * 1000;
		expect(store.verifyToken(res.token).valid).toBe(true);
		now += 7 * 24 * 60 * 60 * 1000;
		expect(store.verifyToken(res.token).valid).toBe(false);
	});

	it("honors an explicit tokenTtlMs override", async () => {
		const stateDir = makeTmpDir("naia-bridge-013-ttl2-");
		const store = await PairingStore.create({ stateDir, tokenTtlMs: 60_000 });
		const { code } = store.generateCode();
		const res = await store.exchangeCode(code, "127.0.0.1");
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.expiresAt).toBeLessThanOrEqual(Date.now() + 60_000);
	});
});
