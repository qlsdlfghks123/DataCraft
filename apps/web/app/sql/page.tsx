import type { Metadata } from "next";

import { SqlStudio } from "@/components/sql/sql-studio";

export const metadata: Metadata = { title: "SQL" };

/** The header is part of `SqlStudio`: its "AI 도우미" button opens the panel beside the editor. */
export default function SqlPage() {
  return <SqlStudio />;
}
