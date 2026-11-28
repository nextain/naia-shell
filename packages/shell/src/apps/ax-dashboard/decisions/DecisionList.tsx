import { useMemo, useState } from "react";
import {
	type AxDecisionRecord,
	decisionVerdictLabel,
} from "./decisions";

export interface DecisionListProps {
	items: AxDecisionRecord[];
	onOpenDoc?: (docPath: string) => void;
}

type VerdictFilter = "all" | "approved" | "rejected" | "expired" | "pending";

export function DecisionList({ items, onOpenDoc }: DecisionListProps) {
	const [filter, setFilter] = useState<VerdictFilter>("all");
	const [query, setQuery] = useState("");

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return items.filter((item) => {
			if (filter !== "all" && item.verdict !== filter) return false;
			if (q) {
				const haystack =
					`${item.code} ${item.toolName} ${item.target} ${item.verdict} ${item.note ?? ""}`.toLowerCase();
				if (!haystack.includes(q)) return false;
			}
			return true;
		});
	}, [items, filter, query]);

	return (
		<div className="ax-decisions-panel" data-testid="ax-decisions-panel">
			<div className="ax-panel-toolbar">
				<div className="ax-dashboard__tabs">
					{(["all", "approved", "rejected", "expired", "pending"] as const).map(
						(v) => (
							<button
								key={v}
								type="button"
								className={`ax-btn${filter === v ? " ax-btn--primary" : ""}`}
								onClick={() => setFilter(v)}
							>
								{v === "all" ? "전체" : decisionVerdictLabel(v)}
							</button>
						),
					)}
				</div>
				<input
					type="search"
					className="ax-input"
					placeholder="승인 코드·도구·대상 검색..."
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
			</div>

			{filtered.length === 0 ? (
				<div className="ax-empty">
					<code>opfs://naia-adk/ax/decisions.json</code>에 기록된 결정·승인 이력이
					없습니다.
				</div>
			) : (
				<div className="ax-decision-list">
					{filtered.map((item) => {
						const docTarget =
							item.docPath ||
							(item.target.startsWith("work/docs/") ? item.target : null);
						return (
							<article
								key={item.id}
								className="ax-decision-card"
								data-testid={`ax-decision-item-${item.id}`}
							>
								<div className="ax-decision-card__top">
									<code className="ax-decision-code">{item.code || item.id}</code>
									<span className={`ax-pill ax-verdict--${item.verdict}`}>
										{decisionVerdictLabel(item.verdict)}
									</span>
								</div>
								<div className="ax-decision-card__meta">
									<span>
										도구: <strong>{item.toolName || "-"}</strong>
									</span>
									<span>
										대상: <code>{item.target || "-"}</code>
									</span>
									{item.payloadHash && (
										<span>
											해시: <code>{item.payloadHash.slice(0, 12)}…</code>
										</span>
									)}
									<span>시각: {item.decidedAt.replace("T", " ").slice(0, 19)}</span>
								</div>
								{item.note && <p className="ax-decision-card__note">{item.note}</p>}
								{docTarget && onOpenDoc && (
									<div className="ax-decision-card__actions">
										<button
											type="button"
											className="ax-btn ax-btn--link"
											onClick={() => onOpenDoc(docTarget)}
										>
											📄 연결 문서 열기
										</button>
									</div>
								)}
							</article>
						);
					})}
				</div>
			)}
		</div>
	);
}
