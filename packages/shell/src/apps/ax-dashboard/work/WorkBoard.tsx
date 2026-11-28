import { useMemo, useState } from "react";
import type { AxWorkCardUpsertInput } from "../ax-opfs-adapter";
import type { AxDocEntry } from "../ax-store";
import {
	type DetailStatusFilter,
	type LedgerCardItem,
	type LedgerStatus,
	type WorkBoardTab,
	detailStatusFilters,
	filterLedgerCards,
	formatDueLabel,
	ledgerStatusLabel,
	splitSummaryColumns,
	workBoardTabs,
} from "./work-ledger-view";

export interface WorkBoardProps {
	items: LedgerCardItem[];
	docs: AxDocEntry[];
	onUpsertCard: (input: AxWorkCardUpsertInput) => Promise<void>;
	onUpdateStatus: (id: string, status: LedgerStatus) => Promise<void>;
	onDeleteCard: (id: string) => Promise<void>;
	onOpenDoc: (docPath: string) => void;
	onAskNaiaWork?: (card: LedgerCardItem) => void;
}

const NEXT_STATUS_MAP: Record<LedgerStatus, LedgerStatus> = {
	open: "waiting_human",
	waiting_human: "done",
	escalated_human: "done",
	done: "open",
	dropped: "open",
};

