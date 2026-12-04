import { afterEach, describe, expect, it, vi } from "vitest";
import { Logger } from "../../logger";
import { createVivariWorkspaceHandler } from "../../web-runtime/vivari-workspace-rpc";
import { createMemoryWebFs } from "../../web-runtime/web-fs";
import {
	MAX_BUG_REPORT_BYTES,
	MAX_CONVERSATION_TURNS,
	buildBugReportPayload,
	collectBugReportDiagnostics,
	redactSensitiveText,
	submitBugReport,
} from "../bug-report";
import {
	onBugReportConsentRequest,
	requestBugReportWithConsent,
} from "../bug-report-bus";

describe("bug-report core", () => {
	describe("redactSensitiveText", () => {
		it("masks API keys, bearer tokens, JWTs, cookies, and api_key params", () => {
			const jwt =
				"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
			const input = [
				"openai=sk-proj-secret1234567890abcdef",
				"naia=naia_live_9876543210abcdef",
				"Authorization: Bearer tok_super_secret_value",
				`token=${jwt}`,
				"cookie=session_id=abc123xyz; theme=dark",
				"https://example.com/api?api_key=my_secret_key_999&ok=1",
			].join("\n");

			const masked = redactSensitiveText(input);

			expect(masked).not.toContain("sk-proj-secret1234567890abcdef");
			expect(masked).not.toContain("naia_live_9876543210abcdef");
			expect(masked).not.toContain("tok_super_secret_value");
			expect(masked).not.toContain(jwt);
			expect(masked).not.toContain("session_id=abc123xyz");
			expect(masked).not.toContain("my_secret_key_999");
			expect(masked).toContain("[REDACTED]");
			expect(masked).toContain("ok=1");
		});
	});

	describe("buildBugReportPayload", () => {
		it("caps conversation turns to 30 most recent and masks sensitive text across all fields", () => {
			const turns = Array.from({ length: 45 }, (_, idx) => ({
				role: idx % 2 === 0 ? "user" : "assistant",
				content: `turn-${idx} secret sk-test-key-${idx}1234567890`,
				timestamp: `2026-12-04T00:00:${String(idx % 60).padStart(2, "0")}Z`,
			}));

			const payload = buildBugReportPayload({
				summary: "Voice barge-in fails with Bearer tok_abc123456",
				conversation_excerpt: turns,
				agent_logs: ["[INFO] key=naia_secret_1234567890"],
				app_logs: ["[WARN] cookie=sid=verysecretcookie"],
				client_meta: {
					app_version: "0.2.6",
					sw_version: "20261204-1",
					platform: "Linux",
					url: "https://naia.land/?api_key=leak12345&tab=chat",
					user_agent: "TestAgent/1.0",
				},
			});

			expect(payload.conversation_excerpt).toHaveLength(MAX_CONVERSATION_TURNS);
			expect(payload.conversation_excerpt?.[0]?.content).toContain("turn-15");
			expect(payload.conversation_excerpt?.[29]?.content).toContain("turn-44");
			expect(payload.summary).not.toContain("tok_abc123456");
			expect(payload.agent_logs?.[0]).not.toContain("naia_secret_1234567890");
			expect(payload.app_logs?.[0]).not.toContain("verysecretcookie");
			expect(payload.client_meta?.url).not.toContain("leak12345");
			expect(payload.client_meta?.app_version).toBe("0.2.6");
			expect(payload.client_meta?.sw_version).toBe("20261204-1");
		});

		it("trims oversized payloads to stay within the 512 KiB UTF-8 byte limit", () => {
			const hugeLogLine = "X".repeat(20 * 1024);
			const payload = buildBugReportPayload({
				summary: "Oversized diagnostic dump",
				agent_logs: Array.from(
					{ length: 20 },
					(_, i) => `agent-${i}-${hugeLogLine}`,
				),
				app_logs: Array.from(
					{ length: 20 },
					(_, i) => `app-${i}-${hugeLogLine}`,
				),
			});

			const bytes = new TextEncoder().encode(
				JSON.stringify(payload),
			).byteLength;
			expect(bytes).toBeLessThanOrEqual(MAX_BUG_REPORT_BYTES);
		});
	});

	describe("submitBugReport", () => {
		it("fails closed without network call when userConsent is not strictly true", async () => {
			const fetchMock = vi.fn();
			const payload = buildBugReportPayload({ summary: "Test bug" });

			await expect(
				submitBugReport(payload, {
					gatewayUrl: "https://gw.example.com",
					authToken: "naia_token_123",
					userConsent: false,
					fetchImpl: fetchMock,
				}),
			).rejects.toThrow(/consent/i);

			expect(fetchMock).not.toHaveBeenCalled();
		});

		it("posts masked payload with user_consent: true when approved and returns normalized receipt", async () => {
			const fetchMock = vi.fn().mockResolvedValue({
				ok: true,
				status: 201,
				json: async () => ({
					ok: true,
					report_id: "bug-20261204-abc123",
					received_at: "2026-12-04T04:20:00Z",
					redaction_count: 3,
				}),
			});

			const payload = buildBugReportPayload({
				summary: "YouTube pauses unexpectedly sk-secret-1234567890",
				app_logs: ["[ERROR] audio focus lost"],
			});

			const result = await submitBugReport(payload, {
				gatewayUrl: "https://gw.example.com/",
				authToken: "gw-auth-token",
				userConsent: true,
				fetchImpl: fetchMock,
			});

			expect(fetchMock).toHaveBeenCalledTimes(1);
			const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
			expect(url).toBe("https://gw.example.com/v1/diagnostics/bug-reports");
			expect(init.method).toBe("POST");
			expect((init.headers as Record<string, string>).Authorization).toBe(
				"Bearer gw-auth-token",
			);
			const body = JSON.parse(String(init.body));
			expect(body.user_consent).toBe(true);
			expect(body.summary).not.toContain("sk-secret-1234567890");

			expect(result).toEqual({
				ok: true,
				reportId: "bug-20261204-abc123",
				receivedAt: "2026-12-04T04:20:00Z",
				redactionCount: 3,
			});
		});
	});
});

