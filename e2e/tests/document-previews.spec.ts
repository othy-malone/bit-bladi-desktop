import { test, expect, type Page } from "@playwright/test";

/**
 * [ KOT ] / [ BILL ] / [ RECEIPT ] previews on real data, through the real
 * screens: the waiter previews the KOT and the bill, the cashier previews the
 * receipt — and printing the page prints only the ticket.
 */

const WAITER = { pin: "4862" };
const CASHIER = { pin: "3790" };
const TABLE = "T03";

async function login(page: Page, creds: { pin: string }) {
  await page.goto("/login");
  await page.getByRole("button", { name: "Login", exact: true }).click();
  for (const digit of creds.pin) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("KOT, bill and receipt previews show the real printed documents", async ({ browser }) => {
  // Two staff, three documents, print emulation: longer than the 30 s default,
  // especially as the first spec while the dev server compiles pages on first load.
  test.setTimeout(90_000);
  const waiterPage = await (await browser.newContext()).newPage();
  const cashierPage = await (await browser.newContext()).newPage();

  await test.step("waiter sends an order", async () => {
    await login(waiterPage, WAITER);
    await waiterPage.getByRole("button", { name: new RegExp(TABLE) }).click();
    await waiterPage.getByRole("button", { name: /^Chicken /, exact: false }).first().click();
    await waiterPage.getByRole("button", { name: "Send Order" }).click();
    await expect(waiterPage.getByText(/sent to the kitchen/)).toBeVisible();
  });

  await test.step("[ KOT ]: items and quantities for the kitchen, no prices", async () => {
    await waiterPage.getByRole("button", { name: "Preview KOT" }).first().click();
    const kot = waiterPage.getByRole("dialog", { name: "KOT preview" });
    await expect(kot.getByText("[ KOT ]")).toBeVisible();
    await expect(kot.getByText(/^K\d+$/).first()).toBeVisible();
    await expect(kot.getByText("CHICKEN", { exact: true })).toBeVisible();
    await expect(kot.getByText("KITCHEN ORDER")).toBeVisible();
    await expect(kot.getByText("Price")).toHaveCount(0);
    await expect(kot.getByText(/\d+\.\d\d/)).toHaveCount(0);

    // Printing the page prints only the ticket — header, buttons and page chrome are hidden.
    // (Handles are taken first: in print mode the dialog itself is hidden,
    // so role-based lookups would no longer find it.)
    const ticket = await kot.locator(".thermal-document").elementHandle();
    const backButton = await kot.getByRole("button", { name: "Back" }).elementHandle();
    await waiterPage.emulateMedia({ media: "print" });
    expect(await ticket!.evaluate((el) => getComputedStyle(el).visibility)).toBe("visible");
    expect(await backButton!.evaluate((el) => getComputedStyle(el).visibility)).toBe("hidden");
    await waiterPage.emulateMedia({ media: "screen" });

    await kot.getByRole("button", { name: "Back" }).click();
    await expect(kot).toHaveCount(0);
  });

  await test.step("[ BILL ]: one total, not paid yet, numbered at first print", async () => {
    await waiterPage.getByRole("button", { name: "Preview Bill" }).click();
    const bill = waiterPage.getByRole("dialog", { name: "BILL preview" });
    await expect(bill.getByText("[ BILL ]")).toBeVisible();
    await expect(bill.getByText("TOTAL:", { exact: true })).toBeVisible();
    await expect(bill.getByText("Not paid yet", { exact: true })).toBeVisible();
    await expect(bill.getByText("(given when printed)", { exact: true })).toBeVisible();
    await bill.getByRole("button", { name: "Back" }).click();

    await waiterPage.getByRole("button", { name: "Print Bill" }).click();
    await expect(waiterPage.getByText(/Bill printed by/)).toBeVisible();
    await waiterPage.getByRole("button", { name: "Preview Bill" }).click();
    await expect(bill.getByText(/^B\d+$/).first()).toBeVisible();
    // Already printed: a reprint stays behind the manager's reason panel, not the preview.
    await expect(bill.getByRole("button", { name: /Print Bill/ })).toHaveCount(0);
    await bill.getByRole("button", { name: "Back" }).click();
  });

  await test.step("[ RECEIPT ]: payment, received, change and the closing lines", async () => {
    await login(cashierPage, CASHIER);
    await expect(
      cashierPage.getByRole("heading", { name: "Tables — select one to settle its bill" })
    ).toBeVisible();
    await cashierPage.getByRole("button", { name: new RegExp(TABLE) }).click();
    await expect(cashierPage.getByText("Orders on this bill")).toBeVisible();
    await cashierPage.getByRole("button", { name: "Confirm Payment" }).click();
    await expect(cashierPage.getByText("Bill settled. The table is now available.")).toBeVisible();

    await cashierPage.getByRole("button", { name: "Preview / Print" }).first().click();
    const receipt = cashierPage.getByRole("dialog", { name: "RECEIPT preview" });
    await expect(receipt.getByText("[ RECEIPT ]")).toBeVisible();
    await expect(receipt.getByText(/^R\d+$/).first()).toBeVisible();
    await expect(receipt.getByText("CHICKEN", { exact: true })).toHaveCount(0);
    await expect(receipt.getByText("Chicken", { exact: true })).toBeVisible();
    for (const text of ["TOTAL:", "Payment:", "Received:", "Change:", "THANK YOU", "Please Come Again"]) {
      await expect(receipt.getByText(text, { exact: true })).toBeVisible();
    }
    await expect(receipt.getByRole("button", { name: /Print Receipt/ })).toBeVisible();
  });
});
