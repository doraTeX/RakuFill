import { expect, it, vi } from "vitest";
import type { SiteEntry } from "../src/shared/types";

const storage = vi.hoisted(() => ({
  getSite: vi.fn<(url: string) => Promise<SiteEntry | null>>(),
  getSettings: vi.fn(async () => ({ autoApplyEnabled: true, savePasswordsEnabled: false })),
  onStoreChanged: vi.fn(),
  addProfile: vi.fn(),
  markUsed: vi.fn(),
}));

vi.mock("../src/shared/storage", () => storage);

it("closes the bar on navigation and auto-applies once on each visit to a saved URL", async () => {
  const navigation = new EventTarget();
  const addMessageListener = vi.fn();
  const saved: SiteEntry = {
    profiles: [{
      id: "saved",
      name: "Saved",
      savedAt: 0,
      fields: [{ locator: { id: "example" }, kind: "text", value: "Saved value" }],
    }],
    lastUsedProfileId: "saved",
  };
  let resolvePreviousRead: (entry: SiteEntry) => void = () => {};
  const previousRead = new Promise<SiteEntry>((resolve) => { resolvePreviousRead = resolve; });
  storage.getSite.mockImplementation(async (url) => {
    if (url.endsWith("/saved")) return saved;
    if (url.endsWith("/slow")) return previousRead;
    return null;
  });
  vi.stubGlobal("navigation", navigation);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("chrome", {
    i18n: { getMessage: (key: string) => key },
    runtime: { onMessage: { addListener: addMessageListener } },
  });
  vi.useFakeTimers();

  function navigate(path: string): void {
    history.pushState({}, "", path);
    navigation.dispatchEvent(new Event("currententrychange"));
  }

  try {
    const input = document.createElement("input");
    input.id = "example";
    document.body.append(input);
    history.replaceState({}, "", "/saved");
    await import("../src/content/index");
    await vi.advanceTimersByTimeAsync(0);
    expect(input.value).toBe("Saved value");
    const host = document.querySelector("[data-rakufill-ui]")!;
    const frame = host.shadowRoot!.querySelector<HTMLElement>(".bar-frame")!;
    expect(host.hasAttribute("data-open")).toBe(true);
    expect(frame.inert).toBe(false);
    host.shadowRoot!.querySelector<HTMLButtonElement>(".bar button")!.click();
    expect(host.shadowRoot!.querySelector(".save-panel")).toBeNull();

    input.value = "Edited value";
    navigate("/slow");
    expect(host.hasAttribute("data-open")).toBe(false);
    expect(frame.inert).toBe(true);
    expect(host.shadowRoot!.querySelector(".save-panel")).toBeNull();
    navigate("/unsaved");
    resolvePreviousRead(saved);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.hasAttribute("data-open")).toBe(false);
    expect(input.value).toBe("Edited value");

    addMessageListener.mock.calls[0][0]({ type: "TOGGLE_BAR" });
    expect(host.hasAttribute("data-open")).toBe(true);
    navigate("/saved");
    await vi.advanceTimersByTimeAsync(0);
    expect(host.hasAttribute("data-open")).toBe(true);
    expect(input.value).toBe("Saved value");

    input.value = "Edited again";
    navigate("/saved?query=1#section");
    await vi.advanceTimersByTimeAsync(0);
    expect(input.value).toBe("Edited again");

    storage.getSettings.mockResolvedValue({ autoApplyEnabled: false, savePasswordsEnabled: false });
    navigate("/unsaved");
    navigate("/saved");
    await vi.advanceTimersByTimeAsync(0);
    expect(host.hasAttribute("data-open")).toBe(true);
    expect(input.value).toBe("Edited again");

    const select = host.shadowRoot!.querySelector("select")!;
    select.value = "saved";
    select.dispatchEvent(new Event("change"));
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.markUsed).not.toHaveBeenCalled();
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
