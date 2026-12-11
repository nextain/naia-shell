/**
 * alpha-bridge-cli-approval-1211-fx1 red (review finding #2 [국소]):
 * fail-closed coverage for runClaudePermissionHelper. Every non-approval
 * outcome (denied/expired/canceled/timeout/network error/missing config)
 * must print a deny JSON document, never allow, and exit 0 (deny is a
 * decision, not a crash).
 */
import { describe, expect, it } from "vitest";
import {
	runClaudePermissionHelper,
	type ClaudePermissionHelperDeps,
} from "../src/claude-permission-helper.js";

type FetchLike = (
	url: string,
	init?: unknown,
) => Promise<{ status: number; json: () => Promise<unknown> }>;

interface PostRoute {
	status: number;
	body: unknown;
	throws?: boolean;
}

function makeFetch(opts: {
	post: PostRoute;
	getStatus: () => { status: number; body: unknown } | { throws: true };
	calls: string[];
}): FetchLike {
	return async (url: string) => {
		opts.calls.push(url);
		if (url.includes("/v1/internal/claude-permission/request")) {
			if (opts.post.throws) throw new Error("connection refused");
			return { status: opts.post.status, json: async () => opts.post.body };
		}
		const route = opts.getStatus();
		if ("throws" in route) throw new Error("connection reset");
		return { status: route.status, json: async () => route.body };
	};
}

const BASE_ENV: Record<string, string> = {
	NAIA_BRIDGE_URL: "http://127.0.0.1:9",
	NAIA_PERMISSION_TOKEN: "perm-tok-test",
	NAIA_WORKSPACES: JSON.stringify(["/w"]),
	NAIA_ALLOW_EXEC: "1",
	NAIA_ALLOW_BROWSER: "1",
};

const WRITE_IN_WS = JSON.stringify({
	tool_name: "Write",
	tool_input: { file_path: "/w/a.md" },
	tool_use_id: "u1",
});

async function runHelper(options: {
	env: Record<string, string>;
	stdin: string;
	fetchImpl: FetchLike;
	calls: string[];
}): Promise<string[]> {
	const outputs: string[] = [];
	let nowMs = 1_000_000;
	const deps: ClaudePermissionHelperDeps = {
		env: options.env,
		readStdin: async () => options.stdin,
		fetchImpl: options.fetchImpl as unknown as typeof fetch,
		now: () => nowMs,
		sleepMs: async (ms: number) => {
			nowMs += ms;
		},
		writeStdout: (text) => {
			outputs.push(text);
		},
	};
	const code = await runClaudePermissionHelper(deps);
	expect(code).toBe(0);
	return outputs;
}

function permissionDecision(outputs: string[]): string {
	expect(outputs.length).toBe(1);
	const parsed = JSON.parse(outputs[0]) as {
		hookSpecificOutput: { permissionDecision: string };
	};
	return parsed.hookSpecificOutput.permissionDecision;
}

function approvalPost(approvalId = "appr-1", expiresAt = 1_000_000 + 60_000): PostRoute {
	return { status: 200, body: { approvalId, expiresAt } };
}

