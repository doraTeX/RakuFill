import type { FieldRecord } from "../shared/types";
import { resolveLocator } from "./locator";

/**
 * 保存されたフィールドを現在のページへ適用する。
 * 見つからないフィールドは黙ってスキップし、未適用のものを返す（リトライ用）。
 * 保存データに無い新設フィールドには一切触れない。
 */
export function applyFields(fields: FieldRecord[], signal?: AbortSignal): FieldRecord[] {
  const remaining: FieldRecord[] = [];
  for (const field of fields) {
    if (signal?.aborted) break;
    try {
      const tag = field.kind === "textarea" ? "textarea"
        : field.kind === "select" || field.kind === "select-multiple" ? "select" : "input";
      const el = resolveLocator(field.locator, document, tag);
      if (!el || !applyOne(el, field)) remaining.push(field);
    } catch {
      // 個別フィールドの失敗で全体を止めない
    }
  }
  return remaining;
}

/** 選択肢がまだ揃っていない場合は false を返してリトライする。 */
function applyOne(el: Element, field: FieldRecord): boolean {
  switch (field.kind) {
    case "text":
      if (el instanceof HTMLInputElement && isValueInput(el)) setNativeValue(el, field.value ?? "");
      break;
    case "textarea":
      if (el instanceof HTMLTextAreaElement) setNativeValue(el, field.value ?? "");
      break;
    case "checkbox":
    case "radio":
      // click() ならフレームワークのハンドラも含めて自然に発火する
      if (el instanceof HTMLInputElement && el.type === field.kind && el.checked !== (field.checked ?? false)) {
        el.click();
      }
      break;
    case "select":
      if (el instanceof HTMLSelectElement && !el.multiple && field.value !== undefined) {
        const option = [...el.options].find((o) => o.value === field.value);
        if (!option) return false;
        if (el.value !== field.value) {
          el.value = field.value;
          dispatchEvents(el, ["input", "change"]);
        }
      }
      break;
    case "select-multiple":
      if (el instanceof HTMLSelectElement && el.multiple && field.values) {
        const wanted = new Set(field.values);
        const options = [...el.options];
        // 一部を復元できた場合は完了とし、後からユーザーが変更した選択を上書きしない。
        if (wanted.size > 0 && !options.some((option) => wanted.has(option.value))) return false;
        let changed = false;
        for (const option of options) {
          const next = wanted.has(option.value);
          if (option.selected !== next) {
            option.selected = next;
            changed = true;
          }
        }
        if (changed) dispatchEvents(el, ["input", "change"]);
      }
      break;
  }
  return true;
}

function isValueInput(el: HTMLInputElement): boolean {
  return !["file", "hidden", "submit", "button", "reset", "image", "checkbox", "radio"].includes(el.type);
}

/**
 * React 等の制御コンポーネントでも値が反映されるよう、プロトタイプの
 * ネイティブ value setter を経由してから input/change を発火する定石。
 */
function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  if (el.value === value) return;
  const proto = el instanceof HTMLInputElement
    ? HTMLInputElement.prototype
    : HTMLTextAreaElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) {
    setter.call(el, value);
  } else {
    el.value = value;
  }
  dispatchEvents(el, ["input", "change"]);
}

function dispatchEvents(el: Element, types: string[]): void {
  for (const type of types) {
    el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  }
}

const RETRY_WINDOW_MS = 10_000;
const RETRY_DEBOUNCE_MS = 200;

/**
 * 即時適用し、未解決のフィールドが残る場合は SPA の遅延レンダリングに備えて
 * DOM 変化を監視しながら最大 10 秒間リトライする。
 */
export function applyFieldsWithRetry(fields: FieldRecord[], signal: AbortSignal): void {
  let remaining = applyFields(fields, signal);
  if (signal.aborted || remaining.length === 0) return;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = setTimeout(() => stop(), RETRY_WINDOW_MS);
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      remaining = applyFields(remaining, signal);
      if (remaining.length === 0) stop();
    }, RETRY_DEBOUNCE_MS);
  });
  const stop = () => {
    clearTimeout(timer);
    clearTimeout(deadline);
    observer.disconnect();
    signal.removeEventListener("abort", stop);
  };
  signal.addEventListener("abort", stop, { once: true });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}
