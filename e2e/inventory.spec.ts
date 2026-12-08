import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  addFrom,
  ADMIN,
  call,
  choose,
  docShot,
  login,
  PASSWORD,
  signIn,
  toggleEditor,
} from "./helpers";

/**
 * One story on a fresh database: an administrator sets up a receipt document for
 * inventory in the settings page and adds the actions and blocks to pages; a storekeeper
 * posts a receipt, sees the stock, then cancels the posting.
 */
test.describe.configure({ mode: "serial" });

const KEEPER = { username: "e2e_keeper", nickname: "Storekeeper" };
let adminToken = "";
let receiptsUrl = "";
let stockUrl = "";

const ui = (title: string, component = "Input") => ({
  title,
  type: "string",
  "x-component": component,
});
const m2o = (name: string, title: string, target: string) => ({
  name,
  type: "belongsTo",
  target,
  foreignKey: `${name}_id`,
  interface: "m2o",
  uiSchema: { title, "x-component": "AssociationField", "x-component-props": { multiple: false } },
});
const decimal = (name: string, title: string, scale: number) => ({
  name,
  type: "decimal",
  precision: 20,
  scale,
  interface: "number",
  uiSchema: { title, type: "number", "x-component": "InputNumber" },
});

/** Creates a "Modern page (v2)" menu item and opens it, in the UI editor. */
async function createPage(page: Page, title: string) {
  await page.getByText("Add menu item").hover();
  await page.getByText("Modern page (v2)").click();
  await page.locator(".ant-modal input[type=text], input[type=text]").first().fill(title);
  await page.getByRole("button", { name: "Save" }).last().click();
  await page.locator("header").getByText(title, { exact: true }).click();
  await page.waitForURL(/\/admin\/[a-z0-9]+$/);
  await expect(page.getByRole("button", { name: "Add block" }).first()).toBeVisible();
  return page.url();
}

const row = (page: Page, code: string) =>
  page.locator(".ant-table-tbody tr", { hasText: code }).first();

async function asKeeper(browser: Browser, lang = "en-US") {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, KEEPER.username, PASSWORD, lang);
  return { page, close: () => context.close() };
}

test.beforeAll(async ({ request }) => {
  adminToken = await signIn(request, ADMIN.account, ADMIN.password);
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);

  await request.post("/api/systemSettings:update?filterByTk=1", {
    headers: { Authorization: `Bearer ${adminToken}` },
    data: { enabledLanguages: ["en-US", "ar-EG"] },
  });
  await admin("collections:create", {
    name: "e2e_items",
    title: "Items",
    fields: [{ name: "name", type: "string", interface: "input", uiSchema: ui("Name") }],
  });
  await admin("collections:create", {
    name: "e2e_warehouses",
    title: "Warehouses",
    fields: [{ name: "name", type: "string", interface: "input", uiSchema: ui("Name") }],
  });
  await admin("collections:create", {
    name: "e2e_receipts",
    title: "Receipts",
    fields: [
      { name: "code", type: "string", interface: "input", uiSchema: ui("Code") },
      {
        name: "status",
        type: "string",
        interface: "select",
        defaultValue: "draft",
        uiSchema: {
          title: "Status",
          type: "string",
          "x-component": "Select",
          enum: [
            { value: "draft", label: "Draft" },
            { value: "posted", label: "Posted" },
            { value: "cancelled", label: "Cancelled" },
          ],
        },
      },
      {
        name: "doc_date",
        type: "dateOnly",
        interface: "date",
        uiSchema: { title: "Receipt date", type: "string", "x-component": "DatePicker" },
      },
      m2o("warehouse", "Warehouse", "e2e_warehouses"),
    ],
  });
  await admin("collections:create", {
    name: "e2e_receipt_lines",
    title: "Receipt lines",
    fields: [
      m2o("item", "Item", "e2e_items"),
      m2o("receipt", "Receipt", "e2e_receipts"),
      decimal("quantity", "Quantity", 4),
      decimal("unit_cost", "Unit cost", 6),
    ],
  });
  await admin("collections/e2e_receipts/fields:create", {
    name: "lines",
    type: "hasMany",
    target: "e2e_receipt_lines",
    foreignKey: "receipt_id",
    interface: "o2m",
    uiSchema: { title: "Lines", "x-component": "AssociationField" },
  });

  const rebar = await admin<{ id: number }>("e2e_items:create", { name: "Rebar 16" });
  const cement = await admin<{ id: number }>("e2e_items:create", { name: "Cement" });
  const main = await admin<{ id: number }>("e2e_warehouses:create", { name: "Main store" });
  await admin("e2e_receipts:create", {
    code: "RCV-1",
    status: "draft",
    doc_date: "2026-12-01",
    warehouse: main.id,
    lines: [
      { item: rebar.id, quantity: 10, unit_cost: 25 },
      { item: cement.id, quantity: 40, unit_cost: 3.5 },
    ],
  });

  await admin("roles:create", {
    name: "e2e_keeper",
    title: "Storekeeper",
    allowNewMenu: true,
    strategy: { actions: ["view", "create", "update"] },
    snippets: ["pm.mhd-inventory.post", "pm.mhd-inventory.cancel", "pm.mhd-inventory.view"],
  });
  await admin("users:create", { ...KEEPER, password: PASSWORD, roles: ["e2e_keeper"] });
});

