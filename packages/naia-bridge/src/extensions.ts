import type { IncomingMessage, ServerResponse } from "node:http";
import type { AuditLogger } from "./audit-log.js";
import type { BridgeConfigV1 } from "./config.js";

export type ExtensionHealthState = "ok" | "degraded" | "disabled" | "error";
export interface ExtensionStatus { id: string; displayName: string; version: string; capability?: string; state: ExtensionHealthState; summary: string; metrics?: Record<string, string | number | boolean>; warnings?: string[] }
export interface ExtensionDashboardCard {
	id: string; view: "overview" | "models_voice" | "devices_sync" | "settings_logs"; title: string; description?: string;
	kind: "kv" | "status_badge" | "progress" | "action_list"; dataPath: string;
	actions?: Array<{ id: string; label: string; method: "POST"; path: string; confirmMessage?: string }>;
}
export interface ExtensionContext { readonly stateDir: string; readonly configDir: string; readonly audit: AuditLogger; getConfig: () => Readonly<BridgeConfigV1>; getWorkspaceAllow: () => readonly string[]; registerCapability: (cap: string) => void }
export interface ExtensionModule {
	readonly id: string; readonly displayName: string; readonly version: string; readonly capability?: string;
	init(ctx: ExtensionContext): Promise<void>; getStatus(): Promise<ExtensionStatus>; getDashboardCards?(): readonly ExtensionDashboardCard[];
	handleControlRoute?(req: IncomingMessage, res: ServerResponse, subPath: string): Promise<boolean>;
	onConfigChanged?(next: Readonly<BridgeConfigV1>): Promise<void>; dispose?(): Promise<void>;
}
function safePath(value: string): boolean {
	if (typeof value !== "string" || !value || value !== value.trim()) return false;
	const unsafe = (p: string) => !p || p !== p.trim() || /^[\\/]/.test(p) || /^[a-z][a-z0-9+.-]*:/i.test(p) || /[?#<>"'`\x00-\x1f\x7f\\]/.test(p) || p.split("/").some(segment => segment === "." || segment === "..");
	try { const decoded = decodeURIComponent(value); return !unsafe(value) && !unsafe(decoded) && !/%[0-9a-f]{2}/i.test(decoded); } catch { return false; }
}
function validateCard(card: ExtensionDashboardCard): void {
	if (!["overview", "models_voice", "devices_sync", "settings_logs"].includes(card.view) || !["kv", "status_badge", "progress", "action_list"].includes(card.kind) || !safePath(card.dataPath) || card.actions?.some(a => a.method !== "POST" || !safePath(a.path))) throw new Error("invalid_extension_card");
}
export class ExtensionRegistry {
	private modules = new Map<string, ExtensionModule>();
	register(module: ExtensionModule): void {
		if (!/^[a-z][a-z0-9-]{1,47}$/.test(module.id) || this.modules.has(module.id)) throw new Error("invalid_or_duplicate_extension_id");
		for (const card of module.getDashboardCards?.() ?? []) validateCard(card);
		this.modules.set(module.id, module);
	}
	async initAll(ctx: ExtensionContext): Promise<void> { for (const module of this.modules.values()) await module.init(ctx); }
	async getAllStatuses(): Promise<ExtensionStatus[]> { return Promise.all([...this.modules.values()].map(async module => { try { return await module.getStatus(); } catch { return { id: module.id, displayName: module.displayName, version: module.version, state: "error" as const, summary: "Extension status unavailable" }; } })); }
	getAllDashboardCards(): ExtensionDashboardCard[] { return [...this.modules.values()].flatMap(module => { const cards = [...(module.getDashboardCards?.() ?? [])]; cards.forEach(validateCard); return cards; }); }
	async dispatchControlRoute(id: string, req: IncomingMessage, res: ServerResponse, subPath: string): Promise<boolean> { return await this.modules.get(id)?.handleControlRoute?.(req, res, subPath) ?? false; }
	async notifyConfigChanged(next: Readonly<BridgeConfigV1>): Promise<void> { for (const module of this.modules.values()) { try { await module.onConfigChanged?.(next); } catch {} } }
	async disposeAll(): Promise<void> { for (const module of this.modules.values()) { try { await module.dispose?.(); } catch {} } }
}
