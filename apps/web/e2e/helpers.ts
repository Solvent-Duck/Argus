import { type APIRequestContext, expect, type Page } from "@playwright/test";

/** Ends every session the bridge has open, active or in the background, so none carries into the next test. */
export async function endActiveSession(request: APIRequestContext): Promise<void> {
  const health = await (await request.get("/api/health")).json();
  const open: string[] = Array.isArray(health.open) ? health.open : [];
  if (!open.length) return;
  const { token } = await (await request.get("/api/token")).json();
  const headers = { "content-type": "application/json", "x-argus-token": token };
  for (const id of open) await request.post(`/api/sessions/${id}/close`, { headers, data: {} });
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