test("an administrator sets up receipts for inventory", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-inventory");
  await expect(page.getByText("No document profiles yet.")).toBeVisible();
  await page.getByRole("tab", { name: "Transaction types" }).click();
  await expect(page.locator(".ant-tabs-tabpane-active .ant-table-tbody")).toContainText("RCV-PO");
  // Adding a type after editing one starts from an empty form.
  await page
    .locator(".ant-tabs-tabpane-active tr", { hasText: "RCV-PO" })
    .getByRole("button", { name: "Edit" })
    .click();
  await page
    .locator(".ant-modal-wrap:visible")
    .getByRole("button", { name: "Close", exact: true })
    .last()
    .click();
  await page.getByRole("button", { name: "Add transaction type" }).click();
  const typeForm = page.locator(".ant-modal-wrap:visible");
  await expect(typeForm.getByLabel("Code")).toHaveValue("");
  // A new type of our own, used by the profile below (the editor must offer it).
  await typeForm.getByLabel("Code").fill("E2E-RCV");
  await typeForm.getByLabel("Title").fill("E2E receipt");
  await typeForm.locator(".ant-select", { has: page.locator("#mhdInvType_action") }).click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "receive" })
    .click();
  await typeForm.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".ant-tabs-tabpane-active .ant-table-tbody")).toContainText("E2E-RCV");
  await page.getByRole("tab", { name: "Document profiles" }).click();

  await page.getByTestId("mhd-inv-add-profile").click();
  const modal = page.locator(".ant-modal-wrap:visible .ant-modal").last();
  await choose(modal, page, "Document collection", "Receipts (e2e_receipts)");
  await modal.getByLabel("Title", { exact: true }).fill("Goods receipts");
  await choose(modal, page, "Transaction type", "E2E-RCV");
  await choose(modal, page, "Lines field", "Lines (lines)");
  await choose(modal, page, "Status field", "Status (status)");
  await modal.getByLabel("Draft value").fill("draft");
  await modal.getByLabel("Posted value").fill("posted");
  await modal.getByLabel("Cancelled value").fill("cancelled");
  await choose(modal, page, "Posting date field", "Receipt date (doc_date)");
  await choose(modal, page, "Item", "Item (item)");
  await choose(modal, page, "Warehouse", "Warehouse (warehouse)");
  await choose(modal, page, "Quantity", "Quantity (quantity)");
  await choose(modal, page, "Unit cost", "Unit cost (unit_cost)");
  await docShot(page, "profile-editor");
  await page.getByTestId("mhd-inv-save-profile").click();
  await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
  await expect(page.locator(".ant-tabs-tabpane-active .ant-table-tbody")).toContainText(
    "Goods receipts",
  );
  await docShot(page, "profiles");
  // The switch saves the profile as it is, disabled then enabled again.
  const enabled = page
    .locator(".ant-tabs-tabpane-active tr", { hasText: "Goods receipts" })
    .getByRole("switch");
  await enabled.click();
  await expect(page.getByText("Saved.").first()).toBeVisible();
  await expect(enabled).not.toBeChecked();
  await enabled.click();
  await expect(enabled).toBeChecked();

  // Where item and warehouse names come from, for the stock lists.
  await page.getByRole("tab", { name: "Stock settings" }).click();
  const panel = page.locator(".ant-tabs-tabpane-active");
  await choose(panel, page, "Items collection", "Items (e2e_items)");
  await choose(panel, page, "Warehouses collection", "Warehouses (e2e_warehouses)");
  await panel.getByRole("button", { name: "Save" }).first().click();
  await expect(page.getByText("Saved.").first()).toBeVisible();
  await docShot(page, "stock-settings");
});

