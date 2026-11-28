// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createMemoryWebFs } from "../web-fs";
import {
	createVivariMountHost,
	verifyVivariMountRoundTrip,
} from "../vivari-mount";

function sha256Hex(data: string): string {
	return createHash("sha256").update(data, "utf8").digest("hex");
}

describe("vivari mount round trip (guest -> shell -> guest, restart re-read)", () => {
	it("keeps identical bytes and hash across shell write, guest read and restart", async () => {
		const fs = createMemoryWebFs();
		const shell = createVivariMountHost({ fs });
		const source = "# student note\n- hello vivari\n";
		const first = await verifyVivariMountRoundTrip({
			fs,
			guestPath: "/workspace/docs/notes.md",
			data: source,
		});
		expect(first.hostPath).toBe("naia-adk/work/docs/notes.md");
		expect(first.readBack).toBe(source);
		expect(first.readBack).not.toBeNull();
		expect(sha256Hex(first.readBack ?? "")).toBe(sha256Hex(source));

		// 손님이 같은 파일을 읽는다: 마운트 계약상 같은 호스트 바이트.
		const guestView = await shell.read("/workspace/docs/notes.md");
		expect(guestView).toBe(source);
		expect(sha256Hex(guestView ?? "")).toBe(sha256Hex(source));

		// 브라우저 재시작을 흉내: 같은 파일계 위에 새 마운트 호스트를 올린다.
		const restarted = createVivariMountHost({ fs });
		const reopened = await restarted.read("/workspace/docs/notes.md");
		expect(reopened).toBe(source);
		expect(sha256Hex(reopened ?? "")).toBe(sha256Hex(source));

		const listed = await restarted.list("/workspace/docs");
		expect(listed).toContain("notes.md");
	});

	it("rejects the round trip outside the mounted workspace", async () => {
		const fs = createMemoryWebFs();
		await expect(
			verifyVivariMountRoundTrip({
				fs,
				guestPath: "/workspace/../ax/x.md",
				data: "no",
			}),
		).rejects.toThrow(/vivari_mount_denied/);
		await expect(
			verifyVivariMountRoundTrip({
				fs,
				guestPath: "/etc/passwd",
				data: "no",
			}),
		).rejects.toThrow(/vivari_mount_denied/);
	});
});
