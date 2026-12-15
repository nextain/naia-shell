(() => {
	try {
		var w = typeof window !== "undefined" ? window : undefined;
		if (!w) return;
		var loc = w.location;
		var protocol = loc && loc.protocol;
		if (protocol !== "http:" && protocol !== "https:") return;
		if (w.__TAURI__ || w.__TAURI_INTERNALS__) return;
		var host = (loc && loc.hostname ? loc.hostname : "").toLowerCase();
		if (!host) return;
		if (
			host === "localhost" ||
			host === "127.0.0.1" ||
			host === "0.0.0.0" ||
			host === "[::1]" ||
			host === "::1" ||
			host === "tauri.localhost" ||
			host.slice(-10) === ".localhost"
		) {
			return;
		}
		var doc =
			w.document || (typeof document !== "undefined" ? document : undefined);
		if (!doc) return;
		var meta = doc.querySelector
			? doc.querySelector('meta[name="naia-clarity-id"]')
			: null;
		var rawId =
			meta && meta.getAttribute
				? String(meta.getAttribute("content") || "").trim()
				: "";
		if (!/^[A-Za-z0-9_-]{4,32}$/.test(rawId)) return;
		var clarityId = rawId;

		if (typeof w.clarity !== "function") {
			var stub = function () {
				(stub.q = stub.q || []).push(
					Array.prototype.slice.call(arguments),
				);
			};
			stub.q = [];
			w.clarity = stub;
		}
		var invokeClarity = function (args) {
			try {
				w.clarity.apply(null, args);
			} catch (err) {
				/* silent */
			}
		};
		var readConsent = function () {
			try {
				var ls =
					w.localStorage ||
					(typeof localStorage !== "undefined" ? localStorage : null);
				var value = ls ? ls.getItem("naia_cookie_consent") : null;
				return value === "accepted";
			} catch (err) {
				return false;
			}
		};
		var syncConsent = function () {
			var granted = readConsent();
			invokeClarity([
				"consentv2",
				{
					ad_Storage: "denied",
					analytics_Storage: granted ? "granted" : "denied",
				},
			]);
		};
		syncConsent();

		var existing = doc.querySelector
			? doc.querySelector('script[data-clarity="true"]')
			: null;
		if (!existing) {
			var script = doc.createElement("script");
			script.async = true;
			script.src = "https://www.clarity.ms/tag/" + clarityId;
			if (script.setAttribute) {
				script.setAttribute("data-clarity", "true");
			} else {
				script["data-clarity"] = "true";
			}
			var parent = doc.head || doc.documentElement;
			if (parent && parent.appendChild) parent.appendChild(script);
		}

		if (w.addEventListener) {
			w.addEventListener("naia-cookie-consent-changed", syncConsent);
			w.addEventListener("storage", function (event) {
				if (event && event.key === "naia_cookie_consent") syncConsent();
			});
		}
	} catch (err) {
		/* silent: telemetry must never break the app */
	}
})();
