import { invoke } from "@tauri-apps/api/core";
import type React from "react";
import {
	getAppSandboxRoot,
	openAppSandboxFileInWorkspace,
} from "./app-sandbox";
import type { BehaviorEntry, BehaviorFilter } from "./behavior-log";
import { logBehavior, queryBehavior } from "./behavior-log";
import { getSecretKey, saveSecretKey } from "./secure-store";

export type { BehaviorEntry, BehaviorFilter };

// ??? Context ????????????????????????????????????????????????????????????????

/**
 * Structured context an app pushes to Naia.
 * Each app type defines its own payload shape via the `data` field.
 */
export interface AppContext {
	/** App type identifier; matches AppDescriptor.id */
	type: string;
	/** App-specific payload (arbitrary JSON) */
	data: Record<string, unknown>;
}

// ??? Tools ??????????????????????????????????????????????????????????????????

/**
 * A tool Naia (LLM) can call while this app is active.
 *
 * Serializable descriptor sent to the Agent as a proxy stub.
 * Actual execution happens in the Shell via NaiaContextBridge.onToolCall.
 *
 * name must have "skill_" prefix (e.g. "skill_browse_navigate").
 */
export interface NaiaTool {
	/** Unique skill name with skill_ prefix, e.g. "skill_browse_navigate" */
	name: string;
	description: string;
	/** JSON Schema for parameters */
	parameters?: {
		type: "object";
		properties?: Record<string, unknown>;
		required?: string[];
		additionalProperties?: boolean;
	};
	/** Permission tier (0=auto, 1=notify, 2=confirm, 3=block). Default 1. */
	tier?: number;
	/** Whether this tool is exported for cross-app invocation (default false). */
	exported?: boolean;
}

/** Handler invoked when Naia calls an app tool. Returns a result string or void. */
export type ToolHandler = (
	args: Record<string, unknown>,
) => Promise<string | undefined> | string | undefined;

export const MAX_APP_TOOL_ARGS_BYTES = 64 * 1024;
export const DEFAULT_APP_TOOL_TIMEOUT_MS = 20_000;
export const DEFAULT_APP_BRIDGE_WAIT_MS = 6_000;

interface BridgeReadyWaiter {
	toolName?: string;
	resolve: (bridge: ActiveAppBridge | null) => void;
}

const activeAppBridges = new Map<string, ActiveAppBridge>();
const activeAppBridgeWaiters = new Map<string, Set<BridgeReadyWaiter>>();

/** Extract `<appId>` from a v2 installed app tool name `app_<appId>_<action>`. */
export function extractAppIdFromToolName(toolName: string): string | null {
	const match = /^app_([a-z0-9-]+)_/i.exec(toolName.trim());
	return match?.[1] ?? null;
}

function notifyActiveAppBridgeWaiters(
	appId: string,
	bridge: ActiveAppBridge,
	toolName?: string,
): void {
	const waiters = activeAppBridgeWaiters.get(appId);
	if (!waiters || waiters.size === 0) return;
	for (const waiter of [...waiters]) {
		const matches =
			!waiter.toolName ||
			waiter.toolName === toolName ||
			bridge.hasToolHandler(waiter.toolName);
		if (!matches) continue;
		waiters.delete(waiter);
		waiter.resolve(bridge);
	}
	if (waiters.size === 0) {
		activeAppBridgeWaiters.delete(appId);
	}
}

/** Register a live ActiveAppBridge for an app and wake any pending waiters. */
export function registerActiveAppBridge(
	appId: string,
	bridge: ActiveAppBridge,
	toolName?: string,
): void {
	activeAppBridges.set(appId, bridge);
	notifyActiveAppBridgeWaiters(appId, bridge, toolName);
}

/** Return the registered ActiveAppBridge for `appId` if its handler is ready. */
export function getActiveAppBridge(
	appId: string,
	toolName?: string,
): ActiveAppBridge | undefined {
	const bridge = activeAppBridges.get(appId);
	if (!bridge) return undefined;
	if (toolName) {
		return bridge.hasToolHandler(toolName) ? bridge : undefined;
	}
	return bridge.hasAnyToolHandler() ? bridge : undefined;
}

/**
 * Wait up to `timeoutMs` (default 6,000ms) for `appId`'s ActiveAppBridge to
 * register its tool handler after auto-opening the app tab.
 * Returns immediately with zero delay if the bridge is already registered.
 */
