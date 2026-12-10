import { describe, expect, it } from "vitest";
import { classifyCliAuthFailure } from "../src/adapters.js";

// Round-2 regression suite for the agy-opus-medium review findings fixed in
// fx1 (other-tool login guidance and lone `session … expired/required` must
// stay false; CLI-form login guidance must stay true). Added as a NEW file —
// not an edit of cli-auth-failure-negatives.test.ts — so the mechanical
// pre-gate (ax-doc-test-gate: production change requires an added/updated
// regression test file) counts an added test file for the adapters.ts fix.
// Pure unit: no server I/O.
describe("cli login-guidance bounds (review findings 1 and 2)", () => {
	it("other tools' login guidance stays false", () => {
		for (const s of [
			"Run npm login to authenticate",
			"Use npm login to authenticate with the registry",
			"use docker login to authenticate",
			"Please run npm login",
			"To publish, run npm login first.",
		])
			expect(classifyCliAuthFailure(s)).toBe(false);
	});

	it("lone session with expired/required stays false", () => {
		for (const s of [
			"Error: session id required",
			"session expired, reload page",
			"session ended unexpectedly",
		])
			expect(classifyCliAuthFailure(s)).toBe(false);
	});

	it("CLI-form login guidance stays true", () => {
		for (const s of [
			"Run `claude /login` to authenticate",
			"Run `codex login` to authenticate",
			"Please run `gemini login`",
			"Please run /login",
			"You are not logged in. Run `codex login`",
		])
			expect(classifyCliAuthFailure(s)).toBe(true);
	});

	it("genuine token failures stay true", () => {
		for (const s of [
			"OAuth token has expired",
			"Invalid API key",
			"authentication_error",
		])
			expect(classifyCliAuthFailure(s)).toBe(true);
	});
});
