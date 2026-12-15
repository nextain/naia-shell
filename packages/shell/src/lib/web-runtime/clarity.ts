export const CLARITY_PROJECT_ID_RE = /^[A-Za-z0-9_-]{4,32}$/;

export function isValidClarityProjectId(id: string): boolean {
	return CLARITY_PROJECT_ID_RE.test(id);
}

export type ClarityEnvSource = Record<string, string | undefined>;

export function resolveNaiaClarityProjectId(
	env: ClarityEnvSource = process.env as ClarityEnvSource,
): string | null {
	const raw = (
		env.VITE_NAIA_CLARITY_PROJECT_ID ??
		env.NEXT_PUBLIC_CLARITY_PROJECT_ID ??
		""
	).trim();
	return raw !== "" && isValidClarityProjectId(raw) ? raw : null;
}

export function buildNaiaClarityMetaTag(
	env: ClarityEnvSource = process.env as ClarityEnvSource,
): string | null {
	const id = resolveNaiaClarityProjectId(env);
	return id === null ? null : `<meta name="naia-clarity-id" content="${id}">`;
}

export function injectNaiaClarityMeta(
	html: string,
	env: ClarityEnvSource = process.env as ClarityEnvSource,
): string {
	const tag = buildNaiaClarityMetaTag(env);
	if (tag === null) return html;
	return html.replace("<head>", `<head>\n    ${tag}`);
}
