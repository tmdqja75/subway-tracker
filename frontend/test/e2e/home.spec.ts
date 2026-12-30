import { expect, test } from "@playwright/test";

import { mockApi, serve } from "../../e2e/fixtures";

test("says when the journey can't be loaded instead of offering a new one", async ({ page }) => {
  await serve(page, mockApi());
  await page.route("**/api/journeys/current", (route) => route.fulfill({ status: 503, body: "" }));
  await page.goto("/");

  await expect(page).toHaveTitle("Subway Tracker");
  await expect(page.getByRole("main", { name: "지하철 여정" })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "여정 정보를 불러오지 못했어요." })).toBeVisible();
  await expect(page.getByRole("button", { name: "다시 시도" })).toBeVisible();
  await expect(page.getByRole("region", { name: "저장한 경로" })).toHaveCount(0);
});
