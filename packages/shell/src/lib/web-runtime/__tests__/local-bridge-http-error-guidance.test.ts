// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n";
import { createLocalBridgeAgent } from "../local-bridge-client";

function chatLine(requestId: string): string {
	return JSON.stringify({
		type: "chat_request",
		requestId,
		messages: [{ role: "user", content: "hello local" }],
	});
}

async function runOnce(status: number, body: unknown): Promise<Record<string, unknown>> {
	const emitted: Array<Record<string, unknown>> = [];
	const fetchMock = vi.fn(async () => {
		return new Response(JSON.stringify(body), {
			status,
			headers: { "Content-Type": "application/json" },
		});
	});
	const agent = createLocalBridgeAgent({
		emit: (_event, payload) => {
			emitted.push(JSON.parse(payload) as Record<string, unknown>);
		},
		fetchImpl: fetchMock as unknown as typeof fetch,
		getToken: () => "tok-http-guidance",
		getConfig: () => ({
			baseUrl: "http://127.0.0.1:3940",
			adapter: "claude",
			persistToken: false,
		}),
	});
	agent.sendLine(chatLine(`http-${status}`));
	await vi.waitFor(() => {
		expect(emitted.some((e) => e.type === "error")).toBe(true);
	});
	return emitted.find((e) => e.type === "error") as Record<string, unknown>;
}

describe("R9 HTTP error guidance (!res.ok branch)", () => {
	beforeEach(async () => {
		await setLocale("ko");
	});

	it("HTTP 424 adapter_unavailable shows Korean install guidance, raw text kept", async () => {
		const err = await runOnce(424, {
			error: "adapter_unavailable",
			message: "CLI adapter 'claude' is not installed on this device",
		});
		expect(err.code).toBe("adapter_unavailable");
		expect(String(err.message)).toContain("설치");
		expect(String(err.message)).toContain("CLI adapter 'claude' is not installed on this device");
	});

	it("HTTP 403 workspace_not_configured shows Korean workspace guidance", async () => {
		const err = await runOnce(403, {
			error: "workspace_not_configured",
			message: "workspace_not_configured",
		});
		expect(err.code).toBe("workspace_not_configured");
		expect(String(err.message)).toContain("작업 폴더");
	});

	it("HTTP 400 invalid_cwd shows Korean workspace guidance", async () => {
		const err = await runOnce(400, {
			error: "invalid_cwd",
			message: "cwd is outside the allowed workspace",
		});
		expect(err.code).toBe("invalid_cwd");
		expect(String(err.message)).toContain("작업 폴더");
	});

	it("english locale gives english guidance on HTTP 424", async () => {
		await setLocale("en");
		const err = await runOnce(424, {
			error: "adapter_unavailable",
			message: "CLI adapter 'claude' is not installed on this device",
		});
		expect(String(err.message)).toContain("Install it and try again");
		expect(String(err.message)).toContain("CLI adapter 'claude' is not installed on this device");
	});
});
