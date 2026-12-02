import { expect, it, vi } from "vitest";

it("実行中の同期が終わってから承認済みの修復を実行する", async () => {
  const startup = vi.fn();
  const messages = vi.fn();
  const local = { syncEnabled: true };
  const invalidCloud = { meta: { updatedAt: 1, chunkCount: 2 }, data0: "broken" };
  let finishCloudRead: (result: typeof invalidCloud) => void = () => {};
  const firstRead = new Promise<typeof invalidCloud>((resolve) => { finishCloudRead = resolve; });
  let cloud: Record<string, unknown> = invalidCloud;
  const syncRead = vi.fn().mockReturnValueOnce(firstRead).mockImplementation(async () => cloud);
  const syncWrite = vi.fn(async (values: Record<string, unknown>) => { cloud = values; });
  vi.stubGlobal("chrome", {
    action: { onClicked: { addListener: vi.fn() } },
    contextMenus: { onClicked: { addListener: vi.fn() } },
    runtime: {
      onInstalled: { addListener: vi.fn() },
      onStartup: { addListener: startup },
      onMessage: { addListener: messages },
      getURL: (path: string) => `chrome-extension://test/${path}`,
    },
    storage: {
      onChanged: { addListener: vi.fn() },
      local: {
        get: vi.fn(async () => ({ ...local })),
        set: vi.fn(async (values: object) => { Object.assign(local, values); }),
        remove: vi.fn(),
      },
      sync: { get: syncRead, set: syncWrite },
    },
  });
  vi.useFakeTimers();
  try {
    await import("../src/background/index");
    startup.mock.calls.at(-1)![0]();
    await vi.advanceTimersByTimeAsync(1500);
    expect(syncRead).toHaveBeenCalledTimes(1);

    const sendResponse = vi.fn();
    const keepOpen = messages.mock.calls[0][0](
      { type: "REPAIR_SYNC" },
      { url: "chrome-extension://test/src/dashboard/index.html" },
      sendResponse,
    );
    expect(keepOpen).toBe(true);
    expect(sendResponse).not.toHaveBeenCalled();
    finishCloudRead(invalidCloud);

    await vi.advanceTimersByTimeAsync(0);
    expect(syncWrite).toHaveBeenCalledTimes(1);
    expect(sendResponse).toHaveBeenCalledWith(true);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