export function WorkBoard({
	items,
	docs,
	onUpsertCard,
	onUpdateStatus,
	onDeleteCard,
	onOpenDoc,
	onAskNaiaWork,
}: WorkBoardProps) {
	const [subTab, setSubTab] = useState<WorkBoardTab>("summary");
	const [statusFilter, setStatusFilter] = useState<DetailStatusFilter>("todo");
	const [overdueOnly, setOverdueOnly] = useState(false);
	const [query, setQuery] = useState("");
	const [showForm, setShowForm] = useState(false);

	const [title, setTitle] = useState("");
	const [status, setStatus] = useState<LedgerStatus>("open");
	const [due, setDue] = useState("");
	const [resultDocPath, setResultDocPath] = useState("");
	const [note, setNote] = useState("");

	const tabs = useMemo(() => workBoardTabs("ko"), []);
	const filters = useMemo(() => detailStatusFilters("ko"), []);

	const summaryCols = useMemo(
		() => splitSummaryColumns(items, { overdueOnly, query, locale: "ko" }),
		[items, overdueOnly, query],
	);

	const detailItems = useMemo(
		() =>
			filterLedgerCards(items, {
				statusFilter: subTab === "archive" ? "done" : statusFilter,
				overdueOnly,
				query,
				locale: "ko",
			}),
		[items, subTab, statusFilter, overdueOnly, query],
	);

	async function handleCreateSubmit(e: React.FormEvent) {
		e.preventDefault();
		if (!title.trim()) return;
		await onUpsertCard({
			title: title.trim(),
			role: "naia",
			status,
			due: due.trim() || null,
			note: note.trim(),
			resultDocPath: resultDocPath.trim() || null,
		});
		setTitle("");
		setDue("");
		setNote("");
		setResultDocPath("");
		setShowForm(false);
	}

	function renderCard(card: LedgerCardItem) {
		return (
			<article
				key={card.id}
				className={`ax-work-card${card.overdue ? " ax-work-card--overdue" : ""}`}
				data-testid={`ax-work-card-${card.id}`}
			>
				<div className="ax-work-card__top">
					<strong className="ax-work-card__title">{card.title}</strong>
					<span className={`ax-pill ax-status--${card.status}`}>
						{ledgerStatusLabel(card.status)}
					</span>
				</div>
				{card.note && <p className="ax-work-card__note">{card.note}</p>}
				<div className="ax-work-card__meta">
					<span>담당: {card.role}</span>
					<span>기한: {formatDueLabel(card.due, card.overdue)}</span>
				</div>
				{card.resultLinks.length > 0 && (
					<div className="ax-work-card__links">
						{card.resultLinks.map((link, idx) => {
							const targetPath = link.path || link.displayPath;
							const docName = targetPath?.split("/").pop() ?? link.label;
							if (link.kind === "doc" && targetPath) {
								return (
									<button
										key={`${card.id}-link-${idx}`}
										type="button"
										className="ax-btn ax-btn--link"
										data-testid={`ax-work-doc-link-${docName}`}
										onClick={() => onOpenDoc(targetPath)}
									>
										📄 {link.label || docName}
									</button>
								);
							}
							return null;
						})}
					</div>
				)}
				<div className="ax-work-card__actions">
					<button
						type="button"
						className="ax-btn"
						onClick={() =>
							void onUpdateStatus(card.id, NEXT_STATUS_MAP[card.status])
						}
					>
						상태 → {ledgerStatusLabel(NEXT_STATUS_MAP[card.status])}
					</button>
					{onAskNaiaWork && (
						<button
							type="button"
							className="ax-btn"
							onClick={() => onAskNaiaWork(card)}
						>
							나이아에게 요청
						</button>
					)}
					<button
						type="button"
						className="ax-btn ax-btn--danger"
						onClick={() => void onDeleteCard(card.id)}
					>
						삭제
					</button>
				</div>
			</article>
		);
	}

	return (
		<div className="ax-work-board" data-testid="ax-work-panel">
			<div className="ax-panel-toolbar">
				<div className="ax-dashboard__tabs">
					{tabs.map((tab) => (
						<button
							key={tab.id}
							type="button"
							className={`ax-btn${subTab === tab.id ? " ax-btn--primary" : ""}`}
							onClick={() => setSubTab(tab.id)}
						>
							{tab.label}
						</button>
					))}
				</div>

				<div className="ax-dashboard__actions">
					<input
						type="search"
						className="ax-input"
						placeholder="작업 제목·메모 검색..."
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
					<label className="ax-check-label">
						<input
							type="checkbox"
							checked={overdueOnly}
							onChange={(e) => setOverdueOnly(e.target.checked)}
						/>
						기한 지남만
					</label>
					<button
						type="button"
						className="ax-btn ax-btn--primary"
						data-testid="ax-new-work-btn"
						onClick={() => setShowForm((v) => !v)}
					>
						+ 새 작업
					</button>
				</div>
			</div>

			{showForm && (
				<form
					className="ax-schedule-form"
					data-testid="ax-work-form"
					onSubmit={handleCreateSubmit}
				>
					<input
						className="ax-input"
						placeholder="작업 제목"
						value={title}
						onChange={(e) => setTitle(e.target.value)}
						required
					/>
					<select
						className="ax-select"
						value={status}
						onChange={(e) => setStatus(e.target.value as LedgerStatus)}
					>
						<option value="open">진행 중</option>
						<option value="waiting_human">사람 확인 대기</option>
						<option value="done">완료</option>
					</select>
					<input
						type="datetime-local"
						className="ax-input"
						value={due}
						onChange={(e) => setDue(e.target.value)}
					/>
					<select
						className="ax-select"
						value={resultDocPath}
						onChange={(e) => setResultDocPath(e.target.value)}
					>
						<option value="">결과 문서 연결 없음</option>
						{docs.map((d) => (
							<option key={d.path} value={d.path}>
								{d.name} ({d.path})
							</option>
						))}
					</select>
					<input
						className="ax-input ax-schedule-form__full"
						placeholder="메모 / 확인 사항"
						value={note}
						onChange={(e) => setNote(e.target.value)}
					/>
					<div className="ax-dashboard__actions ax-schedule-form__full">
						<button type="submit" className="ax-btn ax-btn--primary">
							작업 저장
						</button>
						<button
							type="button"
							className="ax-btn"
							onClick={() => setShowForm(false)}
						>
							취소
						</button>
					</div>
				</form>
			)}

			{subTab === "summary" ? (
				<div className="ax-work-columns">
					<section className="ax-work-col">
						<header className="ax-work-col__header">
							<strong>진행 중</strong>
							<span className="ax-pill">
								{summaryCols.openItems.length + summaryCols.processingItems.length}
							</span>
						</header>
						<div className="ax-work-col__list">
							{[...summaryCols.processingItems, ...summaryCols.openItems].length ===
							0 ? (
								<div className="ax-empty ax-empty--compact">진행 중인 작업이 없습니다.</div>
							) : (
								[...summaryCols.processingItems, ...summaryCols.openItems].map(
									renderCard,
								)
							)}
						</div>
					</section>

					<section className="ax-work-col">
						<header className="ax-work-col__header">
							<strong>사람 확인 대기</strong>
							<span className="ax-pill">{summaryCols.waitingItems.length}</span>
						</header>
						<div className="ax-work-col__list">
							{summaryCols.waitingItems.length === 0 ? (
								<div className="ax-empty ax-empty--compact">대기 중인 작업이 없습니다.</div>
							) : (
								summaryCols.waitingItems.map(renderCard)
							)}
						</div>
					</section>

					<section className="ax-work-col">
						<header className="ax-work-col__header">
							<strong>최근 완료</strong>
							<span className="ax-pill">{summaryCols.recentDoneItems.length}</span>
						</header>
						<div className="ax-work-col__list">
							{summaryCols.recentDoneItems.length === 0 ? (
								<div className="ax-empty ax-empty--compact">완료된 작업이 없습니다.</div>
							) : (
								summaryCols.recentDoneItems.map(renderCard)
							)}
						</div>
					</section>
				</div>
			) : (
				<div className="ax-work-detail">
					{subTab === "detail" && (
						<div className="ax-work-filter-row">
							{filters.map((f) => (
								<button
									key={f.id}
									type="button"
									className={`ax-btn${statusFilter === f.id ? " ax-btn--primary" : ""}`}
									onClick={() => setStatusFilter(f.id)}
								>
									{f.label}
								</button>
							))}
						</div>
					)}
					{detailItems.length === 0 ? (
						<div className="ax-empty">조건에 맞는 작업 카드가 없습니다.</div>
					) : (
						<div className="ax-work-grid">{detailItems.map(renderCard)}</div>
					)}
				</div>
			)}
		</div>
	);
}
