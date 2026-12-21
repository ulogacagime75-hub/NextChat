import type { ReactNode } from "react";

// Keep the table's native column sizing and semantics. Only its viewport
// shrinks to the available width, in both ordinary and paginated messages.
export function MarkdownTable({ children }: { children?: ReactNode }) {
  return (
    <div className="markdown-table-scroll">
      <table>{children}</table>
    </div>
  );
}
