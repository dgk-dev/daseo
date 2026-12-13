import type { ProviderSelectionModelRow } from "@/provider-selection/provider-selection";

type ModelToggleRow = Pick<ProviderSelectionModelRow, "provider" | "modelId" | "isDefault">;

/**
 * Daseo delta 122, 168: the model Cmd/Ctrl+Shift+M switches to.
 *
 * The key walks a short ring built from the model list without a model id written into the app:
 * 1. the first row (roster order),
 * 2. the first row of the same provider from another model family (the part of the model id
 *    before "/", e.g. `pi-codex` next to `pi-claude`), when there is one (delta 168),
 * 3. the partner: the provider's default model (`isDefault`), or the second row when the default
 *    is the first row or none is marked.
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
  const providerDefault = input.rows.find(
    (row) => row.provider === first.provider && row.isDefault === true && !same(row, first),
  );
  const partner = providerDefault ?? input.rows[1];
  if (!partner) return null;
  const firstFamily = modelFamily(first.modelId);
  const otherFamily =
    firstFamily === null
      ? undefined
      : input.rows.find((row) => {
          if (row.provider !== first.provider || same(row, partner)) return false;
          const family = modelFamily(row.modelId);
          return family !== null && family !== firstFamily;
        });
  const ring = otherFamily ? [first, otherFamily, partner] : [first, partner];
  const index = ring.findIndex(
    (row) => row.provider === input.currentProvider && row.modelId === input.currentModelId,
  );
  return ring[(index + 1) % ring.length] ?? first;
}
