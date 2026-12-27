import { expect, type Page } from "@playwright/test";

export async function expectCompletedTaskActivity(
  page: Page,
  entries: readonly string[],
): Promise<void> {
  for (const entry of entries) {
    await expect(
      page.getByRole("button", { name: `Completed ${entry}`, exact: true }),
    ).toBeVisible();
  }
}