export function waitForActiveAppBridge(
	appId: string,
	timeoutMs = DEFAULT_APP_BRIDGE_WAIT_MS,
	toolName?: string,
): Promise<ActiveAppBridge | null> {
	const existing = getActiveAppBridge(appId, toolName);
	if (existing) return Promise.resolve(existing);
	const clampedMs =
		typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
			? timeoutMs
			: DEFAULT_APP_BRIDGE_WAIT_MS;
	return new Promise<ActiveAppBridge | null>((resolve) => {
		let settled = false;
		const waiter: BridgeReadyWaiter = {
			toolName,
			resolve: (bridge) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve(bridge);
			},
		};
		let set = activeAppBridgeWaiters.get(appId);
		if (!set) {
			set = new Set<BridgeReadyWaiter>();
			activeAppBridgeWaiters.set(appId, set);
		}
		set.add(waiter);
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			const current = activeAppBridgeWaiters.get(appId);
			current?.delete(waiter);
			if (current && current.size === 0) {
				activeAppBridgeWaiters.delete(appId);
			}
			resolve(getActiveAppBridge(appId, toolName) ?? null);
		}, clampedMs);
	});
}

/** Validate model arguments before any app bridge can receive them. */
export function validateAppToolArgs(args: unknown): string | null {
	if (args === null || typeof args !== "object" || Array.isArray(args)) {
		return "Tool arguments must be a JSON object";
	}
	const prototype = Object.getPrototypeOf(args);
	if (prototype !== Object.prototype && prototype !== null) {
		return "Tool arguments must be a plain JSON object";
	}
	try {
		const serialized = JSON.stringify(args);
		if (serialized === undefined)
			return "Tool arguments are not JSON serializable";
		if (
			new TextEncoder().encode(serialized).byteLength > MAX_APP_TOOL_ARGS_BYTES
		) {
			return "Tool arguments exceed the 64 KB limit";
		}
	} catch {
		return "Tool arguments are not JSON serializable";
	}
	return null;
}

interface JsonSchemaNode {
	type?: unknown;
	properties?: Record<string, unknown>;
	required?: unknown;
	additionalProperties?: unknown;
	minimum?: unknown;
	maximum?: unknown;
	minLength?: unknown;
	maxLength?: unknown;
	enum?: unknown;
	items?: unknown;
}

const MAX_SCHEMA_VALIDATION_DEPTH = 16;

