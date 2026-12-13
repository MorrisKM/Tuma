import { useEffect, useRef } from "react";
import { useStore } from "../store";

const DELAY = 700;

/** The Auto-save checkbox, in Settings. One setting for requests, environments and folder settings. */
export function AutoSaveToggle() {
  const on = useStore((s) => s.autoSave);
  return (
    <label className="check">
      <input type="checkbox" checked={on} onChange={(e) => useStore.getState().setAutoSave(e.target.checked)} />
      Auto-save changes to requests, environments and folder settings
    </label>
  );
}

/** Calls `save` a moment after `content` last changed while it is `dirty` and auto-save is on, and once more when
 * the editor closes with changes still waiting. Editors are keyed by what they edit, so that last save goes to the
 * right place. */
export function useAutoSave(content: string, dirty: boolean, save: () => Promise<void>) {
  const autoSave = useStore((s) => s.autoSave);
  const latest = useRef({ autoSave, dirty, save });
  latest.current = { autoSave, dirty, save };
  useEffect(() => {
    if (!autoSave || !dirty) return;
    const timer = setTimeout(() => void latest.current.save(), DELAY);
    return () => clearTimeout(timer);
  }, [autoSave, dirty, content]);
  useEffect(
    () => () => {
      const { autoSave, dirty, save } = latest.current;
      if (autoSave && dirty) void save();
    },
    [],
  );
}
