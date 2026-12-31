import { readFile } from "node:fs/promises";
import { SHELL_TOOLS_PROTOCOL_VERSION } from "./shell-tools-contract.js";

export async function runShellToolCli(argv: string[], deps: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; stdin?: AsyncIterable<Buffer | string> | string; stdout?: (s: string) => void; stderr?: (s: string) => void } = {}): Promise<number> {
	const env = deps.env ?? process.env;
	const out = deps.stdout ?? (s => process.stdout.write(s));
	const err = deps.stderr ?? (s => process.stderr.write(s));
	try {
		const url = new URL(env.NAIA_BRIDGE_URL ?? "");
		if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname) || url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) throw new Error("Invalid bridge URL");
		const token = env.NAIA_TURN_TOKEN;
		if (!token) throw new Error("Missing turn token");
		const command = argv[0];
		if (command !== "list" && command !== "invoke") throw new Error("Expected list or invoke");
		const options: Record<string, string> = {};
		for (let i = 1; i < argv.length; i += 2) { const key = argv[i]; if (!["--name", "--args", "--args-file", "--idempotency-key", "--timeout-ms", "--approval-token"].includes(key) || !argv[i + 1] || argv[i + 1].startsWith("--") || options[key] !== undefined) throw new Error("Invalid arguments"); options[key] = argv[i + 1]; }
		if (command === "list" && argv.length !== 1) throw new Error("Invalid arguments");
		let body: Record<string, unknown> | undefined;
		if (command === "invoke") {
			if (!options["--name"] || (options["--args"] !== undefined && options["--args-file"] !== undefined)) throw new Error("Invalid arguments");
			let args = options["--args"] ?? "{}";
			if (options["--args-file"] === "-") { const stdin = deps.stdin ?? process.stdin; if (typeof stdin === "string") args = stdin; else { args = ""; for await (const chunk of stdin) args += chunk.toString(); } }
			else if (options["--args-file"]) args = await readFile(options["--args-file"], "utf8");
			const parsed: unknown = JSON.parse(args);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid args JSON");
			body = { protocolVersion: SHELL_TOOLS_PROTOCOL_VERSION, tool: options["--name"], args: parsed };
			if (options["--idempotency-key"]) body.idempotencyKey = options["--idempotency-key"];
			if (options["--approval-token"]) body.approvalToken = options["--approval-token"];
			if (options["--timeout-ms"]) { const timeout = Number(options["--timeout-ms"]); if (!Number.isFinite(timeout)) throw new Error("Invalid timeout"); body.timeoutMs = timeout; }
		}
		const response = await (deps.fetchImpl ?? fetch)(new URL(command === "list" ? "/v1/internal/shell-tools" : "/v1/internal/shell-tools/invoke", url), { method: command === "list" ? "GET" : "POST", redirect: "error", headers: { "X-Naia-Turn-Token": token, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
		const result: unknown = await response.json();
		const text = `${JSON.stringify(result)}\n`;
		if (response.status === 202) { out(text); return 2; }
		if (response.status === 200 && (command === "list" || (typeof result === "object" && result !== null && "ok" in result && result.ok === true))) { out(text); return 0; }
		err(text); return 1;
	} catch (error) { err(`${JSON.stringify({ error: "cli_error", message: error instanceof Error ? error.message : "CLI error" })}\n`); return 1; }
}
