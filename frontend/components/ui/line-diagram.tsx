"use client";

import { type CSSProperties, useEffect, useRef } from "react";

import { textOnLine } from "../../lib/line-colors";
import type { SelectableTrain } from "../../lib/trains";

export interface DiagramStation {
  name: string;
  state: "passed" | "current" | "ahead";
}

interface LineDiagramProps {
  stations: DiagramStation[];
  color: string;
  /** Placed by their `track`, counted from the current stop. */
  trains?: SelectableTrain[];
  selected?: string | null;
  onSelect?: (trainNo: string) => void;
}

const ROW = 44; // also the smallest comfortable touch target

export function LineDiagram({ stations, color, trains = [], selected, onSelect }: LineDiagramProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const current = Math.max(stations.findIndex((station) => station.state === "current"), 0);
  const passed = stations.filter((station) => station.state === "passed").length;

  useEffect(() => {
    const box = scrollRef.current;
    if (box) {
      box.scrollTop = (current + 0.5) * ROW - box.clientHeight / 2;
    }
  }, [current]);

  // Names slide down past each other when trains are close; the cars stay exact.
  let lowest = -Infinity;
  const placed = [...trains].sort((a, b) => a.track - b.track).map((train) => {
    const car = (current + train.track) * ROW;
    lowest = Math.max(car, lowest + ROW);
    return { train, car, name: lowest };
  });
  const height = Math.max(stations.length * ROW, lowest + ROW);
  const style = { "--line": color, "--on-line": textOnLine(color), height } as CSSProperties;

  return (
    <div className="line-diagram" ref={scrollRef} tabIndex={-1}>
      <div className="line-diagram__track" style={style}>
        <span className="line-diagram__rail" style={{ top: ROW / 2, height: Math.max(stations.length - 1, 0) * ROW }} />
        <span className="line-diagram__rail line-diagram__rail--passed" style={{ top: ROW / 2, height: passed * ROW }} />
        <ol>
          {stations.map((station, index) => (
            <li
              aria-current={station.state === "current" ? "step" : undefined}
              data-state={station.state}
              key={index}
              style={{ height: ROW }}
            >
              {station.name}
            </li>
          ))}
        </ol>
        {placed.map(({ train, car, name }) => (
          <div key={train.trainNo}>
            <span aria-hidden="true" className="line-diagram__car" data-testid="diagram-car" style={{ top: car }} />
            <button
              aria-label={`${train.label}, ${train.where}`}
              aria-pressed={train.trainNo === selected}
              className="line-diagram__train"
              data-ahead={train.ahead || undefined}
              onClick={() => onSelect?.(train.trainNo)}
              style={{ top: name }}
              type="button"
            >
              <span>{train.label}</span>
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
