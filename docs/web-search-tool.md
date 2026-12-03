# Web Worker `web_search` Tool Contract

> Scope: `packages/shell/web-worker/web-search-tool.ts` & `packages/shell/web-worker/agent-worker.ts`

## Overview

일반 웹 채팅 워커(`agent-worker.ts`)에서 실시간 웹 검색(오늘 날씨, 최신 뉴스, 실시간 정보, 사실 확인 등)을 수행하기 위해 `web_search` 도구를 등록·실행합니다.

- **비키오스크 모드 (`!isKioskDemo()`)**: `toolExecutor.specs()`에 `web_search` 노출 및 `webSearchExecutor.execute(call, opts)` 위임.
- **키오스크 데모 모드 (`isKioskDemo() === true`)**: 외부 검색 차단 정책에 따라 `web_search` 미노출·미위임.

## Tool Specification

- **Name**: `web_search`
- **Parameters**:
  - `query` (`string`, required): 검색 질의어 (앞뒤 공백 제거 후 빈 문자열이면 오류 반환)
  - `limit` (`integer`, optional, `1..10`, default `5`): 최대 검색 결과 수 (범위 초과 시 `[1, 10]`으로 클램프)

## Gateway Request Contract

- **Endpoint resolution (`resolveWebSearchEndpoint(baseUrl)`)**:
  - `http://`·`https://` 절대 URL 또는 `/` 루트 상대 경로의 트레일링 슬래시 및 `/v1`(또는 `/v1/web-search`) 접미사를 정규화해 `${originOrBase}/v1/web-search`를 생성합니다.
  - 빈 문자열, 공백/제어문자 포함, 프로토콜 상대(`//...`), 경로 탈출(`..`), 비-HTTP(S) 스킴은 `null`을 반환해 안전하게 차단합니다.
- **Method & Query**: `GET ${endpoint}?q=${encodeURIComponent(query)}&limit=${limit}`
- **Headers**:
  - `Accept: application/json`
  - `apiKey` 존재 시 `Authorization: Bearer ${apiKey}`
- **Dynamic Config**: `agent-worker.ts`는 세션 중 갱신되는 `provider.chat(config)` (`labGatewayUrl`/`naiaKey`/`apiKey`), `chat_request`, `creds_update`, `config`/`model_config` 메시지에서 최신 `baseUrl`/`apiKey`를 동적 getter(`getConfig`)로 공급합니다.
- **Timeout**: 기본 15초(`15_000ms`) `AbortController` 타임아웃 및 외부 `opts.signal` 취소 전파.

## Response & Error Contract

- **2xx Success**: `{ output, isError: false }`
  - JSON 응답의 `answer` 또는 `summary`와 `results` 또는 `items`(`title`, `url`, `snippet`/`description`/`content`)를 정규화해 모델이 바로 인용할 수 있는 JSON 문자열로 직렬화합니다.
- **Error Handling (No-Throw)**:
  - 빈 `query`: `{ output: "query is required", isError: true }` (네트워크 요청 미발생)
  - `baseUrl` 누락/유효하지 않음, HTTP `401`/`403`/`429`/`5xx`, 네트워크 오류, 타임아웃/취소: 예외를 throw하지 않고 `{ output: "web_search failed (...)", isError: true }` 반환.
