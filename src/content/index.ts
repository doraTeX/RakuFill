import type { Message, Profile } from "../shared/types";
import { addProfile, getSettings, getSite, markUsed, onStoreChanged } from "../shared/storage";
import { t } from "../shared/i18n";
import { urlKeyOf } from "../shared/url-key";
import { captureFields } from "./capture";
import { applyFieldsWithRetry } from "./apply";
import { hideBar, initBar, isBarVisible, setProfiles, showBar, showToast, toggleBar } from "./bar";

/** このナビゲーションで自動適用済みの urlKey（SPA 遷移で戻ってきた場合の二重適用防止） */
const autoAppliedFor = new Set<string>();
let pageCheckId = 0;
let application = new AbortController();

function currentUrlKey(): string | null {
  return urlKeyOf(location.href);
}

async function refreshBarProfiles(): Promise<void> {
  const key = currentUrlKey();
  if (!key || !isBarVisible()) return;
  const site = await getSite(key);
  if (key !== currentUrlKey() || !isBarVisible()) return;
  setProfiles(site?.profiles ?? []);
}

async function handleSave(name: string): Promise<void> {
  const key = currentUrlKey();
  const checkId = pageCheckId;
  if (!key) return;
  const settings = await getSettings();
  if (key !== currentUrlKey() || checkId !== pageCheckId) return;
  const fields = captureFields({ includePasswords: settings.savePasswordsEnabled });
  if (fields.length === 0) {
    showToast(t("toastNoFields"));
    return;
  }
  const profile: Profile = {
    id: crypto.randomUUID(),
    name,
    savedAt: Date.now(),
    fields,
  };
  await addProfile(key, profile);
  if (key !== currentUrlKey() || checkId !== pageCheckId) return;
  await refreshBarProfiles();
  if (key === currentUrlKey() && checkId === pageCheckId) showToast(t("toastSaved", name));
}

function startApplication(): AbortSignal {
  application.abort();
  application = new AbortController();
  return application.signal;
}

async function handleSelect(profileId: string): Promise<void> {
  const key = currentUrlKey();
  if (!key) return;
  const signal = startApplication();
  const site = await getSite(key);
  if (signal.aborted || key !== currentUrlKey()) return;
  const profile = site?.profiles.find((p) => p.id === profileId);
  if (!profile) return;
  applyFieldsWithRetry(profile.fields, signal);
  await markUsed(key, profileId);
  if (!signal.aborted && key === currentUrlKey()) showToast(t("toastApplied", profile.name));
}

/**
 * 要件5: 保存済みデータのあるページに出くわしたら、バーを自動表示し、
 * 設定が ON なら最後に使ったプロファイルを自動適用する。
 */
async function checkPage(): Promise<void> {
  const checkId = ++pageCheckId;
  const key = currentUrlKey();
  if (!key || !document.body || !document.head) return;
  const pendingApplication = application;
  const isCurrentPage = () => checkId === pageCheckId && key === currentUrlKey();
  const site = await getSite(key);
  if (!isCurrentPage() || !site?.profiles.length) return;

  setProfiles(site.profiles);
  showBar();

  if (autoAppliedFor.has(key)) return;

  const settings = await getSettings();
  if (!isCurrentPage() || pendingApplication !== application) return;
  autoAppliedFor.add(key);
  if (!settings.autoApplyEnabled) return;
  const last =
    site.profiles.find((p) => p.id === site.lastUsedProfileId) ?? site.profiles[0];
  const signal = startApplication();
  applyFieldsWithRetry(last.fields, signal);
  if (!signal.aborted) showToast(t("toastApplied", last.name));
}

initBar({
  onSaveRequested: handleSave,
  onProfileSelected: handleSelect,
  onDashboardRequested: () => {
    void chrome.runtime.sendMessage({ type: "OPEN_DASHBOARD" } satisfies Message);
  },
});

chrome.runtime.onMessage.addListener((message: Message) => {
  if (message.type === "TOGGLE_BAR" && document.body && document.head) {
    toggleBar();
    void refreshBarProfiles();
  }
});

let lastUrlKey = currentUrlKey();

function handleUrlMaybeChanged(): void {
  const next = currentUrlKey();
  if (next === lastUrlKey) return;
  lastUrlKey = next;
  application.abort();
  hideBar();
  void checkPage();
}

function installUrlWatcher(): void {
  // ページ側の History API による遷移も、分離ワールドから検知する。
  const { navigation } = window as Window & { navigation?: EventTarget };
  navigation?.addEventListener("currententrychange", handleUrlMaybeChanged);
  addEventListener("popstate", handleUrlMaybeChanged);
  addEventListener("hashchange", handleUrlMaybeChanged);

  // Navigation API のイベントが利用できないページ用。
  setInterval(handleUrlMaybeChanged, 1000);
}

// ダッシュボードや他タブでの変更をプルダウンへ即時反映
onStoreChanged(() => {
  void refreshBarProfiles();
});

installUrlWatcher();
void checkPage();
