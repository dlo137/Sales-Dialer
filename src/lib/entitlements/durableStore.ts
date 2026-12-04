import * as SecureStore from "expo-secure-store";

/**
 * A few values that must outlive a reinstall.
 *
 * Deleting the app deletes its SQLite database, which would hand a free user a
 * fresh set of calls. The iOS Keychain is not cleared when an app is deleted,
 * so the call count is mirrored there. On Android, SecureStore is cleared on
 * uninstall, so there it is only as durable as the database.
 *
 * Every access is guarded: a Keychain that cannot be read (locked device,
 * web) is treated as holding nothing rather than breaking a call.
 */
const OPTIONS: SecureStore.SecureStoreOptions = {
  // Readable while the phone is locked after its first unlock, so a call
  // placed with the screen off still counts.
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
};

export function readDurable(key: string): string | null {
  try {
    return SecureStore.getItem(key, OPTIONS);
  } catch {
    return null;
  }
}

export function writeDurable(key: string, value: string): void {
  try {
    SecureStore.setItem(key, value, OPTIONS);
  } catch {
    // The database copy still holds the value.
  }
}
