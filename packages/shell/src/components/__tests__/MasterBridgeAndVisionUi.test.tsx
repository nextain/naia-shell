// @vitest-environment jsdom
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../lib/config";
import { type Locale, setLocale } from "../../lib/i18n";
import {
	MasterBridgeSyncClient,
	type MasterBridgeRpcRequest,
	type MasterBridgeRpcResponse,
	type MasterBridgeRpcTransport,
	MasterStateLocalCache,
	pullAndApplyMasterBrainRouting,
} from "../../lib/web-runtime/master-bridge-sync";
import {
	getLocalBridgeTargetKey,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../../lib/web-runtime/local-bridge-client";
import type { DirectUpgradeTelemetry } from "../../lib/direct-upgrade-transport";
import type { AccountMasterSnapshot } from "../../lib/web-runtime/account-master-discovery";
import { MasterBridgeSyncPanel } from "../MasterBridgeSyncPanel";
import {
	MultimodalAttachmentBar,
	type PendingMultimodalAttachment,
	formatAttachmentSize,
} from "../MultimodalAttachmentBar";
import { VisionModelSettingsSlot } from "../VisionModelSettingsSlot";

function createMemoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => {
			map.set(key, value);
		},
		removeItem: (key: string) => {
			map.delete(key);
		},
	};
}

function makeFileWithSize(
	name: string,
	content: Uint8Array | string,
	type: string,
	overrideSize?: number,
): File {
	const file = new File([content as BlobPart], name, { type });
	if (typeof overrideSize === "number") {
		Object.defineProperty(file, "size", {
			value: overrideSize,
			configurable: true,
		});
	}
	return file;
}

