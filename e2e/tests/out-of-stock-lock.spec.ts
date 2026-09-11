import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * The out-of-stock LOCK, end to end in a real browser, on the e2e server's
 * own freshly-seeded database (playwright.config.ts):
 *
 *   stock 1 → waiter sells it → stock 0 → the card locks (disabled,
 *   🔒 OUT OF STOCK, still in its category) → clicking it does nothing →
 *   an API order is refused too → manager adds 100 → the card unlocks by
 *   itself (no reload) → it sells again.
 *
 * Setup goes through the same API a manager's screens use, so this doesn't
 * depend on which dishes or stock items the seed happens to contain.
 */

const API = "http://localhost:4001/api/v1";
const WAITER = { email: "waiter@bitbladi.dev", pin: "4862" };
const MANAGER = { email: "manager@bitbladi.dev", pin: "527194" };
const DISH = "E2E Lock Water";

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
  await expect(page.getByRole("heading", { name: "Tables" })).toBeVisible();
}

test("an item locks at zero stock and unlocks automatically when the manager restocks", async ({ page, request }) => {
  const managerToken = await apiLogin(request, MANAGER);
  const waiterToken = await apiLogin(request, WAITER);

  // ── Setup: a dish linked to a stock item holding exactly 1 ──────────
  const stockCategory = (await (await request.get(`${API}/inventory/categories`, { headers: auth(managerToken) })).json()).data[0];
  const stockRes = await request.post(`${API}/inventory/items`, {
    headers: auth(managerToken),
    data: { name: `${DISH} (bottle)`, unit: "bottle", categoryId: stockCategory.id, lowStockThreshold: 0 },
  });
  expect(stockRes.status()).toBe(201);
  const stockItemId = (await stockRes.json()).data.id as string;

  const menuCategory = (await (await request.get(`${API}/menu/manage`, { headers: auth(managerToken) })).json()).data[0];
  const dishRes = await request.post(`${API}/menu/items`, {
    headers: auth(managerToken),
    data: { categoryId: menuCategory.id, name: DISH, price: 50 },
  });
  expect(dishRes.status()).toBe(201);
  const menuItemId = (await dishRes.json()).data.id as string;

  expect(
    (
      await request.patch(`${API}/menu/items/${menuItemId}/recipe`, {
        headers: auth(managerToken),
        data: { ingredients: [{ inventoryItemId: stockItemId, quantityPerSale: 1 }] },
      })
    ).ok()
  ).toBeTruthy();
  const stockIn = (quantity: number) =>
    request.post(`${API}/inventory/items/${stockItemId}/transactions`, {
      headers: auth(managerToken),
      data: { type: "STOCK_IN", quantity, note: "E2E delivery" },
    });
  expect((await stockIn(1)).status()).toBe(201);

  const onHand = async () => {
    const items = (await (await request.get(`${API}/inventory/items`, { headers: auth(managerToken) })).json()).data;
    return Number(items.find((i: { id: string }) => i.id === stockItemId).quantityOnHand);
  };

  const tables = (await (await request.get(`${API}/tables`, { headers: auth(waiterToken) })).json()).data as {
    id: string;
    status: string;
  }[];
  const table = tables.find((t) => t.status === "AVAILABLE")!;
  expect(table).toBeTruthy();

  // ── Stock 1: the waiter sees it unlocked and sells it ───────────────
  await uiLogin(page, WAITER.pin);
  await page.goto(`/tables/${table.id}`);
  const card = page.getByRole("button", { name: new RegExp(DISH) });
  await expect(card).toBeEnabled();
  await expect(card).not.toContainText("Out of stock");

  await card.click();
  await expect(page.getByText("No items yet.")).not.toBeVisible();
  await page.getByRole("button", { name: "Send Order" }).click();
  await expect(page.getByText(/sent to the kitchen/)).toBeVisible();
  expect(await onHand()).toBe(0);

  // ── Stock 0: the card locks on its own ─────────────────────────────
  const locked = page.locator('[data-locked="true"]', { hasText: DISH });
  await expect(locked).toBeVisible({ timeout: 15_000 });
  await expect(locked).toBeDisabled();
  await expect(locked).toContainText("Out of stock");
  await expect(locked).toContainText("🔒");

  // Still listed in its normal category — locked, not hidden.
  await expect(page.getByText(menuCategory.name, { exact: false }).first()).toBeVisible();

  // Clicking a locked card does nothing, even forced.
  await locked.click({ force: true });
  await expect(page.getByText("No items yet.")).toBeVisible();

  // The lock can't be bypassed through the API either.
  const bypass = await request.post(`${API}/orders`, {
    headers: auth(waiterToken),
    data: { tableId: table.id, items: [{ menuItemId, quantity: 1 }] },
  });
  expect(bypass.status()).toBe(409);
  expect((await bypass.json()).error.code).toBe("OUT_OF_STOCK");
  expect(await onHand()).toBe(0);

  // ── Manager adds 100: the card unlocks by itself, no reload ────────
  expect((await stockIn(100)).status()).toBe(201);
  const unlocked = page.getByRole("button", { name: new RegExp(DISH) });
  await expect(page.locator('[data-locked="true"]', { hasText: DISH })).toHaveCount(0, { timeout: 15_000 });
  await expect(unlocked).toBeEnabled();
  await expect(unlocked).not.toContainText("Out of stock");

  await unlocked.click();
  await expect(page.getByText("No items yet.")).not.toBeVisible();
  await page.getByRole("button", { name: "Send Order" }).click();
  await expect(page.getByText(/sent to the kitchen/)).toBeVisible();
  expect(await onHand()).toBe(99);
});