function validateJsonSchemaNode(
	value: unknown,
	schema: JsonSchemaNode,
	pathLabel: string,
	depth = 0,
): string | null {
	if (depth > MAX_SCHEMA_VALIDATION_DEPTH) {
		return `Tool argument ${pathLabel || "root"} exceeds maximum nesting depth`;
	}

	const type = schema.type;
	const label = pathLabel || "root";
	if (typeof type === "string") {
		const matches =
			type === "string"
				? typeof value === "string"
				: type === "number"
					? typeof value === "number" && Number.isFinite(value)
					: type === "integer"
						? typeof value === "number" && Number.isInteger(value)
						: type === "boolean"
							? typeof value === "boolean"
							: type === "array"
								? Array.isArray(value)
								: type === "object"
									? value !== null &&
										typeof value === "object" &&
										!Array.isArray(value)
									: true;
		if (!matches) return `Invalid type for tool argument: ${label}`;
	}

	if (Array.isArray(schema.enum)) {
		const allowed = schema.enum.some((entry) => entry === value);
		if (!allowed) {
			return `Invalid enum value for tool argument: ${label}`;
		}
	}

	if (typeof value === "number") {
		if (!Number.isFinite(value)) {
			return `Invalid number for tool argument: ${label}`;
		}
		if (
			typeof schema.minimum === "number" &&
			Number.isFinite(schema.minimum) &&
			value < schema.minimum
		) {
			return `Tool argument ${label} must be >= ${schema.minimum}`;
		}
		if (
			typeof schema.maximum === "number" &&
			Number.isFinite(schema.maximum) &&
			value > schema.maximum
		) {
			return `Tool argument ${label} must be <= ${schema.maximum}`;
		}
	}

	if (typeof value === "string") {
		if (
			typeof schema.minLength === "number" &&
			Number.isFinite(schema.minLength) &&
			value.length < schema.minLength
		) {
			return `Tool argument ${label} must have length >= ${schema.minLength}`;
		}
		if (
			typeof schema.maxLength === "number" &&
			Number.isFinite(schema.maxLength) &&
			value.length > schema.maxLength
		) {
			return `Tool argument ${label} must have length <= ${schema.maxLength}`;
		}
	}

	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		const record = value as Record<string, unknown>;
		const props =
			schema.properties &&
			typeof schema.properties === "object" &&
			!Array.isArray(schema.properties)
				? (schema.properties as Record<string, unknown>)
				: undefined;

		if (Array.isArray(schema.required)) {
			for (const reqKey of schema.required) {
				if (
					typeof reqKey === "string" &&
					!Object.prototype.hasOwnProperty.call(record, reqKey)
				) {
					const fullKey = pathLabel ? `${pathLabel}.${reqKey}` : reqKey;
					return `Missing required tool argument: ${fullKey}`;
				}
			}
		}

		if (schema.additionalProperties === false) {
			for (const key of Object.keys(record)) {
				if (!props || !Object.prototype.hasOwnProperty.call(props, key)) {
					const fullKey = pathLabel ? `${pathLabel}.${key}` : key;
					return `Unknown tool argument: ${fullKey}`;
				}
			}
		}

		if (props) {
			for (const [key, propValue] of Object.entries(record)) {
				if (!Object.prototype.hasOwnProperty.call(props, key)) {
					continue;
				}
				const propSchema = props[key];
				if (
					!propSchema ||
					typeof propSchema !== "object" ||
					Array.isArray(propSchema)
				) {
					continue;
				}
				const fullKey = pathLabel ? `${pathLabel}.${key}` : key;
				const err = validateJsonSchemaNode(
					propValue,
					propSchema as JsonSchemaNode,
					fullKey,
					depth + 1,
				);
				if (err) return err;
			}
		}
	}

	if (
		Array.isArray(value) &&
		schema.items &&
		typeof schema.items === "object" &&
		!Array.isArray(schema.items)
	) {
		for (let i = 0; i < value.length; i++) {
			const err = validateJsonSchemaNode(
				value[i],
				schema.items as JsonSchemaNode,
				`${label}[${i}]`,
				depth + 1,
			);
			if (err) return err;
		}
	}

	return null;
}

export function validateAppToolParameters(
	tool: NaiaTool | undefined,
	args: Record<string, unknown>,
): string | null {
	const argsError = validateAppToolArgs(args);
	if (argsError) return argsError;
	const schema = tool?.parameters;
	if (!schema) return null;
	return validateJsonSchemaNode(args, schema, "", 0);
}

export function resolveAppToolTargetOrigin(src: string): string | null {
	try {
		const origin = new URL(src).origin;
		return origin && origin !== "null" ? origin : null;
	} catch {
		return null;
	}
}

export interface ShellResult {
	stdout: string;
	stderr: string;
	code: number;
}

// ??? Bridge ?????????????????????????????????????????????????????????????????

/**
 * Narrow bridge between an app and Naia.
 * Apps interact with Naia only through this interface ??never via direct imports.
 *
 * Built-in TypeScript apps receive this bridge directly as a prop.
 * Installed (iframe) apps communicate via postMessage through iframe-bridge.ts.
 */
export interface NaiaContextBridge {
	/** Push updated context to Naia's next message system prompt. */
	pushContext(ctx: AppContext): void;
	/**
	 * Register a handler for a tool Naia may call.
	 * toolName must match NaiaTool.name (with skill_ prefix).
	 * Returns an unsubscribe function.
	 */
	onToolCall(toolName: string, handler: ToolHandler): () => void;

	/** Log a behavior event. Stored in Shell WebView IndexedDB (30-day retention). */
	logBehavior(event: string, data?: Record<string, unknown>): Promise<void>;

	/**
	 * Query behavior log for this app's events.
	 * Returns newest-first.
	 */
	queryBehavior(filter?: BehaviorFilter): Promise<BehaviorEntry[]>;

	/**
	 * Get a secret value stored by this app.
	 * Keys are namespaced per app ??apps cannot access each other's secrets.
	 */
	getSecret(key: string): Promise<string | null>;

	/** Set a secret value for this app. */
	setSecret(key: string, value: string): Promise<void>;

