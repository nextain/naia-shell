import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { getAdkPath } from "../lib/adk-store";
import { t } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { listKioskKnowledgeManuscripts } from "../lib/kiosk-demo/knowledge";
import {
	addSource,
	emptyKnowledgeConfig,
	type KnowledgeConfig,
	type KnowledgeKbStats,
	parseKbStats,
	parseKnowledgeConfig,
	removeSource,
	serializeKnowledgeConfig,
	sourceLabel,
} from "../lib/knowledge-config";
import { graphFromKbJson, type KnowledgeGraph } from "../lib/knowledge-result";
import { Logger } from "../lib/logger";
import { isMasWebCore, isWebMode } from "../lib/web-runtime/web-assets";
import {
	WEB_KB_UPDATED_EVENT,
	type WorkspaceKbSource,
	importWebKnowledgeFiles,
	listWorkspaceKbSources,
} from "../lib/web-runtime/web-kb-bridge";
import { KnowledgeGraphOverlay } from "./KnowledgeGraphOverlay";
import { controlFontSize, scaledFontSize } from "../lib/ui-font-scale";

function formatKbBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const kb = bytes / 1024;
	return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
}

/** 설정>지식 탭 — 지식 소스(다중 폴더)·스코프 관리 + 컴파일 트리거 (FR-KB-OS.5~9, UC-KB-MANAGE).
 *  설정 정본 = naia-settings/knowledge.json(셸 전용 write). 컴파일/답변 지능 = naia-agent(별 레포). */
