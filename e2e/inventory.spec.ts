import { expect, test, type Browser, type Page } from "@playwright/test";
import ExcelJS from "exceljs";
import {
  addFrom,
  ADMIN,
  call,
  callError,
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
const CLERK = { username: "e2e_main_clerk", nickname: "Main store clerk" };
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
    // Post and Cancel on every collection, as general actions of the role.
    strategy: { actions: ["view", "create", "update", "mhdInvPost", "mhdInvCancel"] },
    snippets: ["pm.mhd-inventory.view"],
  });
  await admin("users:create", { ...KEEPER, password: PASSWORD, roles: ["e2e_keeper"] });

  // A clerk who may post the receipts of the main store only.
  const scope = await admin<{ id: number }>("dataSourcesRolesResourcesScopes:create", {
    dataSourceKey: "main",
    resourceName: "e2e_receipts",
    name: "Main store",
    scope: { warehouse_id: main.id },
  });
  await admin("roles:create", {
    name: "e2e_main_clerk",
    title: "Main store clerk",
    allowNewMenu: true,
    strategy: { actions: ["view"] },
    resources: [
      {
        dataSourceKey: "main",
        name: "e2e_receipts",
        usingActionsConfig: true,
        actions: [
          { name: "view", fields: ["code", "status", "doc_date", "warehouse", "lines"] },
          { name: "mhdInvPost", scopeId: scope.id },
        ],
      },
    ],
  });
  await admin("users:create", { ...CLERK, password: PASSWORD, roles: ["e2e_main_clerk"] });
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
  // The stock collections, linked from the items and warehouses.
  await page.getByTestId("mhd-inv-add-stock-fields").click();
  await expect(page.getByTestId("mhd-inv-stock-fields-result")).toContainText(
    "Added: e2e_items.stock, e2e_items.stock_on_hand, e2e_warehouses.stock",
  );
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

  // The stock: an ordinary table of the Stock balances collection.
  stockUrl = await createPage(page, "Stock");
  await page.waitForTimeout(1500);
  await page.mouse.move(5, 880);
  await page.getByRole("button", { name: "Add block" }).first().hover();
  await page.waitForTimeout(1500);
  await page.locator(".ant-dropdown-menu-submenu-title", { hasText: "Table" }).last().hover();
  await page.waitForTimeout(1500);
  await page.getByRole("menuitem", { name: "Stock balances", exact: true }).last().click();
  await page.mouse.move(5, 880);
  const stockFields = page.getByRole("button", { name: "Fields" }).first();
  // The item and warehouse by name, through their links.
  for (const link of ["Item", "Warehouse"]) {
    await stockFields.hover();
    await page.locator(".ant-dropdown-menu-submenu-title", { hasText: link }).last().hover();
    await page.waitForTimeout(800);
    await page.getByRole("menuitem", { name: "Name" }).last().click();
    await page.mouse.move(5, 880);
    await page.waitForTimeout(800);
  }
  for (const f of ["Quantity", "Value"]) await addFrom(page, stockFields, f);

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
  const balances = page.locator(".ant-table-tbody").first();
  await expect(balances).toContainText("Rebar 16");
  await expect(balances).toContainText("Main store");
  await expect(balances).toContainText("250");
  await expect(balances).toContainText("140");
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
  await expect(page.getByText("تم إلغاء الترحيل.")).toBeVisible();
  await expect(row(page, "RCV-1")).toContainText("Cancelled");
  // A cancelled document shows neither.
  await expect(row(page, "RCV-1").getByRole("button", { name: "ترحيل", exact: true })).toHaveCount(
    0,
  );
  await expect(row(page, "RCV-1").getByRole("button", { name: "إلغاء الترحيل" })).toHaveCount(0);

  await page.goto(stockUrl);
  // The stock is back to zero.
  const stock = page.locator(".ant-table-tbody").first();
  await expect(stock).toContainText("Rebar 16");
  await expect(stock).not.toContainText("10.0000");
  await expect(stock).not.toContainText("40.0000");
  await close();
});

/** Today on this machine, "YYYY-MM-DD": the cancel above moved the stock today. */
const today = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

async function newReceipt(request: Parameters<typeof call>[0], code: string) {
  const items = await call<Array<{ id: number }>>(request, adminToken, "e2e_items:list");
  const stores = await call<Array<{ id: number }>>(request, adminToken, "e2e_warehouses:list");
  const [item] = items;
  const [store] = stores;
  if (!item || !store) throw new Error("No item or warehouse.");
  return call<{ id: number }>(request, adminToken, "e2e_receipts:create", {
    code,
    status: "draft",
    doc_date: today(),
    warehouse: store.id,
    lines: [{ item: item.id, quantity: 4, unit_cost: 30 }],
  });
}

test("an administrator sees Post and Cancel among a role's collection permissions", async ({
  page,
}) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/users-permissions/roles");
  await page.getByText("Storekeeper", { exact: true }).click();
  await page.getByRole("tab", { name: "Data sources" }).click();
  await page.locator("tr", { hasText: "main" }).getByText("Configure").click();
  const drawer = page.locator(".ant-drawer").last();
  // As general actions of the role: every collection, with a data scope.
  await expect(drawer.locator("tr", { hasText: "Post to stock" })).toBeVisible();
  await expect(drawer.locator("tr", { hasText: "Cancel posting" })).toBeVisible();
  await docShot(page, "role-general-actions");
  // And per collection, in its individual permissions.
  await drawer.getByText("Action permissions", { exact: true }).click();
  await drawer
    .locator("tr", { hasText: "Receipts" })
    .first()
    .locator("a", { hasText: "Configure" })
    .click();
  const one = page.locator(".ant-drawer").last();
  await one.getByText("Individual", { exact: true }).click();
  await expect(one.locator("tr", { hasText: "Post to stock" })).toBeVisible();
  await docShot(page, "role-collection-actions");
});

test("a clerk sees Post only on the documents within their permission's scope", async ({
  browser,
  request,
}) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  // Another store, removed at the end: later tests use the Site store.
  const site = await admin<{ id: number }>("e2e_warehouses:create", { name: "Yard store" });
  const [main] = await admin<Array<{ id: number }>>("e2e_warehouses:list?filter[name]=Main store");
  if (!main) throw new Error("No Main store");
  const inMain = await admin<{ id: number }>("e2e_receipts:create", {
    code: "RCV-MAIN",
    status: "draft",
    doc_date: "2026-12-02",
    warehouse: main.id,
  });
  const inSite = await admin<{ id: number }>("e2e_receipts:create", {
    code: "RCV-SITE",
    status: "draft",
    doc_date: "2026-12-02",
    warehouse: site.id,
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, CLERK.username, PASSWORD);
  await page.goto(receiptsUrl);
  await expect(
    row(page, "RCV-MAIN").getByRole("button", { name: "Post", exact: true }),
  ).toBeVisible();
  await expect(row(page, "RCV-SITE")).toBeVisible();
  await expect(
    row(page, "RCV-SITE").getByRole("button", { name: "Post", exact: true }),
  ).toHaveCount(0);
  await context.close();
  for (const id of [inMain.id, inSite.id]) await admin(`e2e_receipts:destroy?filterByTk=${id}`);
  await admin(`e2e_warehouses:destroy?filterByTk=${site.id}`);
});

test("an administrator builds a cost workflow on the Inventory event", async ({
  page,
  browser,
  request,
}) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("collections:create", {
    name: "e2e_costs",
    title: "Costs",
    fields: [
      // One row per stock move: a second write of the same move is refused.
      { name: "move_id", type: "string", unique: true, interface: "input", uiSchema: ui("Move") },
      { name: "kind", type: "string", interface: "input", uiSchema: ui("Kind") },
      // The stock document, for the reconciliation report.
      { name: "doc_collection", type: "string", interface: "input", uiSchema: ui("Document type") },
      { name: "doc_id", type: "string", interface: "input", uiSchema: ui("Document") },
      decimal("amount", "Amount", 2),
    ],
  });

  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/workflow");
  await page.getByRole("button", { name: "Add new" }).click();
  await page.locator(".ant-drawer input").first().fill("E2E cost");
  await page.locator(".ant-drawer .ant-select").first().click();
  await page.locator(".ant-select-dropdown").getByText("Inventory event", { exact: true }).click();
  await page.getByText("Synchronously", { exact: true }).click();
  await page.getByRole("button", { name: "Submit" }).click();
  await page.locator(".ant-table-tbody tr", { hasText: "E2E cost" }).getByText("Configure").click();
  await page.getByText("Inventory event", { exact: true }).first().click();
  // The workflow's own drawer may still be closing: take the open one.
  const drawer = page.locator(".ant-drawer-open .ant-drawer-content", { hasText: "Trigger on" });
  await expect(drawer).toContainText("if it fails, nothing is posted");
  // The form loads the saved config after it opens: check until the box stays checked.
  for (const label of ["Document posted", "Only transaction types that affect cost"]) {
    const box = drawer.getByLabel(label);
    await expect(async () => {
      await box.check();
      await expect(box).toBeChecked({ timeout: 500 });
    }).toPass();
  }
  await docShot(page, "workflow-trigger");
  await drawer.getByRole("button", { name: "Submit" }).click();
  await expect(drawer).toHaveCount(0);

  // The Post document node is offered, with the event's variables.
  await page.locator("button.ant-btn-circle").first().click();
  await expect(page.getByText("Inventory: Post document")).toBeVisible();
  await page.keyboard.press("Escape");

  const wf = (
    await admin<Array<{ id: number; title: string; config: Record<string, unknown> }>>(
      "workflows:list",
    )
  ).find((w) => w.title === "E2E cost");
  if (!wf) throw new Error("The workflow was not saved.");
  expect(wf.config).toMatchObject({ kinds: ["post"], affectsCostOnly: true });
  // The rest through the API: a node that writes one cost row per posting.
  await admin(`workflows/${wf.id}/nodes:create`, {
    type: "create",
    title: "Cost entry",
    config: {
      collection: "e2e_costs",
      params: {
        values: {
          move_id: "{{$context.moves.0.id}}",
          kind: "{{$context.kind}}",
          doc_collection: "{{$context.sourceCollection}}",
          doc_id: "{{$context.sourceId}}",
          amount: "{{$context.totalValue}}",
        },
      },
    },
  });
  await admin(`workflows:update?filterByTk=${wf.id}`, { enabled: true });

  await newReceipt(request, "RCV-2");
  const { page: keeper, close } = await asKeeper(browser);
  await keeper.goto(receiptsUrl);
  await row(keeper, "RCV-2").getByRole("button", { name: "Post", exact: true }).click();
  await keeper.getByTestId("mhd-inv-confirm-post").click();
  await expect(keeper.getByText("Posted.")).toBeVisible();
  await close();
  const costs = await admin<Array<{ kind: string; amount: string }>>("e2e_costs:list");
  expect(costs).toMatchObject([{ kind: "post", amount: "120.00" }]);
});

