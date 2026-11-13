import { expect, type Page } from "@playwright/test";

/** Unique per run so a spec can be repeated against the same stack. */
export const suffix = Date.now().toString(36);

/**
 * Imports CSV text as a new dataset through the upload screen. Identical
 * files are refused as duplicates, so content should differ per run.
 */
export async function importCsv(page: Page, name: string, content: string) {
  await page.goto("/datasets");
  await page.getByLabel("불러올 파일").setInputFiles({
    name: `${name}.csv`,
    mimeType: "text/csv",
    buffer: Buffer.from(content, "utf-8"),
  });
  await page.getByRole("button", { name: "불러오기", exact: true }).click();
  await expect(page.getByText(`‘${name}’ 버전 1`)).toBeVisible();
}