describe("runClaudePermissionHelper fail-closed decisions (finding #2)", () => {
	it("prints allow when the shell approves", async () => {
		const calls: string[] = [];
		const outputs = await runHelper({
			env: BASE_ENV,
			stdin: WRITE_IN_WS,
			calls,
			fetchImpl: makeFetch({
				calls,
				post: approvalPost(),
				getStatus: () => ({ status: 200, body: { status: "approved" } }),
			}),
		});
		expect(permissionDecision(outputs)).toBe("allow");
		expect(calls.some((u) => u.includes("/request"))).toBe(true);
		expect(calls.some((u) => u.includes("/status"))).toBe(true);
	});

	it("prints deny when the shell denies", async () => {
		const calls: string[] = [];
		const outputs = await runHelper({
			env: BASE_ENV,
			stdin: WRITE_IN_WS,
			calls,
			fetchImpl: makeFetch({
				calls,
				post: approvalPost(),
				getStatus: () => ({ status: 200, body: { status: "denied" } }),
			}),
		});
		expect(permissionDecision(outputs)).toBe("deny");
		expect(outputs[0]).toContain("거부");
	});

	it("prints deny when the approval expires", async () => {
		const calls: string[] = [];
		const outputs = await runHelper({
			env: BASE_ENV,
			stdin: WRITE_IN_WS,
			calls,
			fetchImpl: makeFetch({
				calls,
				post: approvalPost(),
				getStatus: () => ({ status: 200, body: { status: "expired" } }),
			}),
		});
		expect(permissionDecision(outputs)).toBe("deny");
	});

	it("prints deny when the approval is canceled (turn end)", async () => {
		const calls: string[] = [];
		const outputs = await runHelper({
			env: BASE_ENV,
			stdin: WRITE_IN_WS,
			calls,
			fetchImpl: makeFetch({
				calls,
				post: approvalPost(),
				getStatus: () => ({ status: 200, body: { status: "canceled" } }),
			}),
		});
		expect(permissionDecision(outputs)).toBe("deny");
	});

	it("prints deny with a timeout reason when the shell never decides", async () => {
		const calls: string[] = [];
		const outputs = await runHelper({
			env: BASE_ENV,
			stdin: WRITE_IN_WS,
			calls,
			fetchImpl: makeFetch({
				calls,
				post: approvalPost("appr-t", 1_000_000 + 5_000),
				getStatus: () => ({ status: 200, body: { status: "pending" } }),
			}),
		});
		expect(permissionDecision(outputs)).toBe("deny");
		expect(outputs[0]).toContain("시간");
	});

	it("prints deny when the bridge request fails (network error)", async () => {
		const calls: string[] = [];
		const outputs = await runHelper({
			env: BASE_ENV,
			stdin: WRITE_IN_WS,
			calls,
			fetchImpl: makeFetch({
				calls,
				post: { status: 0, body: null, throws: true },
				getStatus: () => ({ status: 200, body: { status: "approved" } }),
			}),
		});
		expect(permissionDecision(outputs)).toBe("deny");
		expect(outputs[0]).toContain("안전을 위해 거부");
	});

	it("prints deny when the status poll fails (connection lost mid-turn)", async () => {
		const calls: string[] = [];
		const outputs = await runHelper({
			env: BASE_ENV,
			stdin: WRITE_IN_WS,
			calls,
			fetchImpl: makeFetch({
				calls,
				post: approvalPost(),
				getStatus: () => ({ throws: true }),
			}),
		});
		expect(permissionDecision(outputs)).toBe("deny");
	});

	it("prints the server Korean reason when the server re-gates to deny", async () => {
		const calls: string[] = [];
		const outputs = await runHelper({
			env: BASE_ENV,
			stdin: WRITE_IN_WS,
			calls,
			fetchImpl: makeFetch({
				calls,
				post: {
					status: 200,
					body: {
						denied: true,
						reason:
							"로컬 명령 실행이 꺼져 있습니다. " +
							"쓰기·명령을 쓰려면 --allow-exec 로 브리지를 다시 실행하세요.",
					},
				},
				getStatus: () => ({ status: 200, body: { status: "approved" } }),
			}),
		});
		expect(permissionDecision(outputs)).toBe("deny");
		expect(outputs[0]).toContain("--allow-exec");
	});

	it("prints deny without asking when the bridge URL is missing", async () => {
		const calls: string[] = [];
		const outputs = await runHelper({
			env: { ...BASE_ENV, NAIA_BRIDGE_URL: "" },
			stdin: WRITE_IN_WS,
			calls,
			fetchImpl: makeFetch({
				calls,
				post: approvalPost(),
				getStatus: () => ({ status: 200, body: { status: "approved" } }),
			}),
		});
		expect(permissionDecision(outputs)).toBe("deny");
		expect(calls.length).toBe(0);
	});

	it("stays silent (ignore) for non-gated tools", async () => {
		const calls: string[] = [];
		const outputs = await runHelper({
			env: BASE_ENV,
			stdin: JSON.stringify({
				tool_name: "Read",
				tool_input: { file_path: "/w/a.md" },
			}),
			calls,
			fetchImpl: makeFetch({
				calls,
				post: approvalPost(),
				getStatus: () => ({ status: 200, body: { status: "approved" } }),
			}),
		});
		expect(outputs.length).toBe(0);
		expect(calls.length).toBe(0);
	});

	it("prints deny on malformed hook stdin", async () => {
		const calls: string[] = [];
		const outputs = await runHelper({
			env: BASE_ENV,
			stdin: "not-json{{{",
			calls,
			fetchImpl: makeFetch({
				calls,
				post: approvalPost(),
				getStatus: () => ({ status: 200, body: { status: "approved" } }),
			}),
		});
		expect(permissionDecision(outputs)).toBe("deny");
		expect(calls.length).toBe(0);
	});
});
