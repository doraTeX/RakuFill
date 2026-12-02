import type { Settings, SiteEntry } from "./types";
import { isRecord, normalizeSettings, parseSites, SiteEntryShapeError } from "./site-entry";

/** エクスポート/インポートされるファイル全体の形式 */
export interface BackupPayload {
  exportedAt: number;
  settings: Settings;
  syncEnabled: boolean;
  sites: Record<string, SiteEntry>;
}

export function serializeBackup(
  settings: Settings,
  syncEnabled: boolean,
  sites: Record<string, SiteEntry>,
): string {
  const payload: BackupPayload = { exportedAt: Date.now(), settings, syncEnabled, sites };
  return JSON.stringify(payload, null, 2);
}

/**
 * バックアップ JSON テキストを検証・正規化する。
 * 構文エラーは SyntaxError、形式エラーは SiteEntryShapeError を投げる。
 * settings / syncEnabled の欠けはデフォルト値で補う。sites の各エントリは
 * parseSiteEntryObject と同じ検証（id/savedAt 補完、壊れた lastUsedProfileId の付け替え）を通す。
 */
export function parseBackup(text: string): BackupPayload {
  const data = JSON.parse(text) as unknown;
  if (!isRecord(data)) throw new SiteEntryShapeError();

  return {
    exportedAt: typeof data.exportedAt === "number" ? data.exportedAt : Date.now(),
    settings: normalizeSettings(data.settings),
    syncEnabled: data.syncEnabled === true,
    sites: parseSites(data.sites),
  };
}
