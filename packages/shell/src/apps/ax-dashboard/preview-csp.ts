/**
 * Lesson preview isolation policy.
 *
 * The shell keeps its own strict `WEB_CSP` (no `unsafe-inline`), which a
 * `srcdoc` frame inherits — so lesson inline scripts (e.g. the class price
 * filter) cannot run in the production web build. Instead the preview panel
 * renders each document as an opaque-origin `blob:` URL inside
 * `sandbox="allow-scripts"` (no `allow-same-origin`, so the lesson cannot
 * touch the parent frame) and injects this document-local policy, which
 * allows only inline lesson JS/CSS while cutting every network channel.
 */
export const PREVIEW_CSP =
	"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
	"img-src data: blob:; media-src data: blob:; font-src data:; " +
	"connect-src 'none'; frame-src 'none'; child-src 'none'; " +
	"object-src 'none'; base-uri 'none'; form-action 'none'";

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`;
const HEAD_OPEN_TAG = /<head[^>]*>/i;

/**
 * Return `html` with the preview isolation policy injected. A document that
 * already carries its own policy keeps it (policies intersect, so the
 * stricter of the two always wins for network access).
 */
export function injectPreviewCsp(html: string): string {
	if (HEAD_OPEN_TAG.test(html)) {
		return html.replace(HEAD_OPEN_TAG, (match) => `${match}${CSP_META}`);
	}
	return `${CSP_META}${html}`;
}