describe("Wave 2 B3 UI Components", () => {
	beforeEach(async () => {
		await setLocale("en");
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		delete (window as unknown as { Capacitor?: unknown }).Capacitor;
	});

	describe("VisionModelSettingsSlot", () => {
		it("shows auto-linked badge with main model when main model supports omni/vision", () => {
			const onChange = vi.fn();
			render(
				<VisionModelSettingsSlot
					config={{
						provider: "nextain",
						model: "gemini-2.5-flash",
					}}
					locale="en"
					onChangeVisionModel={onChange}
				/>,
			);

			const root = screen.getByTestId("vision-model-settings-slot");
			expect(root.getAttribute("data-vision-mode")).toBe("auto_main");
			expect(screen.getByTestId("vision-slot-status-badge").textContent).toMatch(
				/Auto-linked/i,
			);
			expect(screen.getByTestId("vision-slot-autolink-model").textContent).toContain(
				"gemini-2.5-flash",
			);
			expect(screen.queryByTestId("vision-provider-select")).toBeNull();
			expect(
				screen.queryByTestId("vision-slot-unconfigured-warning"),
			).toBeNull();
		});

		it("shows fail-safe warning when main model is text-only and unset, and persists visionProvider/visionModel", () => {
			const onChange = vi.fn();
			const { rerender } = render(
				<VisionModelSettingsSlot
					config={{
						provider: "ollama",
						model: "llama3.2",
					}}
					locale="en"
					onChangeVisionModel={onChange}
				/>,
			);

			const root = screen.getByTestId("vision-model-settings-slot");
			expect(root.getAttribute("data-vision-mode")).toBe("unconfigured");
			const warning = screen.getByTestId("vision-slot-unconfigured-warning");
			expect(warning.getAttribute("role")).toBe("alert");
			expect(warning.textContent).toMatch(/text-only/i);

			// Pick a provider (e.g. nextain)
			const providerSelect = screen.getByTestId(
				"vision-provider-select",
			) as HTMLSelectElement;
			fireEvent.change(providerSelect, { target: { value: "nextain" } });
			expect(onChange).toHaveBeenCalledTimes(1);
			const firstCall = onChange.mock.calls[0]?.[0] as {
				visionProvider?: AppConfig["visionProvider"];
				visionModel?: string;
			};
			expect(firstCall.visionProvider).toBe("nextain");
			expect(typeof firstCall.visionModel).toBe("string");
			expect((firstCall.visionModel ?? "").length).toBeGreaterThan(0);

			// Re-render with persisted non-secret config fields
			rerender(
				<VisionModelSettingsSlot
					config={{
						provider: "ollama",
						model: "llama3.2",
						visionProvider: firstCall.visionProvider,
						visionModel: firstCall.visionModel,
					}}
					locale="en"
					onChangeVisionModel={onChange}
				/>,
			);

			expect(
				screen
					.getByTestId("vision-model-settings-slot")
					.getAttribute("data-vision-mode"),
			).toBe("delegated_vision");
			expect(
				screen.queryByTestId("vision-slot-unconfigured-warning"),
			).toBeNull();

			// Clearing resets both visionProvider and visionModel
			fireEvent.click(screen.getByTestId("vision-slot-clear-btn"));
			expect(onChange).toHaveBeenLastCalledWith({
				visionProvider: undefined,
				visionModel: undefined,
			});
		});
	});

	describe("MasterBridgeSyncPanel", () => {
		it("renders sync status, paired devices, executes Sync Now and Revoke without leaking tokens", async () => {
			const requests: MasterBridgeRpcRequest[] = [];
			let devicesList = [
				{
					tokenId: "tok-mobile-1",
					deviceName: "Jun Galaxy S25",
					platform: "android",
					lastSeenAt: "2026-12-25T09:00:00.000Z",
					revoked: false,
				},
				{
					tokenId: "tok-desktop-2",
					deviceName: "Bearer super-secret-should-hide",
					platform: "linux",
					lastSeenAt: "2026-12-25T08:00:00.000Z",
					revoked: false,
				},
			];

			const transport: MasterBridgeRpcTransport = {
				async request(
					req: MasterBridgeRpcRequest,
				): Promise<MasterBridgeRpcResponse> {
					requests.push(req);
					if (req.method === "GET" && req.path === "/v1/master-state/devices") {
						return { status: 200, body: { devices: devicesList } };
					}
					if (
						req.method === "GET" &&
						req.path.startsWith("/v1/master-state/snapshot")
					) {
						return {
							status: 200,
							body: {
								protocolVersion: 1,
								schemaVersion: 1,
								bridgeId: "br_master_1",
								masterEpoch: 4,
								stateRev: 17,
								unchanged: false,
								data: { settings: { locale: "ko" } },
								updatedAt: "2026-12-25T09:30:00.000Z",
							},
						};
					}
					if (
						req.method === "POST" &&
						req.path === "/v1/master-state/devices/tok-mobile-1/revoke"
					) {
						devicesList = devicesList.map((d) =>
							d.tokenId === "tok-mobile-1" ? { ...d, revoked: true } : d,
						);
						return {
							status: 200,
							body: { ok: true, tokenId: "tok-mobile-1", revoked: true },
						};
					}
					return { status: 404, body: { error: "not_found" } };
				},
			};

			const client = new MasterBridgeSyncClient({
				transport,
				bridgeId: "br_master_1",
				deviceId: "dev-pc-1",
				cache: new MasterStateLocalCache(createMemoryStorage()),
			});

			render(
				<MasterBridgeSyncPanel
					paired={true}
					syncClient={client}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
					}}
				/>,
			);

			expect(
				screen.getByTestId("master-sync-connection-mode").textContent,
			).toContain("PC Local HTTP");

			// Wait for initial device list load
			await waitFor(() => {
				expect(
					screen.getByTestId("master-sync-device-tok-mobile-1"),
				).toBeTruthy();
			});
			expect(
				screen.getByTestId("master-sync-device-tok-mobile-1").textContent,
			).toContain("Jun Galaxy S25");
			// Secret-looking string must never be rendered raw
			expect(
				screen.getByTestId("master-bridge-sync-panel").textContent,
			).not.toContain("Bearer super-secret-should-hide");

			// Trigger Sync Now -> calls pullSnapshot()
			fireEvent.click(screen.getByTestId("master-sync-now-btn"));
			await waitFor(() => {
				expect(
					screen
						.getByTestId("master-sync-status-badge")
						.getAttribute("data-sync-status"),
				).toBe("synced");
			});
			expect(screen.getByTestId("master-sync-state-rev").textContent).toContain(
				"17",
			);

			// Revoke paired mobile device
			fireEvent.click(screen.getByTestId("master-sync-revoke-tok-mobile-1"));
			await waitFor(() => {
				expect(
					screen.getByTestId("master-sync-revoked-tok-mobile-1"),
				).toBeTruthy();
			});
			expect(
				requests.some(
					(r) => r.path === "/v1/master-state/devices/tok-mobile-1/revoke",
				),
			).toBe(true);
		});

		it("displays Mobile Remote WSS Relay badge in Capacitor native mode without showing 127.0.0.1", () => {
			(window as unknown as { Capacitor?: unknown }).Capacitor = {
				isNativePlatform: () => true,
				getPlatform: () => "android",
			};

			render(
				<MasterBridgeSyncPanel
					paired={false}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:3940",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
					}}
				/>,
			);

			const panel = screen.getByTestId("master-bridge-sync-panel");
			expect(panel.getAttribute("data-transport-mode")).toBe("remote_wss");
			expect(
				screen.getByTestId("master-sync-connection-mode").textContent,
			).toContain("Mobile Remote WSS Relay");
			expect(panel.textContent).not.toContain("127.0.0.1");
			expect(screen.getByTestId("master-sync-unpaired-notice")).toBeTruthy();
			// Mobile zero-config badge is visible and LAN/Tailscale input is hidden inside collapsed details
			expect(
				screen.getByTestId("master-sync-mobile-autoconnect-badge").textContent,
			).toMatch(/Account Auto-Connect/i);
			const details = screen.getByTestId(
				"master-advanced-lan-details",
			) as HTMLDetailsElement;
			expect(details.open).toBe(false);
			expect(screen.queryByTestId("master-advanced-lan-url-input")).toBeNull();
		});

		it("renders multi-PC Master/Standby list, triggers 1-click PC Master promotion, and updates badge + masterEpoch", async () => {
			await setLocale("ko");
			const initialSnapshot: AccountMasterSnapshot = {
				accountId: "acct_ceo_01",
				masterBridgeId: "br_pc_home",
				masterEpoch: 3,
				leaseUntil: 1_796_600_000_000,
				relayUrl: "wss://api.naia.land",
				bridges: [
					{
						bridgeId: "br_pc_home",
						deviceName: "집 데스크톱 PC",
						platform: "linux",
						role: "master",
						online: true,
						lastSeenAt: "2026-12-25T11:00:00.000Z",
					},
					{
						bridgeId: "br_pc_office",
						deviceName: "사무실 노트북",
						platform: "win32",
						role: "standby",
						online: true,
						lastSeenAt: "2026-12-25T11:05:00.000Z",
					},
				],
			};

			const onPromote = vi.fn(async (bridgeId: string) => ({
				...initialSnapshot,
				masterBridgeId: bridgeId,
				masterEpoch: 4,
				bridges: initialSnapshot.bridges.map((b) => ({
					...b,
					role: (b.bridgeId === bridgeId ? "master" : "standby") as
						| "master"
						| "standby",
				})),
			}));

			render(
				<MasterBridgeSyncPanel
					paired={false}
					accountSnapshot={initialSnapshot}
					localBridgeId="br_pc_office"
					onPromoteThisPc={onPromote}
				/>,
			);

			// Initial Master vs Standby badges & Epoch #3
			expect(
				screen
					.getByTestId("master-account-bridge-role-br_pc_home")
					.getAttribute("data-role"),
			).toBe("master");
			expect(
				screen
					.getByTestId("master-account-bridge-role-br_pc_office")
					.getAttribute("data-role"),
			).toBe("standby");
			expect(screen.getByTestId("master-account-epoch").textContent).toContain(
				"#3",
			);

			// Advanced LAN/Tailscale input is collapsed by default
			const advancedDetails = screen.getByTestId(
				"master-advanced-lan-details",
			) as HTMLDetailsElement;
			expect(advancedDetails.open).toBe(false);
			expect(screen.queryByTestId("master-advanced-lan-url-input")).toBeNull();

			// Prominent 1-click Korean CTA: "이 PC를 마스터로 지정"
			const promoteBtn = screen.getByTestId("master-promote-this-pc-btn");
			expect(promoteBtn.textContent).toContain("이 PC를 마스터로 지정");
			expect(promoteBtn.getAttribute("data-track-id")).toBe(
				"web.master-bridge-sync.promote-this-pc",
			);

			fireEvent.click(promoteBtn);

			await waitFor(() => {
				expect(onPromote).toHaveBeenCalledWith(
					"br_pc_office",
					expect.objectContaining({ signal: expect.any(AbortSignal) }),
				);
				expect(
					screen
						.getByTestId("master-account-bridge-role-br_pc_office")
						.getAttribute("data-role"),
				).toBe("master");
			});

			expect(
				screen
					.getByTestId("master-account-bridge-role-br_pc_home")
					.getAttribute("data-role"),
			).toBe("standby");
			expect(screen.getByTestId("master-account-epoch").textContent).toContain(
				"#4",
			);
			expect(screen.getByTestId("master-this-pc-active-badge")).toBeTruthy();
			expect(screen.queryByTestId("master-promote-this-pc-btn")).toBeNull();
		});

		it("shows inline error alert without leaking secrets if PC Master promotion fails", async () => {
			await setLocale("en");
			const snapshot: AccountMasterSnapshot = {
				accountId: "acct_err_01",
				masterBridgeId: "br_pc_home",
				masterEpoch: 7,
				leaseUntil: 1_796_600_000_000,
				relayUrl: "wss://api.naia.land",
				bridges: [
					{
						bridgeId: "br_pc_home",
						deviceName: "Home PC",
						platform: "linux",
						role: "master",
						online: true,
					},
					{
						bridgeId: "br_pc_office",
						deviceName: "Office PC",
						platform: "win32",
						role: "standby",
						online: true,
					},
				],
			};

			const onPromoteFail = vi.fn(async () => {
				throw new Error("Bearer secret_promote_tok_should_never_render");
			});

			render(
				<MasterBridgeSyncPanel
					paired={false}
					accountSnapshot={snapshot}
					localBridgeId="br_pc_office"
					onPromoteThisPc={onPromoteFail}
				/>,
			);

			fireEvent.click(screen.getByTestId("master-promote-this-pc-btn"));
			await waitFor(() => {
				expect(screen.getByTestId("master-promote-error")).toBeTruthy();
			});
			const errEl = screen.getByTestId("master-promote-error");
			expect(errEl.getAttribute("role")).toBe("alert");
			expect(errEl.textContent).not.toContain("secret_promote_tok_should_never_render");
			// Master badge and epoch must remain unchanged after failed promotion
			expect(
				screen
					.getByTestId("master-account-bridge-role-br_pc_home")
					.getAttribute("data-role"),
			).toBe("master");
			expect(screen.getByTestId("master-account-epoch").textContent).toContain(
				"#7",
			);
		});

		it("hides LAN/Tailscale input by default on mobile and validates manual LAN URL when expanded on PC", async () => {
			await setLocale("ko");
			const snapshot: AccountMasterSnapshot = {
				accountId: "acct_ceo_01",
				masterBridgeId: "br_pc_home",
				masterEpoch: 2,
				leaseUntil: 1_796_600_000_000,
				relayUrl: "wss://api.naia.land",
				bridges: [
					{
						bridgeId: "br_pc_home",
						deviceName: "Home PC",
						platform: "linux",
						role: "master",
						online: true,
					},
				],
			};

			// 1. Mobile view: shows Korean Account Auto-Connect badge, hides LAN input by default
			const { unmount } = render(
				<MasterBridgeSyncPanel
					paired={false}
					isMobileNative={true}
					accountSnapshot={snapshot}
				/>,
			);

			expect(
				screen.getByTestId("master-sync-mobile-autoconnect-badge").textContent,
			).toContain("계정 자동 연결 (공용 WSS 릴레이)");
			expect(screen.queryByTestId("master-promote-this-pc-btn")).toBeNull();
			expect(screen.queryByTestId("master-advanced-lan-url-input")).toBeNull();
			unmount();

			// 2. PC standby view: expanding Advanced LAN/Tailscale toggle allows validated LAN URL
			const onApplyLan = vi.fn();
			render(
				<MasterBridgeSyncPanel
					paired={false}
					isMobileNative={false}
					accountSnapshot={snapshot}
					localBridgeId="br_pc_laptop"
					onApplyLanDirectUrl={onApplyLan}
				/>,
			);

			expect(screen.queryByTestId("master-advanced-lan-url-input")).toBeNull();
			fireEvent.click(screen.getByTestId("master-advanced-lan-toggle"));

			const lanInput = screen.getByTestId(
				"master-advanced-lan-url-input",
			) as HTMLInputElement;
			// Loopback rejected inline
			fireEvent.change(lanInput, {
				target: { value: "http://127.0.0.1:3940" },
			});
			fireEvent.click(screen.getByTestId("master-advanced-lan-apply-btn"));
			expect(screen.getByTestId("master-advanced-lan-error")).toBeTruthy();
			expect(onApplyLan).not.toHaveBeenCalled();

			// Valid Tailscale URL accepted
			fireEvent.change(lanInput, {
				target: { value: "https://home-pc.tail1234.ts.net" },
			});
			fireEvent.click(screen.getByTestId("master-advanced-lan-apply-btn"));
			expect(screen.queryByTestId("master-advanced-lan-error")).toBeNull();
			expect(onApplyLan).toHaveBeenCalledWith(
				"https://home-pc.tail1234.ts.net",
			);
			expect(
				screen
					.getByTestId("master-account-route-badge")
					.getAttribute("data-route-mode"),
			).toBe("http_lan_fastpath");
		});

		it("renders all 4 Connection Path Badges (lan_direct, webrtc_p2p, tailscale_direct, wss_relay_fallback) in ko and en with fallback subtext", async () => {
			const cases: Array<{
				telemetry: DirectUpgradeTelemetry;
				koText: string;
				enText: string;
				toneClass: string;
			}> = [
				{
					telemetry: {
						activePath: "lan_direct",
						directUpgraded: true,
						upgradedAt: 1_796_700_000_000,
						lastProbeMs: 18,
						relayBytesSaved: 24_576,
						directRequests: 12,
						relayFallbackRequests: 1,
					},
					koText: "LAN 직결 (릴레이 0)",
					enText: "LAN Direct (0 Relay)",
					toneClass: "naia-b3-badge--ok",
				},
				{
					telemetry: {
						activePath: "webrtc_p2p",
						directUpgraded: true,
						upgradedAt: 1_796_700_000_100,
						lastProbeMs: 140,
						relayBytesSaved: 1_572_864,
						directRequests: 8,
						relayFallbackRequests: 1,
					},
					koText: "P2P 직결 (WebRTC · 릴레이 0)",
					enText: "P2P Direct (WebRTC · 0 Relay)",
					toneClass: "naia-b3-badge--ok",
				},
				{
					telemetry: {
						activePath: "tailscale_direct",
						directUpgraded: true,
						upgradedAt: 1_796_700_000_200,
						lastProbeMs: 65,
						relayBytesSaved: 4_096,
						directRequests: 3,
						relayFallbackRequests: 1,
					},
					koText: "Tailscale 직결 (릴레이 0)",
					enText: "Tailscale Direct (0 Relay)",
					toneClass: "naia-b3-badge--ok",
				},
				{
					telemetry: {
						activePath: "wss_relay_fallback",
						directUpgraded: false,
						lastProbeMs: 3_000,
						fallbackReason: "symmetric_nat_timeout",
						relayBytesSaved: 0,
						directRequests: 0,
						relayFallbackRequests: 5,
					},
					koText: "WSS 릴레이 폴백",
					enText: "WSS Relay Fallback",
					toneClass: "naia-b3-badge--warn",
				},
			];

			for (const entry of cases) {
				await setLocale("ko");
				const { unmount } = render(
					<MasterBridgeSyncPanel
						paired={false}
						directUpgradeTelemetry={entry.telemetry}
					/>,
				);
				const badgeKo = screen.getByTestId("master-sync-direct-path-badge");
				expect(badgeKo.getAttribute("data-direct-path")).toBe(
					entry.telemetry.activePath,
				);
				expect(badgeKo.className).toContain(entry.toneClass);
				expect(badgeKo.textContent).toContain(entry.koText);

				// Manual LAN/Tailscale URL input stays collapsed by default (0-step UX)
				const details = screen.getByTestId(
					"master-advanced-lan-details",
				) as HTMLDetailsElement;
				expect(details.open).toBe(false);
				expect(screen.queryByTestId("master-advanced-lan-url-input")).toBeNull();

				if (entry.telemetry.activePath === "wss_relay_fallback") {
					const reasonEl = screen.getByTestId(
						"master-sync-direct-fallback-reason",
					);
					expect(reasonEl.textContent).toContain("symmetric_nat_timeout");
					expect(badgeKo.getAttribute("title")).toContain(
						"symmetric_nat_timeout",
					);
				} else {
					expect(
						screen.queryByTestId("master-sync-direct-fallback-reason"),
					).toBeNull();
					expect(
						screen.getByTestId("master-sync-direct-relay-saved"),
					).toBeTruthy();
				}
				unmount();

				await setLocale("en");
				const { unmount: unmountEn } = render(
					<MasterBridgeSyncPanel
						paired={false}
						directUpgradeTelemetry={entry.telemetry}
					/>,
				);
				const badgeEn = screen.getByTestId("master-sync-direct-path-badge");
				expect(badgeEn.textContent).toContain(entry.enText);
				unmountEn();
			}

			// Secret-looking fallbackReason must be stripped before rendering
			await setLocale("en");
			render(
				<MasterBridgeSyncPanel
					paired={false}
					directUpgradeTelemetry={{
						activePath: "wss_relay_fallback",
						directUpgraded: false,
						fallbackReason: "Bearer super_secret_token_xyz",
						relayBytesSaved: 0,
						directRequests: 0,
						relayFallbackRequests: 1,
					}}
				/>,
			);
			expect(
				screen.getByTestId("master-bridge-sync-panel").textContent,
			).not.toContain("super_secret_token_xyz");
		});

		it("auto-discovers Master Bridge on mount, deduplicates onMasterResolved, supports manual refresh, promotes with callback, and never leaks accountToken", async () => {
			await setLocale("en");
			const secretToken = "gw_secret_acct_tok_9876543210";
			let epoch = 1;
			const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				expect((init?.headers as Record<string, string>)?.Authorization).toBe(
					`Bearer ${secretToken}`,
				);
				if (url.endsWith("/v1/account/master-bridge") && init?.method === "GET") {
					return new Response(
						JSON.stringify({
							accountId: "acct_auto_01",
							masterBridgeId: "pc-master-home",
							masterEpoch: epoch,
							leaseUntil: 1_796_700_000_000,
							relayUrl: "wss://api.naia.land",
							bridges: [
								{
									bridgeId: "pc-master-home",
									deviceName: "PC Bazzite AI",
									platform: "linux",
									role: "master",
									online: true,
								},
								{
									bridgeId: "leegom-2070",
									deviceName: "Leegom RTX 2070",
									platform: "win32",
									role: "standby",
									online: true,
								},
							],
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (
					url.endsWith("/v1/account/master-bridge/promote") &&
					init?.method === "POST"
				) {
					epoch += 1;
					return new Response(
						JSON.stringify({
							ok: true,
							accountId: "acct_auto_01",
							masterBridgeId: "leegom-2070",
							masterEpoch: epoch,
							leaseUntil: 1_796_700_060_000,
							relayUrl: "wss://api.naia.land",
							bridges: [
								{
									bridgeId: "pc-master-home",
									deviceName: "PC Bazzite AI",
									platform: "linux",
									role: "standby",
									online: true,
								},
								{
									bridgeId: "leegom-2070",
									deviceName: "Leegom RTX 2070",
									platform: "win32",
									role: "master",
									online: true,
								},
							],
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(JSON.stringify({ error: "not_found" }), {
					status: 404,
				});
			}) as unknown as typeof fetch;

			const { AccountMasterDiscoveryClient } = await import(
				"../../lib/web-runtime/account-master-discovery"
			);
			const discoveryClient = new AccountMasterDiscoveryClient({
				fetchImpl: fetchMock,
				defaultBaseUrl: "https://api-dev.naia.land",
			});
			const onMasterResolved = vi.fn();

			const { container } = render(
				<MasterBridgeSyncPanel
					paired={false}
					discoveryClient={discoveryClient}
					accountToken={secretToken}
					accountApiBaseUrl="https://api-dev.naia.land"
					localBridgeId="leegom-2070"
					onMasterResolved={onMasterResolved}
				/>,
			);

			await waitFor(() => {
				expect(
					screen
						.getByTestId("master-account-bridge-role-pc-master-home")
						.getAttribute("data-role"),
				).toBe("master");
			});
			expect(onMasterResolved).toHaveBeenCalledTimes(1);
			expect(onMasterResolved).toHaveBeenCalledWith({
				bridgeId: "pc-master-home",
				relayUrl: "wss://api.naia.land",
				masterEpoch: 1,
				deviceName: "PC Bazzite AI",
			});

			// Manual refresh returning identical epoch must be deduplicated
			fireEvent.click(screen.getByTestId("master-account-refresh-btn"));
			await waitFor(() => {
				expect(fetchMock).toHaveBeenCalledTimes(2);
			});
			expect(onMasterResolved).toHaveBeenCalledTimes(1);

			// 1-click promotion returning updated AccountMasterSnapshot invokes onMasterResolved again
			fireEvent.click(screen.getByTestId("master-promote-this-pc-btn"));
			await waitFor(() => {
				expect(onMasterResolved).toHaveBeenCalledTimes(2);
			});
			expect(onMasterResolved).toHaveBeenLastCalledWith({
				bridgeId: "leegom-2070",
				relayUrl: "wss://api.naia.land",
				masterEpoch: 2,
				deviceName: "Leegom RTX 2070",
			});

			// Token must NEVER appear anywhere in rendered DOM HTML/attributes/text
			expect(container.innerHTML).not.toContain(secretToken);
		});

		it("handles 404 and offline failures during auto-discovery gracefully without retry spam", async () => {
			await setLocale("en");
			const secretToken = "gw_secret_offline_tok_123456";
			const fetchMock = vi.fn(async () => {
				return new Response(JSON.stringify({ error: "not_found" }), {
					status: 404,
					headers: { "Content-Type": "application/json" },
				});
			}) as unknown as typeof fetch;

			const { AccountMasterDiscoveryClient } = await import(
				"../../lib/web-runtime/account-master-discovery"
			);
			const discoveryClient = new AccountMasterDiscoveryClient({
				fetchImpl: fetchMock,
				defaultBaseUrl: "https://api-dev.naia.land",
			});
			const onMasterResolved = vi.fn();

			const { container } = render(
				<MasterBridgeSyncPanel
					paired={false}
					discoveryClient={discoveryClient}
					accountToken={secretToken}
					accountApiBaseUrl="https://api-dev.naia.land"
					onMasterResolved={onMasterResolved}
				/>,
			);

			await waitFor(() => {
				expect(screen.getByTestId("master-account-discovery-hint")).toBeTruthy();
			});
			await new Promise((resolve) => setTimeout(resolve, 40));

			// Only 1 discovery attempt (no infinite retry loop)
			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(onMasterResolved).not.toHaveBeenCalled();
			expect(container.innerHTML).not.toContain(secretToken);
			// Advanced LAN toggle remains usable and collapsed by default
			const details = screen.getByTestId(
				"master-advanced-lan-details",
			) as HTMLDetailsElement;
			expect(details.open).toBe(false);
		});

		it("passes AbortSignal to onPromoteThisPc handlers with default second parameter (length === 1) and aborts on unmount", async () => {
			await setLocale("en");
			const snapshot: AccountMasterSnapshot = {
				accountId: "acct_abort_01",
				masterBridgeId: "br_pc_home",
				masterEpoch: 5,
				leaseUntil: 1_796_600_000_000,
				relayUrl: "wss://api.naia.land",
				bridges: [
					{
						bridgeId: "br_pc_home",
						deviceName: "Home PC",
						platform: "linux",
						role: "master",
						online: true,
					},
					{
						bridgeId: "br_pc_office",
						deviceName: "Office PC",
						platform: "win32",
						role: "standby",
						online: true,
					},
				],
			};

			let receivedBridgeId: string | undefined;
			let receivedSignal: AbortSignal | undefined;
			const onPromoteDefaultParam = (
				bridgeId: string,
				options: { signal?: AbortSignal } = {},
			): Promise<AccountMasterSnapshot | null> => {
				receivedBridgeId = bridgeId;
				receivedSignal = options.signal;
				return new Promise(() => {
					// Keep in-flight until unmount aborts the controller
				});
			};
			expect(onPromoteDefaultParam.length).toBe(1);

			const { unmount } = render(
				<MasterBridgeSyncPanel
					paired={false}
					accountSnapshot={snapshot}
					localBridgeId="br_pc_office"
					onPromoteThisPc={onPromoteDefaultParam}
				/>,
			);

			fireEvent.click(screen.getByTestId("master-promote-this-pc-btn"));

			await waitFor(() => {
				expect(receivedBridgeId).toBe("br_pc_office");
				expect(receivedSignal).toBeInstanceOf(AbortSignal);
			});
			expect(receivedSignal?.aborted).toBe(false);

			unmount();
			expect(receivedSignal?.aborted).toBe(true);
		});

		it("R11 r1 Blocker #2: account switch clears in-flight syncBusy and devicesBusy immediately and fences stale resolutions", async () => {
			await setLocale("en");
			let resolvePull:
				| ((val: {
						status: "synced";
						stateRev: number;
						updatedAt: string;
						cachedAt: string;
				  }) => void)
				| null = null;
			let resolveDevices:
				| ((
						val: Array<{
							tokenId: string;
							deviceName: string;
							platform: string;
							lastSeenAt: string;
							revoked: boolean;
						}>,
				  ) => void)
				| null = null;

			const syncClient = {
				getCachedState: () => null,
				getStatus: () => "idle" as const,
				pullSnapshot: vi.fn(
					() =>
						new Promise<{
							status: "synced";
							stateRev: number;
							updatedAt: string;
							cachedAt: string;
						}>((resolve) => {
							resolvePull = resolve;
						}),
				),
				listPairedDevices: vi.fn(
					() =>
						new Promise<
							Array<{
								tokenId: string;
								deviceName: string;
								platform: string;
								lastSeenAt: string;
								revoked: boolean;
							}>
						>((resolve) => {
							resolveDevices = resolve;
						}),
				),
				revokePairedDevice: vi.fn(async () => ({ revoked: true })),
			} as unknown as MasterBridgeSyncClient;

			const bridgeConfig = {
				transportMode: "http" as const,
				baseUrl: "http://127.0.0.1:4111",
				adapter: "agy",
				persistToken: true,
			};

			const { rerender } = render(
				<MasterBridgeSyncPanel
					paired={true}
					autoLoadDevices={false}
					syncClient={syncClient}
					bridgeConfig={bridgeConfig}
					accountToken="tok_acct_a"
					accountApiBaseUrl="https://api-dev.naia.land"
				/>,
			);

			const syncBtn = screen.getByTestId(
				"master-sync-now-btn",
			) as HTMLButtonElement;
			const refreshDevicesBtn = screen.getByTestId(
				"master-sync-refresh-devices-btn",
			) as HTMLButtonElement;
			expect(syncBtn.disabled).toBe(false);
			expect(refreshDevicesBtn.disabled).toBe(false);

			// Start in-flight pullSnapshot and listPairedDevices
			fireEvent.click(syncBtn);
			fireEvent.click(refreshDevicesBtn);

			await waitFor(() => {
				expect(syncBtn.disabled).toBe(true);
				expect(refreshDevicesBtn.disabled).toBe(true);
				expect(resolvePull).not.toBeNull();
				expect(resolveDevices).not.toBeNull();
			});

			// Switch accountToken while bridgeConfig remains identical
			rerender(
				<MasterBridgeSyncPanel
					paired={true}
					autoLoadDevices={false}
					syncClient={syncClient}
					bridgeConfig={bridgeConfig}
					accountToken="tok_acct_b"
					accountApiBaseUrl="https://api-dev.naia.land"
				/>,
			);

			// Both controls must immediately clear busy/disabled state
			await waitFor(() => {
				expect(syncBtn.disabled).toBe(false);
				expect(refreshDevicesBtn.disabled).toBe(false);
			});

			// Resolving stale pre-switch requests later must NOT overwrite state or re-enable busy
			resolvePull!({
				status: "synced",
				stateRev: 99,
				updatedAt: "2026-12-30T00:00:00Z",
				cachedAt: "2026-12-30T00:00:00Z",
			});
			resolveDevices!([
				{
					tokenId: "tok_stale_dev",
					deviceName: "Stale PC",
					platform: "linux",
					lastSeenAt: "2026-12-30T00:00:00Z",
					revoked: false,
				},
			]);
			await new Promise((r) => setTimeout(r, 30));

			expect(syncBtn.disabled).toBe(false);
			expect(refreshDevicesBtn.disabled).toBe(false);
			expect(screen.getByTestId("master-sync-state-rev").textContent).not.toContain(
				"99",
			);
			expect(screen.queryByTestId("master-sync-device-tok_stale_dev")).toBeNull();
		});

		it("R13-fix1: delayed Sync Now response from Bridge A cannot overwrite Bridge B rev:20 in persistent localStorage cache or UI", async () => {
			localStorage.clear();
			const bridgeId = "br_master_sync_race";
			const sharedCache = new MasterStateLocalCache(localStorage);

			let resolvePullA!: (res: MasterBridgeRpcResponse) => void;
			let pullACalled = false;

			const transportA: MasterBridgeRpcTransport = {
				async request(
					req: MasterBridgeRpcRequest,
				): Promise<MasterBridgeRpcResponse> {
					if (req.method === "GET" && req.path === "/v1/master-state/devices") {
						return { status: 200, body: { devices: [] } };
					}
					if (
						req.method === "GET" &&
						req.path.startsWith("/v1/master-state/snapshot")
					) {
						pullACalled = true;
						return new Promise<MasterBridgeRpcResponse>((resolve) => {
							resolvePullA = resolve;
						});
					}
					return { status: 404, body: { error: "not_found" } };
				},
			};

			const transportB: MasterBridgeRpcTransport = {
				async request(
					req: MasterBridgeRpcRequest,
				): Promise<MasterBridgeRpcResponse> {
					if (req.method === "GET" && req.path === "/v1/master-state/devices") {
						return { status: 200, body: { devices: [] } };
					}
					if (
						req.method === "GET" &&
						req.path.startsWith("/v1/master-state/snapshot")
					) {
						return {
							status: 200,
							body: {
								protocolVersion: 1,
								schemaVersion: 1,
								bridgeId,
								masterEpoch: 2,
								stateRev: 20,
								unchanged: false,
								data: { settings: { locale: "ko" } },
								updatedAt: "2026-12-30T05:00:00.000Z",
							},
						};
					}
					return { status: 404, body: { error: "not_found" } };
				},
			};

			const clientA = new MasterBridgeSyncClient({
				transport: transportA,
				bridgeId,
				deviceId: "dev-pc-a",
				cache: sharedCache,
			});
			const clientB = new MasterBridgeSyncClient({
				transport: transportB,
				bridgeId,
				deviceId: "dev-pc-b",
				cache: sharedCache,
			});

			const { rerender } = render(
				<MasterBridgeSyncPanel
					paired={true}
					syncClient={clientA}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:43001",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
						bridgeId,
					}}
				/>,
			);

			const syncBtnA = screen.getByTestId(
				"master-sync-now-btn",
			) as HTMLButtonElement;
			await waitFor(() => expect(syncBtnA.disabled).toBe(false));

			// Click Sync Now on Bridge A (pullSnapshot rev:5 held in flight)
			fireEvent.click(syncBtnA);
			await waitFor(() => expect(pullACalled).toBe(true));

			// While Bridge A's Sync Now is in flight, switch panel to Bridge B
			rerender(
				<MasterBridgeSyncPanel
					paired={true}
					syncClient={clientB}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:43002",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
						bridgeId,
					}}
				/>,
			);

			const syncBtnB = screen.getByTestId(
				"master-sync-now-btn",
			) as HTMLButtonElement;
			await waitFor(() => expect(syncBtnB.disabled).toBe(false));

			// Sync Bridge B -> commits rev:20 into persistent localStorage cache and UI
			fireEvent.click(syncBtnB);
			await waitFor(() => {
				expect(
					screen.getByTestId("master-sync-state-rev").textContent,
				).toContain("20");
			});
			expect(sharedCache.read(bridgeId)?.stateRev).toBe(20);

			// Now resolve Bridge A's delayed Sync Now response (rev:5) and flush microtasks
			resolvePullA({
				status: 200,
				body: {
					protocolVersion: 1,
					schemaVersion: 1,
					bridgeId,
					masterEpoch: 1,
					stateRev: 5,
					unchanged: false,
					data: { settings: { locale: "en" } },
					updatedAt: "2026-12-30T04:00:00.000Z",
				},
			});
			await new Promise((r) => setTimeout(r, 30));

			// Persistent localStorage Master cache MUST still hold rev:20 (NOT rolled back to rev:5)
			const rawCached = localStorage.getItem(sharedCache.keyFor(bridgeId));
			expect(rawCached).not.toBeNull();
			expect(JSON.parse(rawCached!).stateRev).toBe(20);
			expect(sharedCache.read(bridgeId)?.stateRev).toBe(20);

			// Panel UI MUST still display Bridge B (rev:20), not stale rev:5
			const revText = screen.getByTestId("master-sync-state-rev").textContent ?? "";
			expect(revText).toContain("20");
			expect(revText).not.toContain("5");
			expect(syncBtnB).not.toBeDisabled();
		});

		it("R21 B2: switching from local br_A to relay br_B while localBridgeId stays br_A never aliases br_A -> br_B and preserves br_A offline cache", async () => {
			localStorage.clear();
			const cache = new MasterStateLocalCache(localStorage);
			cache.write({
				bridgeId: "br_A",
				masterEpoch: 1,
				stateRev: 3,
				domains: { settings: { theme: "local-a-theme" } },
				updatedAt: "2026-12-30T03:00:00.000Z",
				cachedAt: "2026-12-30T03:00:00.000Z",
			});
			cache.write({
				bridgeId: "br_B",
				masterEpoch: 2,
				stateRev: 9,
				domains: { settings: { theme: "relay-b-theme" } },
				updatedAt: "2026-12-30T09:00:00.000Z",
				cachedAt: "2026-12-30T09:00:00.000Z",
			});

			const offlineFetch = vi.fn(async () => {
				throw new TypeError("offline");
			});

			// 1. Mount local br_A (rev 3)
			const { rerender, unmount } = render(
				<MasterBridgeSyncPanel
					paired={true}
					localBridgeId="br_A"
					fetchImpl={offlineFetch as unknown as typeof fetch}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:43101",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
						bridgeId: "br_A",
						embeddedSidecar: true,
					}}
				/>,
			);
			expect(
				screen.getByTestId("master-sync-state-rev").textContent ?? "",
			).toContain("3");

			// 2. Switch active target to relay br_B while localBridgeId prop stays br_A
			rerender(
				<MasterBridgeSyncPanel
					paired={true}
					localBridgeId="br_A"
					fetchImpl={offlineFetch as unknown as typeof fetch}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:43101",
						adapter: "agy",
						persistToken: true,
						transportMode: "relay",
						relayUrl: "wss://relay.example.test",
						bridgeId: "br_B",
					}}
				/>,
			);
			await waitFor(() => {
				expect(
					screen.getByTestId("master-sync-state-rev").textContent ?? "",
				).toContain("9");
			});
			expect(cache.readCanonicalBridgeId("br_A")).toBeNull();

			// 3. Remount local br_A offline -> must display rev 3 and br_A's cached settings (NOT br_B's rev 9)
			unmount();
			render(
				<MasterBridgeSyncPanel
					paired={true}
					localBridgeId="br_A"
					fetchImpl={offlineFetch as unknown as typeof fetch}
					bridgeConfig={{
						baseUrl: "http://127.0.0.1:43101",
						adapter: "agy",
						persistToken: true,
						transportMode: "http",
						bridgeId: "br_A",
						embeddedSidecar: true,
					}}
				/>,
			);
			expect(
				screen.getByTestId("master-sync-state-rev").textContent ?? "",
			).toContain("3");
			expect(cache.read("br_A")?.domains).toEqual({
				settings: { theme: "local-a-theme" },
			});
			expect(cache.readCanonicalBridgeId("br_A")).toBeNull();
		});
	});

	describe("MultimodalAttachmentBar", () => {
		it("renders image thumbnail, video chip, and document chip with formatted sizes and remove action", async () => {
			const createUrlSpy = vi.fn(() => "blob:mock-image-preview");
			const revokeUrlSpy = vi.fn();
			Object.defineProperty(URL, "createObjectURL", {
				value: createUrlSpy,
				configurable: true,
				writable: true,
			});
			Object.defineProperty(URL, "revokeObjectURL", {
				value: revokeUrlSpy,
				configurable: true,
				writable: true,
			});

			let current: PendingMultimodalAttachment[] = [];
			const onAdd = vi.fn((added: PendingMultimodalAttachment[]) => {
				current = [...current, ...added];
			});
			const onRemove = vi.fn((id: string) => {
				current = current.filter((item) => item.id !== id);
			});

			const { rerender } = render(
				<MultimodalAttachmentBar
					attachments={current}
					onAddAttachments={onAdd}
					onRemoveAttachment={onRemove}
				/>,
			);

			const input = screen.getByTestId(
				"multimodal-attachment-input",
			) as HTMLInputElement;
			const imgFile = makeFileWithSize(
				"photo.png",
				new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
				"image/png",
			);
			const videoFile = makeFileWithSize(
				"demo.mp4",
				new Uint8Array(2048),
				"video/mp4",
			);
			const docFile = makeFileWithSize(
				"notes.pdf",
				new Uint8Array(4096),
				"application/pdf",
			);

			fireEvent.change(input, {
				target: { files: [imgFile, videoFile, docFile] },
			});

			await waitFor(() => {
				expect(onAdd).toHaveBeenCalledTimes(1);
			});
			expect(current).toHaveLength(3);

			rerender(
				<MultimodalAttachmentBar
					attachments={current}
					onAddAttachments={onAdd}
					onRemoveAttachment={onRemove}
				/>,
			);

			const imgItem = current.find((a) => a.kind === "image")!;
			const videoItem = current.find((a) => a.kind === "video")!;
			const docItem = current.find((a) => a.kind === "file")!;

			expect(
				(screen.getByTestId(`multimodal-thumb-${imgItem.id}`) as HTMLImageElement)
					.src,
			).toBe("blob:mock-image-preview");
			expect(
				screen
					.getByTestId(`multimodal-chip-${videoItem.id}`)
					.getAttribute("data-attachment-kind"),
			).toBe("video");
			expect(
				screen.getByTestId(`multimodal-chip-${docItem.id}`).textContent,
			).toContain("notes.pdf");
			expect(
				screen.getByTestId(`multimodal-chip-${docItem.id}`).textContent,
			).toContain(formatAttachmentSize(4096));

			// Remove image item
			fireEvent.click(screen.getByTestId(`multimodal-remove-${imgItem.id}`));
			expect(onRemove).toHaveBeenCalledWith(imgItem.id);
			expect(revokeUrlSpy).toHaveBeenCalledWith("blob:mock-image-preview");
		});

		it("blocks dangerous double-extension (.exe.png) and oversized payloads with inline alert", async () => {
			const onAdd = vi.fn();
			const onRemove = vi.fn();

			render(
				<MultimodalAttachmentBar
					attachments={[]}
					transportMode="relay"
					onAddAttachments={onAdd}
					onRemoveAttachment={onRemove}
				/>,
			);

			const input = screen.getByTestId(
				"multimodal-attachment-input",
			) as HTMLInputElement;

			// 1. Disallowed double extension
			const dangerousFile = makeFileWithSize(
				"payload.exe.png",
				new Uint8Array([1, 2, 3]),
				"image/png",
			);
			fireEvent.change(input, { target: { files: [dangerousFile] } });

			await waitFor(() => {
				expect(screen.getByTestId("multimodal-attachment-error")).toBeTruthy();
			});
			expect(onAdd).not.toHaveBeenCalled();
			expect(
				screen.getByTestId("multimodal-attachment-error").getAttribute("role"),
			).toBe("alert");
			expect(
				screen.getByTestId("multimodal-attachment-error").textContent,
			).toContain("payload.exe.png");

			// Dismiss error
			fireEvent.click(screen.getByTestId("multimodal-error-dismiss-btn"));
			expect(screen.queryByTestId("multimodal-attachment-error")).toBeNull();

			// 2. Oversized file exceeding 16MB WSS relay limit
			const hugeFile = makeFileWithSize(
				"large-video.mp4",
				new Uint8Array([1, 2, 3]),
				"video/mp4",
				20 * 1024 * 1024,
			);
			fireEvent.change(input, { target: { files: [hugeFile] } });

			await waitFor(() => {
				expect(screen.getByTestId("multimodal-attachment-error")).toBeTruthy();
			});
			expect(onAdd).not.toHaveBeenCalled();
			expect(
				screen.getByTestId("multimodal-attachment-error").textContent,
			).toContain("large-video.mp4");
		});
	});

	describe("Locale Parity (14 locales)", () => {
		const LOCALES: readonly Locale[] = [
			"ko",
			"en",
			"ja",
			"zh",
			"fr",
			"de",
			"ru",
			"es",
			"ar",
			"hi",
			"bn",
			"pt",
			"id",
			"vi",
		];
		const B3_KEYS = [
			"settings.vision.unconfiguredGuidance",
			"settings.visionSlot.title",
			"settings.visionSlot.autoLinkedModel",
			"settings.visionSlot.providerLabel",
			"settings.visionSlot.modelLabel",
			"settings.visionSlot.clear",
			"masterBridgeSync.title",
			"masterBridgeSync.modeLocalHttp",
			"masterBridgeSync.modeRemoteWss",
			"masterBridgeSync.statusSynced",
			"masterBridgeSync.statusOfflineCached",
			"masterBridgeSync.statusMasterFenced",
			"masterBridgeSync.statusVersionMismatch",
			"masterBridgeSync.statusConflict",
			"masterBridgeSync.syncNow",
			"masterBridgeSync.revoke",
			"masterBridgeSync.accountBridgesTitle",
			"masterBridgeSync.accountBridgesEmpty",
			"masterBridgeSync.roleMaster",
			"masterBridgeSync.roleStandby",
			"masterBridgeSync.statusOnline",
			"masterBridgeSync.statusOffline",
			"masterBridgeSync.thisPcTag",
			"masterBridgeSync.promoteThisPc",
			"masterBridgeSync.promotingThisPc",
			"masterBridgeSync.promoteBridge",
			"masterBridgeSync.promoteFailed",
			"masterBridgeSync.thisPcIsMaster",
			"masterBridgeSync.masterEpochLabel",
			"masterBridgeSync.mobileAutoConnectBadge",
			"masterBridgeSync.mobileAutoConnectDesc",
			"masterBridgeSync.routePcLocal",
			"masterBridgeSync.routeAutoRelay",
			"masterBridgeSync.routeLanFastPath",
			"masterBridgeSync.routeNoMaster",
			"masterBridgeSync.advancedLanToggle",
			"masterBridgeSync.advancedLanHint",
			"masterBridgeSync.advancedLanMobileNote",
			"masterBridgeSync.advancedLanUrlLabel",
			"masterBridgeSync.advancedLanApply",
			"masterBridgeSync.advancedLanClear",
			"masterBridgeSync.advancedLanInvalidUrl",
			"masterBridgeSync.directPathLabel",
			"masterBridgeSync.directPathLan",
			"masterBridgeSync.directPathWebRtc",
			"masterBridgeSync.directPathTailscale",
			"masterBridgeSync.directPathWssFallback",
			"masterBridgeSync.directPathFallbackReason",
			"masterBridgeSync.directPathRelaySaved",
			"multimodalAttachment.attachButton",
			"multimodalAttachment.errorTooLarge",
			"multimodalAttachment.errorBlockedExt",
			"localBridge.mobileRemoteWssRequired",
		] as const;

		it("every new B3 key exists and is non-empty across all 14 locales", async () => {
			for (const locale of LOCALES) {
				const mod = (await import(`../../lib/locales/${locale}.ts`)) as {
					default: Record<string, string | undefined>;
				};
				const table =
					locale === "en"
						? {
								...mod.default,
								...(
									(await import("../../lib/locales/parity-en")) as {
										default: Record<string, string | undefined>;
									}
								).default,
							}
						: mod.default;
				for (const key of B3_KEYS) {
					expect(table[key], `${locale} missing ${key}`).toBeTruthy();
				}
			}
		});
	});

	it("R22 Fix3 (Astra NB3): clears stale cached revision and last-sync metadata on sync error after canonical bridge identity switch", async () => {
		setLocale("en");
		const storage = createMemoryStorage();
		const cache = new MasterStateLocalCache(storage);
		cache.write({
			bridgeId: "br_old",
			masterEpoch: 1,
			stateRev: 42,
			domains: { settings: { theme: "old-theme" } },
			updatedAt: "2026-12-30T08:00:00Z",
			cachedAt: "2026-12-30T08:00:00Z",
		});
		cache.writeCanonicalBridgeId("target:http|http://127.0.0.1:47111", "br_old");

		let snapshotCall = 0;
		const transport: MasterBridgeRpcTransport = {
			targetKey: "http|http://127.0.0.1:47111",
			async request(req: MasterBridgeRpcRequest): Promise<MasterBridgeRpcResponse> {
				if (req.path.startsWith("/v1/master-state/meta")) {
					return {
						status: 200,
						body: {
							protocolVersion: 1,
							schemaVersion: 1,
							bridgeId: "br_new",
							role: "master",
							masterEpoch: 2,
							stateRev: 42,
							domains: {},
							updatedAt: "2026-12-30T09:00:00Z",
						},
					};
				}
				if (req.path.startsWith("/v1/master-state/snapshot")) {
					snapshotCall += 1;
					if (snapshotCall === 1) {
						return {
							status: 200,
							body: {
								protocolVersion: 1,
								schemaVersion: 1,
								bridgeId: "br_new",
								masterEpoch: 2,
								stateRev: 42,
								unchanged: true,
								updatedAt: "2026-12-30T09:00:00Z",
							},
						};
					}
					throw new Error("ECONNRESET forceFull retry failed");
				}
				return { status: 200, body: { devices: [] } };
			},
		};

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId: "local-master-bridge",
			deviceId: "dev-nb3",
			storage,
		});

		render(
			<MasterBridgeSyncPanel
				paired={true}
				syncClient={client}
				autoLoadDevices={false}
			/>,
		);

		// Initially displays br_old's cached revision v42
		expect(screen.getByText(/v42/)).toBeDefined();

		fireEvent.click(screen.getByTestId("master-sync-now-btn"));

		await waitFor(() => {
			expect(screen.queryByText(/v42/)).toBeNull();
			expect(screen.getByTestId("master-sync-error")).toBeDefined();
		});
	});

	it("R23 Fix2 (Astra NB1): transitions sync status badge from synced to offline_cached on generic sync error when cached record exists", async () => {
		setLocale("en");
		const storage = createMemoryStorage();
		const cache = new MasterStateLocalCache(storage);
		cache.write({
			bridgeId: "br_B",
			masterEpoch: 1,
			stateRev: 9,
			domains: { settings: { theme: "bridge-b" } },
			updatedAt: "2026-12-30T07:00:00Z",
			cachedAt: "2026-12-30T07:00:00Z",
		});

		let phase: "sync_a" | "fail_b" = "sync_a";
		let failBSnapshotCalls = 0;
		let deviceListCalls = 0;
		let resolveDelayedBridgeADevices: ((res: MasterBridgeRpcResponse) => void) | null = null;
		let resolveForceFullRetryB: ((res: MasterBridgeRpcResponse) => void) | null = null;
		const transport: MasterBridgeRpcTransport = {
			targetKey: "http|http://127.0.0.1:47222",
			async request(req: MasterBridgeRpcRequest): Promise<MasterBridgeRpcResponse> {
				if (req.path.startsWith("/v1/master-state/meta")) {
					if (phase === "sync_a") {
						return {
							status: 200,
							body: {
								protocolVersion: 1,
								schemaVersion: 1,
								bridgeId: "br_A",
								role: "master",
								masterEpoch: 2,
								stateRev: 42,
								domains: {},
								updatedAt: "2026-12-30T09:00:00Z",
							},
						};
					}
					return {
						status: 200,
						body: {
							protocolVersion: 1,
							schemaVersion: 1,
							bridgeId: "br_B",
							role: "master",
							masterEpoch: 3,
							stateRev: 42,
							domains: {},
							updatedAt: "2026-12-30T10:00:00Z",
						},
					};
				}
				if (req.path.startsWith("/v1/master-state/snapshot")) {
					if (phase === "sync_a") {
						return {
							status: 200,
							body: {
								protocolVersion: 1,
								schemaVersion: 1,
								bridgeId: "br_A",
								masterEpoch: 2,
								stateRev: 42,
								domains: { settings: { theme: "bridge-a" } },
								updatedAt: "2026-12-30T09:00:00Z",
							},
						};
					}
					failBSnapshotCalls += 1;
					if (failBSnapshotCalls === 1) {
						return {
							status: 200,
							body: {
								protocolVersion: 1,
								schemaVersion: 1,
								bridgeId: "br_B",
								masterEpoch: 3,
								stateRev: 42,
								unchanged: true,
								updatedAt: "2026-12-30T10:00:00Z",
							},
						};
					}
					return await new Promise<MasterBridgeRpcResponse>((resolve) => {
						resolveForceFullRetryB = resolve;
					});
				}
				if (req.path.startsWith("/v1/master-state/devices")) {
					deviceListCalls += 1;
					if (deviceListCalls === 1) {
						return {
							status: 200,
							body: {
								devices: [
									{
										tokenId: "tok-a1",
										deviceName: "Bridge A Laptop",
										platform: "web",
										lastSeenAt: "2026-12-30T09:00:00Z",
										revoked: false,
									},
								],
							},
						};
					}
					return await new Promise<MasterBridgeRpcResponse>((resolve) => {
						resolveDelayedBridgeADevices = resolve;
					});
				}
				return { status: 200, body: { devices: [] } };
			},
		};

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId: "local-master-bridge",
			deviceId: "dev-r23-nb1",
			storage,
		});

		render(
			<MasterBridgeSyncPanel
				paired={true}
				syncClient={client}
				autoLoadDevices={false}
			/>,
		);

		// First sync succeeds against br_A at v42 -> status badge is "synced" and Bridge A's device appears
		fireEvent.click(screen.getByTestId("master-sync-now-btn"));
		await waitFor(() => {
			expect(
				screen
					.getByTestId("master-sync-status-badge")
					.getAttribute("data-sync-status"),
			).toBe("synced");
			expect(screen.getByText("Bridge A Laptop")).toBeDefined();
		});
		expect(screen.getByTestId("master-sync-state-rev").textContent).toContain(
			"v42",
		);
		expect(
			(screen.getByTestId("master-sync-revoke-tok-a1") as HTMLButtonElement)
				.disabled,
		).toBe(false);

		// Start an in-flight delayed listPairedDevices() request for Bridge A
		fireEvent.click(screen.getByTestId("master-sync-refresh-devices-btn"));
		await waitFor(() => {
			expect(resolveDelayedBridgeADevices).not.toBeNull();
		});

		// Second sync switches to br_B (unchanged:true), then holds forced forceFull retry pending
		phase = "fail_b";
		fireEvent.click(screen.getByTestId("master-sync-now-btn"));

		// Even WHILE the forced forceFull retry is still unresolved, Bridge A's device and Revoke button
		// must ALREADY be cleared the instant canonical bridge identity shifts to br_B
		await waitFor(() => {
			expect(resolveForceFullRetryB).not.toBeNull();
			expect(screen.queryByText("Bridge A Laptop")).toBeNull();
			expect(screen.queryByTestId("master-sync-revoke-tok-a1")).toBeNull();
		});

		// Now fail the deferred forceFull retry with HTTP 500
		resolveForceFullRetryB!({
			status: 500,
			body: { error: "internal_error" },
		});

		await waitFor(() => {
			expect(
				screen
					.getByTestId("master-sync-status-badge")
					.getAttribute("data-sync-status"),
			).toBe("offline_cached");
			expect(screen.getByTestId("master-sync-state-rev").textContent).toContain(
				"v9",
			);
			expect(screen.getByTestId("master-sync-error")).toBeDefined();
			expect(screen.queryByText("Bridge A Laptop")).toBeNull();
			expect(screen.queryByTestId("master-sync-revoke-tok-a1")).toBeNull();
		});

		// Resolving the delayed Bridge A device response afterwards must NOT re-populate Bridge A's devices
		resolveDelayedBridgeADevices!({
			status: 200,
			body: {
				devices: [
					{
						tokenId: "tok-a1",
						deviceName: "Bridge A Laptop",
						platform: "web",
						lastSeenAt: "2026-12-30T09:05:00Z",
						revoked: false,
					},
				],
			},
		});
		await new Promise((r) => setTimeout(r, 30));
		expect(screen.queryByText("Bridge A Laptop")).toBeNull();
		expect(screen.queryByTestId("master-sync-revoke-tok-a1")).toBeNull();
	});

	it("R25 Astra B3: clears Bridge A devices immediately across React MasterBridgeSyncClient reconstruction and never revokes on br_B", async () => {
		const httpUrl = "http://127.0.0.1:44950";
		const targetKey = `http|${httpUrl}`;
		setLocalBridgeToken("tok_r25_b3", true, targetKey);

		let serverBridgeId = "br_A";
		const revokePaths: string[] = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/v1/master-state/devices/") && url.endsWith("/revoke")) {
				revokePaths.push(url);
				return new Response(JSON.stringify({ ok: true, revoked: true }), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			if (url.includes("/v1/master-state/snapshot")) {
				return new Response(
					JSON.stringify({
						protocolVersion: 1,
						schemaVersion: 1,
						bridgeId: serverBridgeId,
						masterEpoch: serverBridgeId === "br_A" ? 1 : 2,
						stateRev: serverBridgeId === "br_A" ? 10 : 20,
						updatedAt: "2026-12-30T11:00:00Z",
						domains: { settings: {}, memory: {}, conversations: {}, apps: {} },
					}),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			}
			if (url.includes("/v1/master-state/devices")) {
				return new Response(
					JSON.stringify({
						devices:
							serverBridgeId === "br_A"
								? [
										{
											tokenId: "tok-a-only",
											deviceName: "Bridge A Device",
											platform: "web",
											lastSeenAt: "2026-12-30T10:00:00Z",
											revoked: false,
										},
									]
								: [],
					}),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			}
			return new Response(JSON.stringify({ ok: true }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		});

		const baseCfg = {
			baseUrl: httpUrl,
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
			embeddedSidecar: false,
		};

		const { rerender } = render(
			<MasterBridgeSyncPanel
				paired={true}
				bridgeConfig={baseCfg}
				fetchImpl={fetchImpl as unknown as typeof fetch}
				autoLoadDevices={false}
			/>,
		);

		// Sync against external HTTP bridge reporting canonical identity br_A
		fireEvent.click(screen.getByTestId("master-sync-now-btn"));
		await waitFor(() => {
			expect(screen.getByText("Bridge A Device")).toBeDefined();
			expect(screen.getByTestId("master-sync-revoke-tok-a-only")).toBeDefined();
		});

		// Simulated server behind same HTTP URL switches canonical identity to br_B
		serverBridgeId = "br_B";
		// Simulate background routing sync discovering br_B and updating the target-scoped canonical alias in storage
		new MasterStateLocalCache().writeCanonicalBridgeId(
			`target:${targetKey}`,
			"br_B",
		);

		// Trigger adapter change so React reconstructs MasterBridgeSyncClient (which resolves canonical ID br_B)
		rerender(
			<MasterBridgeSyncPanel
				paired={true}
				bridgeConfig={{ ...baseCfg, adapter: "codex" }}
				fetchImpl={fetchImpl as unknown as typeof fetch}
				autoLoadDevices={false}
			/>,
		);

		// Stale Bridge A device rows and Revoke button must be cleared IMMEDIATELY
		expect(screen.queryByText("Bridge A Device")).toBeNull();
		expect(screen.queryByTestId("master-sync-revoke-tok-a-only")).toBeNull();
		expect(revokePaths).toHaveLength(0);
	});

	it("R25 Fix1 Blocker 2: external canonical bridge identity transition during in-flight handleSyncNow invalidates stale sync run", async () => {
		let resolveInFlightSnapshotA:
			| ((res: MasterBridgeRpcResponse) => void)
			| null = null;
		let devicesCalls = 0;

		const transport: MasterBridgeRpcTransport = {
			targetKey: "http|http://127.0.0.1:44960",
			async request(req) {
				if (req.path.startsWith("/v1/master-state/snapshot")) {
					return new Promise<MasterBridgeRpcResponse>((resolve) => {
						resolveInFlightSnapshotA = resolve;
					});
				}
				if (req.path === "/v1/master-state/meta") {
					return {
						status: 200,
						body: {
							protocolVersion: 1,
							schemaVersion: 1,
							bridgeId: "br_B",
							role: "master",
							masterEpoch: 2,
							stateRev: 5,
							domains: {},
							updatedAt: "2026-12-30T12:00:00Z",
						},
					};
				}
				if (req.path === "/v1/master-state/devices") {
					devicesCalls += 1;
					return {
						status: 200,
						body: {
							devices: [
								{
									tokenId: "tok-a-stale",
									deviceName: "Bridge A Stale Device",
									platform: "web",
									lastSeenAt: "2026-12-30T12:00:00Z",
									revoked: false,
								},
							],
						},
					};
				}
				return { status: 200, body: { ok: true } };
			},
		};

		const client = new MasterBridgeSyncClient({
			transport,
			bridgeId: "br_A",
			deviceId: "dev-r25-fix1-b2",
			cacheAliasScope: "target:http|http://127.0.0.1:44960",
		});

		render(
			<MasterBridgeSyncPanel
				paired={true}
				syncClient={client}
				autoLoadDevices={false}
			/>,
		);

		// Start handleSyncNow while snapshot response on br_A is held open
		fireEvent.click(screen.getByTestId("master-sync-now-btn"));
		await waitFor(() => {
			expect(resolveInFlightSnapshotA).not.toBeNull();
		});

		// Trigger an external canonical bridge identity transition (br_A -> br_B) without handleSyncNow's token
		await client.checkCompatibility();
		expect(client.getCanonicalBridgeId()).toBe("br_B");

		// Resolve the older in-flight handleSyncNow promise with br_A snapshot (stateRev: 42)
		resolveInFlightSnapshotA!({
			status: 200,
			body: {
				protocolVersion: 1,
				schemaVersion: 1,
				bridgeId: "br_A",
				masterEpoch: 1,
				stateRev: 42,
				unchanged: false,
				updatedAt: "2026-12-30T12:01:00Z",
				data: {
					settings: { theme: "dark" },
					memory: {},
					conversations: {},
					apps: {},
				},
			},
		});

		await new Promise((r) => setTimeout(r, 30));

		// Stale sync run must have been invalidated: must NOT commit v42, synced status, or br_A devices
		expect(
			screen
				.getByTestId("master-sync-status-badge")
				.getAttribute("data-sync-status"),
		).not.toBe("synced");
		expect(screen.getByTestId("master-sync-state-rev").textContent).not.toContain(
			"v42",
		);
		expect(screen.queryByText("Bridge A Stale Device")).toBeNull();
		expect(devicesCalls).toBe(0);
	});

	it("R26 B3: cross-client canonical switch clears stale panel devices immediately and blocks stale in-flight pullSnapshot from reverting alias", async () => {
		localStorage.clear();
		sessionStorage.clear();
		const httpCfg = {
			baseUrl: "http://127.0.0.1:44965",
			adapter: "agy" as const,
			persistToken: true,
			transportMode: "http" as const,
		};
		saveLocalBridgeConfig(httpCfg);
		const targetKey = getLocalBridgeTargetKey(httpCfg);
		setLocalBridgeToken("tok_r26_b3", true, targetKey);

		let revokeCalls = 0;
		let resolveInFlightSyncA: ((res: MasterBridgeRpcResponse) => void) | null =
			null;
		const panelTransport: MasterBridgeRpcTransport = {
			targetKey,
			async request(req: MasterBridgeRpcRequest): Promise<MasterBridgeRpcResponse> {
				if (req.path === "/v1/master-state/devices") {
					return {
						status: 200,
						body: {
							devices: [
								{
									tokenId: "tok-a-1",
									deviceName: "Bridge A Device",
									platform: "web",
									lastSeenAt: "2026-12-30T12:00:00Z",
									revoked: false,
								},
							],
						},
					};
				}
				if (req.path.includes("/revoke")) {
					revokeCalls += 1;
					return { status: 200, body: { ok: true, revoked: true } };
				}
				if (req.path.startsWith("/v1/master-state/snapshot")) {
					return new Promise<MasterBridgeRpcResponse>((resolve) => {
						resolveInFlightSyncA = resolve;
					});
				}
				return { status: 200, body: { ok: true } };
			},
		};

		const panelClient = new MasterBridgeSyncClient({
			transport: panelTransport,
			bridgeId: "default",
			deviceId: "dev-r26-panel",
			cacheAliasScope: `target:${targetKey}`,
		});

		render(
			<MasterBridgeSyncPanel
				paired={true}
				syncClient={panelClient}
				autoLoadDevices={true}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByText("Bridge A Device")).toBeTruthy();
		});

		// Start handleSyncNow on panelClient (held in flight for br_A)
		fireEvent.click(screen.getByTestId("master-sync-now-btn"));
		await waitFor(() => {
			expect(resolveInFlightSyncA).not.toBeNull();
		});

		// Separate client via pullAndApplyMasterBrainRouting commits canonical br_B
		const routingFetch = vi.fn(async () =>
			new Response(
				JSON.stringify({
					protocolVersion: 1,
					schemaVersion: 1,
					bridgeId: "br_B",
					masterEpoch: 2,
					stateRev: 5,
					unchanged: false,
					updatedAt: "2026-12-30T12:05:00Z",
					data: {
						settings: { bridgeAdapter: "agy", bridgeRoutingUpdatedAt: 100 },
					},
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);
		await pullAndApplyMasterBrainRouting({
			fetchImpl: routingFetch as unknown as typeof fetch,
		});

		// Panel MUST immediately clear br_A devices & Revoke buttons
		await waitFor(() => {
			expect(screen.queryByText("Bridge A Device")).toBeNull();
		});
		expect(revokeCalls).toBe(0);
		expect(panelClient.getCanonicalBridgeId()).toBe("br_B");

		// Release older in-flight br_A snapshot -> must NOT overwrite canonical alias back to br_A
		resolveInFlightSyncA!({
			status: 200,
			body: {
				protocolVersion: 1,
				schemaVersion: 1,
				bridgeId: "br_A",
				masterEpoch: 1,
				stateRev: 2,
				unchanged: false,
				updatedAt: "2026-12-30T12:01:00Z",
				data: { settings: {}, memory: {}, conversations: {}, apps: {} },
			},
		});
		await new Promise((r) => setTimeout(r, 30));
		expect(panelClient.getCanonicalBridgeId()).toBe("br_B");
		expect(revokeCalls).toBe(0);
	});

	it("R26 Neon NB1: swapping syncClient prop with same initial canonical ID clears stale devices and invalidates in-flight loadDevices", async () => {
		let resolveSlowDevicesA: ((res: MasterBridgeRpcResponse) => void) | null =
			null;
		const clientA = new MasterBridgeSyncClient({
			transport: {
				async request(req): Promise<MasterBridgeRpcResponse> {
					if (req.path === "/v1/master-state/devices") {
						return new Promise<MasterBridgeRpcResponse>((resolve) => {
							resolveSlowDevicesA = resolve;
						});
					}
					return { status: 200, body: { ok: true } };
				},
			},
			bridgeId: "br_same",
			deviceId: "dev-nb1-a",
			storage: createMemoryStorage(),
		});

		const clientB = new MasterBridgeSyncClient({
			transport: {
				async request(): Promise<MasterBridgeRpcResponse> {
					return { status: 200, body: { devices: [] } };
				},
			},
			bridgeId: "br_same",
			deviceId: "dev-nb1-b",
			storage: createMemoryStorage(),
		});

		const { rerender } = render(
			<MasterBridgeSyncPanel
				paired={true}
				syncClient={clientA}
				autoLoadDevices={true}
			/>,
		);

		await waitFor(() => {
			expect(resolveSlowDevicesA).not.toBeNull();
		});

		// Swap syncClient prop to clientB (same initial canonical ID "br_same")
		rerender(
			<MasterBridgeSyncPanel
				paired={true}
				syncClient={clientB}
				autoLoadDevices={false}
			/>,
		);

		// Resolving old clientA's in-flight loadDevices must NOT populate clientB's panel
		resolveSlowDevicesA!({
			status: 200,
			body: {
				devices: [
					{
						tokenId: "tok-stale-client-a",
						deviceName: "Old Client A Device",
						platform: "web",
						lastSeenAt: "2026-12-30T12:00:00Z",
						revoked: false,
					},
				],
			},
		});
		await new Promise((r) => setTimeout(r, 30));
		expect(screen.queryByText("Old Client A Device")).toBeNull();
	});

	it("R27 B3: in-memory shared canonical identity wins over stale persisted alias on QuotaExceededError and immediately clears panel devices", async () => {
		const storage = createMemoryStorage();
		const targetKey = "http|http://127.0.0.1:49273";

		const panelClient = new MasterBridgeSyncClient({
			transport: {
				targetKey,
				async request(req): Promise<MasterBridgeRpcResponse> {
					if (req.path === "/v1/master-state/devices") {
						return {
							status: 200,
							body: {
								devices: [
									{
										tokenId: "tok-quota-br-a",
										deviceName: "Bridge A Device Under Quota",
										platform: "web",
										lastSeenAt: "2026-12-30T12:00:00Z",
										revoked: false,
									},
								],
							},
						};
					}
					return {
						status: 200,
						body: {
							protocolVersion: 1,
							schemaVersion: 1,
							bridgeId: "br_A",
							masterEpoch: 1,
							stateRev: 1,
							unchanged: false,
							updatedAt: "2026-12-30T12:00:00Z",
							data: { settings: {} },
						},
					};
				},
			},
			bridgeId: "default",
			deviceId: "dev-r27-b3-panel",
			storage,
		});

		// Prime br_A so persisted alias is "br_A"
		await panelClient.pullSnapshot(["settings"]);
		expect(panelClient.getCanonicalBridgeId()).toBe("br_A");

		render(
			<MasterBridgeSyncPanel
				paired={true}
				syncClient={panelClient}
				autoLoadDevices={true}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByText("Bridge A Device Under Quota")).toBeTruthy();
		});
		expect(screen.getByTestId("master-sync-revoke-tok-quota-br-a")).toBeTruthy();

		// Now force alias writes to fail with QuotaExceededError (leaving stale "br_A" in storage)
		const origSetItem = storage.setItem.bind(storage);
		storage.setItem = (key: string, value: string) => {
			if (key.includes("alias:")) {
				throw new DOMException("QuotaExceededError", "QuotaExceededError");
			}
			origSetItem(key, value);
		};

		// Separate client commits "bridge-long-B" on the same storage/targetKey
		const otherClient = new MasterBridgeSyncClient({
			transport: {
				targetKey,
				async request(): Promise<MasterBridgeRpcResponse> {
					return {
						status: 200,
						body: {
							protocolVersion: 1,
							schemaVersion: 1,
							bridgeId: "bridge-long-B",
							masterEpoch: 2,
							stateRev: 1,
							unchanged: false,
							updatedAt: "2026-12-30T12:05:00Z",
							data: { settings: {} },
						},
					};
				},
			},
			bridgeId: "default",
			deviceId: "dev-r27-b3-other",
			storage,
		});

		await otherClient.pullSnapshot(["settings"], { forceFull: true });

		// In-memory shared canonical ID must win over stale persisted "br_A"
		expect(otherClient.getCanonicalBridgeId()).toBe("bridge-long-B");
		expect(panelClient.getCanonicalBridgeId()).toBe("bridge-long-B");

		// Panel must immediately clear br_A's stale devices & Revoke button
		await waitFor(() => {
			expect(screen.queryByText("Bridge A Device Under Quota")).toBeNull();
			expect(
				screen.queryByTestId("master-sync-revoke-tok-quota-br-a"),
			).toBeNull();
		});
	});

	it("R28 Astra NB2: rehydrates/clears stateRev on canonical identity switch and releases devicesBusy when external alias switch invalidates in-flight loadDevices", async () => {
		const storage = createMemoryStorage();
		const cache = new MasterStateLocalCache(storage);
		const targetKey = "http|http://127.0.0.1:45811";
		const targetAlias = `target:${targetKey}`;
		let resolveDevices: ((res: MasterBridgeRpcResponse) => void) | null = null;

		cache.write({
			bridgeId: "br_B",
			masterEpoch: 2,
			stateRev: 22,
			domains: { settings: {} },
			updatedAt: "2026-12-30T13:22:00Z",
			cachedAt: "2026-12-30T13:22:00Z",
		});

		const panelClient = new MasterBridgeSyncClient({
			transport: {
				targetKey,
				async request(req: MasterBridgeRpcRequest): Promise<MasterBridgeRpcResponse> {
					if (req.path === "/v1/master-state/devices") {
						return await new Promise<MasterBridgeRpcResponse>((resolve) => {
							resolveDevices = resolve;
						});
					}
					return {
						status: 200,
						body: {
							protocolVersion: 1,
							schemaVersion: 1,
							bridgeId: "br_A",
							masterEpoch: 1,
							stateRev: 777,
							unchanged: false,
							updatedAt: "2026-12-30T13:00:00Z",
							data: { settings: {} },
						},
					};
				},
			},
			bridgeId: "default",
			deviceId: "dev-r28-nb2-panel",
			storage,
		});

		await panelClient.pullSnapshot(["settings"]);
		expect(panelClient.getCanonicalBridgeId()).toBe("br_A");

		render(
			<MasterBridgeSyncPanel
				paired={true}
				syncClient={panelClient}
				autoLoadDevices={true}
			/>,
		);

		expect(screen.getByText(/v777/)).toBeTruthy();

		// Wait until initial loadDevices is in flight and Refresh button is disabled
		const refreshBtn = screen.getByTestId(
			"master-sync-refresh-devices-btn",
		) as HTMLButtonElement;
		await waitFor(() => {
			expect(resolveDevices).not.toBeNull();
			expect(refreshBtn.disabled).toBe(true);
		});

		// External tab switches alias to br_B (without firing in-memory listener)
		cache.writeCanonicalBridgeId(targetAlias, "br_B");

		// Complete stale br_A devices request -> finally must release devicesBusy & reconcile to br_B (v22)
		resolveDevices!({
			status: 200,
			body: {
				devices: [
					{ tokenId: "tok-stale-br-a", deviceName: "Stale A", platform: "linux" },
				],
			},
		});

		await waitFor(() => {
			expect(refreshBtn.disabled).toBe(false);
			expect(screen.getByText(/v22/)).toBeTruthy();
		});
		expect(screen.queryByText(/v777/)).toBeNull();
		expect(screen.queryByText("Stale A")).toBeNull();
	});
});
