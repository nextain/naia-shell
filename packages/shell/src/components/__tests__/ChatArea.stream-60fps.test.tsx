// @vitest-environment jsdom
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStreamDeltaBatcher } from "../../lib/chat-service";
import { NvaStackedAlphaGL } from "../../lib/avatar/nva-stacked-alpha-gl";
import { ChatMarkdown } from "../ChatMarkdown";

const renderMermaid = vi.fn();
const initializeMermaid = vi.fn();
vi.mock("mermaid", () => ({
	default: {
		initialize: initializeMermaid,
		render: (...args: unknown[]) => renderMermaid(...args),
	},
}));

describe("P0-5 & P1-2 streaming 60fps + WebGL dirty frame guard", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe("StreamDeltaBatcher (rAF batching)", () => {
		it("coalesces multiple text/thinking deltas into a single flush per animation frame", () => {
			const scheduled: Array<() => void> = [];
			const onFlush = vi.fn();
			const batcher = createStreamDeltaBatcher({
				onFlush,
				scheduleFrame: (cb) => {
					scheduled.push(cb);
					return scheduled.length;
				},
				cancelFrame: vi.fn(),
			});

			batcher.pushText("안녕");
			batcher.pushText("하세요");
			batcher.pushThinking("생각 ");
			batcher.pushThinking("중");
			batcher.pushText("!");

			expect(onFlush).not.toHaveBeenCalled();
			expect(scheduled).toHaveLength(1);

			scheduled[0]?.();
			expect(onFlush).toHaveBeenCalledTimes(1);
			expect(onFlush).toHaveBeenCalledWith({
				text: "안녕하세요!",
				thinking: "생각 중",
			});
		});

		it("flushes immediately and cancels pending frame on terminal flush()", () => {
			const cancelFrame = vi.fn();
			const onFlush = vi.fn();
			const batcher = createStreamDeltaBatcher({
				onFlush,
				scheduleFrame: () => 42,
				cancelFrame,
			});

			batcher.pushText("부분");
			batcher.pushThinking("추론");
			batcher.flush();

			expect(cancelFrame).toHaveBeenCalledWith(42);
			expect(onFlush).toHaveBeenCalledTimes(1);
			expect(onFlush).toHaveBeenCalledWith({
				text: "부분",
				thinking: "추론",
			});

			// Second flush with empty buffers is a no-op
			batcher.flush();
			expect(onFlush).toHaveBeenCalledTimes(1);
		});

		it("drops buffered deltas and cancels scheduled frame on reset()", () => {
			const cancelFrame = vi.fn();
			const onFlush = vi.fn();
			const batcher = createStreamDeltaBatcher({
				onFlush,
				scheduleFrame: () => 99,
				cancelFrame,
			});

			batcher.pushText("버려질 텍스트");
			batcher.reset();

			expect(cancelFrame).toHaveBeenCalledWith(99);
			batcher.flush();
			expect(onFlush).not.toHaveBeenCalled();
		});
	});

	describe("ChatMarkdown unclosed mermaid fence deferral during streaming", () => {
		it("defers mermaid.render() while a mermaid fence is unclosed during streaming and renders once closed", async () => {
			renderMermaid.mockResolvedValue({ svg: "<svg><text>diagram</text></svg>" });

			const { rerender } = render(
				<ChatMarkdown isStreaming>{"설명\n\n```mermaid\ngraph TD\nA --> B"}</ChatMarkdown>,
			);

			// Give any microtasks a chance to fire
			await act(async () => {
				await Promise.resolve();
			});
			expect(renderMermaid).not.toHaveBeenCalled();

			// Closing the fence triggers mermaid.render once
			rerender(
				<ChatMarkdown isStreaming>{"설명\n\n```mermaid\ngraph TD\nA --> B\n```"}</ChatMarkdown>,
			);
			await waitFor(() => expect(renderMermaid).toHaveBeenCalledTimes(1));
		});
	});

	describe("NvaStackedAlphaGL dirty frame guard", () => {
		function createFakeGl() {
			return {
				VERTEX_SHADER: 0x8b31,
				FRAGMENT_SHADER: 0x8b30,
				COMPILE_STATUS: 0x8b81,
				LINK_STATUS: 0x8b82,
				ARRAY_BUFFER: 0x8892,
				STATIC_DRAW: 0x88e4,
				FLOAT: 0x1406,
				TEXTURE_2D: 0x0de1,
				TEXTURE_WRAP_S: 0x2802,
				TEXTURE_WRAP_T: 0x2803,
				TEXTURE_MIN_FILTER: 0x2801,
				TEXTURE_MAG_FILTER: 0x2800,
				CLAMP_TO_EDGE: 0x812f,
				LINEAR: 0x2601,
				RGBA: 0x1908,
				UNSIGNED_BYTE: 0x1401,
				TRIANGLE_STRIP: 0x0005,
				createShader: vi.fn(() => ({})),
				shaderSource: vi.fn(),
				compileShader: vi.fn(),
				getShaderParameter: vi.fn(() => true),
				getShaderInfoLog: vi.fn(() => ""),
				deleteShader: vi.fn(),
				createProgram: vi.fn(() => ({})),
				attachShader: vi.fn(),
				linkProgram: vi.fn(),
				getProgramParameter: vi.fn(() => true),
				getProgramInfoLog: vi.fn(() => ""),
				deleteProgram: vi.fn(),
				useProgram: vi.fn(),
				createBuffer: vi.fn(() => ({})),
				bindBuffer: vi.fn(),
				bufferData: vi.fn(),
				getAttribLocation: vi.fn(() => 0),
				enableVertexAttribArray: vi.fn(),
				vertexAttribPointer: vi.fn(),
				createTexture: vi.fn(() => ({})),
				bindTexture: vi.fn(),
				texParameteri: vi.fn(),
				getUniformLocation: vi.fn(() => ({})),
				uniform1i: vi.fn(),
				uniform2f: vi.fn(),
				uniform1f: vi.fn(),
				viewport: vi.fn(),
				texImage2D: vi.fn(),
				drawArrays: vi.fn(),
				loseContext: vi.fn(),
				getExtension: vi.fn(() => null),
			};
		}

		it("skips duplicate gl.texImage2D uploads when video, currentTime, and dimensions are unchanged", () => {
			const gl = createFakeGl();
			const canvas = document.createElement("canvas");
			vi.spyOn(canvas, "getContext").mockImplementation(((type: string) =>
				type === "webgl" ? gl : null) as unknown as typeof canvas.getContext);

			const renderer = new NvaStackedAlphaGL(canvas);
			const video = {
				videoWidth: 720,
				videoHeight: 2560,
				readyState: 4,
				currentTime: 1.24,
			} as unknown as HTMLVideoElement;

			expect(renderer.draw(video)).toBe(true);
			expect(gl.texImage2D).toHaveBeenCalledTimes(1);
			expect(gl.drawArrays).toHaveBeenCalledTimes(1);

			// Same frame repeated (e.g. 120Hz ProMotion on 25fps clip) -> skip upload
			expect(renderer.draw(video)).toBe(true);
			expect(renderer.draw(video)).toBe(true);
			expect(gl.texImage2D).toHaveBeenCalledTimes(1);
			expect(gl.drawArrays).toHaveBeenCalledTimes(1);

			// Next frame (currentTime advances) -> uploads again
			(video as { currentTime: number }).currentTime = 1.28;
			expect(renderer.draw(video)).toBe(true);
			expect(gl.texImage2D).toHaveBeenCalledTimes(2);
			expect(gl.drawArrays).toHaveBeenCalledTimes(2);

			// Different video element at same currentTime -> uploads again
			const video2 = {
				videoWidth: 720,
				videoHeight: 2560,
				readyState: 4,
				currentTime: 1.28,
			} as unknown as HTMLVideoElement;
			expect(renderer.draw(video2)).toBe(true);
			expect(gl.texImage2D).toHaveBeenCalledTimes(3);

			renderer.dispose();
		});
	});
});
