const OFFSET = "--rakufill-bar-offset";
const ORIGINAL_TOP = "--rakufill-original-top";
const ADJUSTED = "data-rakufill-offset-top";
export const BAR_HEIGHT = 40;

function sticksToViewport(element: HTMLElement): boolean {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent === document.scrollingElement) return true;
    if (/^(auto|scroll|hidden|overlay)$/.test(getComputedStyle(parent).overflowY)) return false;
  }
  return true;
}

/** レイアウト上の余白が効かない、画面上端の固定・追従要素をバーの高さに合わせる。 */
export function trackPageOffset(host: HTMLElement): { prepare: () => void; dispose: () => void } {
  const adjusted = new Set<HTMLElement>();
  const root = document.documentElement;
  const stylesheet = document.createElement("style");
  stylesheet.textContent = `
    [${ADJUSTED}] { top: calc(var(${ORIGINAL_TOP}) + var(${OFFSET}, 0px)) !important; }
  `;
  function clearOffsets(): void {
    root.style.removeProperty(OFFSET);
    for (const element of adjusted) {
      element.removeAttribute(ADJUSTED);
      element.style.removeProperty(ORIGINAL_TOP);
    }
    adjusted.clear();
  }

  function adjustElements(elements: Iterable<Element>): void {
    const offsets = new Map<HTMLElement, string>();
    for (const element of elements) {
      if (!(element instanceof HTMLElement) || adjusted.has(element)) continue;
      const { position, top } = getComputedStyle(element);
      if (position !== "fixed" && position !== "sticky") continue;
      const topPixels = Number.parseFloat(top);
      if (!Number.isFinite(topPixels) || topPixels >= BAR_HEIGHT) continue;
      if (position === "fixed") {
        const rect = element.getBoundingClientRect();
        if (element.offsetParent || rect.bottom <= 0 || rect.top >= BAR_HEIGHT) continue;
      } else if (!sticksToViewport(element)) {
        continue;
      }
      offsets.set(element, top);
    }
    for (const [element, top] of offsets) {
      element.style.setProperty(ORIGINAL_TOP, top);
      element.setAttribute(ADJUSTED, "");
      adjusted.add(element);
    }
  }

  const additions = new MutationObserver((records) => {
    const elements = new Set<Element>();
    for (const { addedNodes } of records) {
      for (const node of addedNodes) {
        if (!(node instanceof Element) || !node.isConnected) continue;
        elements.add(node);
        for (const child of node.querySelectorAll("*")) elements.add(child);
      }
    }
    adjustElements(elements);
  });
  const observer = new ResizeObserver(([entry]) => {
    const { height } = entry.contentRect;
    if (height > 0 || host.hasAttribute("data-open")) {
      root.style.setProperty(OFFSET, `${height}px`);
    } else {
      additions.disconnect();
      clearOffsets();
    }
  });
  observer.observe(host);
  return {
    prepare() {
      if (!stylesheet.isConnected) document.head.append(stylesheet);
      adjustElements([document.body, ...document.body.querySelectorAll("*")]);
      additions.observe(document.body, { childList: true, subtree: true });
    },
    dispose() {
      additions.disconnect();
      observer.disconnect();
      clearOffsets();
      stylesheet.remove();
    },
  };
}
