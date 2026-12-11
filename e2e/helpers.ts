import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";

export const ADMIN = {
  account: process.env.E2E_ADMIN_ACCOUNT ?? "admin@nocobase.com",
  password: process.env.E2E_ADMIN_PASSWORD ?? "admin123",
};
export const PASSWORD = "Pass1234!";

/** Signs in through the API and returns a token. */
export async function signIn(request: APIRequestContext, account: string, password: string) {
  const res = await request.post("/api/auth:signIn", {
    headers: { "X-Authenticator": "basic" },
    data: { account, password },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  return ((await res.json()) as { data: { token: string } }).data.token;
}

/** Calls an action as the given token and returns `data` (throws on HTTP errors). */
export async function call<T = unknown>(
  request: APIRequestContext,
  token: string,
  action: string,
  data: unknown = {},
): Promise<T> {
  const res = await request.post(`/api/${action}`, {
    headers: { Authorization: `Bearer ${token}` },
    data,
  });
  expect(res.ok(), `${action}: ${await res.text()}`).toBeTruthy();
  return ((await res.json()) as { data: T }).data;
}

/** Calls an action that must fail, and returns the error code. */
export async function callError(
  request: APIRequestContext,
  token: string,
  action: string,
  data: unknown = {},
): Promise<string | undefined> {
  const res = await request.post(`/api/${action}`, {
    headers: { Authorization: `Bearer ${token}` },
    data,
  });
  expect(res.ok(), `${action} should fail`).toBeFalsy();
  const body = (await res.json()) as { errors?: Array<{ code?: string }> };
  return body.errors?.[0]?.code;
}

/** Signs in through the page, in a fresh browser context. */
export async function login(page: Page, account: string, password: string, lang = "en-US") {
  await page.goto("/signin");
  await page.getByPlaceholder("Username/Email").fill(account);
  await page.locator("input[type=password]").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => u.pathname.startsWith("/admin"));
  // The sign-in resets the stored language, so choose it afterwards and reload.
  if (lang !== "en-US") {
    await page.evaluate((l) => localStorage.setItem("NOCOBASE_LOCALE", l), lang);
    await page.reload();
  }
}

/** Picks an option in the antd Select labelled `label` (inside `scope`). */
export async function choose(scope: Page | Locator, page: Page, label: string, option: string) {
  await scope.getByLabel(label, { exact: true }).click();
  await page
    .locator(".ant-select-dropdown:visible .ant-select-item-option", { hasText: option })
    .first()
    .click();
  // A multiple select stays open: close it by clicking a neutral spot (the drawer's
  // or modal's title), not with Escape, which would also close the drawer.
  const open = page.locator(".ant-select-dropdown:visible");
  await page.waitForTimeout(300); // a single select closes itself, with an animation
  if (await open.count()) {
    await page.locator(".ant-drawer-title:visible, .ant-modal-title:visible").last().click();
  }
  await expect(open).toHaveCount(0);
}

/** Turns the UI editor on or off. */
export async function toggleEditor(page: Page) {
  await page.locator("span[aria-label=highlight]").first().click();
  await page.waitForTimeout(500);
}

/** Opens an "Add …" menu (a dashed settings button) and clicks one of its items. */
export async function addFrom(page: Page, button: Locator, item: string | RegExp) {
  await button.hover();
  const entry = page.getByRole("menuitem", { name: item }).last();
  await entry.waitFor({ timeout: 15_000 });
  await entry.click();
  // Moving away closes the menu (Escape would also close a popup it is in).
  await page.mouse.move(5, 880);
  await page.waitForTimeout(800);
}

/** Saves a documentation screenshot (docs/screenshots/<name>.png) when E2E_SCREENSHOTS is set. */
export async function docShot(page: Page, name: string) {
  if (!process.env.E2E_SCREENSHOTS) return;
  mkdirSync("docs/screenshots", { recursive: true });
  // Without the passing "Saved." messages, which would cover the screen.
  const hide = await page.addStyleTag({
    content: ".ant-message, .ant-notification { visibility: hidden !important; }",
  });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `docs/screenshots/${name}.png` });
  await hide.evaluate((el) => el.remove());
}

/** Checks a table row's selection box (it is shown only on hover). */
export async function selectRow(row: Locator) {
  await row.hover();
  await row.locator("input.ant-checkbox-input").evaluate((el) => (el as HTMLInputElement).click());
}