	/**
	 * Read a file from disk. Restricted to the user's HOME directory.
	 * Returns file contents as a UTF-8 string.
	 */
	readFile(path: string): Promise<string>;

	/**
	 * Run an allowlisted shell command.
	 * The Shell enforces an allowlist on the Rust side ??unknown commands are rejected.
	 */
	runShell(cmd: string, args?: string[]): Promise<ShellResult>;

	/** App-private root at data-private/apps/{package-id}. */
	sandboxRoot?(): Promise<string>;
	openInWorkspace?(relativePath: string): Promise<string>;
}
/** No-op bridge used as placeholder until a real bridge is wired. */
export class NoopContextBridge implements NaiaContextBridge {
	pushContext(_ctx: AppContext): void {}
	onToolCall(_toolName: string, _handler: ToolHandler): () => void {
		return () => {};
	}
	logBehavior(_event: string, _data?: Record<string, unknown>): Promise<void> {
		return Promise.resolve();
	}
	queryBehavior(_filter?: BehaviorFilter): Promise<BehaviorEntry[]> {
		return Promise.resolve([]);
	}
	getSecret(_key: string): Promise<string | null> {
		return Promise.resolve(null);
	}
	setSecret(_key: string, _value: string): Promise<void> {
		return Promise.resolve();
	}
	readFile(_path: string): Promise<string> {
		return Promise.resolve("");
	}
	runShell(_cmd: string, _args?: string[]): Promise<ShellResult> {
		return Promise.resolve({ stdout: "", stderr: "", code: 0 });
	}

	sandboxRoot(): Promise<string> {
		return Promise.reject(new Error("App sandbox bridge is unavailable"));
	}
	openInWorkspace(_relativePath: string): Promise<string> {
		return Promise.reject(new Error("Workspace bridge is unavailable"));
	}
}
/**
 * Real bridge: forwards pushContext ??app store (so Naia's system prompt
 * picks it up), and routes onToolCall registrations for app tool execution.
 *
 * App tools execute in the Shell (WebView). When the Agent receives a
 * app tool call from the LLM, it forwards it here via callTool().
 *
 * appId is required for key namespacing in getSecret/setSecret/logBehavior.
 */
export class ActiveAppBridge implements NaiaContextBridge {
	private handlers = new Map<string, ToolHandler>();

	constructor(private readonly appId: string = "__builtin__") {}

	pushContext(ctx: AppContext): void {
		// Dynamic import avoids circular dep (stores/app ??app-registry ??stores/app)
		import("../stores/app").then(({ useAppStore }) => {
			const state = useAppStore.getState();
			if (ctx.type !== "bgm" && this.appId !== "__builtin__" && state.activeApp !== this.appId) return;
			state.setActiveAppContext(ctx, this.appId);
		});
	}

	hasToolHandler(toolName: string): boolean {
		return this.handlers.has(toolName);
	}

	hasAnyToolHandler(): boolean {
		return this.handlers.size > 0;
	}

	onToolCall(toolName: string, handler: ToolHandler): () => void {
		this.handlers.set(toolName, handler);
		registerActiveAppBridge(this.appId, this, toolName);
		return () => {
			if (this.handlers.get(toolName) === handler) {
				this.handlers.delete(toolName);
			}
			if (
				this.handlers.size === 0 &&
				activeAppBridges.get(this.appId) === this
			) {
				activeAppBridges.delete(this.appId);
			}
		};
	}

