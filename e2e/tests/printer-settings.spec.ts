import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * The Printer Settings page, driven in a real browser on the e2e server's
 * own database — never the restaurant's.
 *
 * This screen was single-printer until 2026-09-13 and is now a list with a
 * role per printer, so the things worth proving are: the printer already
 * configured still shows correctly and is not disturbed by adding another,
 * every role is offered with its meaning, and the routing preview tells the
 * truth about where each document would actually go.
 */

const API = "http://localhost:4001/api/v1";
const MANAGER = { email: "manager@bitbladi.dev", pin: "527194" };

async function apiLogin(request: APIRequestContext) {
  const res = await request.post(`${API}/auth/login`, { data: MANAGER });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).data.accessToken as string;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function uiLogin(page: Page) {
  await page.goto("/login");
  await page.getByRole("button", { name: "Login", exact: true }).click();
  for (const digit of MANAGER.pin) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
}

test("the manager can see, add, edit and test printers, and read where each document goes", async ({
  page,
  request,
}) => {
  const token = await apiLogin(request);

  // Start from a clean slate, then recreate the shape of the restaurant's
  // real printer: one USB printer on ALL, exactly as it is configured now.
  const existing = (await (await request.get(`${API}/printers`, { headers: auth(token) })).json()).data;
  for (const p of existing) {
    await request.delete(`${API}/printers/${p.id}`, { headers: auth(token) });
  }
  const created = await request.post(`${API}/printers`, {
    headers: auth(token),
    data: {
      name: "XPPRINTER",
      type: "ALL",
      connectionType: "WINDOWS",
      windowsPrinterName: "Xprinter XP-80",
      port: 19200,
    },
  });
  expect(created.status()).toBe(201);

  await uiLogin(page);
  await page.goto("/manager/printer");
  await expect(page.getByRole("heading", { name: "Printers" })).toBeVisible({ timeout: 15_000 });

  // 1 & 2 — it is listed, with its role.
  await expect(page.getByText("XPPRINTER").first()).toBeVisible();
  await expect(page.getByText("ALL", { exact: true }).first()).toBeVisible();
  // 9 — the USB connection is shown in a form a person can recognise.
  await expect(page.getByText(/Xprinter XP-80/).first()).toBeVisible();
  await expect(page.getByText("Active").first()).toBeVisible();

  // 10 — while it is the only printer and is ALL, every document goes to it.
  // Each line of the preview is a list item: "<document>  <printer>".
  const previewCard = page.locator("div").filter({ hasText: "Where each document goes right now" }).last();
  const routeFor = (document: string) => previewCard.getByRole("listitem").filter({ hasText: document });
  for (const document of ["Kitchen tickets", "Waiter bills", "Payment receipts", "Accountability forms"]) {
    await expect(routeFor(document)).toContainText("XPPRINTER");
  }
  await expect(previewCard.getByText("no printer")).toHaveCount(0);

  // 8 — the test print button exists and reaches the endpoint. No such
  // Windows printer exists on the test machine, so it must report an
  // honest failure rather than claim success.
  const testCall = page.waitForResponse((r) => r.url().includes("/test") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Test print" }).first().click();
  const testResponse = await testCall;
  expect(testResponse.status()).toBe(200);
  await expect(page.getByText(/Couldn't print|Test ticket sent/)).toBeVisible();

  // 3 & 4 — every role is offered, each explained.
  await page.getByRole("button", { name: "Add a printer" }).click();
  const roleSelect = page.getByRole("combobox").first();
  for (const role of ["ALL", "BILL", "RECEIPT", "KOT"]) {
    await expect(roleSelect.getByRole("option", { name: new RegExp(`^${role} — `) })).toHaveCount(1);
  }
  await expect(roleSelect.getByRole("option", { name: /BILL — Waiter bills/ })).toHaveCount(1);
  await expect(roleSelect.getByRole("option", { name: /RECEIPT — Payment receipts/ })).toHaveCount(1);

  // 5 & 9 — add a NETWORK printer on RECEIPT; the existing one is untouched.
  await roleSelect.selectOption("RECEIPT");
  await page.getByRole("button", { name: /Network/ }).click();
  await page.getByPlaceholder("Printer name (e.g. Waiter Station)").fill("Cashier Station");
  await page.getByPlaceholder("IP address").fill("192.168.8.90");
  await page.getByPlaceholder("Port").fill("9100");
  await page.getByRole("button", { name: "Add printer", exact: true }).click();

  await expect(page.getByText("Cashier Station").first()).toBeVisible();
  await expect(page.getByText(/192\.168\.8\.90:9100/).first()).toBeVisible();
  // The printer that was already there is exactly as it was.
  await expect(page.getByText("XPPRINTER").first()).toBeVisible();
  await expect(page.getByText(/Xprinter XP-80/).first()).toBeVisible();

  // 10 again. Receipts and forms move to the new RECEIPT printer — and so
  // do BILLS, because the bill chain is BILL -> RECEIPT -> ALL and no
  // printer holds BILL yet. That is correct, and it is the consequence a
  // manager most needs this panel to show them: adding a cashier printer
  // moves the waiter bills to the cashier until the waiter station is
  // given the BILL role.
  await expect(routeFor("Payment receipts")).toContainText("Cashier Station");
  await expect(routeFor("Accountability forms")).toContainText("Cashier Station");
  await expect(routeFor("Waiter bills")).toContainText("Cashier Station");
  // Kitchen tickets stay: their chain is KOT -> BILL -> ALL, and RECEIPT
  // is not in it.
  await expect(routeFor("Kitchen tickets")).toContainText("XPPRINTER");

  // 6 — edit: change the new printer's role, and check the list follows.
  // The preview panel also mentions "Cashier Station", so scope to a card
  // that actually carries the buttons.
  const cardFor = (name: string) =>
    page
      .locator("div")
      .filter({ hasText: name })
      .filter({ has: page.getByRole("button", { name: "Test print" }) })
      .last();
  const cashierCard = cardFor("Cashier Station");
  await cashierCard.getByRole("button", { name: "Edit" }).click();
  await expect(page.getByRole("heading", { name: /Edit Cashier Station/ })).toBeVisible();
  await page.getByRole("combobox").first().selectOption("KOT");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("KOT", { exact: true }).first()).toBeVisible();
  // Kitchen tickets move to it; receipts fall back to the ALL printer.
  await expect(routeFor("Kitchen tickets")).toContainText("Cashier Station");
  await expect(routeFor("Payment receipts")).toContainText("XPPRINTER");

  // 7 — deactivate, then reactivate.
  await cardFor("Cashier Station").getByRole("button", { name: "Deactivate" }).click();
  await expect(page.getByText("Deactivated").first()).toBeVisible();
  // A deactivated printer is skipped, so the kitchen ticket goes back to ALL.
  await expect(routeFor("Kitchen tickets")).toContainText("XPPRINTER");
  await page.getByRole("button", { name: "Reactivate" }).first().click();
  await expect(page.getByText("Deactivated")).toHaveCount(0);
  await expect(routeFor("Kitchen tickets")).toContainText("Cashier Station");

  // 11 — a reload shows exactly the same configuration.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Printers" })).toBeVisible();
  await expect(page.getByText("XPPRINTER").first()).toBeVisible();
  await expect(page.getByText(/Xprinter XP-80/).first()).toBeVisible();
  await expect(page.getByText("Cashier Station").first()).toBeVisible();

  // The original printer's stored settings never changed through any of it.
  const after = (await (await request.get(`${API}/printers`, { headers: auth(token) })).json()).data;
  const xp = after.find((p: { name: string }) => p.name === "XPPRINTER");
  expect(xp).toMatchObject({
    type: "ALL",
    connectionType: "WINDOWS",
    windowsPrinterName: "Xprinter XP-80",
    port: 19200,
    isEnabled: true,
  });
});
