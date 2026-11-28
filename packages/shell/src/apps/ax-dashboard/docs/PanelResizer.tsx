import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { beginDragUserSelect, clampSize, getNextSizeFromKey } from "./panel-size";

export interface PanelResizerProps {
	label: string;
	value: number;
	min: number;
	max: number;
	step?: number;
	direction?: 1 | -1;
	onChange: (next: number) => void;
	onReset?: () => void;
}

export function PanelResizer({
	label,
	value,
	min,
	max,
	step = 16,
	direction = 1,
	onChange,
	onReset,
}: PanelResizerProps) {
	const dragRef = useRef<{
		startX: number;
		startValue: number;
		prevUserSelect: string;
	} | null>(null);

	function handlePointerDown(e: PointerEvent<HTMLDivElement>) {
		if (e.button !== 0) return;
		e.currentTarget.setPointerCapture(e.pointerId);
		const prevUserSelect = beginDragUserSelect(
			typeof document !== "undefined" ? document.body.style : null,
		);
		dragRef.current = {
			startX: e.clientX,
			startValue: value,
			prevUserSelect,
		};
	}

	function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
		const drag = dragRef.current;
		if (!drag) return;
		const delta = (e.clientX - drag.startX) * direction;
		onChange(clampSize(drag.startValue + delta, min, max));
	}

	function handlePointerUp(e: PointerEvent<HTMLDivElement>) {
		const drag = dragRef.current;
		if (!drag) return;
		dragRef.current = null;
		try {
			e.currentTarget.releasePointerCapture(e.pointerId);
		} catch {
			// ignore
		}
		if (typeof document !== "undefined") {
			document.body.style.userSelect = drag.prevUserSelect;
		}
	}

	function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
		const next = getNextSizeFromKey(
			e.key,
			value,
			min,
			max,
			step,
			direction === -1,
		);
		if (next !== value) {
			e.preventDefault();
			onChange(next);
		}
	}

	return (
		<div
			role="separator"
			aria-orientation="vertical"
			aria-label={label}
			aria-valuemin={min}
			aria-valuemax={max}
			aria-valuenow={Math.round(value)}
			tabIndex={0}
			className="ax-panel-resizer"
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={handlePointerUp}
			onDoubleClick={() => onReset?.()}
			onKeyDown={handleKeyDown}
		/>
	);
}
