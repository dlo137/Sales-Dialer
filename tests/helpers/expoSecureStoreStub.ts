/**
 * Node stand-in for expo-secure-store: a Keychain that lives in memory.
 *
 * Kept across a test's own database wipes, the way the real Keychain outlives
 * a reinstall, so the free-call count can be tested surviving one.
 */
const store = new Map<string, string>();

export type SecureStoreOptions = { keychainAccessible?: number };
export const AFTER_FIRST_UNLOCK = 0;

export function getItem(key: string): string | null {
  return store.get(key) ?? null;
}

export function setItem(key: string, value: string): void {
  store.set(key, value);
}

export async function getItemAsync(key: string): Promise<string | null> {
  return getItem(key);
}

export async function setItemAsync(key: string, value: string): Promise<void> {
  setItem(key, value);
}

export async function deleteItemAsync(key: string): Promise<void> {
  store.delete(key);
}

/** Test-only: an uninstall that wipes the Keychain too. */
export function __clearSecureStore(): void {
  store.clear();
}
