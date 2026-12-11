#!/usr/bin/env node
// PreToolUse hook entry for the claude adapter (alpha-bridge-cli-approval-1211).
// Reads the Claude Code hook JSON from stdin, resolves the decision via the
// bridge loopback API, prints the allow/deny JSON to stdout. Exit 0 always:
// deny is a decision, not a crash.
import { runClaudePermissionHelper } from "../dist/claude-permission-helper.js";

function readAllStdin() {
	return new Promise((resolve, reject) => {
		let data = "";
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (chunk) => {
			data += chunk;
		});
		process.stdin.on("end", () => resolve(data));
		process.stdin.on("error", (err) => reject(err));
	});
}

const code = await runClaudePermissionHelper({
	env: process.env,
	readStdin: readAllStdin,
	writeStdout: (text) => process.stdout.write(`${text}\n`),
});
process.exit(code);
