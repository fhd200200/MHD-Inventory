import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import MhdInventoryServer from "../plugin";

let app: MockServer;

beforeAll(async () => {
  app = await createMockServer({
    acl: true,
    plugins: [
      "field-sort",
      "users",
      "acl",
      "auth",
      "data-source-manager",
      "data-source-main",
      "error-handler",
      "system-settings",
      [MhdInventoryServer, { name: "@mhd/plugin-inventory" }],
    ],
  });
});

afterAll(async () => {
  await app?.destroy();
});

describe("plugin", () => {
  it("loads into NocoBase", () => {
    expect(app.pm.get("@mhd/plugin-inventory")).toBeInstanceOf(MhdInventoryServer);
  });

  it("registers the configure permission", () => {
    expect(app.acl.snippetManager.snippets.has("pm.mhd-inventory.configure")).toBe(true);
  });
});
