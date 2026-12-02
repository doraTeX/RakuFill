import type { Message } from "../shared/types";
import {
  applyRemoteData,
  DATA_KEYS,
  getSyncEnabled,
  getSyncState,
  setSyncError,
} from "../shared/storage";
import { parsePayload, readRemote, writeRemote } from "../shared/sync";

const DASHBOARD_MENU_ID = "rakufill-dashboard";
const DASHBOARD_URL = "src/dashboard/index.html";

function openDashboard(): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(DASHBOARD_URL) });
}

// アイコン左クリック → ページ上部バーのトグル
chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  chrome.tabs
    .sendMessage(tab.id, { type: "TOGGLE_BAR" } satisfies Message)
    .catch(() => {
      // chrome:// ページ等、content script が入らないタブでは何もしない
    });
});

/**
 * アイコン右クリックメニュー「ダッシュボード」。
 * contextMenus.create で登録したタイトルは Chrome 内部に永続化され、
 * onInstalled（インストール/更新時）以外では再評価されない。そのため
 * 表示言語を変えて Chrome を再起動しても、インストール時の言語のまま
 * 残ってしまう。Chrome の表示言語の変更はブラウザ再起動後に反映される
 * ため、onStartup でも作り直すことで実際の表示言語に追従させる。
 */
function ensureDashboardMenu(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: DASHBOARD_MENU_ID,
      title: chrome.i18n.getMessage("dashboard"),
      contexts: ["action"],
    });
  });
}

chrome.runtime.onInstalled.addListener(ensureDashboardMenu);
chrome.runtime.onStartup.addListener(ensureDashboardMenu);

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === DASHBOARD_MENU_ID) openDashboard();
});

// バー内の「ダッシュボード」ボタン
chrome.runtime.onMessage.addListener((message: Message) => {
  if (message.type === "OPEN_DASHBOARD") openDashboard();
});

// ---------------------------------------------------------------------------
// クラウド同期（chrome.storage.sync）
//
// local が正、sync がミラー。background だけが同期を行う。
//   - この端末でデータが変わったら push
//   - 他端末の変更が sync 経由で届いたら pull（新しい updatedAt が勝つ）
// 自分の push も onChanged を発火させるが、内容が一致していれば何もしないので
// ループにはならない。
// ---------------------------------------------------------------------------

const RECONCILE_DEBOUNCE_MS = 1500;
let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
let reconciling = false;
let reconcileQueued = false;

function scheduleReconcile(): void {
  clearTimeout(reconcileTimer);
  reconcileTimer = setTimeout(() => void runReconcile(), RECONCILE_DEBOUNCE_MS);
}

async function runReconcile(): Promise<void> {
  if (reconciling) {
    reconcileQueued = true;
    return;
  }
  reconciling = true;
  try {
    await reconcile();
  } catch (e) {
    await setSyncError(e instanceof Error ? e.message : String(e));
  } finally {
    reconciling = false;
    if (reconcileQueued) {
      reconcileQueued = false;
      scheduleReconcile();
    }
  }
}

async function reconcile(): Promise<void> {
  if (!(await getSyncEnabled())) return;

  const remote = await readRemote();
  const parsed = remote ? parsePayload(remote.payload) : null;
  if (remote && !parsed) throw new Error("Invalid Chrome sync data");

  // クラウド読み取り中に保存されたローカル編集と同期設定も比較に含める。
  const { settings, sites, updatedAt, enabled } = await getSyncState();
  if (!enabled) return;
  const payloadFor = (autoApplyEnabled: boolean, sitesToSync: typeof sites) =>
    JSON.stringify({ settings: { autoApplyEnabled }, sites: sitesToSync });
  const localPayload = payloadFor(settings.autoApplyEnabled, sites);
  if (parsed && payloadFor(parsed.settings.autoApplyEnabled, parsed.sites) === localPayload) {
    await setSyncError(null);
    return;
  }

  if (remote && parsed && remote.meta.updatedAt > updatedAt) {
    // クラウド側が新しい → この端末へ取り込む
    await applyRemoteData(
      { ...settings, autoApplyEnabled: parsed.settings.autoApplyEnabled },
      parsed.sites,
      remote.meta.updatedAt,
    );
    await setSyncError(null);
    return;
  }

  // ローカル側が新しい（またはクラウドが空）→ push
  await writeRemote(localPayload, updatedAt || Date.now());
  await setSyncError(null);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync") {
    scheduleReconcile();
  } else if (area === "local" && DATA_KEYS.some((key) => key in changes)) {
    scheduleReconcile();
  }
});

chrome.runtime.onStartup.addListener(() => scheduleReconcile());
chrome.runtime.onInstalled.addListener(() => scheduleReconcile());
