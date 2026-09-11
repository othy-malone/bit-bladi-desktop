import { test, expect, type Page } from "@playwright/test";

/**
 * The real golden path (§22 audit, 2026-09-07 — the previous version of this
 * file simulated a "kitchen" login/screen that has never existed in this
 * codebase: there is no KITCHEN role, no PIN for one in the seed data, and
 * the kitchen only ever receives a printed KOT, never a login — see
 * README "Post-launch changes", product decision 2026-09-03):
 *
 * waiter login → select table → add items → send order (KOT auto-prints,
 * no kitchen actor to "mark ready") → waiter prints the bill → cashier opens
 * the bill → cashier confirms payment → receipt generated → table becomes
 * available again.
 *
 * Two separate browser contexts simulate two separate staff terminals.
 */

const WAITER = { pin: "4862" };
const CASHIER = { pin: "3790" };
const TABLE = "T02";

async function login(page: Page, creds: { pin: string }) {
  await page.goto("/login");
  // The PIN pad is hidden behind a "Login" button until tapped — the app
  // shows a plain welcome screen first (LoginPage.tsx `showPinPad` state).
  await page.getByRole("button", { name: "Login", exact: true }).click();
  for (const digit of creds.pin) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
  // PINs are 4–6 digits now, so the pad waits for "Sign in" instead of submitting at 4.
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("waiter sends an order and prints the bill, cashier settles it", async ({ browser }) => {
  const waiterPage = await (await browser.newContext()).newPage();
  const cashierPage = await (await browser.newContext()).newPage();

  await test.step("waiter logs in and sees the tables grid", async () => {
    await login(waiterPage, WAITER);
    await expect(waiterPage.getByRole("heading", { name: "Tables" })).toBeVisible();
  });

  await test.step("waiter opens the table and it starts Available", async () => {
    await expect(waiterPage.getByRole("button", { name: new RegExp(TABLE) })).toContainText("Available");
    await waiterPage.getByRole("button", { name: new RegExp(TABLE) }).click();
    await expect(waiterPage.getByText(`Table ${TABLE}`)).toBeVisible();
  });

  await test.step("waiter adds an item and sends the order", async () => {
    await waiterPage.getByRole("button", { name: /^Chicken /, exact: false }).first().click();
    await expect(waiterPage.getByText("No items yet.")).not.toBeVisible();
    await waiterPage.getByRole("button", { name: "Send Order" }).click();
    await expect(waiterPage.getByText(/sent to the kitchen/)).toBeVisible();
  });

  await test.step("waiter prints the bill for the customer", async () => {
    await waiterPage.getByRole("button", { name: "Print Bill" }).click();
    await expect(waiterPage.getByText(/Bill printed by/)).toBeVisible();
  });

  await test.step("cashier logs in and settles the bill", async () => {
    await login(cashierPage, CASHIER);
    await expect(
      cashierPage.getByRole("heading", { name: "Tables — select one to settle its bill" })
    ).toBeVisible();
    await expect(cashierPage.getByRole("button", { name: new RegExp(TABLE) })).toContainText("Occupied");
    // A cashier's table tap goes straight to the bill (TablesPage.tsx
    // `isCashierView` routes to /bills/:id, not /tables/:id).
    await cashierPage.getByRole("button", { name: new RegExp(TABLE) }).click();
    await expect(cashierPage.getByText("Orders on this bill")).toBeVisible();

    const amountInput = cashierPage.locator("#amount");
    await expect(amountInput).not.toHaveValue("");
    await cashierPage.getByRole("button", { name: "Confirm Payment" }).click();
    await expect(cashierPage.getByText("Bill settled. The table is now available.")).toBeVisible();
  });

  await test.step("the table is available again for the next guest", async () => {
    await waiterPage.goto("/tables");
    await expect(waiterPage.getByRole("button", { name: new RegExp(TABLE) })).toContainText("Available");
  });
});
