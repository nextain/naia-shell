export interface DecisionsBadgeProps {
	count: number;
}

export function DecisionsBadge({ count }: DecisionsBadgeProps) {
	if (count <= 0) return null;
	return (
		<span
			className="ax-dashboard__badge ax-dashboard__badge--decisions"
			data-testid="ax-decisions-badge"
			aria-label={`결정 이력 ${count}건`}
		>
			{count}
		</span>
	);
}
