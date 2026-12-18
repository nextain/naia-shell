export const WEB_ADK_REPO = "nextain/naia-adk";
export const WEB_ADK_COMMIT = "bbdf430a2e1ca660b46b7ebb5bde35cc030e5084";
export const WEB_ADK_DIRS = [
	"projects/naia-template-project",
	"work",
	"work/docs",
	"work/vibe",
] as const;

export interface WebAdkFileSpec {
	path: string;
	size: number;
	sha1: string;
	base64?: string;
}

export interface WebAdkBundle {
	repo: string;
	commit: string;
	files: readonly WebAdkFileSpec[];
	dirs: readonly string[];
}
