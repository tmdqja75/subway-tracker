import { getLineColor } from "../../lib/line-colors";

interface LineBarProps {
  legs: { line_key: string | null; section_time: number }[];
}

/** The lines of a trip, each as long as its share of the ride. */
export function LineBar({ legs }: LineBarProps) {
  return (
    <span aria-label={legs.map((leg) => leg.line_key ?? "기타 노선").join(", ")} className="line-bar" role="img">
      {legs.map((leg, index) => (
        <i key={index} style={{ flexGrow: Math.max(leg.section_time, 1), background: getLineColor(leg.line_key) }} />
      ))}
    </span>
  );
}
