"use client";

import { useState } from "react";

import { StorageOverview } from "@/components/storage-overview";
import { StorageReset } from "@/components/storage-reset";

/** The storage table and the reset under it; a reset measures the folder again. */
export function StoragePanel() {
  const [measured, setMeasured] = useState(0);
  return (
    <>
      <StorageOverview key={measured} />
      <StorageReset onReset={() => setMeasured((count) => count + 1)} />
    </>
  );
}
