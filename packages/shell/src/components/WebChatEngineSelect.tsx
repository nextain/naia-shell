import { useEffect, useState } from "react";
import { getLocale } from "../lib/i18n";
import {
	selectWebChatEngine,
	startWebChatEngineSync,
	syncWebChatEngineWithStoredChoice,
	type WebChatEngineSelectStatus,
} from "../lib/web-runtime/web-chat-engine-choice";
import {
	getWebChatEngine,
	type WebChatEngine,
} from "../lib/web-runtime/web-engine-select";

export interface WebChatEngineSelectDeps {
	readEngine?: () => WebChatEngine;
	selectEngine?: (
		engine: WebChatEngine,
	) => Promise<WebChatEngineSelectStatus>;
	syncEngine?: () => unknown;
}

function unavailableNotice(): string {
	return getLocale().toLowerCase().startsWith("ko")
		? "Vivari Codex 엔진을 쓸 수 없어 직접 대화로 되돌렸습니다."
		: "Vivari Codex engine is unavailable; switched back to direct chat.";
}

/**
 * 학생 대화 진입점의 엔진 선택기. 직접 대화와 Vivari Codex 중 고르고,
 * 고른 값은 저장된 뒤 빌드 번들로 설치된다. 자산이 없으면 직접 대화로
 * 되돌리고 그 까닭을 알린다. (문구 키 추가 없이 리터럴로 둔다:
 * 엔진 이름·한 줄 안내는 20개 로케일 번역 체계를 건드리지 않는다.)
 */
export function WebChatEngineSelect(deps?: WebChatEngineSelectDeps) {
	const readEngine = deps?.readEngine ?? getWebChatEngine;
	const selectEngine = deps?.selectEngine ?? selectWebChatEngine;
	const [engine, setEngine] = useState<WebChatEngine>(() => readEngine());
	const [notice, setNotice] = useState(false);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		const sync =
			deps?.syncEngine ?? (() => void syncWebChatEngineWithStoredChoice());
		return startWebChatEngineSync({
			sync: () => {
				sync();
			},
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	async function handleChange(next: WebChatEngine): Promise<void> {
		if (busy) return;
		setBusy(true);
		try {
			const status = await selectEngine(next);
			setEngine(readEngine());
			setNotice(status === "unavailable");
		} finally {
			setBusy(false);
		}
	}

	return (
		<div className="web-chat-engine">
			<label className="web-chat-engine__label">
				<span className="web-chat-engine__title">Chat engine</span>
				<select
					data-testid="web-chat-engine-select"
					aria-label="Chat engine"
					className="web-chat-engine__select"
					value={engine}
					disabled={busy}
					onChange={(event) => void handleChange(event.target.value as WebChatEngine)}
				>
					<option value="direct">Direct chat</option>
					<option value="vivari-codex">Vivari Codex</option>
				</select>
			</label>
			{notice && (
				<p
					role="alert"
					data-testid="web-chat-engine-notice"
					className="web-chat-engine__notice"
				>
					{unavailableNotice()}
				</p>
			)}
		</div>
	);
}
