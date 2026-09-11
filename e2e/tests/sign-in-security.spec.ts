import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Production hardening C2/M4 in a real browser, on the e2e server's own
 * seeded database (playwright.config.ts):
 *
 *   - a PIN a manager sets is only a starting PIN: at first sign-in the
 *     person must choose their own, and an easy one is refused on the spot;
 *   - the shared terminal warns, then signs out, after the idle time.
 */

const API = "http://localhost:4001/api/v1";
const MANAGER_PIN = "527194";
const WAITER_PIN = "4862";

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function apiLogin(request: APIRequestContext, pin: string) {
  const res = await request.post(`${API}/auth/login`, { data: { pin } });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).data.accessToken as string;
}

async function uiLogin(page: Page, pin: string) {
  await page.goto("/login");
  await page.getByRole("button", { name: "Login", exact: true }).click();
  for (const digit of pin) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("a PIN a manager sets must be replaced by the person at their first sign-in", async ({ page, request }) => {
  const manager = await apiLogin(request, MANAGER_PIN);
  const created = await request.post(`${API}/users`, {
    headers: auth(manager),
    data: { name: "E2E Starter", pin: "6391", role: "WAITER" },
  });
  expect(created.status()).toBe(201);

  await uiLogin(page, "6391");
  await expect(page.getByRole("heading", { name: "Choose a new PIN" })).toBeVisible();

  await page.getByLabel("Current PIN", { exact: true }).fill("6391");
  await page.getByLabel("New PIN", { exact: true }).fill("1234");
  // The rule's own message (the screen's intro also says "too easy to guess").
  await expect(page.getByText(/^That PIN is too easy to guess/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save new PIN" })).toBeDisabled();

  await page.getByLabel("New PIN", { exact: true }).fill("7053");
  await page.getByLabel("Confirm new PIN", { exact: true }).fill("7053");
  await page.getByRole("button", { name: "Save new PIN" }).click();
  await expect(page.getByRole("heading", { name: "Tables" })).toBeVisible();

  // The starting PIN the manager knew no longer works; the person's own does.
  expect((await request.post(`${API}/auth/login`, { data: { pin: "6391" } })).status()).toBe(401);
  expect((await request.post(`${API}/auth/login`, { data: { pin: "7053" } })).status()).toBe(200);
});

test("the shared terminal warns, then signs out after the idle time", async ({ page, request }) => {
  test.setTimeout(180_000);
  const manager = await apiLogin(request, MANAGER_PIN);
  expect((await request.patch(`${API}/settings`, { headers: auth(manager), data: { idleLogoutMinutes: 1 } })).ok()).toBeTruthy();

  try {
    await uiLogin(page, WAITER_PIN);
    await expect(page.getByRole("heading", { name: "Tables" })).toBeVisible();

    const warning = page.getByRole("alertdialog", { name: "Signing out soon" });
    await expect(warning).toBeVisible({ timeout: 45_000 });
    await page.getByRole("button", { name: "Stay signed in" }).click();
    await expect(warning).toBeHidden();

    // No more activity: the warning comes back, then the terminal signs out.
    await expect(warning).toBeVisible({ timeout: 45_000 });
    await expect(page).toHaveURL(/\/login/, { timeout: 45_000 });
    await expect(page.getByRole("button", { name: "Login", exact: true })).toBeVisible();
  } finally {
    await request.patch(`${API}/settings`, { headers: auth(manager), data: { idleLogoutMinutes: 15 } });
  }
});
