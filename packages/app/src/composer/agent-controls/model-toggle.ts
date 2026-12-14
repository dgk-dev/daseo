import type { ProviderSelectionModelRow } from "@/provider-selection/provider-selection";

type ModelToggleRow = Pick<ProviderSelectionModelRow, "provider" | "modelId" | "isDefault">;

/**
 * Daseo delta 122, 168: the model Cmd/Ctrl+Shift+M switches to.
 *
 * The key walks a short ring built from the model list without a model id written into the app:
 * 1. the first row (roster order),
 * 2. the first row of the same provider from another model family (the part of the model id
 *    before "/", e.g. `pi-codex` next to `pi-claude`), when there is one (delta 168),
 * 3. the partner: the provider's default model (`isDefault`) when it belongs to the first row's
 *    family, else the next row of that family (the second row when ids carry no family). A
 *    default in the other family is already step 2, so it never pushes the partner out of the
 *    ring (2026-12-14: with GPT-6.3 Astra as the default the ring had become Fable, Sol, Astra).
 * From a model outside the ring the key goes to the first row. Null when there is nothing to
 * toggle to.
 */
function modelFamily(modelId: string): string | null {
  const slash = modelId.indexOf("/");
  return slash > 0 ? modelId.slice(0, slash) : null;
}

export function resolveModelToggleTarget<Row extends ModelToggleRow>(input: {
  rows: readonly Row[];
  currentProvider: string;
  currentModelId: string | null | undefined;
}): Row | null {
  const [first] = input.rows;
  if (!first) return null;
  const same = (a: Row, b: Row) => a.provider === b.provider && a.modelId === b.modelId;
  const sameProvider = (row: Row) => row.provider === first.provider;
  const firstFamily = modelFamily(first.modelId);
  const otherFamily =
    firstFamily === null
      ? undefined
      : input.rows.find((row) => {
          if (!sameProvider(row)) return false;
          const family = modelFamily(row.modelId);
          return family !== null && family !== firstFamily;
        });
  const inFirstFamily = (row: Row) =>
    firstFamily === null || modelFamily(row.modelId) === firstFamily;
  const providerDefault = input.rows.find(
    (row) => sameProvider(row) && row.isDefault === true && !same(row, first) && inFirstFamily(row),
  );
  const nextRow =
    firstFamily === null
      ? input.rows[1]
      : (input.rows.find((row) => sameProvider(row) && !same(row, first) && inFirstFamily(row)) ??
        (input.rows[1] && otherFamily && same(input.rows[1], otherFamily)
          ? undefined
          : input.rows[1]));
  const partner = providerDefault ?? nextRow;
  const ring = [first, otherFamily, partner].filter((row): row is Row => row !== undefined);
  if (ring.length < 2) return null;
  const index = ring.findIndex(
    (row) => row.provider === input.currentProvider && row.modelId === input.currentModelId,
  );
  return ring[(index + 1) % ring.length] ?? first;
}
