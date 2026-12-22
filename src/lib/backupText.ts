/** §551: what a backup run found, as a sentence for Settings and the Health page. */
import type { BackupStatus } from "./generated/tauri-types";
import type { TranslationKey, TranslationParams } from "./i18n/schema";

type Translate = <K extends TranslationKey>(key: K, params?: TranslationParams[K]) => string;

/** What is wrong with the backup itself, or null. */
export function backupProblem(status: BackupStatus | null, t: Translate): string | null {
  if (!status) return null;
  if (status.error === "folder-missing") return t("backup.failed.folderMissing");
  if (status.error === "folder-empty") return t("backup.failed.folderEmpty");
  if (status.error !== null && status.error !== "unreadable") return t("backup.failed.other", { detail: status.error });
  if (status.unreadable.length > 0) return t("backup.unreadable", { count: status.unreadable.length });
  return null;
}

/** What is wrong with the copy in the second folder, or null. */
export function secondCopyProblem(status: BackupStatus | null, t: Translate): string | null {
  if (!status || status.secondError === null) return null;
  if (status.secondError === "folder-missing") return t("backup.second.missing");
  return t("backup.second.failed", { detail: status.secondError });
}
