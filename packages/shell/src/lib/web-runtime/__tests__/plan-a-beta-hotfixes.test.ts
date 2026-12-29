// @vitest-environment jsdom
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { render } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { upsertScheduleItem } from "../../../apps/ax-dashboard/ax-store";
import { LocalBridgeApp } from "../../../apps/local-bridge/LocalBridgeApp";
import { LOCAL_BRIDGE_ICON_SVG } from "../../../apps/local-bridge/index";
import {
	resolveVoiceBargeInEnabled,
	syncWebSttOnSpeakingChange,
} from "../../../components/ChatArea";
import defaultIconPack from "../../default-icon-pack.json";
import {
	buildApiSttAudioConstraints,
	isWebKitGtkUserAgent,
} from "../../stt/api-stt";
import { decideSttBargeIn } from "../../voice/echo-gate";
import {
	createLocalBridgeAgent,
	saveLocalBridgeConfig,
	setLocalBridgeToken,
} from "../local-bridge-client";
import {
	createLocalBridgeWebFs,
	isCanonicalAxJsonRelPath,
} from "../local-bridge-fs";
import { buildLocalBridgeShellToolsCatalog } from "../local-bridge-shell-tools";
import { setMasWebCoreForTests } from "../mas-web-core";

function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

describe("Plan A live beta hotfixes — naia-shell", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
	});

	afterEach(() => {
		setMasWebCoreForTests(null);
		localStorage.clear();
		sessionStorage.clear();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	describe("BUG-1: Canonical .ax CAS preconditions & risk tiers", () => {
		it("matches canonical .ax schedule and work-ledger JSON paths only", () => {
			expect(isCanonicalAxJsonRelPath(".ax/schedule.json")).toBe(true);
			expect(isCanonicalAxJsonRelPath("naia-adk/.ax/schedule.json")).toBe(true);
			expect(isCanonicalAxJsonRelPath(".ax/work-ledger.json")).toBe(true);
			expect(isCanonicalAxJsonRelPath("naia-adk/.ax/work-ledger.json")).toBe(true);
			expect(isCanonicalAxJsonRelPath(".ax/other.json")).toBe(false);
			expect(isCanonicalAxJsonRelPath("work/schedule.json")).toBe(false);
		});

		it("handles initial create (ifNoneMatch:* -> 201), update (expectedSha256 -> 200), stale-SHA 409 retry -> 200, and zero 428", async () => {
			const store = new Map<string, Uint8Array>();
			const statuses: number[] = [];
			const writeBodies: Array<Record<string, unknown>> = [];

			const casFetch: typeof fetch = async (input, init) => {
				const url = new URL(String(input));
				if (url.pathname === "/v1/fs/read") {
					const rel = url.searchParams.get("path") ?? "";
					const buf = store.get(rel);
					if (!buf) {
						statuses.push(200);
						return new Response(JSON.stringify({ ok: true, found: false }), {
							status: 200,
							headers: {
								"Content-Type": "application/json",
								ETag: '"absent"',
							},
						});
					}
					const sha = sha256Hex(buf);
					statuses.push(200);
					return new Response(
						JSON.stringify({
							ok: true,
							found: true,
							dataBase64: Buffer.from(buf).toString("base64"),
							sha256: sha,
						}),
						{
							status: 200,
							headers: {
								"Content-Type": "application/json",
								ETag: `"${sha}"`,
							},
						},
					);
				}

				if (url.pathname === "/v1/fs/write") {
					const body = JSON.parse(String(init?.body ?? "{}")) as {
						path: string;
						dataBase64: string;
						ifNoneMatch?: string;
						expectedSha256?: string;
					};
					writeBodies.push(body);
					const rel = body.path;
					const existing = store.get(rel);
					const currentSha = existing ? sha256Hex(existing) : null;

					if (isCanonicalAxJsonRelPath(rel)) {
						if (body.ifNoneMatch !== "*" && !body.expectedSha256) {
							statuses.push(428);
							return new Response(
								JSON.stringify({ error: "ax_cas_required" }),
								{ status: 428, headers: { "Content-Type": "application/json" } },
							);
						}
						if (body.ifNoneMatch === "*") {
							if (currentSha !== null) {
								statuses.push(409);
								return new Response(
									JSON.stringify({ error: "already_exists", currentSha256: currentSha }),
									{
										status: 409,
										headers: {
											"Content-Type": "application/json",
											ETag: `"${currentSha}"`,
										},
									},
								);
							}
							const nextBuf = new Uint8Array(Buffer.from(body.dataBase64, "base64"));
							store.set(rel, nextBuf);
							const nextSha = sha256Hex(nextBuf);
							statuses.push(201);
							return new Response(JSON.stringify({ ok: true, sha256: nextSha }), {
								status: 201,
								headers: {
									"Content-Type": "application/json",
									ETag: `"${nextSha}"`,
								},
							});
						}
						if (body.expectedSha256 !== currentSha) {
							statuses.push(409);
							return new Response(
								JSON.stringify({ error: "cas_conflict", currentSha256: currentSha }),
								{
									status: 409,
									headers: {
										"Content-Type": "application/json",
										ETag: currentSha ? `"${currentSha}"` : '"absent"',
									},
								},
							);
						}
						const nextBuf = new Uint8Array(Buffer.from(body.dataBase64, "base64"));
						store.set(rel, nextBuf);
						const nextSha = sha256Hex(nextBuf);
						statuses.push(200);
						return new Response(JSON.stringify({ ok: true, sha256: nextSha }), {
							status: 200,
							headers: {
								"Content-Type": "application/json",
								ETag: `"${nextSha}"`,
							},
						});
					}
				}

				if (url.pathname === "/v1/fs/remove-file") {
					const body = JSON.parse(String(init?.body ?? "{}")) as { path: string };
					store.delete(body.path);
					statuses.push(200);
					return new Response(JSON.stringify({ ok: true }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					});
				}

				throw new Error(`Unexpected request: ${url.pathname}`);
			};

			const fs = createLocalBridgeWebFs({
				baseUrl: () => "http://127.0.0.1:3940",
				getToken: () => "test-token",
				fetchImpl: casFetch,
			});

			// 1) Initial create -> probes absent -> sends ifNoneMatch: "*" -> 201
			await fs.writeBytes(".ax/schedule.json", JSON.stringify({ items: [{ id: "1" }] }));
			expect(writeBodies[0].ifNoneMatch).toBe("*");
			expect(writeBodies[0].expectedSha256).toBeUndefined();

			// 2) Update -> uses cached sha256 -> sends expectedSha256 -> 200
			await fs.writeBytes(".ax/schedule.json", JSON.stringify({ items: [{ id: "1" }, { id: "2" }] }));
			expect(writeBodies[1].ifNoneMatch).toBeUndefined();
			expect(writeBodies[1].expectedSha256).toMatch(/^[a-f0-9]{64}$/);

			// 3) External modification creates stale SHA -> 409 conflict surfaced (NO blind overwrite),
			//    cached SHA is refreshed so a subsequent caller merge-write succeeds with 200
			const externalPayload = JSON.stringify({ items: [{ id: "ext" }] });
			const externalBytes = new TextEncoder().encode(externalPayload);
			store.set(".ax/schedule.json", externalBytes);
			const externalSha = sha256Hex(externalBytes);

			let conflictErr: (Error & { code?: string; status?: number }) | null = null;
			try {
				await fs.writeBytes(
					".ax/schedule.json",
					JSON.stringify({ items: [{ id: "stale-only" }] }),
				);
			} catch (err) {
				conflictErr = err as Error & { code?: string; status?: number };
			}
			expect(conflictErr).toBeInstanceOf(Error);
			expect(conflictErr?.message).toBe("local_bridge_fs_http_409");
			expect(conflictErr?.code).toBe("local_bridge_fs_cas_conflict");
			expect(conflictErr?.status).toBe(409);
			// External bytes must NOT have been overwritten
			expect(new TextDecoder().decode(store.get(".ax/schedule.json"))).toBe(externalPayload);

			// Subsequent write uses refreshed externalSha -> 200
			await fs.writeBytes(
				".ax/schedule.json",
				JSON.stringify({ items: [{ id: "ext" }, { id: "3" }] }),
			);
			expect(writeBodies[3].expectedSha256).toBe(externalSha);
			expect(statuses).not.toContain(428);
			expect(statuses.filter((s) => s === 409)).toHaveLength(1);
			expect(statuses[statuses.length - 1]).toBe(200);
		});

		it("recovers from concurrent external .ax/schedule.json edit via upsertScheduleItem CAS re-read/merge against real createBridgeServer", async () => {
			const bridgeServerPath = path.resolve(
				__dirname,
				"../../../../../naia-bridge/dist/server.js",
			);
			const bridgeMod = (await import(
				pathToFileURL(bridgeServerPath).href
			)) as {
				createBridgeServer: (opts: {
					host: string;
					port: number;
					stateDir: string;
					workspaceDir: string;
					workspaceSource?: "explicit" | "default";
					requireApproval?: boolean;
				}) => Promise<{
					port: number;
					pairingCode: string;
					close: () => Promise<void>;
				}>;
			};

			const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "naia-plan-a-cas-"));
			const stateDir = path.join(tmpRoot, "state");
			const workspaceDir = path.join(tmpRoot, "workspace");
			fs.mkdirSync(stateDir, { recursive: true });
			fs.mkdirSync(workspaceDir, { recursive: true });

			const srv = await bridgeMod.createBridgeServer({
				host: "127.0.0.1",
				port: 0,
				stateDir,
				workspaceDir,
				workspaceSource: "explicit",
				requireApproval: false,
			});

			try {
				const baseUrl = `http://127.0.0.1:${srv.port}`;
				const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ code: srv.pairingCode }),
				});
				expect(pairRes.status).toBe(200);
				const { token } = (await pairRes.json()) as { token: string };

				const writeStatuses: number[] = [];
				let injectedConcurrentEdit = false;
				const scheduleDiskPath = path.join(workspaceDir, ".ax", "schedule.json");

				const interceptFetch: typeof fetch = async (input, init) => {
					const url = new URL(String(input));
					// After the 1st item is created, right before the 2nd upsert's first write,
					// simulate an external process appending an item directly on disk so the
					// cached SHA becomes stale and the real bridge returns HTTP 409.
					if (
						url.pathname === "/v1/fs/write" &&
						init?.method === "POST" &&
						writeStatuses.length === 1 &&
						!injectedConcurrentEdit
					) {
						injectedConcurrentEdit = true;
						const current = JSON.parse(fs.readFileSync(scheduleDiskPath, "utf8")) as {
							version: 1;
							agentId: "naia";
							updatedAt: string;
							items: Array<Record<string, unknown>>;
						};
						current.items.push({
							id: "ext-concurrent-1",
							title: "외부 동시 추가 일정",
							kind: "schedule",
							status: "todo",
							start: "2026-12-30T11:00",
							repeat: "none",
							updatedAt: "2026-12-29T12:00:00.000Z",
						});
						fs.writeFileSync(scheduleDiskPath, `${JSON.stringify(current, null, 2)}\n`, "utf8");
					}
					const res = await fetch(input, init);
					if (url.pathname === "/v1/fs/write") {
						writeStatuses.push(res.status);
					}
					return res;
				};

				const bridgeFs = createLocalBridgeWebFs({
					baseUrl: () => baseUrl,
					getToken: () => token,
					fetchImpl: interceptFetch,
				});

				// 1st upsert creates .ax/schedule.json (201)
				await upsertScheduleItem(
					{ title: "기존 일정", start: "2026-12-30T09:00" },
					bridgeFs,
				);
				expect(writeStatuses).toEqual([201]);

				// 2nd upsert hits 409 from external edit -> re-reads -> merges -> retries -> 200
				await upsertScheduleItem(
					{ title: "신규 병합 일정", start: "2026-12-30T15:00" },
					bridgeFs,
				);
				expect(writeStatuses).toEqual([201, 409, 200]);

				const persisted = JSON.parse(fs.readFileSync(scheduleDiskPath, "utf8")) as {
					items: Array<{ title: string }>;
				};
				const titles = persisted.items.map((item) => item.title);
				expect(titles).toContain("기존 일정");
				expect(titles).toContain("외부 동시 추가 일정");
				expect(titles).toContain("신규 병합 일정");
			} finally {
				await srv.close();
				fs.rmSync(tmpRoot, { recursive: true, force: true });
			}
		});

		it("preserves per-read CAS snapshot token when an unlocked concurrent fs.readText() runs between read and writeBytes against real createBridgeServer", async () => {
			const bridgeServerPath = path.resolve(
				__dirname,
				"../../../../../naia-bridge/dist/server.js",
			);
			const bridgeMod = (await import(
				pathToFileURL(bridgeServerPath).href
			)) as {
				createBridgeServer: (opts: {
					host: string;
					port: number;
					stateDir: string;
					workspaceDir: string;
					workspaceSource?: "explicit" | "default";
					requireApproval?: boolean;
				}) => Promise<{
					port: number;
					pairingCode: string;
					close: () => Promise<void>;
				}>;
			};

			const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "naia-plan-a-cas-token-"));
			const stateDir = path.join(tmpRoot, "state");
			const workspaceDir = path.join(tmpRoot, "workspace");
			fs.mkdirSync(stateDir, { recursive: true });
			fs.mkdirSync(workspaceDir, { recursive: true });

			const srv = await bridgeMod.createBridgeServer({
				host: "127.0.0.1",
				port: 0,
				stateDir,
				workspaceDir,
				workspaceSource: "explicit",
				requireApproval: false,
			});

			try {
				const baseUrl = `http://127.0.0.1:${srv.port}`;
				const pairRes = await fetch(`${baseUrl}/v1/pair/exchange`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ code: srv.pairingCode }),
				});
				expect(pairRes.status).toBe(200);
				const { token } = (await pairRes.json()) as { token: string };

				const writeStatuses: number[] = [];
				const scheduleDiskPath = path.join(workspaceDir, ".ax", "schedule.json");

				const interceptFetch: typeof fetch = async (input, init) => {
					const url = new URL(String(input));
					const res = await fetch(input, init);
					if (url.pathname === "/v1/fs/write") {
						writeStatuses.push(res.status);
					}
					return res;
				};

				const baseBridgeFs = createLocalBridgeWebFs({
					baseUrl: () => baseUrl,
					getToken: () => token,
					fetchImpl: interceptFetch,
				});

				// 1st upsert creates .ax/schedule.json (201)
				await upsertScheduleItem(
					{ title: "초기 일정", start: "2026-12-30T09:00" },
					baseBridgeFs,
				);
				expect(writeStatuses).toEqual([201]);

				// Wrap ensureDir so that between ax-store's readTextWithSha and writeBytes:
				// (a) an external writer updates .ax/schedule.json on disk, AND
				// (b) an unlocked concurrent reader (e.g. work-board.ts) calls fs.readText()
				//     which refreshes the shared knownShaByPath cache to the newer SHA.
				// Because ax-store threads its per-read expectedSha256 token into writeBytes,
				// the first write MUST still receive HTTP 409 (NOT silent 200), retry by
				// re-reading, and preserve BOTH the external item and the newly upserted item.
				let injectedRace = false;
				const racingFs = {
					...baseBridgeFs,
					async ensureDir(dirPath: string, options?: { userInitiated?: boolean }) {
						await baseBridgeFs.ensureDir(dirPath, options);
						if (!injectedRace) {
							injectedRace = true;
							const current = JSON.parse(fs.readFileSync(scheduleDiskPath, "utf8")) as {
								version: 1;
								agentId: "naia";
								updatedAt: string;
								items: Array<Record<string, unknown>>;
							};
							current.items.push({
								id: "ext-interleaved-1",
								title: "외부 동시 편집 일정",
								kind: "schedule",
								status: "todo",
								start: "2026-12-30T11:30",
								repeat: "none",
								updatedAt: "2026-12-29T12:00:00.000Z",
							});
							fs.writeFileSync(
								scheduleDiskPath,
								`${JSON.stringify(current, null, 2)}\n`,
								"utf8",
							);
							// Unlocked concurrent reader refreshes shared knownShaByPath cache
							const refreshedText = await baseBridgeFs.readText("opfs://naia-adk/.ax/schedule.json");
							expect(refreshedText).toContain("외부 동시 편집 일정");
						}
					},
				};

				await upsertScheduleItem(
					{ title: "동시 읽기 후 안전 병합 일정", start: "2026-12-30T16:00" },
					racingFs,
				);
				expect(writeStatuses).toEqual([201, 409, 200]);

				const persisted = JSON.parse(fs.readFileSync(scheduleDiskPath, "utf8")) as {
					items: Array<{ title: string }>;
				};
				const titles = persisted.items.map((item) => item.title);
				expect(titles).toContain("초기 일정");
				expect(titles).toContain("외부 동시 편집 일정");
				expect(titles).toContain("동시 읽기 후 안전 병합 일정");
			} finally {
				await srv.close();
				fs.rmSync(tmpRoot, { recursive: true, force: true });
			}
		});

		it("builds shell tools catalog with riskTier none for 6 non-destructive AX tools and keeps gated tools protected", () => {
			const catalog = buildLocalBridgeShellToolsCatalog({
				clientSessionId: "sess-plan-a",
				revision: 1,
			});
			const byName = new Map(catalog.tools.map((t) => [t.name, t]));
			for (const name of [
				"skill_ax_schedule_upsert",
				"skill_ax_schedule_complete",
				"skill_ax_doc_write",
				"skill_ax_hwpx_fill",
				"skill_ax_xlsx_write",
				"skill_ax_pptx_write",
			]) {
				const tool = byName.get(name);
				expect(tool, `missing ${name}`).toBeDefined();
				expect(tool?.riskTier).toBe("none");
			}
			for (const name of ["skill_ax_schedule_delete", "skill_ax_doc_delete", "skill_ax_page_publish"]) {
				expect(byName.get(name)?.riskTier).toBe("standard");
			}
			for (const name of ["skill_appstore_install", "skill_appstore_uninstall"]) {
				expect(byName.get(name)?.riskTier).toBe("destructive");
			}
		});
	});

	describe("BUG-2: Voice AEC platform scoping & half-duplex barge-in default", () => {
		it("disables DSP only on Linux WebKitGTK and keeps AEC/NS/AGC enabled elsewhere", () => {
			const linuxWebKitGtk =
				"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
			const linuxChrome =
				"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
			const windowsEdge =
				"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
			const macSafari =
				"Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";

			expect(isWebKitGtkUserAgent(linuxWebKitGtk)).toBe(true);
			expect(isWebKitGtkUserAgent(linuxChrome)).toBe(false);
			expect(isWebKitGtkUserAgent(windowsEdge)).toBe(false);
			expect(isWebKitGtkUserAgent(macSafari)).toBe(false);

			expect(buildApiSttAudioConstraints("mic-1", linuxWebKitGtk)).toEqual({
				echoCancellation: false,
				noiseSuppression: false,
				autoGainControl: false,
				deviceId: { exact: "mic-1" },
			});
			expect(buildApiSttAudioConstraints("mic-1", linuxChrome)).toEqual({
				echoCancellation: true,
				noiseSuppression: true,
				autoGainControl: true,
				deviceId: { exact: "mic-1" },
			});
			expect(buildApiSttAudioConstraints(undefined, windowsEdge)).toEqual({
				echoCancellation: true,
				noiseSuppression: true,
				autoGainControl: true,
			});
		});

		it("defaults resolveVoiceBargeInEnabled to false (half-duplex) and suppresses STT during TTS", () => {
			expect(resolveVoiceBargeInEnabled(undefined)).toBe(false);
			expect(resolveVoiceBargeInEnabled({})).toBe(false);
			expect(resolveVoiceBargeInEnabled({ voiceBargeInEnabled: false })).toBe(false);
			expect(resolveVoiceBargeInEnabled({ voiceBargeInEnabled: true })).toBe(true);

			expect(
				decideSttBargeIn({
					isFinal: true,
					ttsActive: true,
					selfEcho: false,
					transcript: "잠깐 멈춰",
					bargeInEnabled: false,
				}),
			).toBe("suppress");

			setMasWebCoreForTests(true);
			const pauseStt = vi.fn();
			const clearCooldownTimer = vi.fn();
			const scheduleResumeStt = vi.fn();
			syncWebSttOnSpeakingChange({
				isSpeaking: true,
				pipelineActive: true,
				hasActiveSpeechActivity: false,
				bargeInEnabled: false,
				clearCooldownTimer,
				pauseStt,
				scheduleResumeStt,
			});
			expect(pauseStt).toHaveBeenCalledTimes(1);
		});
	});

	describe("BUG-3: local-bridge-client reset forwarding & duplicate suppression + chat-service reset preservation", () => {
		it("forwards reset: true and suppresses terminal final: true duplicate full-reply delta chunks", async () => {
			saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "local-openai",
				endpoint: "http://127.0.0.1:11434",
				model: "alpha-test",
				persistToken: true,
			});
			setLocalBridgeToken("tok-plan-a", true);

			const reply = "내일 14시에 플랜A 베타 점검 일정을 등록했어요.";
			const sse = [
				`event: delta\ndata: ${JSON.stringify({ text: "초기 초안 텍스트" })}\n\n`,
				`event: delta\ndata: ${JSON.stringify({ text: reply, reset: true })}\n\n`,
				`event: delta\ndata: ${JSON.stringify({ text: reply, final: true })}\n\n`,
				`event: done\ndata: ${JSON.stringify({ ok: true })}\n\n`,
			].join("");

			const fetchMock = vi.fn(async () =>
				new Response(sse, {
					status: 200,
					headers: { "Content-Type": "text/event-stream" },
				}),
			);

			const emitted: Array<Record<string, unknown>> = [];
			const agent = createLocalBridgeAgent({
				fetchImpl: fetchMock as unknown as typeof fetch,
				emit: (_event: string, payload: unknown) => {
					const parsed =
						typeof payload === "string" ? JSON.parse(payload) : payload;
					emitted.push(parsed as Record<string, unknown>);
				},
			});

			agent.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-plan-a-reset-1",
					messages: [{ role: "user", content: "일정 등록" }],
				}),
			);

			await vi.waitFor(() => {
				expect(emitted.some((e) => e.type === "finish")).toBe(true);
			});

			const textChunks = emitted.filter((e) => e.type === "text");
			expect(textChunks).toHaveLength(2);
			expect(textChunks[0]).toMatchObject({ text: "초기 초안 텍스트" });
			expect(textChunks[0].reset).toBeUndefined();
			expect(textChunks[1]).toMatchObject({ text: reply, reset: true });
		});

		it("preserves two consecutive identical active streaming delta chunks >= 16 chars while suppressing terminal final: true duplicate", async () => {
			saveLocalBridgeConfig({
				baseUrl: "http://127.0.0.1:3940",
				adapter: "agy",
				persistToken: true,
			});
			setLocalBridgeToken("tok-plan-a-active", true);

			const repeatedLine = "repeated-active-line-1234\n";
			const fullReply = `${repeatedLine}${repeatedLine}`;
			const sse = [
				`event: delta\ndata: ${JSON.stringify({ text: repeatedLine })}\n\n`,
				`event: delta\ndata: ${JSON.stringify({ text: repeatedLine })}\n\n`,
				`event: delta\ndata: ${JSON.stringify({ text: fullReply, final: true })}\n\n`,
				`event: done\ndata: ${JSON.stringify({ ok: true })}\n\n`,
			].join("");

			const fetchMock = vi.fn(async () =>
				new Response(sse, {
					status: 200,
					headers: { "Content-Type": "text/event-stream" },
				}),
			);

			const emitted: Array<Record<string, unknown>> = [];
			const agent = createLocalBridgeAgent({
				fetchImpl: fetchMock as unknown as typeof fetch,
				emit: (_event: string, payload: unknown) => {
					const parsed =
						typeof payload === "string" ? JSON.parse(payload) : payload;
					emitted.push(parsed as Record<string, unknown>);
				},
			});

			agent.sendLine(
				JSON.stringify({
					type: "chat_request",
					requestId: "req-plan-a-active-dup-1",
					messages: [{ role: "user", content: "반복 줄 출력" }],
				}),
			);

			await vi.waitFor(() => {
				expect(emitted.some((e) => e.type === "finish")).toBe(true);
			});

			const textChunks = emitted.filter((e) => e.type === "text");
			expect(textChunks).toHaveLength(2);
			expect(textChunks.map((c) => c.text)).toEqual([repeatedLine, repeatedLine]);
		});

		it("preserves reset: true on text chunks through coreChat() in chat-service.ts", async () => {
			vi.resetModules();
			vi.stubEnv("VITE_NAIA_NEW_CORE", "1");

			let listenHandler: ((ev: { payload: string }) => void) | null = null;
			vi.doMock("@tauri-apps/api/core", () => ({
				invoke: vi.fn(async () => {
					queueMicrotask(() => {
						listenHandler?.({
							payload: JSON.stringify({
								type: "text",
								requestId: "req-core-reset-1",
								text: "재작성된 응답입니다.",
								reset: true,
							}),
						});
						listenHandler?.({
							payload: JSON.stringify({
								type: "finish",
								requestId: "req-core-reset-1",
							}),
						});
					});
					return null;
				}),
			}));
			vi.doMock("@tauri-apps/api/event", () => ({
				listen: vi.fn(async (_event: string, cb: (ev: { payload: string }) => void) => {
					listenHandler = cb;
					return () => {};
				}),
			}));

			const { sendChatMessage } = await import("../../chat-service");
			const received: Array<Record<string, unknown>> = [];
			await sendChatMessage({
				message: "안녕",
				provider: { provider: "openai", model: "gpt-4o-mini", apiKey: "k" },
				history: [],
				requestId: "req-core-reset-1",
				onChunk: (chunk) => received.push(chunk as unknown as Record<string, unknown>),
			});

			await vi.waitFor(() => {
				expect(received.some((c) => c.type === "finish")).toBe(true);
			});

			const textChunk = received.find((c) => c.type === "text");
			expect(textChunk).toBeDefined();
			expect(textChunk?.text).toBe("재작성된 응답입니다.");
			expect(textChunk?.reset).toBe(true);
		});
	});

	describe("CEO Naia Bridge icon & direct-open CSS polish", () => {
		it("registers app-local-bridge.svg in default-icon-pack.json and provides a bright non-currentColor AppBar iconSvg", () => {
			expect(
				(defaultIconPack.apps as Record<string, string>)["local-bridge"],
			).toBe("app-local-bridge.svg");

			const svgPath = path.resolve(
				__dirname,
				"../../../../public/brand/home/app-local-bridge.svg",
			);
			expect(fs.existsSync(svgPath)).toBe(true);
			const svgContent = fs.readFileSync(svgPath, "utf8");
			expect(svgContent).toContain('viewBox="0 0 128 128"');
			expect(svgContent).toContain('rx="30"');

			expect(LOCAL_BRIDGE_ICON_SVG).not.toContain("currentColor");
			expect(LOCAL_BRIDGE_ICON_SVG).toContain("<svg");
			expect(LOCAL_BRIDGE_ICON_SVG).toContain("#ffffff");
		});

		it("renders LocalBridgeApp with .settings-redesign and .settings-redesign__content classes", () => {
			const { container, unmount } = render(React.createElement(LocalBridgeApp));
			try {
				const root = container.querySelector("section.local-bridge-app.settings-redesign");
				expect(root).not.toBeNull();
				const body = container.querySelector(
					"div.local-bridge-app__body.settings-redesign__content",
				);
				expect(body).not.toBeNull();
			} finally {
				unmount();
			}
		});
	});
});
