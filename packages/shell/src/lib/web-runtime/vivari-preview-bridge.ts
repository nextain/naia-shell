import { getWebBasePath } from "./web-assets";

export interface VivariPreviewPort {
	port: number;
	url: string;
}

export interface VivariPreviewWorkerLike {
	postMessage(message: unknown, transfer?: Transferable[]): void;
}

export interface VivariPreviewVmLike {
	internal?: {
		worker?: VivariPreviewWorkerLike;
	};
	on?: (
		event: string,
		listener: (...args: unknown[]) => void,
	) => (() => void) | undefined;
}

export interface ServiceWorkerContainerLike {
	controller?: { postMessage(message: unknown): void } | null;
	addEventListener(type: string, listener: (ev: MessageEvent) => void): void;
	removeEventListener(
		type: string,
		listener: (ev: MessageEvent) => void,
	): void;
}

export interface VivariPreviewBridgeHandle {
	listPorts(): VivariPreviewPort[];
	subscribePorts(listener: (ports: VivariPreviewPort[]) => void): () => void;
	registerHost(): void;
	detach(): void;
}

export function buildVivariPreviewUrl(
	port: number,
	subPath = "/",
	base?: string,
): string {
	const normalizedBase = getWebBasePath(base);
	const trimmed = subPath.trim();
	const cleanSubPath = !trimmed
		? "/"
		: trimmed.startsWith("/")
			? trimmed
			: `/${trimmed}`;
	return `${normalizedBase}__vv_preview/${Math.trunc(port)}${cleanSubPath}`;
}

export function attachVivariPreviewBridge(
	vm: VivariPreviewVmLike,
	options?: {
		serviceWorker?: ServiceWorkerContainerLike | null;
		base?: string;
		onPortsChange?: (ports: VivariPreviewPort[]) => void;
	},
): VivariPreviewBridgeHandle {
	const sw: ServiceWorkerContainerLike | null =
		options?.serviceWorker !== undefined
			? options.serviceWorker
			: typeof navigator !== "undefined" && "serviceWorker" in navigator
				? (navigator.serviceWorker as unknown as ServiceWorkerContainerLike)
				: null;

	const openPorts = new Map<number, VivariPreviewPort>();
	const subscribers = new Set<(ports: VivariPreviewPort[]) => void>();
	if (options?.onPortsChange) {
		subscribers.add(options.onPortsChange);
	}

	const listPorts = (): VivariPreviewPort[] =>
		[...openPorts.values()].sort((a, b) => a.port - b.port);

	const notifyPorts = (): void => {
		const snapshot = listPorts();
		for (const listener of subscribers) {
			try {
				listener(snapshot);
			} catch {
				// Ignore subscriber errors
			}
		}
	};

	const registerHost = (): void => {
		try {
			sw?.controller?.postMessage({ type: "VV_PREVIEW_REGISTER" });
		} catch {
			// Ignore when SW controller is not ready yet
		}
	};

	const onSwMessage = (event: MessageEvent): void => {
		const data = event.data as
			| {
					type?: unknown;
					port?: unknown;
					method?: unknown;
					url?: unknown;
					headers?: Record<string, string>;
					body?: Uint8Array | string;
			  }
			| null
			| undefined;
		if (!data || data.type !== "VV_HTTP_REQ") return;
		const replyPort = event.ports?.[0];
		const worker = vm.internal?.worker;
		if (!worker) {
			replyPort?.postMessage({
				status: 503,
				headers: { "content-type": "text/plain" },
				body: "Vivari kernel worker unavailable",
			});
			return;
		}
		const mc = new MessageChannel();
		mc.port1.onmessage = (workerEv: MessageEvent) => {
			try {
				replyPort?.postMessage(workerEv.data);
			} catch {
				// Ignore closed reply port
			}
		};
		try {
			worker.postMessage(
				{
					type: "vv-http",
					req: {
						port: Number(data.port),
						method: typeof data.method === "string" ? data.method : "GET",
						url: typeof data.url === "string" ? data.url : "/",
						headers: data.headers ?? {},
						body: data.body,
					},
				},
				[mc.port2],
			);
		} catch {
			replyPort?.postMessage({
				status: 502,
				headers: { "content-type": "text/plain" },
				body: "Failed to relay HTTP request to Vivari kernel",
			});
		}
	};

	const onControllerChange = (): void => {
		registerHost();
	};

	if (sw) {
		sw.addEventListener("message", onSwMessage);
		sw.addEventListener(
			"controllerchange",
			onControllerChange as unknown as (ev: MessageEvent) => void,
		);
		registerHost();
	}

	const unsubs: Array<() => void> = [];
	if (typeof vm.on === "function") {
		const offPort = vm.on("port", (rawPort: unknown, rawState: unknown) => {
			const port = Number(rawPort);
			if (!Number.isFinite(port) || port <= 0) return;
			if (rawState === "close") {
				if (openPorts.delete(port)) notifyPorts();
				return;
			}
			registerHost();
			openPorts.set(port, {
				port,
				url: buildVivariPreviewUrl(port, "/", options?.base),
			});
			notifyPorts();
		});
		if (offPort) unsubs.push(offPort);

		const offReady = vm.on("server-ready", (rawPort: unknown) => {
			const port = Number(rawPort);
			if (!Number.isFinite(port) || port <= 0) return;
			registerHost();
			openPorts.set(port, {
				port,
				url: buildVivariPreviewUrl(port, "/", options?.base),
			});
			notifyPorts();
		});
		if (offReady) unsubs.push(offReady);
	}

	return {
		listPorts,
		subscribePorts(listener) {
			subscribers.add(listener);
			return () => {
				subscribers.delete(listener);
			};
		},
		registerHost,
		detach() {
			for (const off of unsubs) {
				try {
					off();
				} catch {
					// Ignore teardown listener errors
				}
			}
			unsubs.length = 0;
			if (sw) {
				sw.removeEventListener("message", onSwMessage);
				sw.removeEventListener(
					"controllerchange",
					onControllerChange as unknown as (ev: MessageEvent) => void,
				);
			}
			subscribers.clear();
			openPorts.clear();
		},
	};
}
