import type { Message } from "../shared/types";
import {
  applyRemoteData,
  DATA_KEYS,
  getSyncEnabled,
  getSyncState,
  setSyncError,
} from "../shared/storage";
import { parseSites } from "../shared/site-entry";
import {
  LOCAL_SYNC_ERROR, REMOTE_SYNC_ERROR, SyncSnapshotError, parsePayload, readRemote, writeRemote,
} from "../shared/sync";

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
chrome.runtime.onMessage.addListener((message: Message, sender, sendResponse) => {
  if (message.type === "OPEN_DASHBOARD") openDashboard();
  if (message.type === "REPAIR_SYNC" && sender.url === chrome.runtime.getURL(DASHBOARD_URL)) {
    void runReconcile(true).then(sendResponse);
    return true;
  }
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
let activeReconcile: Promise<boolean> | undefined;
let reconcileQueued = false;
let remoteRetries = 0;

function scheduleReconcile(delay = RECONCILE_DEBOUNCE_MS): void {
  clearTimeout(reconcileTimer);
  reconcileTimer = setTimeout(() => void runReconcile(), delay);
}

async function runReconcile(repair = false): Promise<boolean> {
  while (activeReconcile) {
    if (!repair) {
      reconcileQueued = true;
      return false;
    }
    await activeReconcile;
  }
  clearTimeout(reconcileTimer);
  const task = reconcileAndReport(repair);
  activeReconcile = task;
  try {
    return await task;
  } finally {
    activeReconcile = undefined;
    if (reconcileQueued) {
      reconcileQueued = false;
      scheduleReconcile();
    }
  }
}

async function reconcileAndReport(repair: boolean): Promise<boolean> {
  try {
    const enabled = await reconcile(repair);
    remoteRetries = 0;
    return enabled;
  } catch (e) {
    if (e instanceof SyncSnapshotError) {
      await setSyncError(REMOTE_SYNC_ERROR).catch(() => {});
      if (!repair && remoteRetries < 2) {
        remoteRetries += 1;
        scheduleReconcile(RECONCILE_DEBOUNCE_MS * (remoteRetries + 1));
      }
    } else {
      await setSyncError(e instanceof Error ? e.message : String(e)).catch(() => {});
    }
    return false;
  }
}

async function readValidRemote() {
  const remote = await readRemote();
  if (!remote) return null;
  const parsed = parsePayload(remote.payload);
  if (!parsed) throw new SyncSnapshotError("Invalid Chrome sync data");
  return { updatedAt: remote.meta.updatedAt, ...parsed };
}

async function reconcile(repair: boolean): Promise<boolean> {
  if (!(await getSyncEnabled())) return false;

  const remote = await readValidRemote().catch((error: unknown) => {
    if (repair && error instanceof SyncSnapshotError) return null;
    throw error;
  });

  // クラウド読み取り中に保存されたローカル編集と同期設定も比較に含める。
  const { settings, sites, updatedAt, enabled } = await getSyncState();
  if (!enabled) return false;
  let localSites;
  try {
    localSites = parseSites(sites);
  } catch {
    throw new Error(LOCAL_SYNC_ERROR);
  }
  const payloadFor = (autoApplyEnabled: boolean, sitesToSync: typeof sites) =>
    JSON.stringify({ settings: { autoApplyEnabled }, sites: sitesToSync });
  const localPayload = payloadFor(settings.autoApplyEnabled, localSites);
  if (remote && payloadFor(remote.settings.autoApplyEnabled, remote.sites) === localPayload) {
    await setSyncError(null);
    return true;
  }

  if (remote && remote.updatedAt > updatedAt) {
    // クラウド側が新しい → この端末へ取り込む
    await applyRemoteData(
      { ...settings, autoApplyEnabled: remote.settings.autoApplyEnabled },
      remote.sites,
      remote.updatedAt,
    );
    await setSyncError(null);
    return true;
  }

  // ローカル側が新しい（またはクラウドが空）→ push
  await writeRemote(localPayload, updatedAt || Date.now());
  await setSyncError(null);
  return true;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" || (area === "local" && DATA_KEYS.some((key) => key in changes))) {
    remoteRetries = 0;
    scheduleReconcile();
  }
});

chrome.runtime.onStartup.addListener(() => scheduleReconcile());
chrome.runtime.onInstalled.addListener(() => scheduleReconcile());
