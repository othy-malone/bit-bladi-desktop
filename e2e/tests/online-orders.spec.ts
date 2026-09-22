import { test, expect, type Page } from "@playwright/test";

/**
 * Online ordering, end to end (2026-09-18).
 *
 * Floor grid tile → new online order → order → KOT → bill → cashier →
 * payment, twice over, because the property that actually matters is that
 * two online orders stay two orders: separate order numbers, separate bills,
 * settled independently.
 *
 * There is deliberately no Take Away tile to test — a takeaway is sold as
 * ordinary "Take Away ..." menu items, which golden-path.spec.ts already
 * covers as the normal menu-item flow.
 */

const WAITER = { pin: "4862" };
const CASHIER = { pin: "3790" };

async function login(page: Page, creds: { pin: string }) {
  await page.goto("/login");
  await page.getByRole("button", { name: "Login", exact: true }).click();
  for (const digit of creds.pin) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // Wait for the signed-in home to actually render before navigating
  // anywhere. Without this the next page.goto() races the auth state and
  // RequireAuth bounces straight back to /login — which is exactly what it
  // did the first time this spec ran.
  await expect(page.getByRole("heading", { name: /^Tables/ })).toBeVisible();
}

/** Starts a new online order and sends a single item to the kitchen. */
async function sendOnlineOrder(page: Page) {
  await page.goto("/tables");
  await page.getByRole("button", { name: /^ONLINE/i }).click();
  await page.getByRole("button", { name: "New Online Order" }).click();
  await page.getByRole("button", { name: /^Chicken /, exact: false }).first().click();
  await page.getByRole("button", { name: "Send Order" }).click();
  await expect(page.getByText(/sent to the kitchen/)).toBeVisible();
  // The screen moves onto the created order, whose session id is the URL.
  await expect(page).toHaveURL(/\/online\/[0-9a-f-]{36}$/);
  return page.url().split("/online/")[1]!;
}

