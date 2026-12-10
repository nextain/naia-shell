import { describe, expect, it } from "vitest";
import type { AgentResponseChunk } from "../types";
import {
	WIRE_ERROR_CODES,
	isWireErrorCode,
	wireErrorMessage,
} from "../wire-errors";

type ErrorChunk = Extract<AgentResponseChunk, { type: "error" }>;

/**
 * local-bridge-client가 error 조각에 넣는 실제 코드들이다.
 * emitResponse(Record<string, unknown>)를 거쳐 오므로 WireErrorCode 합집합
 * 밖의 값 — 어댑터 종료 코드 2종, 페어링·타임아웃 등 브리지 코드, 서버가
 * 보낸 임의 문자열(serverCode) — 이 그대로 chunk.code에 도착한다.
 * 8a287892의 ChatArea 비교가 tsc TS2367/TS2322로 깨진 것이 이 간극이다.
 */
const BRIDGE_RUNTIME_CODES = [
	"adapter_auth_required",
	"adapter_unavailable",
	"turn_timeout",
	"local_bridge_unpaired",
	"local_bridge_unauthorized",
	"local_bridge_http_error",
	"local_bridge_network_error",
	"local_bridge_error",
	"approval_required",
	// 서버 HTTP error 본문이 보낸 임의 코드도 그대로 흐른다.
	"some_future_server_code",
] as const;

describe("error chunk code accepts runtime bridge codes", () => {
	it("브리지 실제 코드를 error 조각 code에 그대로 담을 수 있다", () => {
		for (const code of BRIDGE_RUNTIME_CODES) {
			const chunk: ErrorChunk = {
				type: "error",
				requestId: "req-1",
				code,
				message: "bridge detail",
			};
			expect(chunk.code).toBe(code);
		}
	});

	it("WireErrorCode 24종은 그대로 담을 수 있다(회귀 없음)", () => {
		expect(WIRE_ERROR_CODES).toHaveLength(24);
		for (const code of WIRE_ERROR_CODES) {
			const chunk: ErrorChunk = {
				type: "error",
				requestId: "req-1",
				code,
				message: "wire detail",
			};
			expect(chunk.code).toBe(code);
		}
	});

	it("브리지 코드는 WireErrorCode가 아니어서 번역 키 표가 바뀌지 않는다", () => {
		for (const code of BRIDGE_RUNTIME_CODES) {
			expect(isWireErrorCode(code)).toBe(false);
			expect(wireErrorMessage(code, "raw bridge text")).toBe("raw bridge text");
		}
	});
});
