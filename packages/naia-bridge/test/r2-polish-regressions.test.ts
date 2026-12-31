import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseArgs } from "../bin/naia-bridge.mjs";
import {
	createRelayBridgeClient,
	ExecutionManager,
	PairingStore,
	resolveEffectiveConfig,
} from "../src/index.js";

class FakeWebSocket extends EventTarget {
	static OPEN = 1;
	static CLOSED = 3;
	static instances: FakeWebSocket[] = [];
	readyState = FakeWebSocket.OPEN;
	sent: string[] = [];
	closed = false;

	constructor(public readonly url: string) {
		super();
		FakeWebSocket.instances.push(this);
		queueMicrotask(() => {
			if (!this.closed) this.dispatchEvent(new Event("open"));
		});
	}

	send(data: string) {
		this.sent.push(data);
	}

	close() {
		this.closed = true;
		this.readyState = FakeWebSocket.CLOSED;
	}
}

describe("1b7f39a1 r2 polish regressions", () => {
	afterEach(() => {
		FakeWebSocket.instances = [];
	});

	it("CLI --relay-url sets explicitFlags.relayUrl & relayEnabled so saved config.json cannot overwrite it", () => {
		const opts = parseArgs(["--relay-url", "wss://custom-relay.example.com"], {});
		expect(opts.relayUrl).toBe("wss://custom-relay.example.com");
		expect(opts.relayEnabled).toBe(true);
		expect(opts.explicitFlags.relayUrl).toBe("wss://custom-relay.example.com");
		expect(opts.explicitFlags.relayEnabled).toBe(true);

		const effective = resolveEffectiveConfig({
			mode: "non_interactive",
			explicitConfigPath: "/tmp/bridge.config.json",
			cliOverrides: opts.explicitFlags,
			envOverrides: opts.envOverrides,
			savedConfig: {
				version: 1,
				host: "127.0.0.1",
				port: 3940,
				relayEnabled: false,
				relayUrl: "wss://stale-saved.example.com",
				appUrl: "https://www.naia.land/app",
				autoOpenBrowser: false,
				updatedAt: new Date().toISOString(),
			},
			defaults: {
				version: 1,
				host: "127.0.0.1",
				port: 3940,
				relayEnabled: true,
				relayUrl: "wss://api.naia.land",
				appUrl: "https://www.naia.land/app",
				autoOpenBrowser: false,
				updatedAt: new Date().toISOString(),
			},
		});

		expect(effective.relayEnabled).toBe(true);
		expect(effective.relayUrl).toBe("wss://custom-relay.example.com");
	});

	it("bindAccount() resets stale verifiedAccountId and master lease tracker on direct account switch", async () => {
		const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "naia-r2-bind-"));
		try {
			const pairingStore = await PairingStore.create({ stateDir: tmpDir });
			const executionManager = new ExecutionManager({});
			const client = createRelayBridgeClient({
				relayUrl: "ws://127.0.0.1:3999",
				accountId: "acct-old",
				accountToken: "tok-old",
				role: "master",
				pairingStore,
				executionManager,
				webSocketFactory: (url) => new FakeWebSocket(url) as unknown as WebSocket,
			});
			client.ready.catch(() => {});

			expect(client.getVerifiedAccountId()).toBe("acct-old");
			expect(client.getMasterLeaseStatus()).not.toBeNull();

			// Switch directly to a new account without calling unbindAccount() first
			client.bindAccount({
				accountToken: "tok-new",
				deviceName: "New-PC",
				platform: "pc",
			});

			// Stale account ID and master lease tracker MUST be cleared immediately
			expect(client.getVerifiedAccountId()).toBeNull();
			expect(client.getMasterLeaseStatus()).toBeNull();
			expect(client.isAccountBound()).toBe(true);
			expect(FakeWebSocket.instances.length).toBeGreaterThanOrEqual(2);

			await client.close();
		} finally {
			await fs.rm(tmpDir, { recursive: true, force: true });
		}
	});
});