test("an administrator sets up a workflow on Reorder level reached", async ({ page, request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/workflow");
  await page.getByRole("button", { name: "Add new" }).click();
  await page.locator(".ant-drawer input").first().fill("E2E reorder");
  await page.locator(".ant-drawer .ant-select").first().click();
  await page
    .locator(".ant-select-dropdown")
    .getByText("Reorder level reached", { exact: true })
    .click();
  await page.getByRole("button", { name: "Submit" }).click();
  await page
    .locator(".ant-table-tbody tr", { hasText: "E2E reorder" })
    .getByText("Configure")
    .click();
  await page.getByText("Reorder level reached", { exact: true }).first().click();
  const drawer = page.locator(".ant-drawer-open .ant-drawer-content", { hasText: "Warehouses" });
  await expect(drawer).toContainText("below its reorder level");
  // The warehouses by name, from the warehouses collection of the stock settings.
  await drawer.locator(".ant-select").first().click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "Main store" })
    .click();
  await page.keyboard.press("Escape");
  await drawer.getByRole("button", { name: "Submit" }).click();
  await expect(drawer).toHaveCount(0);
  const wf = (
    await admin<Array<{ id: number; title: string; config: Record<string, unknown> }>>(
      "workflows:list",
    )
  ).find((w) => w.title === "E2E reorder");
  if (!wf) throw new Error("The workflow was not saved.");
  const [main] = await admin<Array<{ id: number }>>("e2e_warehouses:list?filter[name]=Main store");
  expect(wf.config).toMatchObject({ warehouses: [String(main?.id)] });
  await admin(`workflows:destroy?filterByTk=${wf.id}`);
});

test("a failing cost workflow stops the posting", async ({ browser, request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  const wf = await admin<{ id: number }>("workflows:create", {
    title: "E2E failing",
    type: "mhd-inventory-event",
    sync: true,
    config: { kinds: ["post"] },
  });
  await admin(`workflows/${wf.id}/nodes:create`, { type: "end", config: { endStatus: -1 } });
  await admin(`workflows:update?filterByTk=${wf.id}`, { enabled: true });

  const rcv3 = await newReceipt(request, "RCV-3");
  const { page, close } = await asKeeper(browser);
  await page.goto(receiptsUrl);
  await row(page, "RCV-3").getByRole("button", { name: "Post", exact: true }).click();
  await page.getByTestId("mhd-inv-confirm-post").click();
  await expect(page.getByTestId("mhd-inv-post-dialog")).toContainText(
    'The workflow "E2E failing" failed, so nothing was posted.',
  );
  await docShot(page, "workflow-failed");
  await close();
  // Nothing was posted: the receipt is a draft, and no cost was written.
  const receipt = await admin<{ status: string }>(`e2e_receipts:get?filterByTk=${rcv3.id}`);
  expect(receipt.status).toBe("draft");
  expect(await admin<unknown[]>("e2e_costs:list")).toHaveLength(1);
  await admin(`workflows:update?filterByTk=${wf.id}`, { enabled: false });
});

test("an administrator reconciles stock with cost", async ({ page, request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  // A receipt posted while the cost workflow was off: stock without its cost entry.
  const workflows = await admin<Array<{ id: number; title: string }>>("workflows:list");
  const cost = workflows.find((w) => w.title === "E2E cost");
  if (!cost) throw new Error("No cost workflow.");
  await admin(`workflows:update?filterByTk=${cost.id}`, { enabled: false });
  const rcv4 = await newReceipt(request, "RCV-4");
  await admin("mhdInventory:post", { collection: "e2e_receipts", filterByTk: rcv4.id });

  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-inventory");
  await page.getByRole("tab", { name: "Cost entries" }).click();
  const panel = page.locator(".ant-tabs-tabpane-active");
  await choose(panel, page, "Cost collection", "Costs (e2e_costs)");
  await choose(
    panel,
    page,
    "Field with the document's collection",
    "Document type (doc_collection)",
  );
  await choose(panel, page, "Field with the document", "Document (doc_id)");
  await choose(panel, page, "Amount field", "Amount (amount)");
  // Receipts write their value to cost as it is.
  await panel.locator("tr", { hasText: "E2E-RCV" }).locator(".ant-select").click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "Same sign" })
    .click();
  await docShot(page, "reconciliation-settings");
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.").first()).toBeVisible();
  const saved = await admin<{ cost: Record<string, unknown> }>("mhdInventory:getReconciliation");
  expect(saved.cost).toMatchObject({
    collection: "e2e_costs",
    documentCollectionField: "doc_collection",
    documentIdField: "doc_id",
    amountField: "amount",
    types: { "E2E-RCV": "same" },
  });

  await page.goto(stockUrl);
  await toggleEditor(page);
  await addFrom(
    page,
    page.getByRole("button", { name: "Add block" }).first(),
    "Stock consistency check",
  );
  const report = page.getByTestId("mhd-inv-reconciliation");
  await expect(report).toContainText("balances checked: everything matches.");
  // RCV-1 (posted and cancelled, no cost) and RCV-2 match; RCV-4 has no cost entry.
  await expect(report).toContainText("3 documents checked: 1 with a difference.");
  const diff = report.locator(".ant-table-row", { hasText: "Receipts" });
  await expect(diff).toHaveCount(1);
  await expect(diff).toContainText(String(rcv4.id));
  await expect(diff).toContainText("-120.00");
  await diff.locator(".ant-table-row-expand-icon").click();
  await expect(report.getByTestId("mhd-inv-ledger")).toContainText("120.00");
  await toggleEditor(page);
  await docShot(page, "reconciliation");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    report.getByRole("button", { name: "Export to Excel" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^stock-consistency-check-\d{4}-\d{2}-\d{2}\.xlsx$/);
  const book = new (await import("exceljs")).default.Workbook();
  await book.xlsx.readFile(await download.path());
  expect(book.worksheets.map((w) => w.name)).toEqual([
    "Stock against its moves",
    "Stock against cost",
  ]);
  const costRows = book.getWorksheet(2)?.getSheetValues().slice(4) as unknown[][];
  expect(costRows.map((r) => r && [r[1], r[2], r[3], r[4], r[6], r[7], r[8]])).toContainEqual([
    "Receipts",
    String(rcv4.id),
    "E2E-RCV",
    120,
    0,
    -120,
    "Differs",
  ]);
});

test("an administrator turns on cost posting", async ({ page, request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-inventory");
  await page.getByRole("tab", { name: "Cost entries" }).click();
  const panel = page.locator(".ant-tabs-tabpane-active");
  await panel.getByLabel("Post cost automatically").click();
  await choose(panel, page, "Stock move field", "Move (move_id)");
  await panel.getByRole("button", { name: "Add field" }).click();
  const row = panel.locator(".ant-space", { has: page.getByRole("button", { name: "Remove" }) });
  await row.locator(".ant-select").first().click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "Kind (kind)" })
    .click();
  await row.locator(".ant-select").nth(1).click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "Fixed value" })
    .click();
  await row.locator(".ant-select-auto-complete input").fill("posted by inventory");
  await docShot(page, "cost-posting-settings");
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.").first()).toBeVisible();
  const saved = await admin<{ cost: Record<string, unknown> }>("mhdInventory:getReconciliation");
  expect(saved.cost.posting).toEqual({
    moveField: "move_id",
    reversalField: null,
    values: [{ field: "kind", from: "fixed", value: "posted by inventory" }],
  });

  // The cost workflow is off: the posting itself writes the entry, and the cancel its reversal.
  const rcv5 = await newReceipt(request, "RCV-5");
  const posted = await admin<{ moves: Array<{ id: string }> }>("mhdInventory:post", {
    collection: "e2e_receipts",
    filterByTk: rcv5.id,
  });
  await admin("mhdInventory:cancel", { collection: "e2e_receipts", filterByTk: rcv5.id });
  const entries = (
    await admin<Array<{ move_id: string; kind: string; amount: string; doc_id: string }>>(
      "e2e_costs:list",
    )
  ).filter((e) => e.doc_id === String(rcv5.id));
  expect(entries.map((e) => [e.kind, Number(e.amount)])).toEqual([
    ["posted by inventory", 120],
    ["posted by inventory", -120],
  ]);
  expect(entries[0]?.move_id).toBe(posted.moves[0]?.id);

  // Back to the cost check alone, for the tests after this one.
  await admin("mhdInventory:saveReconciliation", { cost: { ...saved.cost, posting: null } });
});