describe("bug-report-bus consent orchestration", () => {
	const unsubs: Array<() => void> = [];

	afterEach(() => {
		while (unsubs.length > 0) {
			unsubs.pop()?.();
		}
	});

	it("fails closed when no consent UI listener is mounted", async () => {
		const fetchMock = vi.fn();
		const res = await requestBugReportWithConsent(
			{ summary: "No UI mounted" },
			{ gatewayUrl: "https://gw.example.com", fetchImpl: fetchMock },
		);

		expect(res.ok).toBe(false);
		if (!res.ok) {
			expect(res.cancelled).toBe(true);
		}
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("makes 0 network calls when user cancels via consent bus", async () => {
		const fetchMock = vi.fn();
		unsubs.push(
			onBugReportConsentRequest((req) => {
				req.cancel();
			}),
		);

		const res = await requestBugReportWithConsent(
			{ summary: "User cancels report" },
			{ gatewayUrl: "https://gw.example.com", fetchImpl: fetchMock },
		);

		expect(res).toEqual({ ok: false, cancelled: true });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("submits to gateway and returns reportId when user approves via consent bus", async () => {
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 201,
			json: async () => ({
				ok: true,
				report_id: "bug-20261204-ok99",
				received_at: "2026-12-04T04:25:00Z",
				redaction_count: 1,
			}),
		});

		unsubs.push(
			onBugReportConsentRequest((req) => {
				req.approve(req.payload);
			}),
		);

		const res = await requestBugReportWithConsent(
			{ summary: "Approved report sk-secret-99999999" },
			{
				gatewayUrl: "https://gw.example.com",
				authToken: "tok-1",
				fetchImpl: fetchMock,
			},
		);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(res).toEqual({
			ok: true,
			reportId: "bug-20261204-ok99",
			receivedAt: "2026-12-04T04:25:00Z",
			redactionCount: 1,
		});
	});

	it("collects recent Logger entries and wires submit_bug_report through vivari-workspace-rpc", async () => {
		Logger.clearRecentLogs();
		Logger.warn("BugReportTest", "simulated audio drop");
		const diagnostics = await collectBugReportDiagnostics();
		expect(
			diagnostics.app_logs?.some((line) =>
				line.includes("simulated audio drop"),
			),
		).toBe(true);

		const fs = createMemoryWebFs();
		const rpc = createVivariWorkspaceHandler({ fs });
		// Without mounted consent UI, RPC submit_bug_report fails closed (cancelled: true, isError: false)
		const res = (await rpc({
			operation: "submit_bug_report",
			summary: "RPC cancel check",
		})) as { output: string; isError: boolean };
		expect(res.isError).toBe(false);
		expect(JSON.parse(res.output)).toMatchObject({
			ok: false,
			cancelled: true,
		});
	});
});
