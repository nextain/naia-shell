import { appRegistry } from "../lib/app-registry";
import { attachMediaElementToSharedContext } from "../lib/broadcast-audio-bridge";
import { activeCharacterCard } from "../lib/character-greeting";
import { buildThemeScenePromptContext } from "../lib/character-theme";
import { loadConfig } from "../lib/config";
import { environmentSession } from "../lib/environment-skill";
import { getLocale } from "../lib/i18n";
import { isKioskDemo } from "../lib/kiosk-demo/flag";
import { Logger } from "../lib/logger";
import { getGestureInstructions, type MemoryContext } from "../lib/persona";
import type { EnvironmentSegment } from "../lib/types";
import { isWebMode } from "../lib/web-runtime/web-assets";
import { getWebChatEngine } from "../lib/web-runtime/web-engine-select";
import {
	DEFAULT_MEMORY_CONTEXT_MAX_CHARS,
	formatWebMemoryFactsContext,
	listWebMemoryFacts,
} from "../lib/web-runtime/web-memory-store";
import { selectPromptAppContexts, useAppStore } from "../stores/app";
import { useAvatarStore } from "../stores/avatar";

export function shouldSuppressAxDashboardAutoSwitch(
	ownerApp: { id: string; source?: string } | null | undefined,
	toolName: string,
): boolean {
	return (
		ownerApp?.id === "ax-dashboard" &&
		ownerApp.source !== "installed" &&
		(toolName === "skill_ax_schedule_list" ||
			toolName.startsWith("skill_ax_doc_") ||
			toolName.startsWith("skill_ax_hwp") ||
			toolName.startsWith("skill_ax_xlsx_") ||
			toolName.startsWith("skill_ax_pptx_") ||
			toolName === "skill_memory_save" ||
			toolName === "skill_memory_search" ||
			toolName === "skill_kb_compile" ||
			toolName === "skill_kb_search")
	);
}

export async function buildMemoryContext(): Promise<MemoryContext> {
	const ctx: MemoryContext = {};
	try {
		const cfg = loadConfig();
		ctx.userName = cfg?.userName;
		ctx.agentName = cfg?.agentName;
		ctx.locale = cfg?.locale || getLocale();
		ctx.honorific = cfg?.honorific;
		ctx.speechStyle = cfg?.speechStyle;
		const appContexts = selectPromptAppContexts(
			useAppStore.getState(),
			!cfg?.personaDisabled && !!activeCharacterCard(cfg),
		);
		if (appContexts.length > 0) ctx.appContexts = appContexts;
		if (isWebMode() && !isKioskDemo() && getWebChatEngine() === "direct") {
			try {
				const facts = await listWebMemoryFacts({ namespace: "personal" });
				const formatted = formatWebMemoryFactsContext(
					facts,
					15,
					DEFAULT_MEMORY_CONTEXT_MAX_CHARS,
				);
				if (formatted) ctx.memoryFacts = formatted;
			} catch (memErr) {
				Logger.warn("ChatArea", "Failed to load web memory facts", {
					error: String(memErr),
				});
			}
		}
	} catch (error) {
		Logger.warn("ChatArea", "Failed to build memory context", {
			error: String(error),
		});
	}
	return ctx;
}

function formatTimezoneMeta(now: Date): string {
	const offsetMin = -now.getTimezoneOffset();
	const sign = offsetMin >= 0 ? "+" : "-";
	const absMin = Math.abs(offsetMin);
	const offH = String(Math.floor(absMin / 60)).padStart(2, "0");
	const offM = String(absMin % 60).padStart(2, "0");
	const utcOffset = `UTC${sign}${offH}:${offM}`;
	let tzName = "";
	try {
		tzName = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
	} catch {
		tzName = "";
	}
	return tzName ? `${tzName}, ${utcOffset}` : utcOffset;
}

/**
 * Format user browser local time (minute precision) for per-turn user metadata
 * when exact clock is attached outside the cached system prompt prefix.
 */
export function formatDirectLocalClock(now: Date = new Date()): string {
	const yyyy = now.getFullYear();
	const mm = String(now.getMonth() + 1).padStart(2, "0");
	const dd = String(now.getDate()).padStart(2, "0");
	const hh = String(now.getHours()).padStart(2, "0");
	const mi = String(now.getMinutes()).padStart(2, "0");
	const tzMeta = formatTimezoneMeta(now);
	return `Current local time: ${yyyy}-${mm}-${dd} ${hh}:${mi} (${tzMeta}) — use this local time for relative schedules like "1분 후", "오늘", "내일"`;
}

/**
 * Format day-stable local date for `environmentSegments` so the system prompt
 * prefix stays byte-identical across minutes/hours for prompt caching (P0-3a).
 */
export function formatDirectLocalDate(now: Date = new Date()): string {
	const yyyy = now.getFullYear();
	const mm = String(now.getMonth() + 1).padStart(2, "0");
	const dd = String(now.getDate()).padStart(2, "0");
	const tzMeta = formatTimezoneMeta(now);
	return `Current local date: ${yyyy}-${mm}-${dd} (${tzMeta}) — call get_time when you need the exact current clock for relative schedules like "1분 후", "오늘", "내일"`;
}

