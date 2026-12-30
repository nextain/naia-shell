import { describe, expect, it } from "vitest";
import { setLocale } from "../i18n";
import {
	WIRE_ERROR_CODES,
	isNaiaAuthWireError,
	wireErrorMessage,
} from "../wire-errors";

describe("UC-WIRE-V1 stable error code i18n", () => {
	it("25개 안정 code를 모두 현지화하고 raw agent message를 표시하지 않는다", async () => {
		await setLocale("ko");
		expect(WIRE_ERROR_CODES).toHaveLength(25);
		for (const code of WIRE_ERROR_CODES) {
			const message = wireErrorMessage(code, "provider leaked detail");
			expect(message.length).toBeGreaterThan(0);
			expect(message).not.toContain("leaked");
		}
	});

	it("CONTEXT_WINDOW_EXCEEDED를 ko와 en에서 현지화하고 raw detail을 노출하지 않는다", async () => {
		await setLocale("ko");
		const koMsg = wireErrorMessage("CONTEXT_WINDOW_EXCEEDED", "leaked");
		expect(koMsg.length).toBeGreaterThan(0);
		expect(koMsg).not.toContain("leaked");

		await setLocale("en");
		const enMsg = wireErrorMessage("CONTEXT_WINDOW_EXCEEDED", "leaked");
		expect(enMsg.length).toBeGreaterThan(0);
		expect(enMsg).not.toContain("leaked");
		expect(enMsg).not.toBe(koMsg);
	});

	it("알 수 없는 legacy error는 기존 message와 호환된다", () => {
		expect(wireErrorMessage(undefined, "legacy error")).toBe("legacy error");
	});

	it("게이트웨이 403 detail 이 안정 code 없이 오면 Insufficient credits 를 그대로 보여 준다", () => {
		expect(
			wireErrorMessage(
				undefined,
				"provider error: OpenAI-compat https://api-dev.naia.land/v1 failed: 403 Forbidden: Insufficient credits",
			),
		).toContain("Insufficient credits");
	});
});

describe("isNaiaAuthWireError (#402)", () => {
	it("flags the two provider codes a rejected Naia key surfaces as", () => {
		expect(isNaiaAuthWireError("PROVIDER_AUTH_EXPIRED")).toBe(true);
		expect(isNaiaAuthWireError("PROVIDER_LOGIN_REQUIRED")).toBe(true);
	});

	it("does not flag unrelated or retryable provider codes", () => {
		expect(isNaiaAuthWireError("PROVIDER_NETWORK")).toBe(false);
		expect(isNaiaAuthWireError("PROVIDER_NOT_INSTALLED")).toBe(false);
		expect(isNaiaAuthWireError(undefined)).toBe(false);
	});
});
