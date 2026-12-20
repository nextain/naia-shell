import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { validateRelayLocalRpcPath } from "../src/relay-client.js";
import { AuditLogger, redactSecretString, redactSecrets } from "../src/audit-log.js";
import { authorizeControlRequest, ControlSessionManager, computeConfigEtag, matchesIfMatch } from "../src/control-auth.js";
import { ExtensionRegistry, type ExtensionModule } from "../src/extensions.js";

describe("P2a security primitives", () => {
	it("blocks normalized relay control paths", () => {
		for (const p of ["/v1/control/status", "/%761/control/status", "/%25761/control/status", "//v1/control//config", "/v1/./control/status", "/v1/health/../control/status", "/UI", "/v1/internal/shell-tools", "/%ZZ"]) expect(validateRelayLocalRpcPath(p, "http://127.0.0.1:3940")).toBe(false);
		expect(validateRelayLocalRpcPath("/health", "http://127.0.0.1:3940")).toBe(true);
	});
	it("limits and exchanges bootstrap codes, checks sessions and request gates", () => {
		const sessions = new ControlSessionManager(); const code = sessions.mintBootstrapCode();
		const session = sessions.exchangeBootstrapCode(code)!; expect(sessions.exchangeBootstrapCode(code)).toBeNull();
		for (let i = 0; i < 16; i++) sessions.mintBootstrapCode(); expect(() => sessions.mintBootstrapCode()).toThrow();
		const req = { socket: { remoteAddress: "127.0.0.1" }, headers: { host: "localhost:3940", cookie: sessions.buildSetCookie(session), "x-naia-csrf-token": session.csrfToken }, method: "POST", url: "/v1/control/config" } as unknown as IncomingMessage;
		const opts = { sessions, controlToken: "secret" }; expect(authorizeControlRequest(req, opts).ok).toBe(true);
		req.headers["x-naia-csrf-token"] = "bad"; expect(authorizeControlRequest(req, opts)).toMatchObject({ status: 403, error: "csrf_blocked" });
		req.headers.host = "evil.com:3940"; expect(authorizeControlRequest(req, opts)).toMatchObject({ error: "invalid_host" });
		const etag = computeConfigEtag("{}"); expect(matchesIfMatch(etag, etag)).toBe(true);
	});
	it("redacts and streams audit entries", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-audit-"));
		try { const audit = new AuditLogger({ stateDir: dir }); const seen: unknown[] = [];
			for (let i = 0; i < 8; i++) expect(audit.subscribe(e => seen.push(e))).toBeTypeOf("function");
			expect(audit.subscribe(() => {})).toBeNull();
			await audit.record({ event: "test", detail: { bootstrapCode: "secret", naia_ctrl: "abc", message: "Authorization: Basic dXNlcjpwYXNz" } });
			expect(JSON.stringify(seen)).not.toContain("dXNlcjpwYXNz"); expect(JSON.stringify(audit.getRecentRedacted(1))).not.toContain("secret");
			expect(redactSecretString("naia_ctrl=abc123")).not.toContain("abc123"); expect(redactSecrets({ bootstrapCode: "x" })).toEqual({ bootstrapCode: "[REDACTED]" });
		} finally { await rm(dir, { recursive: true, force: true }); }
	});
	it("isolates failed extension statuses and validates registration", async () => {
		const registry = new ExtensionRegistry(); const ext: ExtensionModule = { id: "test-ext", displayName: "Test", version: "1", async init() {}, async getStatus() { throw new Error("failed"); } };
		registry.register(ext); expect(() => registry.register(ext)).toThrow(); expect((await registry.getAllStatuses())[0].state).toBe("error");
	});
});
