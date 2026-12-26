/**
 * Extension-based MIME types for workspace file previews and downloads.
 * Leaf module (no imports) so boot-entry code can use it without pulling
 * the bridge client graph.
 */
export function resolveWorkspaceMimeType(name: string): string {
	const dot = name.lastIndexOf(".");
	const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
	switch (ext) {
		case "webm":
			return "video/webm";
		case "mp4":
			return "video/mp4";
		case "mov":
			return "video/quicktime";
		case "png":
			return "image/png";
		case "jpg":
		case "jpeg":
			return "image/jpeg";
		case "webp":
			return "image/webp";
		case "gif":
			return "image/gif";
		case "svg":
			return "image/svg+xml";
		case "avif":
			return "image/avif";
		case "bmp":
			return "image/bmp";
		case "mp3":
			return "audio/mpeg";
		case "wav":
			return "audio/wav";
		case "ogg":
			return "audio/ogg";
		case "m4a":
			return "audio/mp4";
		case "flac":
			return "audio/flac";
		case "aac":
			return "audio/aac";
		case "weba":
			return "audio/webm";
		case "html":
			return "text/html";
		case "json":
			return "application/json";
		case "md":
			return "text/markdown";
		case "nva":
			return "application/zip";
		case "vrm":
			return "model/gltf-binary";
		case "onnx":
			return "application/octet-stream";
		case "gz":
			return "application/gzip";
		default:
			return "";
	}
}
