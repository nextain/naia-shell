export const WEB_CSP =
	"script-src 'self' 'wasm-unsafe-eval' https://www.googletagmanager.com https://www.clarity.ms https://scripts.clarity.ms; worker-src 'self'; frame-src 'self' https://apps-sandbox.naia.land https://dev.naia.land https://naia.land https://www.naia.land https://www.youtube.com https://www.youtube-nocookie.com; img-src 'self' blob: data: https://*.naia.land https://naia.land https://stnaiapub83b29893.blob.core.windows.net https://i.ytimg.com https://*.ytimg.com https://www.google-analytics.com https://*.google-analytics.com https://*.googletagmanager.com https://*.clarity.ms https://c.bing.com; object-src 'none'; base-uri 'self'";

export const WEB_GUEST_CSP = WEB_CSP.replace(
	"'wasm-unsafe-eval'",
	"'wasm-unsafe-eval' 'unsafe-eval'",
);

export const PAID_APP_FRAME_CSP =
	"default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; worker-src blob:; object-src 'none'; frame-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";

export const WEB_GUEST_ASSET_DIR = "codex-guest/";
export const PAID_APP_FRAME_ASSET = "paid-app-frame.html";

export function cspForWebPath(requestUrl: string, base: string): string {
	const normalizedBase = base.endsWith("/") ? base : `${base}/`;
	const { pathname } = new URL(requestUrl, "http://localhost");
	if (pathname === `${normalizedBase}${PAID_APP_FRAME_ASSET}`) {
		return PAID_APP_FRAME_CSP;
	}
	return pathname.startsWith(`${normalizedBase}${WEB_GUEST_ASSET_DIR}`)
		? WEB_GUEST_CSP
		: WEB_CSP;
}

interface GuestCspRequest {
	url?: string;
}

interface GuestCspResponse {
	setHeader(name: string, value: string): unknown;
}

export function createGuestCspMiddleware(
	base: string,
): (req: GuestCspRequest, res: GuestCspResponse, next: () => void) => void {
	return (req, res, next) => {
		const csp = cspForWebPath(req.url ?? "/", base);
		if (csp !== WEB_CSP) {
			res.setHeader("Content-Security-Policy", csp);
			const setHeader = res.setHeader.bind(res);
			res.setHeader = (name: string, value: string) =>
				name.toLowerCase() === "content-security-policy"
					? res
					: setHeader(name, value);
		}
		next();
	};
}