/**
 * Build only shell-owned environment context for agent text turns. Persona and
 * locale remain core-owned; live voice paths consume the full memory context
 * separately when they assemble their own system instruction.
 */
export function buildEnvironmentSegments(
	memoryContext: MemoryContext,
	responseStyle: "brief" | "normal" = "normal",
	toolReady = true,
	now: Date = new Date(),
): EnvironmentSegment[] {
	const segments: EnvironmentSegment[] = [{ kind: "avatarEmotion" }];
	// Active theme scenes (2+): let the model switch backgrounds with an
	// inline `[scene:<id>]` tag. Single-scene themes need no announcement.
	const sceneBackgrounds = useAvatarStore.getState().sceneBackgrounds;
	const sceneContext = buildThemeScenePromptContext(sceneBackgrounds);
	if (sceneContext) {
		segments.push({
			kind: "app",
			entries: [
				{
					type: "Theme background scenes",
					data: {
						scenes: sceneBackgrounds.map((scene) => ({
							id: scene.id,
							label: scene.label,
							...(scene.cue ? { cue: scene.cue } : {}),
						})),
						instructions: sceneContext,
					},
				},
			],
		});
	}
	if (memoryContext.appContexts?.length) {
		segments.push({
			kind: "app",
			entries: memoryContext.appContexts.map(({ type, data }) => ({
				type,
				data,
			})),
		});
	}
	const installedApps = appRegistry
		.list()
		.filter((app) => app.source === "installed")
		.slice(0, 20);
	if (installedApps.length > 0) {
		const activeAppId = useAppStore.getState().activeApp ?? null;
		const locale = (memoryContext.locale || getLocale() || "en").trim();
		const baseLocale = locale.split("-")[0];
		segments.push({
			kind: "app",
			entries: [
				{
					type: "Installed apps",
					data: {
						activeAppId,
						apps: installedApps.map((app) => {
							const active = app.id === activeAppId;
							const localizedName =
								app.names?.[locale] || app.names?.[baseLocale] || app.name;
							const localizedDescription = (
								app.descriptions?.[locale] ||
								app.descriptions?.[baseLocale] ||
								""
							).slice(0, 280);
							return {
								id: app.id,
								name: localizedName,
								description: localizedDescription,
								active,
								...(active && app.context
									? { guide: app.context.slice(0, 1500) }
									: {}),
							};
						}),
					},
				},
			],
		});
	}
	if (memoryContext.avatarGestures?.length) {
		segments.push({
			kind: "app",
			entries: [
				{
					type: "NVA gesture actions",
					data: {
						actions: memoryContext.avatarGestures,
						instructions: getGestureInstructions(
							memoryContext.avatarGestures,
						).trim(),
					},
				},
			],
		});
	}
	if (memoryContext.memoryFacts?.trim()) {
		segments.push({
			kind: "app",
			entries: [
				{
					type: "[Naia Memory Facts]",
					data: {
						facts: memoryContext.memoryFacts.trim(),
					},
				},
			],
		});
	}
	segments.push({
		kind: "app",
		entries: [
			{
				type: "Current local date",
				data: {
					localDate: formatDirectLocalDate(now),
				},
			},
		],
	});
	const awareness = loadConfig()?.environmentAwareness ?? "auto";
	// `always` is an explicit user policy and remains useful without the tool.
	// In auto mode, omit the segment when the environment tool is unavailable so
	// the model is never instructed to call a tool that was not registered.
	const surfaces =
		awareness === "always" || toolReady
			? environmentSession.segment(awareness)
			: null;
	if (surfaces) segments.push(surfaces);
	if (responseStyle === "brief") {
		segments.push({ kind: "responseStyle", style: "brief" });
	}
	return segments;
}

let voiceSessionSequence = 0;

/** Return a process-unique owner key so stale voice cleanup cannot stop a newer watcher. */
export function nextVoiceSessionKey(): string {
	voiceSessionSequence += 1;
	return `voice-${voiceSessionSequence}`;
}

let currentAudio: HTMLAudioElement | null = null;

/** Play base64 MP3 through HTMLAudio, retaining it for WebKitGTK playback. */
export function playBase64Audio(base64: string): void {
	Logger.info("ChatArea", "Audio chunk received", { length: base64.length });
	const avatarStore = useAvatarStore.getState();
	avatarStore.setSpeaking(true);
	avatarStore.setPendingAudio(base64);
	if (currentAudio) {
		currentAudio.pause();
		currentAudio = null;
	}

	const audio = new Audio(`data:audio/mp3;base64,${base64}`);
	attachMediaElementToSharedContext(audio, { transient: true });
	currentAudio = audio;
	audio.onended = () => {
		Logger.info("ChatArea", "Audio playback ended");
		currentAudio = null;
		avatarStore.setSpeaking(false);
	};
	audio.onerror = (error) => {
		Logger.warn("ChatArea", "Audio playback error", { error: String(error) });
		currentAudio = null;
		avatarStore.setSpeaking(false);
	};
	audio.play().then(
		() => Logger.info("ChatArea", "Audio play() started"),
		(error) => {
			Logger.warn("ChatArea", "Audio play() rejected", {
				error: String(error),
			});
			currentAudio = null;
			avatarStore.setSpeaking(false);
		},
	);
}
