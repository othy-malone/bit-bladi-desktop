import { test, expect, type Page } from "@playwright/test";

/**
 * The login screen appears before the POS service has finished starting
 * (up to a minute on a cold start of the desktop app). Staff typing a PIN
 * into that gap used to get "Can't reach the POS service"; now the screen
 * waits for the service and opens sign-in by itself.
 *
 * "Service not up yet" is simulated by refusing every API connection from
 * the page, which is exactly what the app sees before the server listens.
 */

const API_PATTERN = "http://localhost:4001/api/v1/**";
const WAITER_PIN = "4862";

async function serviceDown(page: Page) {
  await page.route(API_PATTERN, (route) => route.abort("connectionrefused"));
}
async function serviceUp(page: Page) {
  await page.unroute(API_PATTERN);
}

async function enterPin(page: Page, pin: string) {
  for (const digit of pin) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("the login screen waits for the POS service to start, then opens sign-in by itself", async ({ page }) => {
  await serviceDown(page);
  await page.goto("/login");

  await expect(page.getByText("Starting the POS...")).toBeVisible();
  // Nothing to type a PIN into while the service cannot answer.
  await page.waitForTimeout(2500);
  await expect(page.getByRole("button", { name: "Login", exact: true })).toHaveCount(0);
  await expect(page.getByText(/reach the POS service/)).toHaveCount(0);

  await serviceUp(page);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await enterPin(page, WAITER_PIN);
  await expect(page.getByRole("heading", { name: "Tables" })).toBeVisible();
});

test("a sign-in that cannot reach the service waits for it instead of showing an error", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "Login", exact: true }).click();

  await serviceDown(page);
  await enterPin(page, WAITER_PIN);
  await expect(page.getByText("Starting the POS...")).toBeVisible();
  await expect(page.getByText(/reach the POS service/)).toHaveCount(0);

  await serviceUp(page);
  await page.getByRole("button", { name: "Login", exact: true }).click();
  await enterPin(page, WAITER_PIN);
  await expect(page.getByRole("heading", { name: "Tables" })).toBeVisible();
});