	/** Called when Agent forwards a app tool call from the LLM. */
	async callTool(
		toolName: string,
		args: Record<string, unknown>,
		options?: { timeoutMs?: number },
	): Promise<string> {
		const tool = appRegistry
			.get(this.appId)
			?.tools?.find((item) => item.name === toolName);
		const validationError = validateAppToolParameters(tool, args);
		if (validationError) throw new Error(validationError);
		const handler = this.handlers.get(toolName);
		if (!handler) return `No handler registered for tool: ${toolName}`;
		const timeoutMs =
			typeof options?.timeoutMs === "number" &&
			Number.isFinite(options.timeoutMs) &&
			options.timeoutMs > 0
				? options.timeoutMs
				: DEFAULT_APP_TOOL_TIMEOUT_MS;
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const result = await Promise.race([
				Promise.resolve().then(() => handler(args)),
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => {
						reject(
							new Error(
								`App tool "${toolName}" timed out after ${timeoutMs}ms`,
							),
						);
					}, timeoutMs);
				}),
			]);
			return result ?? "ok";
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
	}

	logBehavior(event: string, data?: Record<string, unknown>): Promise<void> {
		return logBehavior(this.appId, event, data);
	}

	queryBehavior(filter?: BehaviorFilter): Promise<BehaviorEntry[]> {
		return queryBehavior({ ...filter, appId: this.appId });
	}

	getSecret(key: string): Promise<string | null> {
		return getSecretKey(`app:${this.appId}:${key}`);
	}

	setSecret(key: string, value: string): Promise<void> {
		return saveSecretKey(`app:${this.appId}:${key}`, value);
	}

	readFile(path: string): Promise<string> {
		return invoke<string>("app_read_file", { path });
	}

	runShell(cmd: string, args?: string[]): Promise<ShellResult> {
		return invoke<ShellResult>("app_run_shell", { cmd, args: args ?? [] });
	}

	sandboxRoot(): Promise<string> {
		return getAppSandboxRoot(this.appId);
	}

	openInWorkspace(relativePath: string): Promise<string> {
		return openAppSandboxFileInWorkspace(this.appId, relativePath);
	}
}
// ??? App Props ?????????????????????????????????????????????????????????????

export interface AppCenterProps {
	naia: NaiaContextBridge;
}

// ??? Descriptor ??????????????????????????????????????????????????????????????

// ??? App API ???????????????????????????????????????????????????????????????

/**
 * Built-in apps expose a versioned API for other apps to call without
 * importing internal component modules.
 *
 * Registered via `appRegistry.updateApi(id, api)` when the app mounts,
 * cleared when it unmounts. Callers use `appRegistry.getApi<T>(id)`.
 */
// biome-ignore lint/suspicious/noExplicitAny: intentionally open API contract
export type AppApi = Record<string, (...args: any[]) => unknown>;

/** A skill procedure specification declared in app.json. */
export interface AppSkillSpec {
	id: string;
	version?: string;
	path?: string;
}

/** Data use and privacy declaration in app.json. */
export interface AppDataUseSpec {
	leavesDevice?: string[];
	leaves_device?: string[];
	note?: string;
}

/** Full description of an app. Register via `appRegistry.register()`. */
export interface AppDescriptor {
	/** Unique identifier, e.g. "avatar", "browser", "issues" */
	id: string;
	/** Human-readable name shown in AppBar */
	name: string;
	/** Semantic version declared by the app manifest (e.g. "0.2.0") */
	version?: string;
	/** Localized names (locale ??label). Falls back to `name` if locale not found. */
	names?: Record<string, string>;
	/** Optional icon ??emoji string (e.g. "?뱷") */
	icon?: string;
	/** Inline SVG content loaded from the app's icon file. Takes priority over `icon`. */
	iconSvg?: string;
	/** Absolute path to index.html ??if set, app renders via iframe (asset protocol). */
	htmlEntry?: string;
	/** Schema version declared by the app manifest (1 or undefined = legacy, 2+ = v2) */
	manifestVersion?: number;
	/** Profile mode derived from manifestVersion ("legacy" | "v2") */
	profile?: "legacy" | "v2";
	/** Localized descriptions (locale -> text) */
	descriptions?: Record<string, string>;
	thumbnailUrl?: string;
	/** AI system context declaration or path */
	context?: string;
	/** Skills declared by the app */
	skills?: AppSkillSpec[];
	/** Required permissions declared by the app */
	permissions?: string[];
	/** Allowed host network / domain patterns */
	hostPermissions?: string[];
	/** Optional permissions */
	optionalPermissions?: string[];
	/** App / skill dependencies */
	requires?: string[];
	/** Localized help documentation paths (locale -> path) */
	help?: Record<string, string>;
	/** Privacy and data use disclosures */
	dataUse?: AppDataUseSpec;
	/** App publisher identifier */
	publisher?: string;
	/**
	 * Built-in apps (browser, workspace) cannot be deleted by the user.
	 * Installed apps (~/.naia/apps/) should omit this or set false.
	 */
	builtIn?: boolean;
	/**
	 * Keep-alive: app is always mounted, shown/hidden via CSS opacity.
	 * Native-embed apps (e.g. browser via X11 XReparentWindow) can also use
	 * keepAlive:true when paired with explicit IPC hide/show commands ??CSS
	 * opacity alone cannot hide native windows, but IPC commands can.
	 * Defaults to true for builtIn apps.
	 */
	keepAlive?: boolean;
	/**
	 * Delay the first mount until the app is activated. After that first mount,
	 * keepAlive semantics still apply, so listeners survive app switches.
	 */
	deferMountUntilActive?: boolean;
	/**
	 * "installed" ??loaded from ~/.naia/apps/ at runtime.
	 * Omit or "code" for apps bundled in the shell's source.
	 * AppBar uses this to decide whether to also delete from disk on remove.
	 */
	source?: "installed" | "code";
	/** Rust asserted that this installed manifest came from a verified Store artifact. */
	storeSignatureVerified?: boolean;
	storeSignatureIssuedAtMs?: number;
	/** Store tool names hidden after entitlement revocation, for recovery guidance. */
	revokedStoreToolNames?: string[];
	/** Paid store-only app rendered exclusively from verified authenticated gateway bytes. */
	paidArtifactOnly?: boolean;
	/** Center component ??owns the entire right area layout. */
	center: React.ComponentType<AppCenterProps>;
	/**
	 * Tools Naia can call while this app is active.
	 * Sent to the Agent as proxy stubs; handlers registered via NaiaContextBridge.onToolCall.
	 */
	tools?: NaiaTool[];
	/** Current app context snapshot for Naia */
	getContext?: () => AppContext;
	/** Called when this app becomes active */
	onActivate?: () => void;
	/** Called when this app is deactivated */
	onDeactivate?: () => void;
	/**
	 * Programmatic API exposed to other apps.
	 * Set/cleared by the app component via `appRegistry.updateApi()`.
	 * Typed via `appRegistry.getApi<MyAppApi>(id)`.
	 */
	api?: AppApi;
}

