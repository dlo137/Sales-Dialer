import { commitImport as commitOrLimit, type CommitResult } from "@/services/imports";

/** `commitImport` for tests that expect the import to go through. */
export function commitImport(...args: Parameters<typeof commitOrLimit>): CommitResult {
  const result = commitOrLimit(...args);
  if (!result.ok) throw new Error(result.message);
  return result;
}
