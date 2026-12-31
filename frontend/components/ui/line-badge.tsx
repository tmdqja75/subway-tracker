import { getLineColor, lineLabel, shortLineLabel, textOnLine } from "../../lib/line-colors";

type LineBadgeProps = {
  line: string | null;
};

/** Colored circle labeling a station/leg's line, e.g. green "2" for Line 2. Decorative — pair with an accessible label on the surrounding element. */
export function LineBadge({ line }: LineBadgeProps) {
  return (
    <span aria-hidden="true" className="line-badge" style={{ background: getLineColor(line) }}>
      {shortLineLabel(line)}
    </span>
  );
}

/** The same badge with the line's whole name, for places that don't write it out beside it. */
export function LineNameBadge({ line }: { line: string }) {
  const color = getLineColor(line);
  return (
    <span aria-label={line} className="line-badge line-badge--name" role="img" style={{ background: color, color: textOnLine(color) }}>
      {lineLabel(line)}
    </span>
  );
}
