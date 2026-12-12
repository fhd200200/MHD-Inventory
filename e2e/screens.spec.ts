import { expect, test, type Page } from "@playwright/test";
import { addFrom, ADMIN, docShot, login, toggleEditor } from "./helpers";

/**
 * Screens for the user guide that the story in inventory.spec.ts does not pass
 * through. It runs after that story (files run in name order) and uses what it made:
 * the receipts profile, the items and warehouses, the stock and the inventory pages.
 */
test.describe.configure({ mode: "serial" });

async function settingsTab(page: Page, tab: string) {
  await page.goto("/admin/settings/mhd-inventory");
  await page.getByRole("tab", { name: tab }).click();
  await page.waitForTimeout(800);
}

test("the plugin in the plugin manager", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/pm/list");
  const search = page.getByPlaceholder(/search/i).first();
  await search.fill("inventory");
  await expect(page.getByText("MHD Inventory", { exact: true }).last()).toBeVisible();
  await docShot(page, "plugin-manager");
  await page.getByRole("button", { name: /Add & update/i }).click();
  await expect(page.locator(".ant-drawer, .ant-modal").last()).toBeVisible();
  await page.waitForTimeout(800);
  await docShot(page, "plugin-upload");
});

test("the settings tabs not shown in the story", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await settingsTab(page, "Transaction types");
  await expect(page.locator("td:visible", { hasText: "E2E-RCV" }).first()).toBeVisible();
  await docShot(page, "transaction-types");
  await page.getByRole("tab", { name: "Pages", exact: true }).click();
  await expect(page.getByTestId("mhd-inv-stock-pages")).toBeVisible();
  await docShot(page, "pages-tab");
});

test("the stock fields of the items collection", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/data-source-manager/main/collections");
  await page.locator("tr", { hasText: "e2e_items" }).first().getByText("Configure fields").click();
  const drawer = page.locator(".ant-drawer").last();
  await expect(drawer.getByText("On hand", { exact: true })).toBeVisible();
  await docShot(page, "item-stock-fields");
});

test("an items table with the stock on hand", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await toggleEditor(page);
  await page.getByText("Add menu item").hover();
  await page.getByText("Modern page (v2)").click();
  await page
    .locator(".ant-modal input[type=text], input[type=text]")
    .first()
    .fill("Item stock on hand");
  await page.getByRole("button", { name: "Save" }).last().click();
  await page.locator("header").getByText("Item stock on hand", { exact: true }).last().click();
  await page.waitForURL(/\/admin\/[a-z0-9]+$/);
  await page.waitForTimeout(1500);
  await page.mouse.move(5, 880);
  await page.getByRole("button", { name: "Add block" }).first().hover();
  await page.waitForTimeout(1500);
  await page.locator(".ant-dropdown-menu-submenu-title", { hasText: "Table" }).last().hover();
  await page.waitForTimeout(1500);
  await page.getByRole("menuitem", { name: "Items", exact: true }).last().click();
  await page.mouse.move(5, 880);
  const fields = page.getByRole("button", { name: "Fields" }).first();
  await addFrom(page, fields, /^Name$/);
  for (const column of ["Quantity", "Value"]) {
    await fields.hover();
    await page.locator(".ant-dropdown-menu-submenu-title", { hasText: "On hand" }).last().hover();
    await page.waitForTimeout(800);
    await page.getByRole("menuitem", { name: column }).last().click();
    await page.mouse.move(5, 880);
    await page.waitForTimeout(800);
  }
  await toggleEditor(page);
  await page.mouse.move(700, 880);
  await expect(page.locator(".ant-table-tbody:visible").first()).toContainText("Rebar 16");
  await docShot(page, "items-on-hand");
});

test("reading stock in a role's permissions", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/users-permissions/roles");
  await page.getByText("Storekeeper", { exact: true }).click();
  await page.getByRole("tab", { name: "Data sources" }).click();
  await page.locator("tr", { hasText: "main" }).getByText("Configure").click();
  const drawer = page.locator(".ant-drawer").last();
  await drawer.getByText("Action permissions", { exact: true }).click();
  // The collections are listed by name on pages: the stock ones may be on the next.
  await expect(drawer.locator(".ant-table-row").first()).toBeVisible();
  const stockRow = drawer.locator("tr", { hasText: "Stock balances" }).first();
  if (!(await stockRow.isVisible())) {
    await drawer.locator(".ant-pagination-next").first().click();
  }
  await stockRow.locator("a", { hasText: "Configure" }).click();
  const one = page.locator(".ant-drawer").last();
  await one.getByText("Individual", { exact: true }).click();
  await expect(one.locator("tr", { hasText: "View" }).first()).toBeVisible();
  await docShot(page, "role-stock-view");
});
