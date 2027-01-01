import type { ProviderSnapshotManager } from "../provider-snapshot-manager.js";

export class ProviderNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderNotConfiguredError";
  }
}

// The one rule for a provider value a caller typed (create_agent, schedules; DASEO.md delta 194).
// Some model ids contain "/" themselves (Pi lists pi-codex/gpt-6-luna), so a bare model id reads
// as provider "pi-codex". When the part before the first "/" is not a registered provider and
// exactly one provider lists the whole value as a model id, that provider is meant.
export async function resolveProviderModelValue(
  providers: Pick<ProviderSnapshotManager, "listRegisteredProviderIds" | "listProviders">,
  value: string,
): Promise<string> {
  const providerValue = value.trim();
  const slashIndex = providerValue.indexOf("/");
  const providerId = slashIndex === -1 ? providerValue : providerValue.slice(0, slashIndex);
  const registered = providers.listRegisteredProviderIds();
  if (!providerId || registered.includes(providerId)) {
    return providerValue;
  }
  const entries = slashIndex === -1 ? [] : await providers.listProviders({ wait: true });
  const owners = entries
    .filter((entry) =>
      entry.models?.some(
        (model) => model.id === providerValue || model.aliases?.includes(providerValue),
      ),
    )
    .map((entry) => entry.provider);
  if (owners.length === 1) {
    return `${owners[0]}/${providerValue}`;
  }
  if (owners.length > 1) {
    throw new ProviderNotConfiguredError(
      `Model ${providerValue} is listed by ${owners.join(", ")}; pass provider as <provider>/${providerValue}`,
    );
  }
  throw new ProviderNotConfiguredError(
    `Provider ${providerId} is not configured. Pass provider as <provider>/<model> with one of: ${registered.join(", ")}`,
  );
}
