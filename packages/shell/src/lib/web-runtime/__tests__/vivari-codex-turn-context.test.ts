// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_STORAGE_KEY } from "../../config";
import { useAppStore } from "../../../stores/app";
import { WEB_REMOTE_KEY_STORAGE_KEY } from "../web-auth";
import {
	type CodexAppServerLike,
	type VivariGuestLike,
	buildVivariCodexTurnInput,
	createVivariCodexEngine,
} from "../vivari-codex-engine";
import { installVivariCodexEngine } from "../vivari-codex-wiring";
import { setVivariCodexBridge } from "../web-engine-select";
import { createMemoryWebFs } from "../web-fs";

function makeServer() {
	const requests: { method: string; params?: Record<string, unknown> }[] = [];
	let handler:
		| ((event: { method: string; params: Record<string, unknown> }) => void)
		| null = null;
	const server: CodexAppServerLike = {
		async request(req) {
			requests.push(req);
			if (req.method === "thread/start") return { thread: { id: "th-ctx" } };
			if (req.method === "turn/start") return { turn: { id: "tu-ctx" } };
			return {};
		},
		setEventHandler(fn) {
			handler = fn;
		},
		setSessionOptions() {},
		set_code_executor() {},
		free() {},
	};
	return { server, requests, emit: (method: string, params: Record<string, unknown>) => handler?.({ method, params }) };
}

function makeGuest(): VivariGuestLike {
	return {
		async writeFile() {},
		async spawnNode() {
			return { exitCode: 0, stdout: "", stderr: "" };
		},
	};
}

