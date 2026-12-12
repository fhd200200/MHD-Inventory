import i18next from "i18next";
import { beforeAll, describe, expect, it } from "vitest";
import { AR, NS } from "../../locale";
import { errorText } from "../errorText";

const i18n = i18next.createInstance();

beforeAll(async () => {
  await i18n.init({ lng: "en", fallbackLng: "en", ns: [NS], defaultNS: NS, resources: {} });
  i18n.addResources("ar-EG", NS, AR);
});

const short = {
  status: 409,
  code: "INSUFFICIENT_STOCK",
  message: "",
  details: {
    item: "1",
    itemLabel: "CUT & BENT STEEL BAR 16 MM",
    warehouse: "1",
    warehouseLabel: "Main <store>",
    available: "75.0000",
    needed: "1250.5000",
  },
};

describe("errorText", () => {
  it("shows names as they are and quantities as the tables do", () => {
    expect(errorText(i18n.t, short)).toBe(
      "Not enough stock of item CUT & BENT STEEL BAR 16 MM in warehouse Main <store>: 75 available, 1,250.5 needed.",
    );
  });

  it("does the same in Arabic", async () => {
    await i18n.changeLanguage("ar-EG");
    const text = errorText(i18n.t, short);
    await i18n.changeLanguage("en");
    expect(text).toContain("CUT & BENT STEEL BAR 16 MM");
    expect(text).toContain("75");
    expect(text).not.toContain("75.0000");
    expect(text).not.toContain("&amp;");
  });

  it("shows amounts with two decimals", () => {
    const text = errorText(i18n.t, {
      status: 400,
      code: "CHARGES_MISMATCH",
      message: "",
      details: { lines: "1200.5", total: "1300" },
    });
    expect(text).toBe("The lines' amounts add up to 1,200.50, not the charges total 1,300.00.");
  });
});