test("an administrator brings in opening stock from Excel", async ({ page, request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  const site = await admin<{ id: number }>("e2e_warehouses:create", { name: "Site store" });
  await admin("collections:create", {
    name: "e2e_openings",
    title: "Opening balances",
    fields: [
      { name: "code", type: "string", interface: "input", uiSchema: ui("Code") },
      { name: "status", type: "string", interface: "input", uiSchema: ui("Status") },
      { name: "doc_date", type: "dateOnly", interface: "date", uiSchema: ui("Date", "DatePicker") },
      m2o("warehouse", "Warehouse", "e2e_warehouses"),
    ],
  });
  await admin("collections:create", {
    name: "e2e_opening_lines",
    title: "Opening lines",
    fields: [
      m2o("item", "Item", "e2e_items"),
      decimal("quantity", "Quantity", 4),
      decimal("unit_cost", "Unit cost", 6),
    ],
  });
  await admin("collections/e2e_openings/fields:create", {
    name: "lines",
    type: "hasMany",
    target: "e2e_opening_lines",
    foreignKey: "opening_id",
    interface: "o2m",
    uiSchema: { title: "Lines", "x-component": "AssociationField" },
  });
  // The built-in OPEN type is an opening balance.
  await admin("mhdInventory:saveProfile", {
    collectionName: "e2e_openings",
    title: "Opening balances",
    transactionType: "OPEN",
    config: {
      linesField: "lines",
      statusField: "status",
      statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
      postingDateField: "doc_date",
      line: { item: "item", warehouse: "doc.warehouse", qty: "quantity", unitCost: "unit_cost" },
    },
  });
  const opening = await admin<{ id: number }>("e2e_openings:create", {
    code: "OPEN-1",
    status: "draft",
    doc_date: today(),
    warehouse: site.id,
  });

  // The lines come from Excel, through the endpoint of NocoBase's Import button on the
  // document's lines (items matched by name).
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Sheet1").addRows([
    ["Item", "Quantity", "Unit cost"],
    ["Rebar 16", 40, 2300],
    ["Cement", 200, 50],
  ]);
  const file = Buffer.from(await book.xlsx.writeBuffer());
  const columns = JSON.stringify([
    { dataIndex: ["item", "name"], defaultTitle: "Item" },
    { dataIndex: ["quantity"], defaultTitle: "Quantity" },
    { dataIndex: ["unit_cost"], defaultTitle: "Unit cost" },
  ]);
  const importLines = (id: number) =>
    request.post(`/api/e2e_openings/${id}/lines:importXlsx`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      multipart: {
        file: { name: "opening.xlsx", mimeType: "application/octet-stream", buffer: file },
        columns,
      },
    });
  const imported = await importLines(opening.id);
  expect(imported.ok(), await imported.text()).toBeTruthy();

  // Posted from its page, like any document, after the preview.
  await login(page, ADMIN.account, ADMIN.password);
  await toggleEditor(page);
  const openingsUrl = await createPage(page, "Opening balances");
  // A fresh load, so the hidden blocks of the page visited before are gone.
  await page.goto(openingsUrl);
  await expect(page.locator("header").getByText("Opening balances", { exact: true })).toBeVisible();
  await page.waitForTimeout(1500);
  const addBlock = page.getByRole("button", { name: "Add block" }).first();
  // The UI editor may or may not survive the reload.
  if (!(await addBlock.isVisible())) await toggleEditor(page);
  await addBlock.hover();
  await page.waitForTimeout(1500);
  await page.locator(".ant-dropdown-menu-submenu-title", { hasText: "Table" }).last().hover();
  await page.waitForTimeout(1500);
  await page.getByRole("menuitem", { name: "Opening balances", exact: true }).last().click();
  await page.mouse.move(5, 880);
  await addFrom(page, page.getByRole("button", { name: "Fields" }).first(), "Code");
  await page.locator("th", { hasText: "Actions" }).first().hover();
  await addFrom(page, page.locator("span[aria-label=plus]").last(), "Post to stock");
  await toggleEditor(page);
  await row(page, "OPEN-1").getByRole("button", { name: "Post", exact: true }).click();
  const dialog = page.getByTestId("mhd-inv-post-dialog");
  await expect(dialog).toContainText("92,000.00");
  await expect(dialog).toContainText("10,000.00");
  await docShot(page, "opening-preview");
  await page.getByTestId("mhd-inv-confirm-post").click();
  await expect(page.getByText("Posted.")).toBeVisible();

  const balances = await admin<{ items: Array<{ itemLabel: string; qty: string; value: string }> }>(
    "mhdInventory:balances",
    { warehouse: String(site.id) },
  );
  expect(balances.items.map((b) => [b.itemLabel, b.qty, b.value]).sort()).toEqual([
    ["Cement", "200.0000", "10000.00"],
    ["Rebar 16", "40.0000", "92000.00"],
  ]);
  // A posted opening takes no more lines, and a second one for the same items is refused.
  expect((await importLines(opening.id)).ok()).toBeFalsy();
  const again = await admin<{ id: number }>("e2e_openings:create", {
    code: "OPEN-2",
    status: "draft",
    doc_date: today(),
    warehouse: site.id,
  });
  expect((await importLines(again.id)).ok()).toBeTruthy();
  expect(
    await callError(request, adminToken, "mhdInventory:post", {
      collection: "e2e_openings",
      filterByTk: again.id,
    }),
  ).toBe("OPENING_NOT_FIRST");
});