async function flush(): Promise<void> {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

function turnStartText(requests: { method: string; params?: Record<string, unknown> }[]): string {
	const turnReq = requests.find((r) => r.method === "turn/start");
	const input = (turnReq?.params?.input as Array<{ type?: string; text?: string }> | undefined) ?? [];
	return input.map((item) => item.text ?? "").join("\n");
}

afterEach(() => {
	localStorage.removeItem(WEB_REMOTE_KEY_STORAGE_KEY);
	localStorage.removeItem(CONFIG_STORAGE_KEY);
	setVivariCodexBridge(null);
	useAppStore.setState({
		activeApp: null,
		activeAppContext: null,
		activeAppContextOwnerId: null,
		persistentAppContexts: {},
	});
});

describe("vivari-codex live screen/app context injection", () => {
	it("buildVivariCodexTurnInput injects activeApp and appContexts while stripping sensitive keys", () => {
		const input = buildVivariCodexTurnInput("지금 대시보드에 내가 뭐연지 보여 ?", {
			activeApp: "ax-dashboard",
			appContexts: [
				{
					type: "ax-dashboard",
					data: {
						activeTab: "docs",
						activeDocPath: "work/docs/welcome.md",
						token: "secret-should-never-leak",
						apiKey: "sk-never-leak",
					},
				},
			],
		});

		expect(input).toContain("[Current Screen / App Context]");
		expect(input).toContain("ax-dashboard");
		expect(input).toContain("docs");
		expect(input).toContain("work/docs/welcome.md");
		expect(input).toContain("지금 대시보드에 내가 뭐연지 보여 ?");
		expect(input).not.toContain("secret-should-never-leak");
		expect(input).not.toContain("sk-never-leak");
	});

	it("preserves allowlisted educational NLP token keys while redacting sensitive token and session keys", () => {
		const input = buildVivariCodexTurnInput("현재 토큰 설명해줘", {
			activeApp: "land.naia.llm-atlas",
			appContexts: [
				{
					type: "llm-atlas",
					data: {
						step: 2,
						tokens: ["어제", "는", "눈이"],
						tokenCount: 3,
						selectedToken: "눈이",
						contextTokensPreview: ["어제", "는", "눈이", "내렸다"],
						userToken: "user-tok-secret-001",
						token_value: "tok-val-secret-002",
						sessionId: "sess-id-secret-003",
						session_id: "sess-snake-secret-004",
						accessToken: "acc-secret-123",
						auth_token: "auth-secret-456",
						token: "raw-token-secret-789",
					},
				},
			],
		});

		expect(input).toContain("어제");
		expect(input).toContain("tokenCount");
		expect(input).toContain("selectedToken");
		expect(input).toContain("contextTokensPreview");
		expect(input).toContain("내렸다");
		expect(input).not.toContain("user-tok-secret-001");
		expect(input).not.toContain("tok-val-secret-002");
		expect(input).not.toContain("sess-id-secret-003");
		expect(input).not.toContain("sess-snake-secret-004");
		expect(input).not.toContain("acc-secret-123");
		expect(input).not.toContain("auth-secret-456");
		expect(input).not.toContain("raw-token-secret-789");
	});

	it("passes live appContexts to turn/start while keeping persisted user chat content clean", async () => {
		const { server, requests, emit } = makeServer();
		const persisted: Array<{ role: string; content: string }> = [];
		const engine = createVivariCodexEngine({
			origin: "test-double",
			createAppServer: () => server,
			getSession: () => ({ token: "session-tok-123" }),
			emit: () => {},
			fs: createMemoryWebFs(),
			getScreenContext: () => ({
				activeApp: "ax-dashboard",
				appContexts: [
					{
						type: "ax-dashboard",
						data: {
							activeTab: "docs",
							activeDocPath: "work/docs/welcome.md",
						},
					},
				],
			}),
			appendConversationMessages: async (_sessionId, messages) => {
				for (const m of messages) {
					persisted.push({ role: m.role, content: m.content });
				}
			},
		});

		try {
			const userQuestion = "지금 대시보드에 내가 뭐연지 보여 ?";
			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-ctx-1",
					sessionId: "sess-1",
					messages: [{ role: "user", content: userQuestion }],
				}),
			);
			await flush();

			const sentText = turnStartText(requests);
			expect(sentText).toContain("[Current Screen / App Context]");
			expect(sentText).toContain("ax-dashboard");
			expect(sentText).toContain("work/docs/welcome.md");
			expect(sentText).toContain(userQuestion);

			emit("item/agentMessage/delta", {
				threadId: "th-ctx",
				turnId: "tu-ctx",
				delta: "AX 대시보드의 문서 탭에서 work/docs/welcome.md를 보고 계세요.",
			});
			emit("turn/completed", {
				threadId: "th-ctx",
				turn: { id: "tu-ctx", status: "completed" },
			});
			await flush();

			// Stored user chat history must remain clean (no injected context header)
			const storedUser = persisted.find((m) => m.role === "user");
			expect(storedUser?.content).toBe(userQuestion);
			expect(storedUser?.content).not.toContain("[Current Screen / App Context]");
		} finally {
			engine.dispose();
		}
	});

	it("installVivariCodexEngine reads live useAppStore activeApp and activeAppContext", async () => {
		localStorage.setItem(WEB_REMOTE_KEY_STORAGE_KEY, "login-key-ctx-12345");
		useAppStore.getState().setActiveApp("ax-dashboard");
		useAppStore.getState().setActiveAppContext(
			{
				type: "ax-dashboard",
				data: { activeTab: "docs", activeDocPath: "work/docs/welcome.md" },
			},
			"ax-dashboard",
		);

		const { server, requests } = makeServer();
		const { engine, dispose } = installVivariCodexEngine({
			createWasmAppServer: () => server,
			loadGuest: async () => makeGuest(),
		});

		try {
			engine.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-wire-ctx",
					messages: [{ role: "user", content: "지금 열린 문서 뭐야?" }],
				}),
			);
			await flush();

			const sentText = turnStartText(requests);
			expect(sentText).toContain("[Current Screen / App Context]");
			expect(sentText).toContain("activeApp: ax-dashboard");
			expect(sentText).toContain("work/docs/welcome.md");
			expect(sentText).toContain("지금 열린 문서 뭐야?");
		} finally {
			dispose();
		}
	});
});
