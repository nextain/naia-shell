import { describe, expect, it } from "vitest";
import {
	getMobileBridgeTransportPolicy,
	isMobileOnDeviceLlmAllowed,
} from "../capacitor-runtime";

describe("mobile on-device LLM policy", () => {
	it("returns false in Capacitor native runtime, true on web/desktop/null/undefined", () => {
		expect(
			isMobileOnDeviceLlmAllowed({
				Capacitor: { isNativePlatform: () => true },
			}),
		).toBe(false);
		expect(isMobileOnDeviceLlmAllowed({})).toBe(true);
		expect(
			isMobileOnDeviceLlmAllowed({
				Capacitor: { isNativePlatform: () => false },
			}),
		).toBe(true);
		expect(isMobileOnDeviceLlmAllowed(null)).toBe(true);
		expect(isMobileOnDeviceLlmAllowed(undefined)).toBe(true);
		expect(isMobileOnDeviceLlmAllowed()).toBe(true);
	});

	it("keeps the bridge transport policy backward compatible on native", () => {
		expect(
			getMobileBridgeTransportPolicy({
				Capacitor: { isNativePlatform: () => true },
			}),
		).toEqual({
			allowLocalLoopbackSidecar: false,
			requireRemoteRelay: true,
		});
	});
});