test("an administrator adds the inventory actions and blocks to pages", async ({ page }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await toggleEditor(page);

  receiptsUrl = await createPage(page, "Receipts");
  await page.getByRole("button", { name: "Add block" }).first().hover();
  await page.waitForTimeout(1500);
  await page.locator(".ant-dropdown-menu-submenu-title", { hasText: "Table" }).last().hover();
  await page.waitForTimeout(1500);
  await page.getByRole("menuitem", { name: "Receipts", exact: true }).last().click();
  await page.mouse.move(5, 880);
  const fields = page.getByRole("button", { name: "Fields" }).first();
  for (const f of ["Code", "Status"]) await addFrom(page, fields, f);
  for (const a of ["Post to stock", "Cancel posting", "View"]) {
    await page.locator("th", { hasText: "Actions" }).first().hover();
    await addFrom(page, page.locator("span[aria-label=plus]").last(), a);
  }

  await row(page, "RCV-1").getByRole("button", { name: "View" }).click();
  const popup = page.locator(".ant-drawer").last();
  await addFrom(
    page,
    popup.getByRole("button", { name: "Add block" }).last(),
    "Stock moves of this document",
  );
  await expect(popup.getByTestId("mhd-inv-ledger")).toContainText("Not posted yet.");
  await page.mouse.click(50, 700);
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  stockUrl = await createPage(page, "Stock");
  await page.waitForTimeout(1500);
  await addFrom(page, page.getByRole("button", { name: "Add block" }).first(), "Stock balances");
  await expect(page.getByTestId("mhd-inv-balances")).toContainText("No stock yet.");

  await page.goto(receiptsUrl);
  await expect(row(page, "RCV-1").getByRole("button", { name: "Post", exact: true })).toBeVisible();
});

test("the storekeeper posts a receipt and sees the stock", async ({ browser }) => {
  const { page, close } = await asKeeper(browser);
  await page.goto(receiptsUrl);
  // A draft shows Post only.
  await expect(row(page, "RCV-1").getByRole("button", { name: "Post", exact: true })).toBeVisible();
  await expect(row(page, "RCV-1").getByRole("button", { name: "Cancel posting" })).toHaveCount(0);
  await row(page, "RCV-1").getByRole("button", { name: "Post", exact: true }).click();
  const dialog = page.getByTestId("mhd-inv-post-dialog");
  await expect(dialog).toContainText("Rebar 16");
  await expect(dialog).toContainText("Cement");
  await expect(dialog).toContainText("Main store");
  await expect(dialog).toContainText("250.00");
  await docShot(page, "post-dialog");
  await page.getByTestId("mhd-inv-confirm-post").click();
  await expect(page.getByText("Posted.")).toBeVisible();
  await expect(row(page, "RCV-1")).toContainText("Posted");
  // A posted document shows Cancel posting only.
  await expect(row(page, "RCV-1").getByRole("button", { name: "Cancel posting" })).toBeVisible();
  await expect(row(page, "RCV-1").getByRole("button", { name: "Post", exact: true })).toHaveCount(
    0,
  );

  await row(page, "RCV-1").getByRole("button", { name: "View" }).click();
  await expect(page.getByTestId("mhd-inv-ledger")).toContainText("Rebar 16");
  await expect(page.getByTestId("mhd-inv-ledger")).toContainText("140.00");
  await docShot(page, "document-moves");

  await page.goto(stockUrl);
  const balances = page.getByTestId("mhd-inv-balances");
  await expect(balances).toContainText("Rebar 16");
  await expect(balances).toContainText("250.00");
  await expect(balances).toContainText("140.00");
  await docShot(page, "balances");
  await close();
});

test("a posted receipt cannot be changed", async ({ request }) => {
  const res = await request.post("/api/e2e_receipts:update?filterByTk=1", {
    headers: { Authorization: `Bearer ${adminToken}` },
    data: { code: "RCV-1-changed" },
  });
  expect(res.ok()).toBeFalsy();
});

test("the storekeeper cancels the posting, in Arabic", async ({ browser }) => {
  const { page, close } = await asKeeper(browser, "ar-EG");
  await page.goto(receiptsUrl);
  await row(page, "RCV-1").getByRole("button", { name: "إلغاء الترحيل" }).click();
  const dialog = page.getByTestId("mhd-inv-cancel-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.locator("[dir=rtl]", { has: dialog })).toBeVisible();
  await docShot(page, "cancel-dialog-ar");
  await page.getByTestId("mhd-inv-confirm-cancel").click();
  await expect(page.getByText("اتلغى الترحيل.")).toBeVisible();
  await expect(row(page, "RCV-1")).toContainText("Cancelled");
  // A cancelled document shows neither.
  await expect(row(page, "RCV-1").getByRole("button", { name: "ترحيل", exact: true })).toHaveCount(
    0,
  );
  await expect(row(page, "RCV-1").getByRole("button", { name: "إلغاء الترحيل" })).toHaveCount(0);

  await page.goto(stockUrl);
  await expect(page.getByTestId("mhd-inv-balances")).toContainText("مفيش مخزون لسه.");
  await close();
});
