export interface LabelBox {
  id: string;
  /** The point being named, in pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  priority: number;
}

export type LabelSide = "left" | "right" | "hidden";

/** Puts each label left or right of its point, hiding the least important that don't fit. */
export function placeLabels(boxes: LabelBox[], gap: number): Record<string, LabelSide> {
  const taken: Array<{ left: number; right: number; top: number; bottom: number }> = [];
  const result: Record<string, LabelSide> = {};
  const ordered = [...boxes].sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : 1));

  for (const box of ordered) {
    result[box.id] = "hidden";
    for (const side of ["left", "right"] as const) {
      const left = side === "left" ? box.x - gap - box.width : box.x + gap;
      const rect = { left, right: left + box.width, top: box.y - box.height / 2, bottom: box.y + box.height / 2 };
      const free = taken.every((other) =>
        rect.right <= other.left || rect.left >= other.right || rect.bottom <= other.top || rect.top >= other.bottom);
      if (free) {
        taken.push(rect);
        result[box.id] = side;
        break;
      }
    }
  }
  return result;
}
