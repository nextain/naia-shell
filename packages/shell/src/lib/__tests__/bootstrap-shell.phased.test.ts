// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { runPhasedBootstrap } from "../bootstrap-shell";

describe("WP-5 runPhasedBootstrap 3-phase waterfall parallelization", () => {
	it("runs Phase A before App/i18n read naia-config, runs Phase B in parallel, and gates renderApp on all settling", async () => {
		const events: string[] = [];
		localStorage.removeItem("naia-config");

		let resolveAuth!: () => void;
		const authPromise = new Promise<void>((resolve) => {
			resolveAuth = resolve;
		});

		const bootPromise = runPhasedBootstrap({
			prepareRuntime: () => {
				events.push("phaseA:prepareRuntime");
				localStorage.setItem(
					"naia-config",
					JSON.stringify({ locale: "ko", normalized: true }),
				);
			},
			bootRuntimeAsync: async () => {
				events.push("phaseB:bootRuntimeAsync:start");
				await authPromise;
				events.push("phaseB:bootRuntimeAsync:done");
			},
			loadApp: async () => {
				const cfg = JSON.parse(localStorage.getItem("naia-config") || "{}");
				expect(cfg.normalized).toBe(true);
				events.push("phaseB:loadApp:start");
				return { AppName: "MockApp" };
			},
			initializeI18n: async () => {
				const cfg = JSON.parse(localStorage.getItem("naia-config") || "{}");
				expect(cfg.locale).toBe("ko");
				events.push("phaseB:initializeI18n:start");
			},
			renderApp: (app) => {
				expect(app.AppName).toBe("MockApp");
				events.push("phaseC:renderApp");
			},
			registerProjectApp: async () => {
				events.push("phaseC:registerProjectApp");
			},
			onProjectRegistrationFailure: vi.fn(),
		});

		// Flush microtasks so Phase A + Phase B start while authPromise is still pending
		await Promise.resolve();
		await Promise.resolve();

		expect(events).toEqual([
			"phaseA:prepareRuntime",
			"phaseB:initializeI18n:start",
			"phaseB:loadApp:start",
			"phaseB:bootRuntimeAsync:start",
		]);
		// renderApp MUST NOT have run while auth session sync is still pending
		expect(events).not.toContain("phaseC:renderApp");

		resolveAuth();
		await bootPromise;

		expect(events).toEqual([
			"phaseA:prepareRuntime",
			"phaseB:initializeI18n:start",
			"phaseB:loadApp:start",
			"phaseB:bootRuntimeAsync:start",
			"phaseB:bootRuntimeAsync:done",
			"phaseC:renderApp",
			"phaseC:registerProjectApp",
		]);
	});
});