test("two online orders stay separate from floor grid to payment", async ({ browser }) => {
  const waiterPage = await (await browser.newContext()).newPage();
  const cashierPage = await (await browser.newContext()).newPage();

  await login(waiterPage, WAITER);
  await expect(waiterPage.getByRole("heading", { name: "Tables" })).toBeVisible();

  // The Online tile sits in the floor grid beside the tables — and there is
  // no Take Away tile, because a takeaway is not an order type.
  await expect(waiterPage.getByRole("button", { name: /^ONLINE/i })).toBeVisible();
  await expect(waiterPage.getByRole("button", { name: /take\s*away/i })).toHaveCount(0);

  const first = await sendOnlineOrder(waiterPage);
  const second = await sendOnlineOrder(waiterPage);
  expect(first).not.toBe(second);

  // Both are listed, separately, behind the tile.
  await waiterPage.goto("/online");
  await expect(waiterPage.getByRole("button", { name: /Order #/ })).toHaveCount(2);

  // The waiter prints the first order's bill only.
  await waiterPage.goto(`/online/${first}`);
  await waiterPage.getByRole("button", { name: "Print Bill" }).click();
  await expect(waiterPage.getByText(/Bill printed by/)).toBeVisible();

  // The cashier settles that one order, and only that one.
  await login(cashierPage, CASHIER);
  await cashierPage.goto(`/bills/session/${first}`);
  await expect(cashierPage.getByText("Orders on this bill")).toBeVisible();
  // An online order offers exactly three ways to take money, and they are
  // the ONLINE ones (§ online settlement, 2026-09-19).
  for (const method of ["Online Cash", "Online M-Pesa", "Online Card"]) {
    await expect(cashierPage.getByRole("button", { name: method, exact: true })).toBeVisible();
  }
  // The dine-in buttons are not offered here, and neither is "Paid Online":
  // that is the state of an order the platform already collected for, not a
  // method a cashier picks while taking money.
  for (const method of ["Cash", "M-Pesa Paybill", "Send Money", "Pochi", "Card", "Paid Online"]) {
    await expect(cashierPage.getByRole("button", { name: method, exact: true })).toHaveCount(0);
  }

  // Whichever is chosen, the screen says which normal account it lands in —
  // there is no separate Online account.
  await cashierPage.getByRole("button", { name: "Online M-Pesa", exact: true }).click();
  await expect(cashierPage.getByText(/normal M-Pesa balance/)).toBeVisible();
  await cashierPage.getByRole("button", { name: "Online Cash", exact: true }).click();
  await expect(cashierPage.getByText(/normal Cash balance/)).toBeVisible();

  // An order the platform already paid for is still closable — by its own
  // action, deliberately outside the method buttons.
  await expect(cashierPage.getByRole("button", { name: "Mark as paid online" })).toBeVisible();

  await cashierPage.getByRole("button", { name: "Confirm Payment" }).click();
  await expect(cashierPage.getByText(/Bill settled/)).toBeVisible();
  // The receipt records the channel it was settled on.
  await expect(cashierPage.getByText(/Online Cash/).first()).toBeVisible();

  // The second order is untouched and still open.
  await waiterPage.goto("/online");
  await expect(waiterPage.getByRole("button", { name: /Order #/ })).toHaveCount(1);
});

test("an online order carries optional delivery details", async ({ browser }) => {
  const waiterPage = await (await browser.newContext()).newPage();

  await login(waiterPage, WAITER);
  await waiterPage.goto("/tables");
  await waiterPage.getByRole("button", { name: /^ONLINE/i }).click();
  await waiterPage.getByRole("button", { name: "New Online Order" }).click();

  // The details panel is open by default on a new online order — optional,
  // but the one place a rider and an address belong.
  await waiterPage.getByLabel("Customer name").fill("Achol");
  await waiterPage.getByLabel("Delivery address").fill("Plot 7, Juba");
  await waiterPage.getByLabel("Rider").fill("Rider Deng");

  await waiterPage.getByRole("button", { name: /^Chicken /, exact: false }).first().click();
  await waiterPage.getByRole("button", { name: "Send Order" }).click();
  await expect(waiterPage.getByText(/sent to the kitchen/)).toBeVisible();
  await expect(waiterPage).toHaveURL(/\/online\/[0-9a-f-]{36}$/);

  // The details survived onto the created order.
  await waiterPage.reload();
  await expect(waiterPage.getByText(/Achol/)).toBeVisible();
});

test("a normal table bill keeps exactly its five original payment options", async ({ browser }) => {
  const waiterPage = await (await browser.newContext()).newPage();
  const cashierPage = await (await browser.newContext()).newPage();

  // A plain dine-in order on a real table, settled the way it always was
  // (§ online settlement, 2026-09-19 — dine-in must be untouched).
  await login(waiterPage, WAITER);
  await waiterPage.goto("/tables");
  await waiterPage.getByRole("button", { name: /T03/ }).click();
  await waiterPage.getByRole("button", { name: /^Chicken /, exact: false }).first().click();
  await waiterPage.getByRole("button", { name: "Send Order" }).click();
  await expect(waiterPage.getByText(/sent to the kitchen/)).toBeVisible();
  await waiterPage.getByRole("button", { name: "Print Bill" }).click();
  await expect(waiterPage.getByText(/Bill printed by/)).toBeVisible();

  await login(cashierPage, CASHIER);
  await cashierPage.getByRole("button", { name: /T03/ }).click();
  await expect(cashierPage.getByText("Orders on this bill")).toBeVisible();

  // The five it has always had — no more, no fewer.
  for (const method of ["Cash", "M-Pesa Paybill", "Send Money", "Pochi", "Card"]) {
    await expect(cashierPage.getByRole("button", { name: method, exact: true })).toBeVisible();
  }
  // And nothing online: a customer at a table did not order through a
  // delivery platform, so neither the Online channels nor Paid Online
  // appear, and there is no "mark as paid online" action either.
  for (const method of ["Online Cash", "Online M-Pesa", "Online Card", "Paid Online"]) {
    await expect(cashierPage.getByRole("button", { name: method, exact: true })).toHaveCount(0);
  }
  await expect(cashierPage.getByRole("button", { name: "Mark as paid online" })).toHaveCount(0);

  // Settling still works exactly as before.
  await expect(cashierPage.locator("#amount")).not.toHaveValue("");
  await cashierPage.getByRole("button", { name: "Confirm Payment" }).click();
  await expect(cashierPage.getByText(/Bill settled/)).toBeVisible();
});
