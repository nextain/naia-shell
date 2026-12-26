export const OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
export const OPEN_METEO_TIMEOUT_MS = 10_000;

export type WeatherFetchLike = (
	input: string,
	init?: { signal?: AbortSignal },
) => Promise<{
	ok: boolean;
	status: number;
	json(): Promise<unknown>;
}>;

/**
 * Fetch current temperature and WMO weather code from the public Open-Meteo
 * forecast endpoint. Forwards caller AbortSignal and enforces a timeout.
 */
export async function fetchOpenMeteoWeather(
	lat: number,
	lon: number,
	signal?: AbortSignal,
	fetchImpl?: WeatherFetchLike,
	timeoutMs = OPEN_METEO_TIMEOUT_MS,
): Promise<{ tempC: number; code: number }> {
	const doFetch =
		fetchImpl ?? (globalThis.fetch as unknown as WeatherFetchLike);
	if (typeof doFetch !== "function") {
		throw new Error("fetch unavailable");
	}
	const url = `${OPEN_METEO_FORECAST_URL}?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&current=temperature_2m,weather_code&timezone=auto`;
	const controller = new AbortController();
	const onAbort = () => controller.abort(signal?.reason);
	if (signal) {
		if (signal.aborted) {
			controller.abort(signal.reason);
		} else {
			signal.addEventListener("abort", onAbort, { once: true });
		}
	}
	const timer = setTimeout(() => {
		controller.abort(new Error(`open-meteo timeout after ${timeoutMs}ms`));
	}, timeoutMs);
	try {
		const res = await doFetch(url, { signal: controller.signal });
		if (!res.ok) {
			throw new Error(`open-meteo HTTP ${res.status}`);
		}
		let body: unknown;
		try {
			body = await res.json();
		} catch (err) {
			throw new Error(
				`open-meteo invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
		const current =
			body && typeof body === "object" && !Array.isArray(body)
				? (body as { current?: unknown }).current
				: undefined;
		const tempC =
			current && typeof current === "object" && !Array.isArray(current)
				? (current as { temperature_2m?: unknown }).temperature_2m
				: undefined;
		const code =
			current && typeof current === "object" && !Array.isArray(current)
				? (current as { weather_code?: unknown }).weather_code
				: undefined;
		if (
			typeof tempC !== "number" ||
			!Number.isFinite(tempC) ||
			typeof code !== "number" ||
			!Number.isFinite(code)
		) {
			throw new Error("open-meteo malformed weather payload");
		}
		return { tempC, code };
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
	}
}