export function KnowledgeSettingsTab() {
	const [config, setConfig] = useState<KnowledgeConfig>(() =>
		emptyKnowledgeConfig(),
	);
	const [stats, setStats] = useState<KnowledgeKbStats | null>(null);
	const [graph, setGraph] = useState<KnowledgeGraph | null>(null);
	// 노드→출처 매핑용 원본 kb.json
	const [kbRaw, setKbRaw] = useState("");
	const [graphOpen, setGraphOpen] = useState(false);
	const [compiling, setCompiling] = useState(false);
	const [error, setError] = useState("");
	const kioskDemo = isKioskDemo();
	const webMode = isWebMode() && !kioskDemo;
	const [webDocs, setWebDocs] = useState<WorkspaceKbSource[]>([]);
	const [uploading, setUploading] = useState(false);
	const [uploadNotice, setUploadNotice] = useState("");
	const uploadInputRef = useRef<HTMLInputElement | null>(null);
	const kioskManuscripts = useMemo(
		() => (kioskDemo ? listKioskKnowledgeManuscripts() : []),
		[kioskDemo],
	);
	const [selectedManuscriptName, setSelectedManuscriptName] = useState<string>(
		() => listKioskKnowledgeManuscripts()[0]?.name ?? "",
	);
	const selectedManuscript = useMemo(
		() =>
			kioskManuscripts.find((m) => m.name === selectedManuscriptName) ??
			kioskManuscripts[0] ??
			null,
		[kioskManuscripts, selectedManuscriptName],
	);

	const loadStats = useCallback(async (scope: string) => {
		const adkPath = getAdkPath();
		if (!adkPath) return;
		try {
			const raw = await invoke<string>("read_naia_knowledge_kb", {
				adkPath,
				scope,
			});
			setStats(parseKbStats(raw));
			// 컴파일된 kb.json → 2D/3D 그래프 데이터
			setGraph(graphFromKbJson(raw));
			setKbRaw(raw);
		} catch (err) {
			Logger.warn("KnowledgeSettings", "Failed to read kb stats", {
				error: String(err),
			});
			setStats(null);
			setGraph(null);
			setKbRaw("");
		}
	}, []);

	const loadConfig = useCallback(async () => {
		const adkPath = getAdkPath();
		if (!adkPath) return;
		try {
			const raw = await invoke<string>("read_naia_knowledge_config", {
				adkPath,
			});
			const parsed = parseKnowledgeConfig(raw);
			setConfig(parsed);
			await loadStats(parsed.scope);
		} catch (err) {
			Logger.warn("KnowledgeSettings", "Failed to read knowledge config", {
				error: String(err),
			});
		}
	}, [loadStats]);

	const loadWebDocs = useCallback(async () => {
		if (!webMode) return;
		try {
			const docs = await listWorkspaceKbSources();
			setWebDocs(docs);
		} catch (err) {
			Logger.warn("KnowledgeSettings", "Failed to list web KB sources", {
				error: String(err),
			});
		}
	}, [webMode]);

	useEffect(() => {
		loadConfig();
		void loadWebDocs();
	}, [loadConfig, loadWebDocs]);

	useEffect(() => {
		if (!webMode || typeof window === "undefined") return;
		const onKbUpdated = () => {
			void loadStats(config.scope);
			void loadWebDocs();
		};
		window.addEventListener(WEB_KB_UPDATED_EVENT, onKbUpdated);
		return () => {
			window.removeEventListener(WEB_KB_UPDATED_EVENT, onKbUpdated);
		};
	}, [webMode, config.scope, loadStats, loadWebDocs]);

	const handleWebUpload = useCallback(
		async (files: FileList | null) => {
			if (!files || files.length === 0) return;
			const selected = Array.from(files);
			setUploading(true);
			setError("");
			setUploadNotice("");
			try {
				const res = await importWebKnowledgeFiles(selected);
				await loadStats(res.compiled.scope || config.scope);
				await loadWebDocs();
				if (res.imported.length > 0) {
					setUploadNotice(
						t("settings.knowledgeWebUploadResult")
							.replace("%i", String(res.imported.length))
							.replace("%c", String(res.compiled.cards)),
					);
				}
				if (res.skipped.length > 0) {
					setError(
						t("settings.knowledgeWebUploadSkipped")
							.replace("%s", String(res.skipped.length))
							.replace("%n", res.skipped.map((s) => s.name).join(", ")),
					);
				}
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				setError(`${t("settings.knowledgeWebUploadFailed")}: ${msg}`);
				Logger.warn("KnowledgeSettings", "Web knowledge upload failed", {
					error: msg,
				});
			} finally {
				setUploading(false);
				if (uploadInputRef.current) {
					uploadInputRef.current.value = "";
				}
			}
		},
		[config.scope, loadStats, loadWebDocs],
	);

	/** config 영속(naia-settings/knowledge.json, 셸 전용). 낙관적 setState 후 write. */
	const persist = useCallback(async (next: KnowledgeConfig) => {
		setConfig(next);
		const adkPath = getAdkPath();
		if (!adkPath) return;
		try {
			await invoke("write_naia_knowledge_config", {
				adkPath,
				json: serializeKnowledgeConfig(next),
			});
		} catch (err) {
			Logger.warn("KnowledgeSettings", "Failed to write knowledge config", {
				error: String(err),
			});
		}
	}, []);

	const handleAddFolder = useCallback(async () => {
		const selected = await open({
			directory: true,
			multiple: false,
			title: t("settings.knowledgeAddFolderTitle"),
		});
		if (!selected || typeof selected !== "string") return;
		if (isMasWebCore()) {
			try {
				await invoke("save_mas_adk_bookmark", { adkPath: selected });
			} catch (err) {
				Logger.warn("KnowledgeSettings", "Failed to save MAS folder bookmark", {
					path: selected,
					error: String(err),
				});
			}
		}
		await persist(addSource(config, selected));
	}, [config, persist]);

	const handleRemove = useCallback(
		async (path: string) => {
			await persist(removeSource(config, path));
		},
		[config, persist],
	);

	const handleCompile = useCallback(async () => {
		const adkPath = getAdkPath();
		setCompiling(true);
		setError("");
		try {
			const { isDesktopWebCore, usesWebAgentCore } = await import(
				"../lib/web-runtime/web-assets"
			);
			if (usesWebAgentCore()) {
				if (isDesktopWebCore()) {
					if (!adkPath) return;
					const [
						{ compile },
						{ IngestAdapter },
						{ MarkdownExtractAdapter },
						{ Bm25RetrievalAdapter },
						{ MemoryStoreAdapter },
						{ isSensitiveMemoryPath, maskMemorySecret },
					] = await Promise.all([
						import("../lib/kiosk-demo/kb-compiler/core/compile"),
						import("../lib/kiosk-demo/kb-compiler/adapters/ingest/text"),
						import("../lib/kiosk-demo/kb-compiler/adapters/extract/markdown"),
						import("../lib/kiosk-demo/kb-compiler/adapters/retrieval/bm25"),
						import("../lib/kiosk-demo/kb-compiler/adapters/store/memory"),
						import("../lib/web-runtime/web-memory-store"),
					]);
					const nativeFiles = await invoke<string[]>("knowledge_read_sources", {
						adkPath,
					}).catch(() => [] as string[]);
					const inputs: Array<{
						kind: "text";
						uri: string;
						title: string;
						text: string;
					}> = [];
					const seen = new Set<string>();
					for (const rawFileName of nativeFiles) {
						const trimmedRaw = rawFileName.trim().replace(/\\/g, "/");
						const isAbs = trimmedRaw.startsWith("/");
						const normalized = isAbs
							? trimmedRaw
							: trimmedRaw.replace(/^\.\/+/, "").replace(/^\/+/, "");
						if (!normalized || seen.has(normalized)) continue;
						let resolvedRelPath = normalized;
						let content: string | null = null;
						if (isAbs || normalized.startsWith("knowledge/")) {
							content = await invoke<string | null>("adk_read_file", {
								adkPath,
								relPath: normalized,
							}).catch(() => null);
						} else if (normalized.includes("/")) {
							content = await invoke<string | null>("adk_read_file", {
								adkPath,
								relPath: normalized,
							}).catch(() => null);
							if (content == null) {
								resolvedRelPath = `knowledge/${normalized}`;
								content = await invoke<string | null>("adk_read_file", {
									adkPath,
									relPath: resolvedRelPath,
								}).catch(() => null);
							}
						} else {
							resolvedRelPath = `knowledge/${normalized}`;
							content = await invoke<string | null>("adk_read_file", {
								adkPath,
								relPath: resolvedRelPath,
							}).catch(() => null);
							if (content == null) {
								resolvedRelPath = normalized;
								content = await invoke<string | null>("adk_read_file", {
									adkPath,
									relPath: resolvedRelPath,
								}).catch(() => null);
							}
						}
						if (content == null || !content.trim()) continue;
						if (!isAbs && isSensitiveMemoryPath(resolvedRelPath)) continue;
						seen.add(normalized);
						const text = maskMemorySecret(content);
						const title =
							text.match(/^#\s+(.+)/m)?.[1]?.trim() ||
							resolvedRelPath.split("/").pop() ||
							resolvedRelPath;
						inputs.push({
							kind: "text",
							uri: resolvedRelPath,
							title,
							text,
						});
					}
					const result = await compile(
						{ sources: inputs },
						{
							ingest: new IngestAdapter(),
							extract: new MarkdownExtractAdapter(),
							retrieval: new Bm25RetrievalAdapter(),
							store: new MemoryStoreAdapter(),
						},
					);
					const scope = config.scope?.trim() || "default";
					const kbJson = JSON.stringify(
						{
							version: 1,
							scope,
							compiledAt: new Date().toISOString(),
							kb: result.kb,
						},
						null,
						2,
					);
					await invoke("write_naia_knowledge_kb", {
						adkPath,
						scope,
						content: kbJson,
					});
				} else {
					const { compileWorkspaceKb } = await import(
						"../lib/web-runtime/web-kb-bridge"
					);
					await compileWorkspaceKb({ scope: config.scope });
				}
			} else {
				if (!adkPath) return;
				await invoke("compile_knowledge", { adkPath });
			}
			await loadStats(config.scope);
		} catch (err) {
			const msg = String(err);
			// 커맨드 미존재(에이전트 미배선) = unavailable, 그 외 = 정직 실패 표기(UI 무붕괴).
			const unavailable =
				msg.includes("not found") ||
				msg.includes("not allowed") ||
				msg.includes("missing") ||
				msg.includes("unavailable");
			setError(
				unavailable
					? t("settings.knowledgeCompileUnavailable")
					: `${t("settings.knowledgeCompileFailed")}: ${msg}`,
			);
			Logger.warn("KnowledgeSettings", "compile_knowledge failed", {
				error: msg,
			});
		} finally {
			setCompiling(false);
		}
	}, [config.scope, loadStats]);

	const statusText = stats
		? t("settings.knowledgeStatsFormat")
				.replace("%s", String(stats.serveReady))
				.replace("%c", String(stats.cards))
				.replace("%e", String(stats.entities))
				.replace("%r", String(stats.relations))
				.replace("%a", String(stats.accepted))
		: t("settings.knowledgeStatusEmpty");

	return (
		<div
			className="knowledge-settings"
			data-testid="knowledge-settings"
			style={{ gridColumn: "1 / -1" }}
		>
			<div className="settings-section-divider">
				<span>{t("settings.tabKnowledge")}</span>
			</div>

			<div className="settings-field">
				<div className="settings-hint">
					{webMode
						? t("settings.knowledgeWebAutoHint")
						: t("settings.knowledgeManageHint")}
				</div>
			</div>

			<div className="settings-field">
				<label>{t("settings.knowledgeScopeLabel")}</label>
				<div className="knowledge-scope" data-testid="knowledge-scope">
					{config.scope}
				</div>
			</div>

			<div className="settings-field">
				<label>{t("settings.knowledgeSourcesLabel")}</label>
				{config.sources.length === 0 ? (
					<div className="settings-hint knowledge-no-sources">
						{t("settings.knowledgeNoSources")}
					</div>
				) : (
					<ul
						className="knowledge-source-list"
						data-testid="knowledge-source-list"
					>
						{config.sources.map((src) => (
							<li
								className="knowledge-source-item"
								data-path={src.path}
								key={src.path}
							>
								<span className="knowledge-source-label" title={src.path}>
									{sourceLabel(src)}
								</span>
								<span className="knowledge-source-path">{src.path}</span>
								{!kioskDemo && !webMode && (
									<button
										type="button"
										className="knowledge-source-remove"
										data-testid="knowledge-source-remove"
										onClick={() => handleRemove(src.path)}
									>
										{t("settings.knowledgeRemove")}
									</button>
								)}
							</li>
						))}
					</ul>
				)}
				{!kioskDemo && !webMode && (
					<button
						type="button"
						className="knowledge-add-folder"
						data-testid="knowledge-add-folder"
						onClick={handleAddFolder}
					>
						{t("settings.knowledgeAddFolder")}
					</button>
				)}
				{webMode && (
					<div style={{ marginTop: "8px" }}>
						<input
							ref={uploadInputRef}
							type="file"
							multiple
							accept=".md,.txt,.csv,.json"
							data-testid="knowledge-web-upload-input"
							hidden
							onChange={(e) => void handleWebUpload(e.currentTarget.files)}
						/>
						<button
							type="button"
							className="knowledge-add-folder"
							data-testid="knowledge-web-upload-button"
							disabled={uploading || compiling}
							onClick={() => uploadInputRef.current?.click()}
						>
							{uploading
								? t("settings.knowledgeWebUploading")
								: t("settings.knowledgeWebUpload")}
						</button>
						{uploadNotice && (
							<div
								className="settings-hint"
								data-testid="knowledge-web-upload-status"
								style={{ marginTop: "6px" }}
							>
								{uploadNotice}
							</div>
						)}
					</div>
				)}
			</div>

			{webMode && (
				<div className="settings-field">
					<label>{t("settings.knowledgeWebDocsLabel")}</label>
					{webDocs.length === 0 ? (
						<div className="settings-hint">
							{t("settings.knowledgeWebDocsEmpty")}
						</div>
					) : (
						<ul
							className="knowledge-source-list"
							data-testid="knowledge-web-doc-list"
							style={{ maxHeight: "200px", overflowY: "auto" }}
						>
							{webDocs.map((doc) => (
								<li
									className="knowledge-source-item"
									data-path={doc.path}
									key={doc.path}
								>
									<span className="knowledge-source-path" title={doc.path}>
										{doc.path}
									</span>
									<span
										className="settings-hint"
										style={{ marginLeft: "auto", whiteSpace: "nowrap" }}
									>
										{formatKbBytes(doc.bytes)}
									</span>
								</li>
							))}
						</ul>
					)}
				</div>
			)}

			{kioskDemo && kioskManuscripts.length > 0 && (
				<div
					className="settings-field kiosk-knowledge-browser"
					data-testid="kiosk-knowledge-browser"
				>
					<label>{t("hardkoG1a.graph.manuscripts", { count: kioskManuscripts.length })}</label>
					<div
						style={{
							display: "grid",
							gridTemplateColumns: "minmax(160px, 210px) minmax(0, 1fr)",
							gap: "10px",
							marginTop: "8px",
							alignItems: "start",
						}}
					>
						<ul
							className="kiosk-knowledge-manuscript-list"
							data-testid="kiosk-knowledge-manuscript-list"
							style={{
								listStyle: "none",
								margin: 0,
								padding: "6px",
								maxHeight: "360px",
								overflowY: "auto",
								border: "1px solid var(--border-color, #333)",
								borderRadius: "8px",
								background: "var(--surface, #242424)",
							}}
						>
							{kioskManuscripts.map((item) => {
								const active = selectedManuscript?.name === item.name;
								return (
									<li key={item.name} style={{ marginBottom: "4px" }}>
										<button data-track-id="web.knowledge-settings-tab.choose-source"
											type="button"
											data-testid={`kiosk-knowledge-item-${item.name}`}
											aria-pressed={active}
											onClick={() => setSelectedManuscriptName(item.name)}
											style={{
												width: "100%",
												textAlign: "left",
												padding: "5px 6px",
												borderRadius: "6px",
												border: active
													? "1px solid var(--accent, #7ca0ff)"
													: "1px solid transparent",
												background: active
													? "var(--active-bg, rgba(80, 120, 255, 0.18))"
													: "transparent",
												color: "var(--text-primary, #eee)",
												cursor: "pointer",
												fontSize: controlFontSize(15),
												lineHeight: 1.35,
											}}
										>
											<div style={{ fontWeight: active ? 600 : 500 }}>
												{item.title}
											</div>
											<div
												style={{
													fontSize: scaledFontSize(15),
													opacity: 0.72,
													fontFamily: "var(--font-mono, monospace)",
												}}
											>
												{item.name}
											</div>
										</button>
									</li>
								);
							})}
						</ul>
						{selectedManuscript && (
							<div
								className="kiosk-knowledge-manuscript-viewer"
								data-testid="kiosk-knowledge-manuscript-body"
								style={{
									padding: "10px 12px",
									maxHeight: "360px",
									overflowY: "auto",
									border: "1px solid var(--border-color, #333)",
									borderRadius: "8px",
									background: "var(--bg-base, #1a1a1a)",
									minWidth: 0,
								}}
							>
								<div
									style={{
										display: "flex",
										justifyContent: "space-between",
										alignItems: "baseline",
										flexWrap: "nowrap",
										marginBottom: "8px",
										gap: "8px",
										minWidth: 0,
									}}
								>
									<strong
										style={{
											fontSize: scaledFontSize(15),
											whiteSpace: "nowrap",
											overflow: "hidden",
											textOverflow: "ellipsis",
											minWidth: 0,
										}}
									>
										{selectedManuscript.title}
									</strong>
									<code
										style={{
											fontSize: scaledFontSize(15),
											opacity: 0.75,
											whiteSpace: "nowrap",
											flexShrink: 0,
										}}
									>
										knowledge/{selectedManuscript.name}
									</code>
								</div>
								<article
									className="workspace-editor__preview"
									aria-label={t("hardkoG1a.graph.markdownPreview")}
									style={{
										padding: "4px 2px",
										fontSize: scaledFontSize(15),
										lineHeight: 1.65,
										overflowY: "visible",
									}}
								>
									<Markdown remarkPlugins={[remarkGfm]} skipHtml>
										{selectedManuscript.text}
									</Markdown>
								</article>
							</div>
						)}
					</div>
				</div>
			)}

			<div className="settings-field">
				<label>{t("settings.knowledgeStatusLabel")}</label>
				<div
					className="knowledge-status"
					data-testid="knowledge-status"
					data-cards={stats ? String(stats.cards) : ""}
					data-serve-ready={stats ? String(stats.serveReady) : ""}
					data-accepted={stats ? String(stats.accepted) : ""}
				>
					{statusText}
				</div>
				<div
					style={{
						display: "flex",
						gap: "8px",
						marginTop: "8px",
						alignItems: "center",
					}}
				>
					<button
						type="button"
						className="knowledge-compile"
						data-testid="knowledge-compile"
						disabled={compiling || config.sources.length === 0}
						data-usage-event="knowledge-settings-tab.handle-compile-3.click"
						onClick={handleCompile}
					>
						{compiling
							? t("settings.knowledgeCompiling")
							: t("settings.knowledgeCompile")}
					</button>
				</div>
				{error && (
					<div
						className="knowledge-compile-error settings-hint"
						data-testid="knowledge-compile-error"
					>
						{error}
					</div>
				)}
			</div>

			{/* Mount the graph only while the workspace overlay is open. Node selection opens its source document. */}
			{graph && graph.nodes.length > 0 && (
				<div className="settings-field">
					<button data-track-id="web.knowledge-settings-tab.open-graph"
						type="button"
						className="knowledge-graph-open"
						data-testid="knowledge-graph-open"
						data-usage-event="knowledge-settings-tab.set-graph-open-4.click"
						onClick={() => setGraphOpen(true)}
						style={{
							background: "rgba(76,139,245,0.12)",
							border: "1px solid var(--border, rgba(120,150,200,0.35))",
							borderRadius: 8,
							color: "var(--cream, #e8e0d0)",
							padding: "6px 12px",
							fontSize: controlFontSize(15),
							cursor: "pointer",
						}}
					>
						{t("hardkoG1a.graph.open", { count: graph.nodes.length })}
					</button>
				</div>
			)}
			{graphOpen && graph && (
				<KnowledgeGraphOverlay
					graph={graph}
					kbJson={kbRaw}
					onClose={() => setGraphOpen(false)}
				/>
			)}
		</div>
	);
}
