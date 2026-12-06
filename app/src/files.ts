// Picking a file to open and a place to save one. On Android the system's dialogs hand back content:// addresses, not
// paths, and the backend reads and writes files by path: a picked file is copied into the app's storage first, and a
// file to save is written to a scratch path and then copied to the chosen place (files.rs). On the desktop the
// dialogs return paths and these are plain calls to them.

import { invoke } from "@tauri-apps/api/core";
import { open, save, type OpenDialogOptions, type SaveDialogOptions } from "@tauri-apps/plugin-dialog";

const isAddress = (picked: string) => picked.startsWith("content://");

const baseName = (path: string) => path.split(/[/\\]/).pop() ?? "";

/** The file's name, for the copy and for messages. Android's addresses often end with it (…/Download%2Fapi.json);
 * when one does not, the fallback's name, or the filter's first extension, gives the copy the right kind. */
function nameOf(address: string, fallback?: string, filters?: { extensions: string[] }[]) {
  const last = decodeURIComponent(address).split(/[/:]/).pop() ?? "";
  if (/\.\w+$/.test(last)) return last;
  if (fallback) return baseName(fallback);
  const extension = filters?.[0]?.extensions.find((e) => e !== "*");
  return extension ? `${last || "file"}.${extension}` : last || "file";
}

/** One file to open: its path, or null when the dialog was closed. */
export async function pickFile(options: Omit<OpenDialogOptions, "multiple" | "directory"> = {}): Promise<string | null> {
  const picked = await open({ ...options, multiple: false, directory: false });
  if (typeof picked !== "string") return null;
  if (!isAddress(picked)) return picked;
  return invoke<string>("file_import", { uri: picked, name: nameOf(picked, undefined, options.filters) });
}

/** Asks where to save, then has `write` write the file to the path it is given. Returns where it went, for a
 * message, or null when the dialog was closed. */
export async function saveFile(options: SaveDialogOptions, write: (path: string) => Promise<unknown>): Promise<string | null> {
  const target = await save(options);
  if (!target) return null;
  if (!isAddress(target)) {
    await write(target);
    return target;
  }
  const name = nameOf(target, options.defaultPath, options.filters);
  const scratch = await invoke<string>("file_temp", { name });
  await write(scratch);
  await invoke("file_export", { path: scratch, uri: target });
  return name;
}

/** Phones have no folder picker (the dialog plugin rejects one), so what needs a folder is left out there. */
export const canPickFolders = !/Android|iPhone|iPad/i.test(navigator.userAgent);
