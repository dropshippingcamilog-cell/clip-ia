import { expect, test } from "@playwright/test";

test("el proyecto muestra el fotograma del video local", async ({ page }) => {
  test.skip(process.env.E2E_LOCAL_MODE !== "true", "Requiere activar el modo local para acceder al proyecto real.");
  test.setTimeout(60_000);

  await page.goto("/dashboard");
  const card = page.locator(".project-card").first();
  await expect(card).toBeVisible();
  const poster = card.locator(".project-card-thumb-image");
  const posterResponse = page.waitForResponse((response) => response.url().includes("/api/assets/") && new URL(response.url()).pathname.endsWith("/thumbnail"), { timeout: 30_000 });
  await card.scrollIntoViewIfNeeded();
  await expect(poster).toBeVisible();
  const response = await posterResponse;
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("image/jpeg");
  await expect.poll(() => poster.evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0);
});
