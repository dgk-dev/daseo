import type { ProviderSelectionModelRow } from "@/provider-selection/provider-selection";

type ModelToggleRow = Pick<ProviderSelectionModelRow, "provider" | "modelId" | "isDefault">;

/**
 * Daseo delta 122, 168: the model Cmd/Ctrl+Shift+M switches to.
 *
 * The key flips between two rows of the model list without a model id written into the app:
 * 1. the first row (roster order),
 * 2. the partner: the provider's default model (`isDefault`) when it belongs to the first row's
 *    family (the part of the model id before "/", e.g. `pi-claude`), else the next row of that
 *    family (the second row when ids carry no family).
 * Models of another family (GPT-6.3 Astra, Sol) stay in the selector but are never in the ring
 * (owner 2026-12-16: "astra 빼주고 걍 fable opus만 왔다갔다하게"; delta 168 had added the other
 * family's first row as a third stop on 2026-12-13). From a model outside the ring the key goes
 * to the first row. Null when there is nothing to toggle to.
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
  const inFirstFamily = (row: Row) =>
    firstFamily === null || modelFamily(row.modelId) === firstFamily;
  const providerDefault = input.rows.find(
    (row) => sameProvider(row) && row.isDefault === true && !same(row, first) && inFirstFamily(row),
  );
  const nextRow =
    firstFamily === null
      ? input.rows[1]
      : (input.rows.find((row) => sameProvider(row) && !same(row, first) && inFirstFamily(row)) ??
        (input.rows[1] && modelFamily(input.rows[1].modelId) === null ? input.rows[1] : undefined));
  const partner = providerDefault ?? nextRow;
  const ring = [first, partner].filter((row): row is Row => row !== undefined);
  if (ring.length < 2) return null;
  const index = ring.findIndex(
    (row) => row.provider === input.currentProvider && row.modelId === input.currentModelId,
  );
  return ring[(index + 1) % ring.length] ?? first;
}