export function shouldMountKeepAliveApp(
	descriptor: AppDescriptor,
	activatedAppIds: ReadonlySet<string>,
	closedAppIds?: ReadonlySet<string>,
): boolean {
	if (closedAppIds?.has(descriptor.id)) return false;
	return (
		!descriptor.deferMountUntilActive || activatedAppIds.has(descriptor.id)
	);
}

// ??? Registry ????????????????????????????????????????????????????????????????

class AppRegistryImpl {
	private apps = new Map<string, AppDescriptor>();

	register(app: AppDescriptor): void {
		this.apps.set(app.id, app);
	}

	updateStoreSignatureVerified(id: string, verified: boolean): void {
		const app = this.apps.get(id);
		if (app?.source === "installed") {
			app.storeSignatureVerified = verified;
			if (!verified) {
				app.revokedStoreToolNames =
					app.tools?.map((tool) => tool.name) ?? app.revokedStoreToolNames;
				app.tools = [];
			}
		}
	}

	setVerifiedPaidAppTools(id: string, tools: NaiaTool[]): void {
		const app = this.apps.get(id);
		if (app?.source === "installed" && app.paidArtifactOnly === true) {
			app.tools = [...tools];
			app.storeSignatureVerified = true;
		}
	}

	clearVerifiedPaidAppTools(id: string): void {
		const app = this.apps.get(id);
		if (app?.source === "installed" && app.paidArtifactOnly === true) {
			app.tools = [];
			app.storeSignatureVerified = false;
		}
	}

	unregister(id: string): void {
		this.apps.delete(id);
	}

	get(id: string): AppDescriptor | undefined {
		return this.apps.get(id);
	}

	list(): AppDescriptor[] {
		return Array.from(this.apps.values());
	}

	/**
	 * Get the live API exposed by a app.
	 * Returns undefined if the app is not registered or has no API mounted.
	 *
	 * @example
	 * const api = appRegistry.getApi<WorkspaceAppApi>("workspace");
	 * api?.openFile("/path/to/file.ts");
	 */
	getApi<T extends AppApi = AppApi>(id: string): T | undefined {
		return this.apps.get(id)?.api as T | undefined;
	}

	/**
	 * Set (or clear) the live API for a app.
	 * Called by the app component on mount/unmount.
	 */
	updateApi(id: string, api: AppApi | undefined): void {
		const app = this.apps.get(id);
		if (app) app.api = api;
	}
}

/** Module-level singleton. Import and call `.register()` from each app module. */
export const appRegistry = new AppRegistryImpl();
