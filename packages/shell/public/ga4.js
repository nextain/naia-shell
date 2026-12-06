(() => {
	const loc = window.location;
	const protocol = loc && loc.protocol;
	const host = (loc && loc.hostname ? loc.hostname : "").toLowerCase();
	if (protocol !== "http:" && protocol !== "https:") return;
	if (window.__TAURI__ || window.__TAURI_INTERNALS__) return;
	if (!host || host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0" || host === "[::1]" || host === "::1" || host === "tauri.localhost" || host.endsWith(".localhost")) return;

	const id = "G-R3HHTFQNGS";
	const src = `https://www.googletagmanager.com/gtag/js?id=${id}`;
	window.dataLayer = window.dataLayer || [];
	function gtag() {
		window.dataLayer.push(arguments);
	}
	window.gtag = window.gtag || gtag;
	window.gtag("consent", "default", {
		analytics_storage: "denied",
		ad_storage: "denied",
		ad_user_data: "denied",
		ad_personalization: "denied",
		region: [
			"AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR",
			"DE", "GR", "HU", "IS", "IE", "IT", "LV", "LI", "LT", "LU",
			"MT", "NL", "NO", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
			"GB", "CH",
		],
	});
	window.gtag("consent", "default", {
		analytics_storage: "granted",
		ad_storage: "denied",
		ad_user_data: "denied",
		ad_personalization: "denied",
	});
	const doc = window.document;
	if (doc && !doc.querySelector(`script[src="${src}"]`)) {
		const script = doc.createElement("script");
		script.async = true;
		script.src = src;
		(doc.head || doc.documentElement).appendChild(script);
	}
	window.gtag("js", new Date());
	window.gtag("config", id);
	const pathname = (loc && loc.pathname) || "/";
	if (pathname.startsWith("/visual-agent") || pathname.startsWith("/app")) {
		const isVisualAgent = pathname.startsWith("/visual-agent");
		window.gtag("event", "visual_agent_open", {
			page_path: pathname,
			entry_surface: isVisualAgent ? "visual_agent" : "app",
		});
		if (typeof window.fetch === "function") {
			window
				.fetch("/api/telemetry/product", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						event: isVisualAgent ? "visual_agent_open" : "app_open",
					}),
					keepalive: true,
				})
				.catch(() => {});
		}
	}
})();
