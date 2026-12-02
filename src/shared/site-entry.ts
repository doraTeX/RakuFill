import { DEFAULT_SETTINGS, type FieldRecord, type Locator, type Profile, type Settings, type SiteEntry } from "./types";
import { isLinkableUrl } from "./url-key";

/** JSON の構文は正しいがデータ形式が SiteEntry として不正な場合に投げる */
export class SiteEntryShapeError extends Error {
  constructor() {
    super("invalid site entry shape");
    this.name = "SiteEntryShapeError";
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeSettings(settings: unknown): Settings {
  const raw = isRecord(settings) ? settings : {};
  return {
    autoApplyEnabled: typeof raw.autoApplyEnabled === "boolean"
      ? raw.autoApplyEnabled : DEFAULT_SETTINGS.autoApplyEnabled,
    savePasswordsEnabled: raw.savePasswordsEnabled === true,
  };
}

function isLocator(locator: unknown): locator is Locator {
  if (!isRecord(locator)) return false;
  const { id, name, css, nameIndex, radioValue } = locator;
  if ([id, name, css, radioValue].some((value) => value !== undefined && typeof value !== "string")) {
    return false;
  }
  return Boolean(id || name || css) &&
    (nameIndex === undefined || (typeof nameIndex === "number" && Number.isSafeInteger(nameIndex) && nameIndex >= 0));
}

function isFieldRecord(field: unknown): field is FieldRecord {
  if (!isRecord(field) || !isLocator(field.locator)) return false;
  switch (field.kind) {
    case "text":
    case "textarea":
    case "select":
      return field.value === undefined || typeof field.value === "string";
    case "checkbox":
    case "radio":
      return field.checked === undefined || typeof field.checked === "boolean";
    case "select-multiple":
      return field.values === undefined ||
        (Array.isArray(field.values) && field.values.every((value) => typeof value === "string"));
    default:
      return false;
  }
}

export function parseSites(data: unknown): Record<string, SiteEntry> {
  if (!isRecord(data)) throw new SiteEntryShapeError();
  return Object.fromEntries(Object.entries(data).map(([key, entry]) => {
    if (!isLinkableUrl(key)) throw new SiteEntryShapeError();
    return [key, parseSiteEntryObject(entry)];
  }));
}

/**
 * 既にパース済みのデータを SiteEntry として検証・正規化する。
 * 形式エラーは SiteEntryShapeError を投げる。
 * id / savedAt の欠けは補完し、lastUsedProfileId は実在しなければ先頭に付け替える。
 */
export function parseSiteEntryObject(data: unknown): SiteEntry {
  if (typeof data !== "object" || data === null || !Array.isArray((data as SiteEntry).profiles)) {
    throw new SiteEntryShapeError();
  }
  const raw = data as { profiles: unknown[]; lastUsedProfileId?: unknown; alias?: unknown };
  const profiles: Profile[] = raw.profiles.map((p) => {
    if (typeof p !== "object" || p === null) throw new SiteEntryShapeError();
    const prof = p as Partial<Profile>;
    if (typeof prof.name !== "string" || !Array.isArray(prof.fields) || !prof.fields.every(isFieldRecord)) {
      throw new SiteEntryShapeError();
    }
    return {
      id: typeof prof.id === "string" && prof.id ? prof.id : crypto.randomUUID(),
      name: prof.name,
      savedAt: typeof prof.savedAt === "number" ? prof.savedAt : Date.now(),
      fields: prof.fields,
    };
  });
  const lastUsed =
    typeof raw.lastUsedProfileId === "string" &&
    profiles.some((p) => p.id === raw.lastUsedProfileId)
      ? raw.lastUsedProfileId
      : (profiles[0]?.id ?? null);
  const alias = typeof raw.alias === "string" && raw.alias.trim() ? raw.alias.trim() : undefined;
  return { profiles, lastUsedProfileId: lastUsed, ...(alias ? { alias } : {}) };
}

/**
 * JSON テキストを SiteEntry として検証・正規化する。
 * 構文エラーは SyntaxError、形式エラーは SiteEntryShapeError を投げる。
 */
export function parseSiteEntry(text: string): SiteEntry {
  return parseSiteEntryObject(JSON.parse(text) as unknown);
}