test("an administrator rewrites a total posted before it was set up", async ({ page, request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  // The openings get a total after OPEN-1 was posted: it stays empty until rewritten.
  await admin("collections/e2e_openings/fields:create", decimal("total", "Total", 2));
  // Documents are listed by their title field.
  await admin("collections:update?filterByTk=e2e_openings", { titleField: "code" });
  await admin("mhdInventory:saveProfile", {
    collectionName: "e2e_openings",
    title: "Opening balances",
    transactionType: "OPEN",
    config: {
      linesField: "lines",
      statusField: "status",
      statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
      postingDateField: "doc_date",
      line: { item: "item", warehouse: "doc.warehouse", qty: "quantity", unitCost: "unit_cost" },
      writeBack: { documentValue: "total" },
    },
  });

  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-inventory");
  await page.locator("tr", { hasText: "Opening balances" }).getByTestId("mhd-inv-rewrite").click();
  const modal = page.locator(".ant-modal", { hasText: "Rewrite after-posting values" });
  await modal.getByTestId("mhd-inv-rewrite-check").click();
  await expect(modal).toContainText("1 posted documents checked; 1 with values that differ.");
  await expect(modal.locator("tr", { hasText: "OPEN-1" })).toContainText("102000.00");
  await docShot(page, "rewrite-values");
  await modal.getByTestId("mhd-inv-rewrite-apply").click();
  await page.locator(".ant-popconfirm").getByRole("button", { name: "OK" }).click();
  await expect(page.getByText("Values rewritten in 1 documents.")).toBeVisible();
  await expect(modal).toContainText("Every value matches the stock ledger.");

  const openings = await admin<Array<{ code: string; total: string | null }>>("e2e_openings:list");
  expect(openings.find((o) => o.code === "OPEN-1")?.total).toBe("102000.00");
});

/** Opens a page fresh (hidden blocks of the page before are gone), with the editor on or off. */
async function openPage(page: Page, url: string, title: string, editor: boolean) {
  await page.goto(url);
  await expect(page.locator("header").getByText(title, { exact: true })).toBeVisible();
  await page.waitForTimeout(1500);
  const addBlock = page.getByRole("button", { name: "Add block" }).first();
  if ((await addBlock.isVisible()) !== editor) await toggleEditor(page);
}

test("the storekeeper sees the stock available while typing an issue", async ({
  page,
  request,
}) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  // Pickers show names.
  for (const name of ["e2e_items", "e2e_warehouses"]) {
    await admin(`collections:update?filterByTk=${name}`, { titleField: "name" });
  }
  await admin("e2e_warehouses:create", { name: "Yard" });
  await admin("collections:create", {
    name: "e2e_issues",
    title: "Issues",
    fields: [
      { name: "code", type: "string", interface: "input", uiSchema: ui("Code") },
      {
        name: "status",
        type: "string",
        interface: "input",
        defaultValue: "draft",
        uiSchema: ui("Status"),
      },
      m2o("warehouse", "Warehouse", "e2e_warehouses"),
    ],
  });
  await admin("collections:create", {
    name: "e2e_issue_lines",
    title: "Issue lines",
    fields: [m2o("item", "Item", "e2e_items"), decimal("quantity", "Quantity", 4)],
  });
  await admin("collections/e2e_issues/fields:create", {
    name: "lines",
    type: "hasMany",
    target: "e2e_issue_lines",
    foreignKey: "issue_id",
    interface: "o2m",
    uiSchema: { title: "Lines", "x-component": "AssociationField" },
  });
  // Another table of the document, which is not its lines.
  await admin("collections:create", {
    name: "e2e_issue_notes",
    title: "Issue notes",
    fields: [{ name: "note", type: "string", interface: "input", uiSchema: ui("Note") }],
  });
  await admin("collections/e2e_issues/fields:create", {
    name: "notes",
    type: "hasMany",
    target: "e2e_issue_notes",
    foreignKey: "issue_id",
    interface: "o2m",
    uiSchema: { title: "Notes", "x-component": "AssociationField" },
  });
  await admin("mhdInventory:saveProfile", {
    collectionName: "e2e_issues",
    title: "Issues",
    transactionType: "ISS-PRJ",
    config: {
      linesField: "lines",
      statusField: "status",
      statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
      line: { item: "item", warehouse: "doc.warehouse", qty: "quantity" },
    },
  });

  // The administrator builds the page: a form with the lines as a sub-table, and the
  // "Available stock" column among the lines' columns.
  await login(page, ADMIN.account, ADMIN.password);
  await toggleEditor(page);
  const issuesUrl = await createPage(page, "Issues");
  await openPage(page, issuesUrl, "Issues", true);
  await page.getByRole("button", { name: "Add block" }).first().hover();
  await page.waitForTimeout(1500);
  await page.locator(".ant-dropdown-menu-submenu-title", { hasText: "Table" }).last().hover();
  await page.waitForTimeout(1500);
  await page.getByRole("menuitem", { name: "Issues", exact: true }).last().click();
  await page.mouse.move(5, 880);
  await addFrom(page, page.getByRole("button", { name: "Fields" }).first(), /^Code$/);
  await addFrom(page, page.getByRole("button", { name: "Actions" }).first(), /^Add new$/);
  await page.locator("th", { hasText: "Actions" }).first().hover();
  await addFrom(page, page.locator("span[aria-label=plus]").last(), /^View$/);

  await page.getByRole("button", { name: "Add new" }).first().click();
  let drawer = page.locator(".ant-drawer").last();
  await drawer.getByRole("button", { name: "Add block" }).last().hover();
  await page.waitForTimeout(1200);
  await page.getByRole("menuitem", { name: "Form (Add new)" }).last().hover();
  await page.waitForTimeout(1200);
  await page.getByRole("menuitem", { name: "Current collection" }).last().click();
  await page.mouse.move(5, 880);
  await page.waitForTimeout(1500);
  const formFields = drawer.getByRole("button", { name: "Fields" }).last();
  for (const f of [/^Code$/, /^Warehouse$/, /^Lines$/, /^Notes$/]) {
    await formFields.hover();
    await page.getByRole("menuitem", { name: f }).first().click();
    await page.mouse.move(5, 880);
    await page.waitForTimeout(800);
  }
  await addFrom(page, drawer.getByRole("button", { name: "Actions" }).last(), /^Submit$/);
  // The settings menu follows the pointer, and the form moves while a field re-renders:
  // try again until the choice is made.
  const subTable = async (label: string) => {
    await expect(async () => {
      // Escape would close the drawer: moving away closes the menu.
      await page.mouse.move(5, 880);
      await drawer.locator(".ant-form-item", { hasText: label }).first().hover();
      await page.locator("[aria-label=flows-settings]:visible").last().hover();
      await page.getByRole("menuitem", { name: /Field component/ }).click({ timeout: 3000 });
      await page
        .locator(".ant-select-item-option", { hasText: "Subtable (Inline editing)" })
        .last()
        .click({ timeout: 3000 });
    }).toPass({ timeout: 45_000 });
    await page.mouse.move(5, 880);
    await page.waitForTimeout(1500);
  };
  await subTable("Lines");
  await subTable("Notes");
  // The column is for the lines the profile names, not for the notes.
  const notes = drawer.locator(".ant-form-item", { hasText: "Notes" }).first();
  await notes.getByRole("button", { name: "Fields" }).first().hover();
  await expect(page.getByRole("menuitem", { name: /^Note$/ }).first()).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Available stock$/ })).toHaveCount(0);
  await page.mouse.move(5, 880);
  await page.waitForTimeout(800);
  const lines = () => drawer.locator(".ant-form-item", { hasText: "Lines" }).first();
  const columns = lines().getByRole("button", { name: "Fields" }).first();
  for (const c of [/^Item$/, /^Quantity$/, /^Available stock$/]) await addFrom(page, columns, c);
  // The column moves like the others: drag it by its handle in front of "Item". The form
  // is opened again first, so the new column's toolbar is settled.
  await openPage(page, issuesUrl, "Issues", true);
  await page.getByRole("button", { name: "Add new" }).first().click();
  drawer = page.locator(".ant-drawer").last();
  await expect(lines().locator("thead th", { hasText: "Available" })).toBeVisible();
  await page.waitForTimeout(2000);
  const heads = () => lines().locator("thead th");
  const moveColumn = async (from: string, to: string) => {
    const head = heads().filter({ hasText: from }).first();
    await head.hover();
    await page.waitForTimeout(500);
    // The handle in the column's own toolbar, not one of the form's.
    const uid = await head
      .locator("[data-float-menu-model-uid]")
      .first()
      .getAttribute("data-float-menu-model-uid");
    const handle = page.locator(`.nb-toolbar-container[data-model-uid="${uid}"] .anticon-drag`);
    await expect(handle).toBeVisible();
    const a = await handle.boundingBox();
    const b = await heads().filter({ hasText: to }).first().boundingBox();
    if (!a || !b) throw new Error("The column header is not on screen.");
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + 10, a.y + 5, { steps: 5 });
    // NocoBase drops on what the dragged box covers, drawn left of the pointer: aim right.
    await page.mouse.move(b.x + b.width * 0.8, b.y + b.height / 2, { steps: 15 });
    await page.waitForTimeout(300);
    await page.mouse.up();
    await page.mouse.move(5, 880);
    await page.waitForTimeout(1000);
  };
  const order = async () =>
    (await heads().allInnerTexts())
      .map((t) => t.trim())
      .filter((t) => /Item|Quantity|Available/.test(t));
  await moveColumn("Available", "Item");
  await expect.poll(order).toEqual(["Available", "Item", "Quantity"]);
  // And back to the end, as the guide's screenshots show it.
  await moveColumn("Available", "Quantity");
  await expect.poll(order).toEqual(["Item", "Quantity", "Available"]);

  // The storekeeper's view: the column follows the lines and the warehouse as they are typed.
  await openPage(page, issuesUrl, "Issues", false);
  await page.getByRole("button", { name: "Add new" }).first().click();
  drawer = page.locator(".ant-drawer").last();
  await drawer
    .locator(".ant-form-item", { hasText: "Code" })
    .first()
    .locator("input")
    .fill("ISS-1");
  const warehouse = async (name: string) => {
    await drawer
      .locator(".ant-form-item", { hasText: "Warehouse" })
      .last()
      .locator(".ant-select")
      .click();
    await page
      .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: name })
      .first()
      .click();
  };
  await warehouse("Site store");
  for (const [item, qty] of [
    ["Rebar 16", "30"],
    ["Cement", "150"],
    ["Rebar 16", "15"],
  ] as const) {
    await lines().getByRole("button", { name: "Add new" }).click();
    await page.waitForTimeout(500);
    const line = lines().locator(".ant-table-tbody tr.ant-table-row").last();
    await line.locator(".ant-select").first().click();
    await page
      .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: item })
      .first()
      .click();
    await line.locator(".ant-input-number input").first().fill(qty);
  }
  // A quantity reaches the form when its box loses focus.
  await drawer.locator(".ant-form-item", { hasText: "Code" }).first().locator("label").click();
  // The opening put 40 t of rebar and 200 bags of cement in the Site store. Each line sees
  // what the lines above it left, as a Post applies them: the first rebar line takes 30 of
  // 40, and the second needs 15 of the 10 left, so it is red.
  const short = lines().getByTestId("mhd-inv-available-short");
  const plain = lines().getByTestId("mhd-inv-available");
  await expect(short).toHaveText(["10"]);
  await expect(plain).toHaveText(["40", "200"]);
  await short.first().hover();
  await expect(page.locator(".ant-tooltip:visible")).toContainText(
    "This line needs 15; 10 available.",
  );
  await docShot(page, "available-form");
  await warehouse("Yard");
  await expect(short).toHaveText(["0", "0", "0"]);
  await warehouse("Site store");
  await expect(short).toHaveText(["10"]);
  await drawer.getByRole("button", { name: "Submit" }).first().click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  // A table of the saved lines in the document's popup has the column too.
  await openPage(page, issuesUrl, "Issues", true);
  await row(page, "ISS-1").getByRole("button", { name: "View" }).click();
  drawer = page.locator(".ant-drawer").last();
  await drawer.getByRole("button", { name: "Add block" }).last().hover();
  await page.waitForTimeout(1200);
  await page
    .locator(".ant-dropdown-menu-submenu-title", { hasText: /^Table$/ })
    .last()
    .hover();
  await page.waitForTimeout(1200);
  await page
    .locator(".ant-dropdown-menu-submenu-title", { hasText: "Associated records" })
    .last()
    .hover();
  await page.waitForTimeout(1200);
  await page
    .getByRole("menuitem", { name: /^Lines/ })
    .last()
    .click();
  await page.mouse.move(5, 880);
  await page.waitForTimeout(1500);
  const lineColumns = drawer.getByRole("button", { name: "Fields" }).last();
  for (const c of [/^Item$/, /^Quantity$/, /^Available stock$/]) {
    await addFrom(page, lineColumns, c);
  }
  await expect(drawer.getByTestId("mhd-inv-available-short")).toHaveText(["10"]);
  await expect(drawer.getByTestId("mhd-inv-available")).toHaveText(["40", "200"]);
  await openPage(page, issuesUrl, "Issues", false);
  await row(page, "ISS-1").getByRole("button", { name: "View" }).click();
  await expect(page.getByTestId("mhd-inv-available-short")).toHaveText(["10"]);
  await docShot(page, "available-lines");
});

