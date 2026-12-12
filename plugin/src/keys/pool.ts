export type ProviderName = "google" | "openrouter" | "nvidia" | "openai";

export interface KeyPool {
  keys: Record<ProviderName, string[]>;
  index: Record<ProviderName, number>;
}

function splitKeys(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** Reads keys from the environment. Does not log them. */
export function loadPool(env: NodeJS.ProcessEnv = process.env): KeyPool {
  const google = splitKeys(
    env.GEMINI_API_KEYS || env.GEMINI_API_KEY || env.GOOGLE_API_KEYS || env.GOOGLE_API_KEY,
  );
  const openrouter = splitKeys(env.OPENROUTER_API_KEYS || env.OPENROUTER_API_KEY);
  const nvidia = splitKeys(env.NVIDIA_API_KEYS || env.NVIDIA_API_KEY);
  const openai = splitKeys(env.OPENAI_API_KEYS || env.OPENAI_API_KEY);
  return {
    keys: { google, openrouter, nvidia, openai },
    index: { google: 0, openrouter: 0, nvidia: 0, openai: 0 },
  };
}

export function slotId(provider: ProviderName, index: number): string {
  return `${provider}#${index}`;
}

export function currentSlot(pool: KeyPool, provider: ProviderName): string {
  const keys = pool.keys[provider];
  if (keys.length === 0) return `${provider}#none`;
  return slotId(provider, pool.index[provider] % keys.length);
}

export function rotate(pool: KeyPool, provider: ProviderName): string {
  const keys = pool.keys[provider];
  if (keys.length === 0) return `${provider}#none`;
  pool.index[provider] = (pool.index[provider] + 1) % keys.length;
  return currentSlot(pool, provider);
}

/**
 * Points Pi at the current key by setting the env var Pi reads.
 * Returns only the slot id. The secret stays in the environment.
 */
export function applyCurrentKey(pool: KeyPool, provider: ProviderName, env: NodeJS.ProcessEnv = process.env): string {
  const keys = pool.keys[provider];
  const slot = currentSlot(pool, provider);
  if (keys.length === 0) return slot;
  const key = keys[pool.index[provider] % keys.length];
  if (provider === "google") env.GEMINI_API_KEY = key;
  else if (provider === "nvidia") env.NVIDIA_API_KEY = key;
  else if (provider === "openai") env.OPENAI_API_KEY = key;
  else env.OPENROUTER_API_KEY = key;
  return slot;
}

export function providerForModel(provider: string): ProviderName | null {
  if (provider === "google") return "google";
  if (provider === "openrouter") return "openrouter";
  if (provider === "nvidia") return "nvidia";
  if (provider === "openai") return "openai";
  return null;
}
