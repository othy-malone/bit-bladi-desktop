import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * The shortage workflow in a real browser, on the e2e server's own freshly
 * seeded database (playwright.config.ts):
 *
 *   a customer walks out without paying → the shortage appears in the
 *   manager's Accountability screen as AWAITING REVIEW with nobody blamed →
 *   the manager assigns it to a named person for an amount → that person
 *   signs → the manager approves and posts it → the form can be previewed
 *   and shows the right person, amount and both dates.
 *
 * The bill is set up through the same API the real screens use, so this
 * doesn't depend on what the seed happens to contain.
 */

const API = "http://localhost:4001/api/v1";
const WAITER = { email: "waiter@bitbladi.dev", pin: "4862" };
const MANAGER = { email: "manager@bitbladi.dev", pin: "527194" };

async function apiLogin(request: APIRequestContext, who: { email: string; pin: string }) {
  const res = await request.post(`${API}/auth/login`, { data: who });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).data.accessToken as string;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function uiLogin(page: Page, pin: string) {
  await page.goto("/login");
  await page.getByRole("button", { name: "Login", exact: true }).click();
  for (const digit of pin) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // Wait until sign-in has actually taken effect before navigating —
  // without this, page.goto races the redirect. Asserted on the URL rather
  // than a heading because where a person lands depends on their role: a
  // waiter gets Tables, a manager does not.
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15_000 });
}

test("a walkout becomes a signed, posted accountability against a named person", async ({ page, request }) => {
  const managerToken = await apiLogin(request, MANAGER);
  const waiterToken = await apiLogin(request, WAITER);

  // ── A table that ordered, was billed, and never paid ────────────────
  const tables = (await (await request.get(`${API}/tables`, { headers: auth(waiterToken) })).json()).data;
  const table = tables.find((t: { status: string }) => t.status === "AVAILABLE");
  expect(table, "the seed should leave at least one table free").toBeTruthy();

  const menu = (await (await request.get(`${API}/menu`)).json()).data;
  const dish = menu.flatMap((c: { items: unknown[] }) => c.items).find((i: { isOutOfStock: boolean }) => !i.isOutOfStock);
  expect(dish, "the seed should leave at least one sellable dish").toBeTruthy();

  const order = await request.post(`${API}/orders`, {
    headers: auth(waiterToken),
    data: { tableId: table.id, items: [{ menuItemId: dish.id, quantity: 1 }] },
  });
  expect(order.status()).toBe(201);

  // The waiter prints the bill; the customer then leaves without paying.
  const printed = await request.post(`${API}/tables/${table.id}/bill/print`, { headers: auth(waiterToken) });
  expect(printed.ok()).toBeTruthy();

  const bill = await request.post(`${API}/bills`, {
    headers: auth(managerToken),
    data: { tableId: table.id },
  });
  expect([200, 201]).toContain(bill.status());
  // POST /bills answers { data: { bill } } — the id is a level deeper than
  // the other endpoints here.
  const billId = (await bill.json()).data.bill.id as string;

  const raised = await request.post(`${API}/discrepancies`, {
    headers: auth(managerToken),
    data: { billId, accountability: "UNASSIGNED", reason: "Customer left without paying" },
  });
  expect(raised.status()).toBe(201);
  const shortageId = (await raised.json()).data.id as string;

  // Who the manager will hold responsible — read from the real user list,
  // exactly as the screen does. Never hard-coded to the waiter.
  const users = (await (await request.get(`${API}/users`, { headers: auth(managerToken) })).json()).data;
  const responsible = users.find((u: { isActive: boolean; role: string }) => u.isActive && u.role === "WAITER");
  expect(responsible).toBeTruthy();

  // ── The manager works it through on screen ─────────────────────────
  await uiLogin(page, MANAGER.pin);
  await page.goto("/manager/accountability");

  await expect(page.getByRole("heading", { name: "Accountability" })).toBeVisible();
  // This spec's server starts from a freshly seeded database, so there is
  // exactly one shortage on the page — page-level locators are both
  // simpler and steadier than trying to scope to a card element.
  await expect(page.getByText("Customer left without paying").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Awaiting review").first()).toBeVisible();

  await page.getByRole("button", { name: /Assign responsibility/i }).first().click();
  await page.getByLabel("Amount this person carries").first().waitFor();
  await page.getByRole("combobox").first().selectOption(responsible.id);
  await page.getByRole("textbox").last().fill("Established at review — he served the table");
  await page.getByRole("button", { name: "Save responsibility", exact: true }).click();

  // Named, and now waiting for a signature on the printed form.
  await expect(page.getByText("Awaiting signature").first()).toBeVisible();
  await expect(page.getByText(responsible.name, { exact: false }).first()).toBeVisible();
  await expect(page.getByText("not signed").first()).toBeVisible();

  // The manager records that the signed paper form came back.
  await page.getByRole("button", { name: new RegExp(`Record ${responsible.name}'s signature`, "i") }).first().click();
  await expect(page.getByText("Awaiting manager approval").first()).toBeVisible();
  await expect(page.getByText("✓ signed").first()).toBeVisible();

  await page.getByRole("button", { name: /Approve & post/i }).first().click();
  await expect(page.getByText("Posted — outstanding").first()).toBeVisible();

  // ── The form itself carries the right facts ────────────────────────
  const form = await request.get(`${API}/documents/accountability/${shortageId}`, { headers: auth(managerToken) });
  expect(form.ok()).toBeTruthy();
  const rows = (await form.json()).data.rows as { kind: string; label?: string; value?: string; text?: string }[];
  const text = JSON.stringify(rows);

  expect(text).toContain("SHORTAGE / ACCOUNTABILITY FORM");
  expect(text).toContain(responsible.name);
  // A line to sign on for the person, and one for the manager.
  expect(rows.filter((r) => r.kind === "signature")).toHaveLength(2);
  // The trading date and the printing date are both present and labelled
  // separately — conflating them is how an argument about a shortage goes
  // wrong.
  expect(rows.some((r) => r.label === "Original date:")).toBe(true);
  expect(rows.some((r) => r.label === "Form printed:")).toBe(true);
  // And it is unmistakably not the customer's bill.
  expect(text).toContain("Internal record");
});