test("an administrator creates the inventory pages", async ({ page, request }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-inventory");
  // Stock is on the books now: clearing the items collection asks first, and No keeps it.
  await page.getByRole("tab", { name: "Stock settings" }).click();
  const settings = page.locator(".ant-tabs-tabpane-active");
  const items = settings.locator(".ant-form-item", { hasText: "Items collection" });
  await items.locator(".ant-select").hover();
  await items.locator(".ant-select-clear").click();
  await settings.getByRole("button", { name: "Save" }).first().click();
  const confirm = page.locator(".ant-modal-confirm", { hasText: "Clear the collection?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(items).toContainText("Items (e2e_items)");

  await page.getByRole("tab", { name: "Pages" }).click();
  const tab = page.getByTestId("mhd-inv-stock-pages");
  const create = page.getByRole("button", { name: "Create inventory pages" });
  await expect(tab.getByText("Not made")).toHaveCount(8);
  await create.click();
  await expect(page.getByText("Pages made: 7.", { exact: false })).toBeVisible({
    timeout: 60_000,
  });
  await expect(tab.getByText("Made", { exact: true })).toHaveCount(8);
  await expect(create).toBeDisabled();

  // Ordinary pages in an "Inventory" menu, each with its block.
  await page.reload();
  await expect(page.getByRole("menuitem", { name: "Inventory" }).first()).toBeVisible();
  type Key =
    | "balances"
    | "ledger"
    | "reconciliation"
    | "summary"
    | "ageing"
    | "reorderLevels"
    | "reorderSuggestions";
  const made = await call<Record<Key, string>>(request, adminToken, "mhdInventory:getPages");
  const open = async (key: keyof typeof made, title: string) => {
    const route = await call<{ schemaUid: string; title: string; parentId: string }>(
      request,
      adminToken,
      `desktopRoutes:get?filterByTk=${made[key]}`,
    );
    expect(route.title).toBe(title);
    await page.goto(`/admin/${route.schemaUid}`);
  };
  await open("balances", "Stock balances");
  // The header follows the menu entry: renamed there, it shows the new name.
  const rename = (title: string) =>
    call(request, adminToken, `desktopRoutes:update?filterByTk=${made.balances}`, { title });
  await rename("Stock on hand");
  await page.reload();
  await expect(page.locator(".ant-page-header-heading-title")).toHaveText("Stock on hand");
  await rename("Stock balances");
  await page.reload();
  await expect(page.locator(".ant-page-header-heading-title")).toHaveText("Stock balances");
  // A table of the Stock balances collection, without the empty balances.
  const stock = page.locator(".ant-table-tbody").first();
  await expect(stock).toContainText("Rebar 16");
  await expect(stock).toContainText("Site store");
  await expect(page.locator(".ant-table-thead")).toContainText("Average cost");
  // Read-only: nothing to add, edit or delete.
  await expect(page.getByRole("button", { name: "Add new" })).toHaveCount(0);
  await expect(stock.getByText("Edit", { exact: true })).toHaveCount(0);
  await expect(stock.getByText("Delete", { exact: true })).toHaveCount(0);
  await docShot(page, "balances-page");
  await expect(page.getByRole("menuitem", { name: "Stock ledger" }).first()).toBeVisible();
  await open("reconciliation", "Stock consistency check");
  await expect(page.getByTestId("mhd-inv-reconciliation")).toBeVisible();
  await open("summary", "Stock movement summary");
  // This month's stock per item and warehouse, with a total row.
  const summary = page.getByTestId("mhd-inv-movement-summary");
  await expect(summary.locator(".ant-table-tbody")).toContainText("Rebar 16");
  await expect(summary.locator(".ant-table-thead")).toContainText("Opening");
  await expect(summary.locator(".ant-table-summary")).toContainText("Total");
  await docShot(page, "movement-summary");
  // A row opens its moves in the stock ledger.
  await summary.locator(".ant-table-row-expand-icon").first().click();
  await expect(summary.getByTestId("mhd-inv-stock-ledger")).toBeVisible();
  const [summaryFile] = await Promise.all([
    page.waitForEvent("download"),
    summary.getByRole("button", { name: "Export to Excel" }).click(),
  ]);
  expect(summaryFile.suggestedFilename()).toMatch(
    /^stock-movement-summary-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.xlsx$/,
  );
  await open("ageing", "Stock ageing");
  // The stock on hand in age ranges, with its last issue, and a total row.
  const ageing = page.getByTestId("mhd-inv-stock-ageing");
  await expect(ageing.locator(".ant-table-tbody")).toContainText("Rebar 16");
  await expect(ageing.locator(".ant-table-thead")).toContainText("0–30");
  await expect(ageing.locator(".ant-table-thead")).toContainText("Over 120");
  await expect(ageing.locator(".ant-table-summary")).toContainText("Total");
  await expect(ageing.getByTestId("mhd-inv-ageing-range").first()).toBeVisible();
  await docShot(page, "stock-ageing");
  // Slow-moving: stock issued today is left out when not issued for a day is asked.
  const before = await ageing.locator(".ant-table-tbody tr.ant-table-row").count();
  await ageing.getByRole("spinbutton").fill("1");
  await expect(async () => {
    const after = await ageing.locator(".ant-table-tbody tr.ant-table-row").count();
    expect(after).toBeLessThanOrEqual(before);
  }).toPass();
  // Wrong ranges are refused before asking.
  await ageing.getByTestId("mhd-inv-ageing-ranges").fill("60, 30");
  await expect(ageing).toContainText("Enter up to six rising whole numbers of days");
  await ageing.getByTestId("mhd-inv-ageing-ranges").fill("30, 60, 90, 120");
  const [ageingFile] = await Promise.all([
    page.waitForEvent("download"),
    ageing.getByRole("button", { name: "Export to Excel" }).click(),
  ]);
  expect(ageingFile.suggestedFilename()).toMatch(/^stock-ageing-\d{4}-\d{2}-\d{2}\.xlsx$/);
  await open("ledger", "Stock ledger");
  const ledger = page.getByTestId("mhd-inv-stock-ledger");
  const rows = ledger.locator(".ant-table-tbody tr.ant-table-row");
  await expect(rows.first()).toBeVisible();
  const all = await rows.count();
  // Narrowed to one warehouse: every move left is in it.
  await ledger.getByTestId("mhd-inv-ledger-warehouse").click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "Site store" })
    .first()
    .click();
  await expect(async () => {
    const warehouses = await rows.locator("td:nth-child(5)").allTextContents();
    expect(warehouses.length).toBeGreaterThan(0);
    expect(warehouses.length).toBeLessThan(all);
    expect(new Set(warehouses)).toEqual(new Set(["Site store"]));
  }).toPass();
  await docShot(page, "stock-ledger");

  // Reorder levels: a level above the stock on hand lists the item below it.
  const [rebar] = await call<Array<{ id: number }>>(
    request,
    adminToken,
    "e2e_items:list?filter[name]=Rebar 16",
  );
  const [store] = await call<Array<{ id: number }>>(
    request,
    adminToken,
    "e2e_warehouses:list?filter[name]=Site store",
  );
  const level = await call<{ id: number }>(request, adminToken, "mhd_reorder_levels:create", {
    item_id: String(rebar?.id),
    warehouse_id: String(store?.id),
    min_qty: 100000,
    max_qty: 150000,
  });
  await open("reorderLevels", "Reorder levels");
  const levels = page.locator(".ant-table-tbody").first();
  await expect(levels).toContainText("Rebar 16");
  await expect(levels).toContainText("Site store");
  await expect(page.getByRole("button", { name: "Add new" })).toBeVisible();
  await open("reorderSuggestions", "Below reorder level");
  const below = page.locator(".ant-table-tbody").first();
  await expect(below).toContainText("Rebar 16");
  await expect(page.locator(".ant-table-thead")).toContainText("Quantity to order");
  await expect(page.getByRole("button", { name: "Add new" })).toHaveCount(0);
  await expect(below.getByText("Edit", { exact: true })).toHaveCount(0);
  await docShot(page, "reorder-suggestions");
  await call(request, adminToken, `mhd_reorder_levels:destroy?filterByTk=${level.id}`);

  // A deleted page is made again; the others are left as they are.
  const pages = await call<{ ledger: string }>(request, adminToken, "mhdInventory:getPages");
  const res = await request.post(`/api/desktopRoutes:destroy?filterByTk=${pages.ledger}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  expect(res.ok()).toBeTruthy();
  await page.goto("/admin/settings/mhd-inventory");
  await page.getByRole("tab", { name: "Pages" }).click();
  await expect(tab.getByText("Not made")).toHaveCount(1);
  await create.click();
  await expect(page.getByText("Pages made: 1.", { exact: false })).toBeVisible();
  await expect(create).toBeDisabled();
});

test("an administrator makes the page of a document type", async ({ page, request }) => {
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-inventory");
  await page.getByRole("tab", { name: "Pages" }).click();
  const receipts = page.getByTestId("mhd-inv-document-page-e2e_receipts");
  await expect(receipts).toContainText("Not made");
  const make = receipts.getByRole("button", { name: "Make page" });
  await make.click();
  await expect(page.getByText("Page made.", { exact: false })).toBeVisible();
  await expect(receipts).toContainText("Made");
  await expect(make).toBeDisabled();
  await expect(page.getByTestId("mhd-inv-document-page-e2e_issues")).toContainText("Not made");

  await call(request, adminToken, "e2e_receipts:create", { code: "RCV-PAGE", doc_date: today() });
  const pages = await call<Record<string, string>>(request, adminToken, "mhdInventory:getPages");
  const route = await call<{ schemaUid: string; title: string }>(
    request,
    adminToken,
    `desktopRoutes:get?filterByTk=${pages["doc:e2e_receipts"]}`,
  );
  const profiles = await call<Array<{ collectionName: string; title: string }>>(
    request,
    adminToken,
    "mhdInventory:listProfiles",
  );
  // Named as the document type is.
  expect(route.title).toBe(profiles.find((p) => p.collectionName === "e2e_receipts")?.title);
  await page.goto(`/admin/${route.schemaUid}`);
  const draft = row(page, "RCV-PAGE");
  await expect(draft).toContainText("Draft");
  await expect(draft.getByRole("button", { name: "Post", exact: true })).toBeVisible();
  await expect(draft.getByText("Edit", { exact: true })).toBeVisible();
  // Posted: Cancel posting, and no Edit or Delete.
  const posted = page.locator(".ant-table-row", { hasText: "Posted" }).first();
  await expect(posted.getByRole("button", { name: "Cancel posting" })).toBeVisible();
  await expect(posted.getByText("Edit", { exact: true })).toHaveCount(0);
  await expect(posted.getByText("Delete", { exact: true })).toHaveCount(0);
  await docShot(page, "document-page");

  // The form: lines with the stock available, and no status.
  await page.getByRole("button", { name: "Add new" }).first().click();
  const form = page.locator(".ant-drawer-open").last();
  await expect(form.getByText("Lines", { exact: false }).first()).toBeVisible();
  await expect(form.locator("th", { hasText: "Available" })).toBeVisible();
  await expect(form.getByText("Status", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  // The view: the document, its lines and its stock moves.
  await posted.getByText("View", { exact: true }).click();
  const view = page.locator(".ant-drawer-open").last();
  await expect(view.getByTestId("mhd-inv-ledger")).toBeVisible();
  await expect(view.locator(".ant-table-row").first()).toBeVisible();
  await docShot(page, "document-view");
});

test("the storekeeper counts the stock and posts the differences", async ({ page, request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("collections:create", {
    name: "e2e_counts",
    title: "Stock counts",
    titleField: "code",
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
        uiSchema: { title: "Count date", type: "string", "x-component": "DatePicker" },
      },
      m2o("warehouse", "Warehouse", "e2e_warehouses"),
    ],
  });
  await admin("collections:create", {
    name: "e2e_count_lines",
    title: "Count lines",
    fields: [
      m2o("item", "Item", "e2e_items"),
      m2o("count", "Count", "e2e_counts"),
      decimal("quantity", "Counted quantity", 4),
      decimal("unit_cost", "Unit cost", 6),
    ],
  });
  await admin("collections/e2e_counts/fields:create", {
    name: "lines",
    type: "hasMany",
    target: "e2e_count_lines",
    foreignKey: "count_id",
    interface: "o2m",
    uiSchema: { title: "Lines", "x-component": "AssociationField" },
  });
  // The built-in CNT type sets the stock to the quantity found.
  await admin("mhdInventory:saveProfile", {
    collectionName: "e2e_counts",
    title: "Stock counts",
    transactionType: "CNT",
    config: {
      linesField: "lines",
      statusField: "status",
      statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
      postingDateField: "doc_date",
      line: { item: "item", warehouse: "doc.warehouse", qty: "quantity", unitCost: "unit_cost" },
    },
  });

  // A yard of its own, with stock received into it.
  const items = await admin<Array<{ id: number; name: string }>>("e2e_items:list");
  const id = (name: string) => items.find((i) => i.name === name)?.id ?? 0;
  const yard = await admin<{ id: number }>("e2e_warehouses:create", { name: "Count yard" });
  const receipt = await admin<{ id: number }>("e2e_receipts:create", {
    code: "RCV-YARD",
    status: "draft",
    doc_date: today(),
    warehouse: yard.id,
    lines: [
      { item: id("Rebar 16"), quantity: 10, unit_cost: 25 },
      { item: id("Cement"), quantity: 40, unit_cost: 3.5 },
    ],
  });
  await admin("mhdInventory:post", { collection: "e2e_receipts", filterByTk: receipt.id });
  // Found: 2 rebar short, 5 cement more.
  await admin("e2e_counts:create", {
    code: "CNT-1",
    status: "draft",
    doc_date: today(),
    warehouse: yard.id,
    lines: [
      { item: id("Rebar 16"), quantity: 8 },
      { item: id("Cement"), quantity: 45 },
    ],
  });

  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-inventory");
  await page.getByRole("tab", { name: "Pages" }).click();
  const counts = page.getByTestId("mhd-inv-document-page-e2e_counts");
  await counts.getByRole("button", { name: "Make page" }).click();
  await expect(counts).toContainText("Made");
  const pages = await admin<Record<string, string>>("mhdInventory:getPages");
  const route = await admin<{ schemaUid: string }>(
    `desktopRoutes:get?filterByTk=${pages["doc:e2e_counts"]}`,
  );
  await page.goto(`/admin/${route.schemaUid}`);

  // The form shows the stock on the books and the difference of each line.
  const draft = row(page, "CNT-1");
  await draft.getByText("Edit", { exact: true }).click();
  const form = page.locator(".ant-drawer-open").last();
  await expect(form.getByTestId("mhd-inv-book")).toHaveText(["10", "40"]);
  await expect(form.getByTestId("mhd-inv-difference")).toHaveText(["(-2)", "(+5)"]);
  await form.getByTestId("mhd-inv-difference").first().scrollIntoViewIfNeeded();
  await docShot(page, "count-form");
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  await draft.getByRole("button", { name: "Post", exact: true }).click();
  await page.getByTestId("mhd-inv-confirm-post").click();
  await expect(page.getByText("Posted.")).toBeVisible();
  await expect(row(page, "CNT-1")).toContainText("Posted");

  // The stock is what was found; the cement found is valued at the average.
  const stock = await admin<Array<{ item_id: number; quantity: string; value: string }>>(
    `mhd_stock_balances:list?filter=${encodeURIComponent(JSON.stringify({ warehouse_id: yard.id }))}`,
  );
  const of = (name: string) => stock.find((s) => s.item_id === id(name));
  expect(Number(of("Rebar 16")?.quantity)).toBe(8);
  expect(Number(of("Rebar 16")?.value)).toBe(200);
  expect(Number(of("Cement")?.quantity)).toBe(45);
  expect(Number(of("Cement")?.value)).toBe(157.5);
});

test("the storekeeper gets a receipt's items from a purchase order", async ({ page, request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  const lines = async (owner: string, target: string, foreignKey: string) =>
    admin(`collections/${owner}/fields:create`, {
      name: "lines",
      type: "hasMany",
      target,
      foreignKey,
      interface: "o2m",
      uiSchema: { title: "Lines", "x-component": "AssociationField" },
    });
  await admin("collections:create", {
    name: "e2e_orders",
    title: "Purchase orders",
    titleField: "code",
    fields: [
      { name: "code", type: "string", interface: "input", uiSchema: ui("Code") },
      { name: "status", type: "string", interface: "input", uiSchema: ui("Status") },
    ],
  });
  await admin("collections:create", {
    name: "e2e_order_lines",
    title: "Order lines",
    fields: [
      m2o("item", "Item", "e2e_items"),
      m2o("order", "Order", "e2e_orders"),
      decimal("quantity", "Quantity", 4),
      decimal("price", "Price", 6),
    ],
  });
  await lines("e2e_orders", "e2e_order_lines", "order_id");
  await admin("collections:create", {
    name: "e2e_grns",
    title: "Goods receipts from orders",
    titleField: "code",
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
      m2o("warehouse", "Warehouse", "e2e_warehouses"),
      m2o("order", "Purchase order", "e2e_orders"),
    ],
  });
  await admin("collections:create", {
    name: "e2e_grn_lines",
    title: "Receipt lines",
    fields: [
      m2o("item", "Item", "e2e_items"),
      m2o("grn", "Receipt", "e2e_grns"),
      m2o("order_line", "Order line", "e2e_order_lines"),
      decimal("quantity", "Quantity", 4),
      decimal("unit_cost", "Unit cost", 6),
    ],
  });
  await lines("e2e_grns", "e2e_grn_lines", "grn_id");
  await admin("mhdInventory:saveProfile", {
    collectionName: "e2e_grns",
    title: "Goods receipts from orders",
    transactionType: "RCV-PO",
    config: {
      linesField: "lines",
      statusField: "status",
      statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
      line: { item: "item", warehouse: "doc.warehouse", qty: "quantity", unitCost: "unit_cost" },
      getItemsFrom: [
        {
          from: "document",
          title: "Purchase order",
          collection: "e2e_orders",
          linesField: "lines",
          condition: { status: "approved" },
          link: "order",
          lineLink: "order_line",
          qty: "quantity",
          fields: { item: "item", unit_cost: "price" },
        },
      ],
    },
  });
  const items = await admin<Array<{ id: number; name: string }>>("e2e_items:list");
  const id = (name: string) => items.find((i) => i.name === name)?.id ?? 0;
  const po = await admin<{ id: number }>("e2e_orders:create", {
    code: "PO-7",
    status: "approved",
    lines: [
      { item: id("Rebar 16"), quantity: 100, price: 20 },
      { item: id("Cement"), quantity: 30, price: 4 },
    ],
  });

  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-inventory");
  await page.getByRole("tab", { name: "Pages" }).click();
  const grns = page.getByTestId("mhd-inv-document-page-e2e_grns");
  await grns.getByRole("button", { name: "Make page" }).click();
  await expect(grns).toContainText("Made");
  const pages = await admin<Record<string, string>>("mhdInventory:getPages");
  const route = await admin<{ schemaUid: string }>(
    `desktopRoutes:get?filterByTk=${pages["doc:e2e_grns"]}`,
  );
  await page.goto(`/admin/${route.schemaUid}`);

  // The form has the button: the lines come from what is left of the order.
  await page.getByRole("button", { name: "Add new" }).first().click();
  const form = page.locator(".ant-drawer-open").last();
  await form.getByRole("button", { name: "Get items from" }).click();
  const dialog = page.getByTestId("mhd-inv-get-items-dialog");
  await dialog.getByTestId("mhd-inv-get-items-document").click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "PO-7" })
    .click();
  await docShot(page, "get-items-dialog");
  await dialog.getByTestId("mhd-inv-get-items-confirm").click();
  await expect(dialog).toHaveCount(0);
  const linesTable = form.locator(".ant-form-item", { hasText: "Lines" }).first();
  await expect(linesTable.locator("tbody tr.ant-table-row")).toHaveCount(2);
  await expect(linesTable).toContainText("Rebar 16");
  await expect(linesTable).toContainText("Cement");
  await expect(form.locator(".ant-form-item", { hasText: "Purchase order" }).first()).toContainText(
    "PO-7",
  );
  await docShot(page, "get-items-filled");
  await form.locator(".ant-form-item", { hasText: "Code" }).first().locator("input").fill("GRN-7");
  await form
    .locator(".ant-form-item", { hasText: "Warehouse" })
    .first()
    .locator(".ant-select")
    .click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "Main store" })
    .click();
  await form.getByRole("button", { name: "Submit" }).click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  const saved = await admin<
    Array<{ order_id: number; lines: Array<{ quantity: string; order_line_id: number }> }>
  >(`e2e_grns:list?appends=lines&filter=${encodeURIComponent(JSON.stringify({ code: "GRN-7" }))}`);
  expect(saved[0]?.order_id).toBe(po.id);
  expect(saved[0]?.lines.map((l) => [Number(l.quantity), !!l.order_line_id])).toEqual([
    [100, true],
    [30, true],
  ]);
});

test("the storekeeper fills a count with the warehouse's items", async ({ page, request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("mhdInventory:saveProfile", {
    collectionName: "e2e_counts",
    title: "Stock counts",
    transactionType: "CNT",
    config: {
      linesField: "lines",
      statusField: "status",
      statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
      postingDateField: "doc_date",
      line: { item: "item", warehouse: "doc.warehouse", qty: "quantity", unitCost: "unit_cost" },
      getItemsFrom: [{ from: "stock" }],
    },
  });
  const pages = await admin<Record<string, string>>("mhdInventory:getPages");
  const route = await admin<{ schemaUid: string }>(
    `desktopRoutes:get?filterByTk=${pages["doc:e2e_counts"]}`,
  );
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto(`/admin/${route.schemaUid}`);

  // A page made before the profile had sources: its forms have the button, shown now.
  await page.getByRole("button", { name: "Add new" }).first().click();
  const form = page.locator(".ant-drawer-open").last();

  await form
    .locator(".ant-form-item", { hasText: "Warehouse" })
    .first()
    .locator(".ant-select")
    .click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: "Count yard" })
    .click();
  await form.getByRole("button", { name: "Get items from" }).click();
  const dialog = page.getByTestId("mhd-inv-get-items-dialog");
  await expect(dialog).toContainText("the quantity left empty");
  await dialog.getByTestId("mhd-inv-get-items-confirm").click();
  // By name, with the stock on the books beside the empty counted quantity.
  await expect(form.getByTestId("mhd-inv-available")).toHaveText(["45", "8"]);
  const linesTable = form.locator(".ant-form-item", { hasText: "Lines" }).first();
  await expect(linesTable.locator("tbody tr.ant-table-row").first()).toContainText("Cement");
  await docShot(page, "count-get-items");
});

test("an administrator spreads freight over two receipts as a landed cost", async ({
  page,
  request,
}) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  const status = {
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
  };
  await admin("collections:create", {
    name: "e2e_charges",
    title: "Landed costs",
    titleField: "code",
    fields: [
      { name: "code", type: "string", interface: "input", uiSchema: ui("Code") },
      status,
      decimal("total", "Charges total", 2),
    ],
  });
  await admin("collections:create", {
    name: "e2e_charge_lines",
    title: "Charge lines",
    fields: [
      m2o("item", "Item", "e2e_items"),
      m2o("warehouse", "Warehouse", "e2e_warehouses"),
      m2o("charge", "Landed cost", "e2e_charges"),
      m2o("grn_line", "Receipt line", "e2e_grn_lines"),
      decimal("quantity", "Quantity", 4),
      decimal("unit_cost", "Unit cost", 6),
      decimal("amount", "Amount", 2),
    ],
  });
  await admin("collections/e2e_charges/fields:create", {
    name: "lines",
    type: "hasMany",
    target: "e2e_charge_lines",
    foreignKey: "charge_id",
    interface: "o2m",
    uiSchema: { title: "Lines", "x-component": "AssociationField" },
  });

  // Two posted receipts: GRN-7 (100 rebar, 30 cement) and GRN-8 (10 cement).
  const grns =
    await admin<Array<{ id: number; code: string; warehouse_id: number }>>("e2e_grns:list");
  const grn7 = grns.find((g) => g.code === "GRN-7");
  await admin("mhdInventory:post", { collection: "e2e_grns", filterByTk: grn7?.id });
  const items = await admin<Array<{ id: number; name: string }>>("e2e_items:list");
  const cement = items.find((i) => i.name === "Cement")?.id;
  const grn8 = await admin<{ id: number }>("e2e_grns:create", {
    code: "GRN-8",
    warehouse: grn7?.warehouse_id,
    lines: [{ item: cement, quantity: 10, unit_cost: 4 }],
  });
  await admin("mhdInventory:post", { collection: "e2e_grns", filterByTk: grn8.id });

  // The profile, in the editor: a landed cost type shows the amount and the charges.
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-inventory");
  await page.getByRole("tab", { name: "Document profiles" }).click();
  await page.getByTestId("mhd-inv-add-profile").click();
  const modal = page.locator(".ant-modal-wrap:visible .ant-modal").last();
  await choose(modal, page, "Document collection", "Landed costs (e2e_charges)");
  await modal.getByLabel("Title", { exact: true }).fill("Landed costs");
  await choose(modal, page, "Transaction type", "LC");
  await choose(modal, page, "Lines field", "Lines (lines)");
  await choose(modal, page, "Status field", "Status (status)");
  await choose(modal, page, "Item", "Item (item)");
  await choose(modal, page, "Warehouse", "Warehouse (warehouse)");
  await choose(modal, page, "Quantity", "Quantity (quantity)");
  await choose(modal, page, "Unit cost", "Unit cost (unit_cost)");
  await choose(modal, page, "Amount", "Amount (amount)");
  await choose(modal, page, "Charges total", "Charges total (total)");
  await expect(modal.getByLabel("Distribute charges based on")).toBeVisible();
  await docShot(page, "landed-cost-profile");
  await page.getByTestId("mhd-inv-save-profile").click();
  await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
  const profiles = await admin<
    Array<{
      collectionName: string;
      title: string;
      transactionType: string;
      enabled: boolean;
      config: Record<string, unknown>;
    }>
  >("mhdInventory:listProfiles");
  const saved = profiles.find((p) => p.collectionName === "e2e_charges");
  expect(saved?.config.landedCost).toEqual({
    total: "doc.total",
    allocation: "quantity",
    allocationField: null,
  });
  // The receipts as the source, with the receipt's warehouse.
  await admin("mhdInventory:saveProfile", {
    collectionName: saved?.collectionName,
    title: saved?.title,
    transactionType: saved?.transactionType,
    enabled: saved?.enabled,
    config: {
      ...saved?.config,
      getItemsFrom: [
        {
          from: "document",
          title: "Receipt",
          collection: "e2e_grns",
          linesField: "lines",
          condition: { status: "posted" },
          lineLink: "grn_line",
          qty: "quantity",
          fields: { item: "item", warehouse: "doc.warehouse", unit_cost: "unit_cost" },
        },
      ],
    },
  });

  await page.getByRole("tab", { name: "Pages" }).click();
  const charges = page.getByTestId("mhd-inv-document-page-e2e_charges");
  await charges.getByRole("button", { name: "Make page" }).click();
  await expect(charges).toContainText("Made");
  const pages = await admin<Record<string, string>>("mhdInventory:getPages");
  const route = await admin<{ schemaUid: string }>(
    `desktopRoutes:get?filterByTk=${pages["doc:e2e_charges"]}`,
  );
  await page.goto(`/admin/${route.schemaUid}`);

  // Lines from two receipts in one landed cost.
  await page.getByRole("button", { name: "Add new" }).first().click();
  const form = page.locator(".ant-drawer-open").last();
  const linesTable = form.locator(".ant-form-item", { hasText: "Lines" }).first();
  for (const [code, count] of [
    ["GRN-7", 2],
    ["GRN-8", 3],
  ] as const) {
    await form.getByRole("button", { name: "Get items from" }).click();
    const dialog = page.getByTestId("mhd-inv-get-items-dialog");
    await dialog.getByTestId("mhd-inv-get-items-document").click();
    await page
      .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: code })
      .click();
    await dialog.getByTestId("mhd-inv-get-items-confirm").click();
    await expect(dialog).toHaveCount(0);
    await expect(linesTable.locator("tbody tr.ant-table-row")).toHaveCount(count);
  }
  await docShot(page, "landed-cost-lines");
  await form.locator(".ant-form-item", { hasText: "Code" }).first().locator("input").fill("LC-1");
  await form
    .locator(".ant-form-item", { hasText: "Charges total" })
    .first()
    .locator("input")
    .fill("28");
  await form.getByRole("button", { name: "Submit" }).click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  // 28 over 140 received: 20, 6 and 2, written to the lines.
  const [doc] = await admin<Array<{ id: number }>>(
    `e2e_charges:list?filter=${encodeURIComponent(JSON.stringify({ code: "LC-1" }))}`,
  );
  const posted = await admin<{ moves: Array<{ qty: string; value: string; variance: string }> }>(
    "mhdInventory:post",
    { collection: "e2e_charges", filterByTk: doc?.id },
  );
  expect(posted.moves.map((m) => Number(m.qty))).toEqual([0, 0, 0]);
  expect(posted.moves.reduce((s, m) => s + Number(m.value) + Number(m.variance), 0)).toBe(28);
  const lines = await admin<Array<{ amount: string }>>(
    `e2e_charge_lines:list?sort=id&filter=${encodeURIComponent(JSON.stringify({ charge_id: doc?.id }))}`,
  );
  expect(lines.map((l) => Number(l.amount))).toEqual([20, 6, 2]);
});

test("the storekeeper returns part of a receipt to the supplier", async ({ page, request }) => {
  const admin = <T>(action: string, data?: unknown) => call<T>(request, adminToken, action, data);
  await admin("collections:create", {
    name: "e2e_sup_returns",
    title: "Returns to supplier",
    titleField: "code",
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
      m2o("warehouse", "Warehouse", "e2e_warehouses"),
    ],
  });
  await admin("collections:create", {
    name: "e2e_sup_return_lines",
    title: "Return lines",
    fields: [
      m2o("item", "Item", "e2e_items"),
      m2o("sup_return", "Return", "e2e_sup_returns"),
      m2o("grn_line", "Receipt line", "e2e_grn_lines"),
      decimal("quantity", "Quantity", 4),
    ],
  });
  await admin("collections/e2e_sup_returns/fields:create", {
    name: "lines",
    type: "hasMany",
    target: "e2e_sup_return_lines",
    foreignKey: "sup_return_id",
    interface: "o2m",
    uiSchema: { title: "Lines", "x-component": "AssociationField" },
  });
  await admin("mhdInventory:saveType", {
    code: "RET-SUP",
    title: "Return to supplier",
    action: "issue",
  });

  // The profile, in the editor: an issue type can be a return against a receipt line.
  await login(page, ADMIN.account, ADMIN.password);
  await page.goto("/admin/settings/mhd-inventory");
  await page.getByRole("tab", { name: "Document profiles" }).click();
  await page.getByTestId("mhd-inv-add-profile").click();
  const modal = page.locator(".ant-modal-wrap:visible .ant-modal").last();
  await choose(modal, page, "Document collection", "Returns to supplier (e2e_sup_returns)");
  await modal.getByLabel("Title", { exact: true }).fill("Returns to supplier");
  await choose(modal, page, "Transaction type", "RET-SUP");
  await choose(modal, page, "Lines field", "Lines (lines)");
  await choose(modal, page, "Status field", "Status (status)");
  await choose(modal, page, "Item", "Item (item)");
  await choose(modal, page, "Warehouse", "Warehouse (warehouse)");
  await choose(modal, page, "Quantity", "Quantity (quantity)");
  await choose(modal, page, "Return against", "Receipt line (grn_line)");
  await docShot(page, "return-profile");
  await page.getByTestId("mhd-inv-save-profile").click();
  await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
  const profiles = await admin<Array<{ collectionName: string; config: Record<string, unknown> }>>(
    "mhdInventory:listProfiles",
  );
  const saved = profiles.find((p) => p.collectionName === "e2e_sup_returns");
  expect(saved?.config.returnOf).toEqual({ lineLink: "grn_line" });

  // GRN-8 received 10 cement at 4.
  const grns = await admin<Array<{ id: number; code: string; warehouse_id: number }>>(
    `e2e_grns:list?filter=${encodeURIComponent(JSON.stringify({ code: "GRN-8" }))}`,
  );
  const grn8 = grns[0];
  const [grnLine] = await admin<Array<{ id: number; item_id: number }>>(
    `e2e_grn_lines:list?filter=${encodeURIComponent(JSON.stringify({ grn_id: grn8?.id }))}`,
  );
  for (const [code, quantity] of [
    ["RET-1", 3],
    ["RET-2", 8],
  ] as const) {
    await admin("e2e_sup_returns:create", {
      code,
      warehouse: grn8?.warehouse_id,
      lines: [{ item: grnLine?.item_id, grn_line: grnLine?.id, quantity }],
    });
  }

  await page.getByRole("tab", { name: "Pages" }).click();
  const returns = page.getByTestId("mhd-inv-document-page-e2e_sup_returns");
  await returns.getByRole("button", { name: "Make page" }).click();
  await expect(returns).toContainText("Made");
  const pages = await admin<Record<string, string>>("mhdInventory:getPages");
  const route = await admin<{ schemaUid: string }>(
    `desktopRoutes:get?filterByTk=${pages["doc:e2e_sup_returns"]}`,
  );
  await page.goto(`/admin/${route.schemaUid}`);

  // 3 go back at the receipt's cost, 4, not at the average.
  await row(page, "RET-1").getByRole("button", { name: "Post", exact: true }).click();
  const dialog = page.getByTestId("mhd-inv-post-dialog");
  await expect(dialog).toContainText("12.00");
  await page.getByTestId("mhd-inv-confirm-post").click();
  await expect(page.getByText("Posted.")).toBeVisible();
  await expect(row(page, "RET-1")).toContainText("Posted");

  // Only 7 are left to return of that line.
  await row(page, "RET-2").getByRole("button", { name: "Post", exact: true }).click();
  await expect(dialog).toContainText("Line 1: at most 7.0000 is left to return of that line.");
  await docShot(page, "return-exceeded");
  await page.keyboard.press("Escape");

  // The receipt cannot be cancelled while the return is posted.
  expect(
    await callError(request, adminToken, "mhdInventory:cancel", {
      collection: "e2e_grns",
      filterByTk: grn8?.id,
    }),
  ).toBe("HAS_RETURNS");
});
