// On a touch screen a <select> opens the system's picker: on Android a grey dialog that ignores the app's look. This
// catches taps on any select in the app and shows its options in the app's own menu instead, under the field. The
// select stays the source of truth: choosing an option sets its value and fires the change event React listens for,
// so every select in the app gets the menu without changing them.

import { Check } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const TOUCH = window.matchMedia("(pointer: coarse)");

type Item = { value: string; label: string; disabled: boolean } | { group: string };

function itemsOf(select: HTMLSelectElement): Item[] {
  const items: Item[] = [];
  for (const child of Array.from(select.children)) {
    if (child instanceof HTMLOptGroupElement) {
      items.push({ group: child.label });
      for (const o of Array.from(child.children)) {
        if (o instanceof HTMLOptionElement) items.push({ value: o.value, label: o.label || o.text, disabled: o.disabled });
      }
    } else if (child instanceof HTMLOptionElement && !child.hidden) {
      items.push({ value: child.value, label: child.label || child.text, disabled: child.disabled });
    }
  }
  return items;
}

/** Sets the value the way a person choosing it would, so React's onChange runs. */
function choose(select: HTMLSelectElement, value: string) {
  if (select.value === value) return;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Methods and protocols keep their colors in the list, as they have in the field. */
function colorOf(select: HTMLSelectElement, value: string) {
  if (select.classList.contains("method")) return `method-${value.toLowerCase()}`;
  if (select.classList.contains("protocol")) return `select-menu-protocol-${value}`;
  return "";
}

export function SelectMenu() {
  const [select, setSelect] = useState<HTMLSelectElement | null>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const target = (e: Event) => {
      const el = e.target instanceof Element ? e.target.closest("select") : null;
      return TOUCH.matches && el instanceof HTMLSelectElement && !el.disabled && !el.multiple ? el : null;
    };
    // The system picker opens on the press; stopping it there and opening ours on the click keeps scrolling intact.
    const press = (e: Event) => {
      if (target(e)) e.preventDefault();
    };
    const click = (e: Event) => {
      const el = target(e);
      if (!el) return;
      e.preventDefault();
      el.blur();
      setSelect(el);
    };
    document.addEventListener("mousedown", press, true);
    document.addEventListener("click", click, true);
    return () => {
      document.removeEventListener("mousedown", press, true);
      document.removeEventListener("click", click, true);
    };
  }, []);

  useEffect(() => {
    if (!select) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setSelect(null);
    // The page moving under the menu (the keyboard closing, a resize) would leave it pointing at nothing.
    const close = () => setSelect(null);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
    };
  }, [select]);

  // Under the field and at least as wide, or above it when there is more room there; kept inside the window.
  useLayoutEffect(() => {
    const el = menu.current;
    if (!select || !el) return;
    const field = select.getBoundingClientRect();
    const margin = 8;
    const below = window.innerHeight - field.bottom - margin;
    const above = field.top - margin;
    const up = below < 240 && above > below;
    el.style.minWidth = `${Math.max(field.width, 180)}px`;
    el.style.maxHeight = `${Math.max(160, (up ? above : below) - 4)}px`;
    const width = el.getBoundingClientRect().width;
    el.style.left = `${Math.max(margin, Math.min(field.left, window.innerWidth - width - margin))}px`;
    if (up) el.style.bottom = `${window.innerHeight - field.top + 4}px`;
    else el.style.top = `${field.bottom + 4}px`;
    el.querySelector<HTMLElement>("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [select]);

  if (!select || !select.isConnected) return null;
  const items = itemsOf(select);
  const current = select.value;
  return (
    <>
      <div className="select-menu-backdrop" onClick={() => setSelect(null)} />
      <div ref={menu} className="select-menu" role="listbox" aria-label={select.getAttribute("aria-label") ?? undefined}>
        {items.map((item, i) =>
          "group" in item ? (
            <div key={`g${i}`} className="select-menu-group">
              {item.group}
            </div>
          ) : (
            <button
              key={`o${i}`}
              role="option"
              aria-selected={item.value === current}
              disabled={item.disabled}
              className={item.value === current ? "chosen" : ""}
              onClick={() => {
                choose(select, item.value);
                setSelect(null);
              }}
            >
              <span className={`select-menu-label ${colorOf(select, item.value)}`}>{item.label}</span>
              {item.value === current && <Check size={16} />}
            </button>
          ),
        )}
      </div>
    </>
  );
}
