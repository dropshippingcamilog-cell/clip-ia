import { expect, test } from "@playwright/test";

test("la página principal abre el acceso local", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Tus videos largos");
  await page.locator("header").getByRole("link", { name: "Iniciar sesión" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Qué bueno tenerte de vuelta");
});

test("el formulario de acceso expone campos utilizables y cómo cambiar la contraseña", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByLabel("Correo electrónico")).toHaveAttribute("type", "email");
  await expect(page.getByLabel("Contraseña")).toHaveAttribute("type", "password");
  await expect(page.getByRole("button", { name: /Iniciar sesión/ })).toBeVisible();
  await expect(page.getByText("npm run owner:password")).toBeVisible();
});

test("las páginas de registro y recuperación ya no existen", async ({ page }) => {
  for (const path of ["/register", "/forgot-password", "/reset-password", "/two-factor"]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
  }
});
