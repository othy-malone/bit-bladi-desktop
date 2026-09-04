import { test, expect, type Page } from "@playwright/test";

/**
 * The full golden path from §39: waiter login → select table → add items →
 * send order → kitchen receives KOT → kitchen marks ready → cashier opens
 * bill → cashier pays → receipt generated → table becomes available.
 * Three separate browser contexts simulate three separate staff terminals.
 */

const WAITER = { pin: "4444" };
const KITCHEN = { pin: "5555" };
const CASHIER = { pin: "3333" };
const TABLE = "T02";

async function login(page: Page, creds: { pin: string }) {
  await page.goto("/login");
  for (const digit of creds.pin) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
}

test("waiter sends an order, kitchen prepares it, cashier settles the bill", async ({ browser }) => {
  const waiterPage = await (await browser.newContext()).newPage();
  const kitchenPage = await (await browser.newContext()).newPage();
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

  await test.step("kitchen sees the ticket and marks it ready", async () => {
    await login(kitchenPage, KITCHEN);
    await expect(kitchenPage.getByText(`Table ${TABLE}`)).toBeVisible();
    await kitchenPage.getByRole("button", { name: "Ready" }).click();
    await expect(kitchenPage.getByText(`Table ${TABLE}`)).not.toBeVisible();
  });

  await test.step("cashier settles the bill", async () => {
    await login(cashierPage, CASHIER);
    await expect(cashierPage.getByRole("button", { name: new RegExp(TABLE) })).toContainText("Occupied");
    await cashierPage.getByRole("button", { name: new RegExp(TABLE) }).click();
    await expect(cashierPage.getByText("Orders on this bill")).toBeVisible();

    const amountInput = cashierPage.locator("#amount");
    await expect(amountInput).not.toHaveValue("");
    await cashierPage.getByRole("button", { name: "Settle Bill" }).click();
    await expect(cashierPage.getByText("Bill settled. The table is now available.")).toBeVisible();
  });

  await test.step("the table is available again for the next guest", async () => {
    await waiterPage.goto("/tables");
    await expect(waiterPage.getByRole("button", { name: new RegExp(TABLE) })).toContainText("Available");
  });
});
