import type { CSSProperties } from "react";

import { textOnLine } from "../../lib/line-colors";

interface StationSignProps {
  prev: string | null;
  center: string;
  next: string | null;
  color: string;
  expanded?: boolean;
  onToggle?: () => void;
}

/** A platform sign: a band in the line's color with the stop in a plate at its centre. */
export function StationSign({ prev, center, next, color, expanded, onToggle }: StationSignProps) {
  const size = center.length > 8 ? 21 : center.length > 6 ? 24 : 29;
  const style = { "--line": color, "--on-line": textOnLine(color), "--sign-size": `${size}px` } as CSSProperties;
  return (
    <div className="station-sign" style={style}>
      <span className="station-sign__side">{prev}</span>
      {onToggle ? (
        <button aria-expanded={expanded ?? false} className="station-sign__center" onClick={onToggle} type="button">
          {center}
        </button>
      ) : <strong className="station-sign__center">{center}</strong>}
      <span className="station-sign__side station-sign__side--next">{next}</span>
    </div>
  );
}
