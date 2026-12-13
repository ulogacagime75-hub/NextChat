// Slice the visible range without copying or memoizing the entire mutable history.
export function messageWindow<T>(
  parts: readonly (readonly T[])[],
  start: number,
  count: number,
): T[] {
  const visible: T[] = [];
  for (const part of parts) {
    if (start >= part.length) {
      start -= part.length;
      continue;
    }
    visible.push(...part.slice(start, start + count - visible.length));
    if (visible.length >= count) break;
    start = 0;
  }
  return visible;
}
