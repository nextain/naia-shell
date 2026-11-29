export const WEB_ADK_REPO = "nextain/naia-adk";
export const WEB_ADK_COMMIT = "28edfb8e808747f686fe80f3950ffee4dac44477";
export const WEB_ADK_DIRS = ["projects/naia-template-project", "work"] as const;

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
