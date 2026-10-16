import { type APIRequestContext, expect, type Page } from "@playwright/test";

/** Ends whatever session the bridge has active, so it cannot steer the next test's page. */
export async function endActiveSession(request: APIRequestContext): Promise<void> {
  const health = await (await request.get("/api/health")).json();
  if (!health.active || health.active.state === "closed") return;
  const { token } = await (await request.get("/api/token")).json();
  const headers = { "content-type": "application/json", "x-argus-token": token };
  await request.post(`/api/sessions/${health.active.id}/close`, { headers, data: {} });
}

/**
 * With a bridge the app opens on a blank chat; the smoke tests look at the bundled sample run, on its canvas
 * (`#canvas` skips the Board, home).
 */
export async function openSample(page: Page): Promise<void> {
  await page.goto("/#canvas");
  await expect(page.locator("#runsel")).toHaveValue("new");
  await page.locator("#runsel").selectOption("sample");
}
