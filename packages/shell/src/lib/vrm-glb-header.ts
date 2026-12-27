const GLB_MAGIC = 0x46546c67; // "glTF" little-endian

/**
 * Validates the 12-byte GLB header used by VRM 0.x and VRM 1.0 files.
 */
export function isValidVrmGlbHeader(bytes: Uint8Array): boolean {
	if (bytes.byteLength < 12) return false;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const magic = view.getUint32(0, true);
	const version = view.getUint32(4, true);
	const totalLength = view.getUint32(8, true);
	return magic === GLB_MAGIC && version === 2 && totalLength >= 20;
}
