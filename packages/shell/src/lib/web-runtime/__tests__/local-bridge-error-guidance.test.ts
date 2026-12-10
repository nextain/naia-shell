import { beforeEach, describe, expect, it } from "vitest";
import { setLocale } from "../../i18n";
import { localBridgeErrorGuidance } from "../local-bridge-error-guidance";

describe("R9 local bridge failure card guidance", () => {
	beforeEach(async () => {
		await setLocale("ko");
	});

	it("adapter_auth_required tells the user to log in again in the terminal (ko)", () => {
		const msg = localBridgeErrorGuidance("adapter_auth_required", { adapter: "claude" });
		expect(msg).toContain("claude");
		expect(msg).toContain("로그인");
		expect(msg).toContain("claude login");
	});

	it("adapter_unavailable / workspace_not_configured / invalid_cwd have Korean guidance", () => {
		expect(localBridgeErrorGuidance("adapter_unavailable", { adapter: "codex" })).toContain("설치");
		expect(localBridgeErrorGuidance("workspace_not_configured", {})).toContain("작업 폴더");
		expect(localBridgeErrorGuidance("invalid_cwd", {})).toContain("작업 폴더");
	});

	it("english locale gives english guidance", async () => {
		await setLocale("en");
		expect(localBridgeErrorGuidance("adapter_auth_required", { adapter: "claude" })).toMatch(/log ?in/i);
	});

	it("unknown codes return null so the raw message is kept", () => {
		expect(localBridgeErrorGuidance("some_other_error", {})).toBeNull();
	});
});
