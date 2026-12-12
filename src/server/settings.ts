import type { Database, Model, Transaction } from "@nocobase/database";
import { z } from "zod";
import { checkDate, InventoryError } from "./engine";
import { parse, plain } from "./input";
import { checkReorderTargets, syncCollections } from "./reorder";
import {
  reconciliationSettings,
  validateCostSource,
  type ReconciliationSettings,
} from "./reconcile";

const settingsInput = z
  .object({
    lockedThrough: z.string().nullish(),
    itemsCollection: z.string().nullish(),
    warehousesCollection: z.string().nullish(),
    /** Clear the item or warehouse collection although stock has moves. */
    confirmClear: z.boolean().optional(),
  })
  .strict();

const ruleInput = z
  .object({ warehouse: z.union([z.string().min(1), z.number()]), allowNegative: z.boolean() })
  .strict();

/**
 * The plugin's settings (one row): the period lock, the item and warehouse collections,
 * the reconciliation report's settings, and the stock rules of each warehouse.
 */
export class SettingsStore {
  constructor(private readonly db: Database) {}

  async getSettings() {
    const row = await this.db.getRepository("mhdInvSettings").findOne({ filterByTk: 1 });
    if (!row) return { lockedThrough: null, itemsCollection: null, warehousesCollection: null };
    // The report's settings have their own actions.
    const settings = plain(row);
    delete settings.reconciliation;
    delete settings.pages;
    return settings;
  }

  /** Whether anything was ever posted: a balance or a stock move. */
  private async hasStock() {
    for (const name of ["mhdInvBalances", "mhdInvMoves"]) {
      if ((await this.db.getModel(name).count()) > 0) return true;
    }
    return false;
  }

  async saveSettings(values: unknown) {
    const input = parse(settingsInput, values);
    if (input.lockedThrough) checkDate(input.lockedThrough, "Locked through");
    for (const name of [input.itemsCollection, input.warehousesCollection]) {
      if (name && !this.db.hasCollection(name)) {
        throw new InventoryError("INVALID_INPUT", `Unknown collection: ${name}`);
      }
    }
    const repo = this.db.getRepository("mhdInvSettings");
    const { confirmClear, ...given } = input;
    // A field left out keeps its saved value; only an explicit null clears it.
    const saved = (await this.getSettings()) as Record<string, unknown>;
    const values1 = {
      lockedThrough: (saved.lockedThrough as string | null) ?? null,
      itemsCollection: (saved.itemsCollection as string | null) ?? null,
      warehousesCollection: (saved.warehousesCollection as string | null) ?? null,
      ...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)),
    };
    // Clearing them turns item and warehouse names back into keys on every stock
    // page, so with stock on the books it needs a second, explicit request.
    const cleared = (["itemsCollection", "warehousesCollection"] as const).filter(
      (f) => saved[f] && !values1[f],
    );
    if (cleared.length && !confirmClear && (await this.hasStock())) {
      throw new InventoryError(
        "CONFIRM_CLEAR",
        `Stock has moves: clearing ${cleared.join(" and ")} shows keys in place of names. Send confirmClear: true to clear.`,
        409,
        { fields: cleared },
      );
    }
    await checkReorderTargets(this.db, values1);
    if (await repo.findOne({ filterByTk: 1 }))
      await repo.update({ filterByTk: 1, values: values1 });
    else await repo.create({ values: { id: 1, ...values1 } });
    // The stock collections link to the item and warehouse collections set here.
    await syncCollections(this.db, values1);
    return this.getSettings();
  }

  async getReconciliation(): Promise<ReconciliationSettings> {
    const row = await this.db.getRepository("mhdInvSettings").findOne({ filterByTk: 1 });
    const parsed = reconciliationSettings.safeParse(row?.get("reconciliation") ?? {});
    return parsed.success ? parsed.data : { cost: null };
  }

  async saveReconciliation(values: unknown) {
    const input = parse(reconciliationSettings, values);
    if (input.cost) {
      validateCostSource(this.db, input.cost);
      const types = await this.db
        .getRepository("mhdInvTransactionTypes")
        .find({ fields: ["code"] });
      const known = new Set(types.map((t: Model) => String(t.get("code"))));
      for (const code of Object.keys(input.cost.types)) {
        if (!known.has(code)) {
          throw new InventoryError("UNKNOWN_TRANSACTION_TYPE", `Unknown transaction type: ${code}`);
        }
      }
    }
    const value = { cost: input.cost ?? null };
    const repo = this.db.getRepository("mhdInvSettings");
    if (await repo.findOne({ filterByTk: 1 })) {
      await repo.update({ filterByTk: 1, values: { reconciliation: value } });
    } else {
      await repo.create({ values: { id: 1, reconciliation: value } });
    }
    return this.getReconciliation();
  }

  async listWarehouseRules() {
    const rows = await this.db.getRepository("mhdInvWarehouseRules").find({ sort: ["warehouse"] });
    return rows.map(plain);
  }

  async saveWarehouseRule(values: unknown) {
    const input = parse(ruleInput, values);
    const warehouse = String(input.warehouse);
    const repo = this.db.getRepository("mhdInvWarehouseRules");
    const existing = await repo.findOne({ filter: { warehouse } });
    if (existing) {
      await repo.update({
        filterByTk: existing.get("id") as never,
        values: { allowNegative: input.allowNegative },
      });
    } else {
      await repo.create({ values: { warehouse, allowNegative: input.allowNegative } });
    }
    return { warehouse, allowNegative: input.allowNegative };
  }
}

/** The stock rules from the settings, read inside the posting transaction. */
export async function loadRules(db: Database, transaction: Transaction) {
  const settings = await db.getRepository("mhdInvSettings").findOne({ filterByTk: 1, transaction });
  const rules = await db.getRepository("mhdInvWarehouseRules").find({ transaction });
  const negative = new Set(
    rules
      .filter((r: Model) => r.get("allowNegative"))
      .map((r: Model) => String(r.get("warehouse"))),
  );
  const locked = settings?.get("lockedThrough");
  return {
    lockedThrough: locked ? String(locked).slice(0, 10) : null,
    warehouse: (warehouse: string) => ({ allowNegative: negative.has(warehouse) }),
  };
}
