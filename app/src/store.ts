import { ask, open as openDialog } from "@tauri-apps/plugin-dialog";
import { pickFile, saveFile } from "./files";
import { create } from "zustand";
import * as api from "./api";
import { cut, log } from "./console";
import {
  type Draft,
  fromRequestFile,
  isGrpc,
  isTextMode,
  isWebSocket,
  nameFromPath,
  newDraft,
  parseQuery,
  toRequestFile,
  withQuery,
} from "./draft";
import { stripJsonc } from "./jsonc";
import { useLayout } from "./layout";
import { neededVariables } from "./variables";
import type {
  RequestFile,
  HistoryEntry,
  KeyValue,
  RequestError,
  Response,
  CallState,
  ServiceInfo,
  SocketState,
  SseEvent,
  TreeNode,
  VariableHint,
  WorkspaceInfo,
} from "./types";

/** What the main area shows. */
export type View =
  | { kind: "request" }
  | { kind: "folder"; path: string }
  /** Global variables, or an environment's. */
  | { kind: "variables"; environment: string | null }
  /** How to connect a coding agent over MCP. */
  | { kind: "agents" }
  /** The collection runner, for a collection or folder. */
  | { kind: "runner"; path: string }
  /** This machine's settings: proxy, certificates, cookies. */
  | { kind: "settings" }
  /** A performance test of a request, folder or collection. */
  | { kind: "perf"; path: string }
  /** A running mock server and the requests it answered. */
  | { kind: "mock"; id: string }
  /** Two pasted texts compared. */
  | { kind: "diff" }
  /** Checking, formatting and minifying pasted JSON. */
  | { kind: "json" }
  /** Tidying, editing and previewing pasted Markdown. */
  | { kind: "markdown" }
  /** A script from the Scripts or Shell page. */
  | { kind: "script"; name: string };

export interface Notice {
  tone: "info" | "error";
  text: string;
  details?: string[];
  /** A button in the notice, such as "Update and restart". */
  action?: { label: string; run: () => void };
}

/** An open request tab. The active tab's live state is kept in the store's top-level fields. */
export interface Tab {
  id: string;
  draft: Draft;
  /** The draft as last opened or saved, to tell whether there are unsaved changes. */
  saved: string;
  response: Response | null;
  error: RequestError | null;
  /** The id of the request in flight, if any. */
  sending: string | null;
  /** A preview tab is replaced by the next request opened from the tree, until it is edited. */
  preview: boolean;
  /** Its latest responses, oldest first, to compare. */
  kept: Kept[];
  /** The two kept responses being compared, by id; null when the response panel isn't comparing. */
  compare: Compare | null;
}

/** A response kept in a tab for comparing. */
export interface Kept {
  id: string;
  /** Unix ms, when it arrived. */
  at: number;
  /** The environment it was sent in. */
  environment: string | null;
  response: Response;
}

/** What the response panel compares: `a` is the baseline. A missing id means the default pick. */
export interface Compare {
  a: string | null;
  b: string | null;
}

/** How many responses a tab keeps to compare. */
const KEEP = 10;

interface State {
  workspace: WorkspaceInfo | null;
  tree: TreeNode[];
  environments: string[];
  /** The selected environment, or null for none. */
  environment: string | null;
  expanded: Record<string, boolean>;
  view: View;

  tabs: Tab[];
  activeTab: string;
  // The active tab, live. Components read these; the copy in `tabs` is refreshed when switching away.
  draft: Draft;
  saved: string;
  response: Response | null;
  error: RequestError | null;
  sending: string | null;
  preview: boolean;
  kept: Kept[];
  compare: Compare | null;
  /** Changes whenever the draft is replaced by another document (another tab, or a reload from disk), so editors
   * start a fresh undo history instead of undoing into the previous document. */
  generation: number;

  /** Variables the active request can use, for the URL bar's hints. */
  scope: VariableHint[];
  /** Shows the "save to" dialog for a request that is not saved yet. */
  savingAs: boolean;
  /** Saves requests, environments and folder settings by themselves, a moment after each change. Remembered on this
   * machine. A request that was never saved still needs Save, to choose where it goes. */
  autoSave: boolean;
  setAutoSave: (on: boolean) => void;
  /** The path of the tree item being renamed. */
  renaming: string | null;
  paletteOpen: boolean;
  /** Shows the code snippet dialog. */
  snippetOpen: boolean;
  history: HistoryEntry[];
  notice: Notice | null;
  /** Server-sent events arriving for requests in flight, by send id. */
  live: Record<string, SseEvent[]>;
  /** WebSocket connections, by tab id. */
  sockets: Record<string, SocketState>;
  /** gRPC calls, by tab id. */
  calls: Record<string, CallState>;
  /** Methods of gRPC servers, by URL and .proto files. */
  grpcMethods: Record<string, ServiceInfo[]>;
  loadGrpcMethods: () => Promise<void>;
  /** Starts the call and sends the message; a call that doesn't stream requests ends right away. */
  invoke: () => Promise<void>;
  grpcSend: (json: string) => Promise<void>;
  grpcEnd: () => void;
  grpcCancel: () => void;
  connect: () => Promise<void>;
  disconnect: () => void;
  sendMessage: (text: string) => Promise<void>;

  init: () => Promise<void>;
  /** Opens a folder as a workspace where it is, offering to make it one. */
  openWorkspace: () => Promise<void>;
  /** Opens a workspace that is already known, from the workspace menu. */
  switchWorkspace: (root: string) => Promise<void>;
  /** Creates a workspace in the workspaces folder and opens it. */
  newWorkspace: (name: string) => Promise<void>;
  /** Copies a workspace from a folder or a .zip into the workspaces folder and opens it. */
  importWorkspace: (from: "folder" | "zip") => Promise<void>;
  /** Saves the open workspace as a .zip. */
  exportWorkspace: () => Promise<void>;
  /** Whether the New workspace dialog is open. */
  creatingWorkspace: boolean;
  /** The cookie manager, open on a domain when one is given. */
  cookies: { domain: string | null } | null;
  /** The Generate docs dialog, for a request's or folder's path, or the whole workspace (null scope). */
  docs: { scope: string | null } | null;
  closeWorkspace: () => Promise<void>;
  refresh: () => Promise<void>;
  loadScope: () => Promise<void>;
  setEnvironment: (name: string | null) => void;
  toggle: (path: string, open?: boolean) => void;

  update: (patch: Partial<Draft>) => void;
  setUrl: (url: string) => void;
  setParams: (params: KeyValue[]) => void;
  isDirty: () => boolean;
  /** The tabs with the active one up to date, for display. */
  allTabs: () => Tab[];
  newTab: () => void;
  /** Shows the comparison of two kept responses, or with null the response again. */
  setCompare: (compare: Compare | null) => void;
  /** Sends the request once in each environment (null for none) and compares the responses. */
  compareEnvironments: (environments: (string | null)[]) => Promise<void>;
  /** Opens a new tab with a request to this URL, such as a link in a response. */
  openUrl: (url: string) => void;
  switchTab: (id: string) => void;
  closeTab: (id: string) => Promise<void>;
  /** Moves to the next (1) or previous (-1) tab. */
  cycleTab: (step: number) => void;
  /** Keeps the active preview tab open. */
  pin: () => void;
  openRequest: (path: string) => Promise<void>;
  openFolder: (path: string) => Promise<void>;
  openVariables: (environment: string | null) => Promise<void>;
  /** Creates an environment, makes requests use it, and opens it to add its variables. */
  addEnvironment: () => Promise<void>;
  save: () => Promise<void>;
  saveAs: (parent: string, name: string) => Promise<void>;
  addRequest: (parent: string) => Promise<void>;
  addFolder: (parent: string | null) => Promise<void>;
  rename: (path: string, name: string) => Promise<void>;
  /** Moves a request, folder or collection by drag and drop: into `parent` (null for the top level), before `before`. */
  move: (path: string, parent: string | null, before: string | null) => Promise<void>;
  remove: (node: TreeNode) => Promise<void>;
  /** Takes in changes made to the open request's file outside the app, such as by a coding agent, when it has no
   * unsaved changes. */
  reloadFromDisk: () => Promise<void>;
  /** Copies a request, folder or collection next to the original, and opens a copied request. */
  duplicate: (path: string) => Promise<void>;
  /** A saved request without changes is copied on disk; otherwise the tab's request opens again in a new, unsaved tab. */
  duplicateTab: (id: string) => Promise<void>;
  /** Imports a file; `environments` when started from the Environments section, which then shows the result. */
  importFile: (into?: "environments") => Promise<void>;
  exportCollection: (path: string) => Promise<void>;
  /** Replaces the active request with a cURL command's. */
  importCurl: (command: string) => Promise<void>;
  /** A pasted cURL command with a script, waiting for the choice of whether to keep the script. */
  curlImport: CurlImport | null;
  /** Finishes that import, with the script (and adding the variables it needs) or without. */
  finishCurlImport: (keepScript: boolean) => Promise<void>;

  send: () => Promise<void>;
  cancel: () => void;
  openHistory: (entry: HistoryEntry) => Promise<void>;
  loadHistory: () => Promise<void>;
  clearHistory: () => Promise<void>;
  notify: (notice: Notice | null) => void;
}

/** A parsed cURL command with a script, and the variables the script and request need that nothing provides. */
export interface CurlImport {
  file: RequestFile;
  ignored: string[];
  script: string;
  variables: string[];
}

const snapshot = (d: Draft) => JSON.stringify({ ...toRequestFile(d), path: d.path });
const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e));

/** Whether a tab has changes worth keeping. A blank new request has none. */
export const tabDirty = (t: Pick<Tab, "draft" | "saved">) =>
  !(!t.draft.path && !t.draft.url.trim()) && snapshot(t.draft) !== t.saved;

const blankTab = (): Tab => {
  const draft = newDraft();
  return { id: crypto.randomUUID(), draft, saved: snapshot(draft), response: null, error: null, sending: null, preview: false, kept: [], compare: null };
};

// The selected environment is remembered per workspace, on this machine only.
const envKey = (root: string) => `tuma.environment:${root}`;
function loadEnvironment(root: string): string | null {
  try {
    return localStorage.getItem(envKey(root));
  } catch {
    return null;
  }
}
function storeEnvironment(root: string, name: string | null) {
  try {
    if (name) localStorage.setItem(envKey(root), name);
    else localStorage.removeItem(envKey(root));
  } catch {
    // Not being remembered is fine.
  }
}

// Auto-save is a setting of this machine, like the theme.
const AUTO_SAVE_KEY = "tuma.autoSave";
function loadAutoSave(): boolean {
  try {
    return localStorage.getItem(AUTO_SAVE_KEY) === "on";
  } catch {
    return false;
  }
}
function storeAutoSave(on: boolean) {
  try {
    localStorage.setItem(AUTO_SAVE_KEY, on ? "on" : "off");
  } catch {
    // Not remembered; it still applies now.
  }
}

const first = blankTab();

export const useStore = create<State>((set, get) => {
  /** Runs an action and shows its error, if any, as a notice. */
  const attempt = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (e) {
      set({ notice: { tone: "error", text: message(e) } });
    }
  };

  /** Takes a cURL command's request into the active tab, keeping where it is saved and what it is called. */
  const applyCurl = (file: RequestFile, ignored: string[], note = "") => {
    const { draft } = get();
    set({ draft: fromRequestFile(file, draft.path, draft.name), preview: false });
    const script = file.scripts?.preRequest ?? "";
    const notes = [
      ...(script
        ? [
            /^\/\/ (Collection|Folder) .* pre-request script$/m.test(script)
              ? "Its pre-request scripts are in the Scripts tab, the collection's and folders' too: delete those if the request already inherits them here."
              : "Its pre-request script is in the Scripts tab.",
          ]
        : []),
      ...(note ? [note] : []),
      ...(ignored.length ? [`Ignored: ${ignored.join(", ")}`] : []),
    ];
    if (notes.length) set({ notice: { tone: "info", text: `Imported the cURL command. ${notes.join(" ")}` } });
  };

  /** Adds the variables an environment does not have yet, without values; returns those added. */
  const addEmptyVariables = async (environment: string, names: string[]) => {
    const variables = await api.environmentRead(environment);
    const added = names.filter((name) => !variables.some((v) => v.name === name));
    if (added.length) {
      await api.environmentWrite(environment, [
        ...variables,
        ...added.map((name) => ({ name, value: "", secret: false, enabled: true })),
      ]);
    }
    return added;
  };

  const ask_ = (text: string) =>
    ask(text, { title: "Unsaved changes", kind: "warning", okLabel: "Discard", cancelLabel: "Keep editing" });

  /** The active tab as it is now. */
  const current = (): Tab => {
    const s = get();
    return {
      id: s.activeTab,
      draft: s.draft,
      saved: s.saved,
      response: s.response,
      error: s.error,
      sending: s.sending,
      preview: s.preview,
      kept: s.kept,
      compare: s.compare,
    };
  };

  /** Makes `tab` the active one, storing the one that was active. */
  const activate = (tab: Tab, tabs: Tab[]) => {
    set({
      tabs,
      activeTab: tab.id,
      draft: tab.draft,
      saved: tab.saved,
      response: tab.response,
      error: tab.error,
      sending: tab.sending,
      preview: tab.preview,
      kept: tab.kept,
      compare: tab.compare,
      view: { kind: "request" },
      generation: get().generation + 1,
    });
    void get().loadScope();
  };

  /** Updates a tab, whether or not it is the active one. */
  const patchTab = (id: string, patch: Partial<Tab>) => {
    if (id === get().activeTab) {
      const { id: _, ...rest } = patch;
      set(rest);
    } else {
      set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
    }
  };

  /** A tab as it is now, whether or not it is the active one. */
  const tabOf = (id: string): Tab | undefined => (id === get().activeTab ? current() : get().tabs.find((t) => t.id === id));

  /** Keeps a response in its tab, to compare. */
  const keep = (id: string, response: Response, environment: string | null): Kept => {
    const entry: Kept = { id: crypto.randomUUID(), at: Date.now(), environment, response };
    patchTab(id, { kept: [...(tabOf(id)?.kept ?? []), entry].slice(-KEEP) });
    return entry;
  };

  /** Opens a draft: in the active tab when it is a preview or blank, otherwise in a new tab. */
  const openDraft = (draft: Draft, preview: boolean) => {
    const tab: Tab = { ...blankTab(), draft, saved: snapshot(draft), preview };
    const active = current();
    const reusable = (active.preview && !tabDirty(active)) || (!active.draft.path && !active.draft.url.trim());
    const tabs = get().allTabs();
    if (reusable && !active.sending) {
      activate(tab, tabs.map((t) => (t.id === active.id ? tab : t)));
    } else {
      const at = tabs.findIndex((t) => t.id === active.id);
      activate(tab, [...tabs.slice(0, at + 1), tab, ...tabs.slice(at + 1)]);
    }
  };

  /** Applies a change of path (a rename or delete) to every tab's draft. */
  const repath = (change: (path: string | null) => string | null | undefined) => {
    const fix = (t: Tab): Tab => {
      const path = change(t.draft.path);
      if (path === undefined || path === t.draft.path) return t;
      const wasClean = !tabDirty(t);
      const draft = { ...t.draft, path, name: path ? nameFromPath(path) : t.draft.name };
      // A deleted request stays open as an unsaved one.
      return { ...t, draft, saved: path && wasClean ? snapshot(draft) : path ? t.saved : "" };
    };
    const tabs = get().allTabs().map(fix);
    const active = tabs.find((t) => t.id === get().activeTab)!;
    set({ tabs, draft: active.draft, saved: active.saved });
  };

  /** Follows an item that moved or was renamed: open tabs and the folder view inside it go with it. */
  const relocate = (path: string, newPath: string) => {
    if (newPath === path) return;
    const moved = (p: string | null) =>
      p === path ? newPath : p?.startsWith(`${path}/`) ? newPath + p.slice(path.length) : p;
    repath(moved);
    const { view, expanded } = get();
    if (view.kind === "folder") set({ view: { kind: "folder", path: moved(view.path)! } });
    // Folders that were open stay open.
    set({ expanded: Object.fromEntries(Object.entries(expanded).map(([p, open]) => [moved(p)!, open])) });
  };

  const anyDirty = () => get().allTabs().some(tabDirty);
  /** Whether unsaved changes would be lost, after auto-saving what can be. */
  const anyDirtyAfterAutoSave = async () => {
    if (get().autoSave) await flushAutoSave();
    return anyDirty();
  };

  const setWorkspace = async (workspace: WorkspaceInfo | null) => {
    const environment = workspace ? loadEnvironment(workspace.root) : null;
    set({ workspace, environment, tree: [], environments: [], expanded: {} });
    await get().refresh();
    // A remembered environment that no longer exists is dropped.
    if (environment && !get().environments.includes(environment)) get().setEnvironment(null);
    void get().loadScope();
  };

  const resetTabs = () => {
    const tab = blankTab();
    activate(tab, [tab]);
  };

  return {
    workspace: null,
    tree: [],
    environments: [],
    environment: null,
    expanded: {},
    view: { kind: "request" },
    tabs: [first],
    activeTab: first.id,
    draft: first.draft,
    saved: first.saved,
    response: null,
    error: null,
    sending: null,
    preview: false,
    kept: [],
    compare: null,
    generation: 0,
    scope: [],
    savingAs: false,
    autoSave: loadAutoSave(),
    setAutoSave: (on) => {
      storeAutoSave(on);
      set({ autoSave: on });
      // Turning it on saves what is waiting.
      if (on) void flushAutoSave();
    },
    renaming: null,
    paletteOpen: false,
    creatingWorkspace: false,
    docs: null,
    cookies: null,
    snippetOpen: false,
    curlImport: null,
    history: [],
    notice: null,
    live: {},
    sockets: {},
    calls: {},
    grpcMethods: {},

    loadGrpcMethods: () =>
      attempt(async () => {
        const { draft, environment } = get();
        const services = await api.grpcDescribe(toRequestFile(draft), draft.path, environment);
        set((s) => ({ grpcMethods: { ...s.grpcMethods, [grpcKey(draft)]: services } }));
      }),

    invoke: async () => {
      const { draft, environment, activeTab } = get();
      const request = toRequestFile(draft);
      const setCall = (call: CallState) => set((s) => ({ calls: { ...s.calls, [activeTab]: call } }));
      setCall({ status: "starting", events: [] });
      // Whether the method streams requests decides when the stream ends.
      if (!get().grpcMethods[grpcKey(draft)]) await get().loadGrpcMethods();
      try {
        await api.grpcStart(activeTab, request, draft.path, environment);
        set((s) => {
          const current = s.calls[activeTab];
          return current?.status === "starting" ? { calls: { ...s.calls, [activeTab]: { ...current, status: "open" } } } : {};
        });
        const method = methodInfo(get().grpcMethods[grpcKey(draft)], draft.grpc.method);
        if (draft.raw.trim()) await api.grpcSend(activeTab, draft.raw, request, draft.path, environment);
        if (!method?.clientStreaming) await api.grpcEnd(activeTab);
      } catch (e) {
        setCall({ status: "done", events: get().calls[activeTab]?.events ?? [], error: message(e) });
        consoleLog({
          kind: "grpc",
          method: "GRPC",
          url: grpcTarget(draft.url, draft.grpc.method),
          source: draft.name,
          error: message(e),
        });
        void api.grpcCancel(activeTab);
      }
    },

    grpcSend: (json) =>
      attempt(async () => {
        const { draft, environment, activeTab } = get();
        await api.grpcSend(activeTab, json, toRequestFile(draft), draft.path, environment);
      }),

    grpcEnd: () => void api.grpcEnd(get().activeTab),
    grpcCancel: () => void api.grpcCancel(get().activeTab),

    connect: async () => {
      const { draft, environment, activeTab } = get();
      set((s) => ({ sockets: { ...s.sockets, [activeTab]: { status: "connecting", events: [] } } }));
      try {
        await api.wsConnect(activeTab, toRequestFile(draft), draft.path, environment);
        set((s) => {
          const current = s.sockets[activeTab];
          // The open event may already have come; a close may have come too.
          return current?.status === "connecting"
            ? { sockets: { ...s.sockets, [activeTab]: { ...current, status: "open" } } }
            : {};
        });
      } catch (e) {
        set((s) => ({ sockets: { ...s.sockets, [activeTab]: { status: "closed", events: [], error: message(e) } } }));
        consoleLog({ kind: "ws", method: "WS", url: draft.url, source: draft.name, error: message(e) });
      }
    },

    disconnect: () => void api.wsClose(get().activeTab),

    sendMessage: (text) =>
      attempt(async () => {
        const { draft, environment, activeTab } = get();
        await api.wsSend(activeTab, text, toRequestFile(draft), draft.path, environment);
      }),

    init: () =>
      attempt(async () => {
        await setWorkspace(await api.workspaceCurrent());
        await get().loadHistory();
      }),

    openWorkspace: () =>
      attempt(async () => {
        const root = await openDialog({ directory: true, title: "Open or create a workspace folder" });
        if (typeof root !== "string") return;
        if ((await anyDirtyAfterAutoSave()) && !(await ask_("Some open requests have unsaved changes. Discard them?"))) return;
        let workspace: WorkspaceInfo;
        try {
          workspace = await api.workspaceOpen(root);
        } catch {
          const name = root.split(/[\\/]/).filter(Boolean).pop() ?? "Workspace";
          const create = await ask(`${root} is not a Tuma workspace yet. Make it one?`, {
            title: "New workspace",
            okLabel: "Create workspace",
            cancelLabel: "Cancel",
          });
          if (!create) return;
          workspace = await api.workspaceCreate(root, name);
        }
        resetTabs();
        await setWorkspace(workspace);
      }),

    switchWorkspace: (root) =>
      attempt(async () => {
        if (root === get().workspace?.root) return;
        if ((await anyDirtyAfterAutoSave()) && !(await ask_("Some open requests have unsaved changes. Discard them?"))) return;
        const workspace = await api.workspaceOpen(root);
        resetTabs();
        await setWorkspace(workspace);
      }),

    newWorkspace: (name) =>
      attempt(async () => {
        if ((await anyDirtyAfterAutoSave()) && !(await ask_("Some open requests have unsaved changes. Discard them?"))) return;
        const workspace = await api.workspaceNew(name);
        set({ creatingWorkspace: false });
        resetTabs();
        await setWorkspace(workspace);
        set({ notice: { tone: "info", text: `Created the workspace "${workspace.name}" in ${workspace.root}.` } });
      }),

    importWorkspace: (from) =>
      attempt(async () => {
        const source =
          from === "folder"
            ? await openDialog({ directory: true, title: "Choose the workspace folder to import" })
            : await pickFile({ title: "Choose a workspace .zip to import", filters: [{ name: "Workspace", extensions: ["zip"] }] });
        if (typeof source !== "string") return;
        if ((await anyDirtyAfterAutoSave()) && !(await ask_("Some open requests have unsaved changes. Discard them?"))) return;
        const workspace = await api.workspaceImport(source);
        resetTabs();
        await setWorkspace(workspace);
        set({ notice: { tone: "info", text: `Imported "${workspace.name}" into ${workspace.root}. The original is unchanged.` } });
      }),

    exportWorkspace: () =>
      attempt(async () => {
        const workspace = get().workspace;
        if (!workspace) return;
        let count = 0;
        const file = await saveFile(
          {
            title: "Export the workspace",
            defaultPath: `${workspace.name}.zip`,
            filters: [{ name: "Workspace", extensions: ["zip"] }],
          },
          async (path) => (count = await api.workspaceExport(path)),
        );
        if (!file) return;
        set({
          notice: {
            tone: "info",
            text: `Exported ${count} files to ${file}. Secret values stay in this computer's keychain and are not in it.`,
          },
        });
      }),

    closeWorkspace: () =>
      attempt(async () => {
        if ((await anyDirtyAfterAutoSave()) && !(await ask_("Some open requests have unsaved changes. Discard them?"))) return;
        await api.workspaceClose();
        resetTabs();
        await setWorkspace(null);
      }),

    refresh: async () => {
      if (!get().workspace) return;
      const [tree, environments] = await Promise.all([api.tree(), api.environments()]);
      set({ tree, environments });
    },

    loadScope: async () => {
      const { workspace, draft, environment } = get();
      if (!workspace) {
        set({ scope: [] });
        return;
      }
      try {
        set({ scope: await api.variablesInScope(draft.path, environment) });
      } catch {
        set({ scope: [] });
      }
    },

    setEnvironment: (environment) => {
      const root = get().workspace?.root;
      if (root) storeEnvironment(root, environment);
      set({ environment });
      void get().loadScope();
    },

    toggle: (path, open) =>
      set((s) => ({ expanded: { ...s.expanded, [path]: open ?? !s.expanded[path] } })),

    update: (patch) => set((s) => ({ draft: { ...s.draft, ...patch }, preview: false })),

    // The URL and the params table edit the same query string. Disabled rows exist only in the table, so they are kept.
    setUrl: (url) =>
      set((s) => ({
        draft: { ...s.draft, url, params: [...parseQuery(url), ...s.draft.params.filter((p) => !p.enabled)] },
        preview: false,
      })),
    setParams: (params) =>
      set((s) => ({ draft: { ...s.draft, params, url: withQuery(s.draft.url, params) }, preview: false })),

    isDirty: () => tabDirty(get()),

    allTabs: () => {
      const active = current();
      return get().tabs.map((t) => (t.id === active.id ? active : t));
    },

    newTab: () => {
      const tab = blankTab();
      const tabs = get().allTabs();
      const at = tabs.findIndex((t) => t.id === get().activeTab);
      activate(tab, [...tabs.slice(0, at + 1), tab, ...tabs.slice(at + 1)]);
    },

    openUrl: (url) => {
      get().newTab();
      get().setUrl(url);
    },

    switchTab: (id) => {
      if (id === get().activeTab) {
        set({ view: { kind: "request" } });
        return;
      }
      const tabs = get().allTabs();
      const tab = tabs.find((t) => t.id === id);
      if (tab) activate(tab, tabs);
    },

    closeTab: (id) =>
      attempt(async () => {
        const tabs = get().allTabs();
        const index = tabs.findIndex((t) => t.id === id);
        const tab = tabs[index];
        if (!tab) return;
        if (get().autoSave && tab.draft.path) await autoSaveTab(id);
        if (tabDirty(get().allTabs().find((t) => t.id === id) ?? tab) && !(await ask_(`"${tab.draft.name}" has unsaved changes. Discard them?`))) return;
        if (tab.sending) void api.cancelRequest(tab.sending);
        if (get().sockets[id]?.status === "open") void api.wsClose(id);
        if (get().calls[id]?.status === "open") void api.grpcCancel(id);
        const rest = tabs.filter((t) => t.id !== id);
        if (rest.length === 0) {
          resetTabs();
        } else if (id === get().activeTab) {
          activate(rest[Math.min(index, rest.length - 1)], rest);
        } else {
          set({ tabs: rest });
        }
      }),

    cycleTab: (step) => {
      const tabs = get().allTabs();
      const index = tabs.findIndex((t) => t.id === get().activeTab);
      const next = tabs[(index + step + tabs.length) % tabs.length];
      if (next) activate(next, tabs);
    },

    pin: () => set({ preview: false }),

    openRequest: (path) =>
      attempt(async () => {
        const open = get().allTabs().find((t) => t.draft.path === path);
        if (open) {
          get().switchTab(open.id);
          return;
        }
        openDraft(fromRequestFile(await api.requestRead(path), path, nameFromPath(path)), true);
      }),

    openFolder: async (path) => set({ view: { kind: "folder", path } }),

    openVariables: async (environment) => set({ view: { kind: "variables", environment } }),
    addEnvironment: () =>
      attempt(async () => {
        const name = await api.environmentCreate("New environment");
        await get().refresh();
        get().setEnvironment(name);
        await get().openVariables(name);
      }),

    save: () =>
      attempt(async () => {
        const { draft, workspace } = get();
        if (!workspace) {
          set({ notice: { tone: "info", text: "Open a workspace folder to save requests." } });
          return;
        }
        if (!draft.path) {
          set({ savingAs: true });
          return;
        }
        await api.requestWrite(draft.path, toRequestFile(draft));
        set({ saved: snapshot(draft), preview: false });
        await get().refresh();
      }),

    saveAs: (parent, name) =>
      attempt(async () => {
        const { draft } = get();
        const path = await api.requestCreate(parent, name, toRequestFile(draft));
        const saved = { ...draft, path, name: nameFromPath(path) };
        set({ draft: saved, saved: snapshot(saved), savingAs: false, preview: false });
        get().toggle(parent, true);
        await get().refresh();
        void get().loadScope();
      }),

    addRequest: (parent) =>
      attempt(async () => {
        const draft = newDraft();
        const path = await api.requestCreate(parent, "New request", toRequestFile(draft));
        get().toggle(parent, true);
        await get().refresh();
        openDraft({ ...draft, path, name: nameFromPath(path) }, false);
        set({ renaming: path });
      }),

    addFolder: (parent) =>
      attempt(async () => {
        const path = await api.folderCreate(parent, parent ? "New folder" : "New collection");
        if (parent) get().toggle(parent, true);
        await get().refresh();
        set({ renaming: path });
      }),

    rename: (path, name) =>
      attempt(async () => {
        set({ renaming: null });
        relocate(path, await api.itemRename(path, name));
        await get().refresh();
      }),

    move: (path, parent, before) =>
      attempt(async () => {
        const newPath = await api.itemMove(path, parent, before);
        relocate(path, newPath);
        if (parent) get().toggle(parent, true);
        await get().refresh();
        if (newPath !== path) void get().loadScope();
      }),

    reloadFromDisk: async () => {
      const { draft, saved, activeTab, view } = get();
      if (!draft.path || view.kind !== "request" || snapshot(draft) !== saved) return;
      let file: RequestFile;
      try {
        file = await api.requestRead(draft.path);
      } catch {
        return;
      }
      const fresh = fromRequestFile(file, draft.path, draft.name);
      // Still the same tab, still no edits, and the file really changed.
      const now = get();
      if (now.activeTab !== activeTab || now.draft.path !== draft.path || snapshot(now.draft) !== saved) return;
      if (snapshot(fresh) === saved) return;
      set({ draft: fresh, saved: snapshot(fresh), generation: now.generation + 1, notice: { tone: "info", text: `"${draft.name}" changed on disk (by your agent?) and was reloaded.` } });
    },

    duplicate: (path) =>
      attempt(async () => {
        const copy = await api.itemDuplicate(path);
        await get().refresh();
        if (copy.endsWith(".yaml")) await get().openRequest(copy);
        else get().toggle(copy, true);
      }),

    duplicateTab: (id) =>
      attempt(async () => {
        const tab = get().allTabs().find((t) => t.id === id);
        if (!tab) return;
        if (tab.draft.path && !tabDirty(tab)) return get().duplicate(tab.draft.path);
        openDraft({ ...tab.draft, path: null, name: `${tab.draft.name} copy` }, false);
      }),

    remove: (node) =>
      attempt(async () => {
        const what = node.kind === "request" ? "request" : `${node.kind} and everything in it`;
        const ok = await ask(`Delete the ${what}? "${node.name}" will be removed from disk.`, {
          title: "Delete",
          kind: "warning",
          okLabel: "Delete",
          cancelLabel: "Cancel",
        });
        if (!ok) return;
        await api.itemDelete(node.path);
        const inside = (p: string | null) => p === node.path || !!p?.startsWith(`${node.path}/`);
        repath((p) => (inside(p) ? null : undefined));
        const { view } = get();
        if (view.kind === "folder" && inside(view.path)) set({ view: { kind: "request" } });
        await get().refresh();
      }),

    importFile: (into) =>
      attempt(async () => {
        if (!get().workspace) {
          set({
            creatingWorkspace: true,
            notice: { tone: "info", text: "Imports go into a workspace. Create one first, then import again." },
          });
          return;
        }
        const file = await pickFile({
          title:
            into === "environments"
              ? "Import environments: a Postman, Insomnia or Bruno export, or a JSON file of names and values"
              : "Import: Postman, Insomnia or Bruno exports, OpenAPI or Swagger, HAR, or a JSON environment",
          filters: [
            { name: "Postman, Insomnia, Bruno, OpenAPI, HAR or JSON", extensions: ["json", "yaml", "yml", "har"] },
            { name: "Any file", extensions: ["*"] },
          ],
        });
        if (typeof file !== "string") return;
        const result = await api.importFile(file);
        await get().refresh();
        const list = (kind: string, names: string[]) =>
          names.length ? `${names.length === 1 ? kind : `${kind}s`} ${names.map((n) => `"${n}"`).join(", ")}` : "";
        const what =
          result.kind === "collection"
            ? `collection "${result.path}"`
            : result.kind === "environment"
              ? `environment "${result.name}"`
              : result.kind === "several"
                ? [list("collection", result.collections), list("environment", result.environments)]
                    .filter(Boolean)
                    .join(" and ")
                : "global variables";
        if (result.kind === "collection") get().toggle(result.path, true);
        if (result.kind === "several") result.collections.forEach((c) => get().toggle(c, true));
        // From the Environments section: open what was imported there.
        if (into === "environments") {
          const environment =
            result.kind === "environment" ? result.name : result.kind === "several" ? result.environments[0] : undefined;
          if (environment) await get().openVariables(environment);
          else if (result.kind === "globals") await get().openVariables(null);
        }
        set({
          notice: {
            tone: "info",
            text: result.warnings.length
              ? `Imported ${what}. Some things could not be carried over:`
              : `Imported ${what}.`,
            details: result.warnings,
          },
        });
      }),

    exportCollection: (path) =>
      attempt(async () => {
        const file = await saveFile(
          {
            title: "Export as a Postman collection",
            defaultPath: `${path}.postman_collection.json`,
            filters: [{ name: "Postman collection", extensions: ["json"] }],
          },
          (target) => api.exportPostman(path, target),
        );
        if (!file) return;
        set({ notice: { tone: "info", text: `Exported "${path}" to ${file}.` } });
      }),

    importCurl: (command) =>
      attempt(async () => {
        const [file, ignored] = await api.parseCurl(command);
        const script = file.scripts?.preRequest ?? "";
        if (!script) return applyCurl(file, ignored);
        const { draft, environment, workspace } = get();
        const scope = workspace ? await api.variablesInScope(draft.path, environment) : [];
        set({ curlImport: { file, ignored, script, variables: neededVariables(file, scope) } });
      }),

    finishCurlImport: (keepScript) =>
      attempt(async () => {
        const { curlImport, environment } = get();
        if (!curlImport) return;
        set({ curlImport: null });
        const { file, ignored, variables } = curlImport;
        if (!keepScript) return applyCurl({ ...file, scripts: { ...file.scripts, preRequest: "" } }, ignored);
        const added = environment && variables.length ? await addEmptyVariables(environment, variables) : [];
        applyCurl(file, ignored, added.length ? `Added ${added.join(", ")} to ${environment} with empty values.` : "");
        if (added.length) await get().loadScope();
      }),

    send: async () => {
      const { draft, sending, environment, activeTab } = get();
      if (sending || !draft.url.trim()) return;
      if (isWebSocket(draft.url)) {
        if (get().sockets[activeTab]?.status !== "open") await get().connect();
        return;
      }
      if (isGrpc(draft.url)) {
        if (get().calls[activeTab]?.status !== "open") await get().invoke();
        return;
      }
      const id = crypto.randomUUID();
      set({ sending: id, error: null, view: { kind: "request" }, preview: false });
      const started = Date.now();
      try {
        const response = await api.sendRequest(id, toRequestFile(draft), draft.path, environment);
        patchTab(activeTab, { response, error: null });
        keep(activeTab, response, environment);
        logResponse(draft, response, started);
      } catch (e) {
        const error = e as RequestError;
        patchTab(activeTab, { response: null, error });
        if (error.kind !== "cancelled") logFailure(draft, error, started);
      } finally {
        patchTab(activeTab, { sending: null });
        set((s) => {
          const { [id]: _, ...live } = s.live;
          return { live };
        });
        void get().loadHistory();
      }
    },

    setCompare: (compare) => set({ compare }),

    compareEnvironments: async (environments) => {
      const { draft, sending, activeTab } = get();
      if (sending || !draft.url.trim() || isWebSocket(draft.url) || isGrpc(draft.url)) return;
      const kept: Kept[] = [];
      const failed: string[] = [];
      set({ view: { kind: "request" }, preview: false, compare: { a: null, b: null } });
      for (const environment of environments) {
        const id = crypto.randomUUID();
        patchTab(activeTab, { sending: id });
        const started = Date.now();
        try {
          const response = await api.sendRequest(id, toRequestFile(draft), draft.path, environment);
          patchTab(activeTab, { response, error: null });
          kept.push(keep(activeTab, response, environment));
          logResponse(draft, response, started);
        } catch (e) {
          const error = e as RequestError;
          if (error.kind === "cancelled") break;
          failed.push(`${environment ?? "No environment"}: ${error.message}`);
          logFailure(draft, error, started);
        } finally {
          patchTab(activeTab, { sending: null });
          set((s) => {
            const { [id]: _, ...live } = s.live;
            return { live };
          });
        }
      }
      // The first two that came back; the others are a pick away.
      if (kept.length >= 2) patchTab(activeTab, { compare: { a: kept[0].id, b: kept[1].id } });
      if (failed.length) {
        set({
          notice: {
            tone: "error",
            text: `Not every environment answered${kept.length < 2 ? ", so there is nothing to compare" : ""}.`,
            details: failed,
          },
        });
      }
      void get().loadHistory();
    },

    cancel: () => {
      const id = get().sending;
      if (id) void api.cancelRequest(id);
    },

    openHistory: (entry) =>
      attempt(async () => {
        // History keeps the request as sent; it opens unsaved, so saving it does not overwrite the original.
        openDraft(fromRequestFile(entry.request, null, "Untitled"), false);
      }),

    loadHistory: async () => set({ history: await api.historyList() }),

    clearHistory: async () => {
      await api.historyClear();
      set({ history: [] });
    },

    notify: (notice) => set({ notice }),
  };
});

// Auto-save: a request is written a moment after its last change, from whichever tab it is in by then. Writes for one
// tab run one after another. Requests never saved have no file yet, so they wait for Save.
const AUTO_SAVE_DELAY = 700;
const autoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const autoSaveWrites = new Map<string, Promise<void>>();

function autoSaveTab(id: string): Promise<void> {
  const timer = autoSaveTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    autoSaveTimers.delete(id);
  }
  const write = (autoSaveWrites.get(id) ?? Promise.resolve()).then(async () => {
    const s = useStore.getState();
    if (!s.autoSave || !s.workspace) return;
    const tab = s.allTabs().find((t) => t.id === id);
    // A deleted request's tab loses its path, so it is never written back.
    if (!tab?.draft.path || !tabDirty(tab)) return;
    const written = snapshot(tab.draft);
    try {
      await api.requestWrite(tab.draft.path, toRequestFile(tab.draft));
    } catch (e) {
      useStore.setState({ notice: { tone: "error", text: `Couldn't auto-save "${tab.draft.name}": ${message(e)}` } });
      return;
    }
    // The tab may have become active, or stopped being, while writing.
    if (useStore.getState().activeTab === id) useStore.setState({ saved: written, preview: false });
    else
      useStore.setState((now) => ({
        tabs: now.tabs.map((t) => (t.id === id ? { ...t, saved: written, preview: false } : t)),
      }));
    await useStore.getState().refresh();
  });
  autoSaveWrites.set(id, write);
  return write;
}

/** Saves every open request with unsaved changes that has a file, now. */
function flushAutoSave(): Promise<void> {
  return Promise.all(
    useStore
      .getState()
      .allTabs()
      .filter((t) => t.draft.path && tabDirty(t))
      .map((t) => autoSaveTab(t.id)),
  ).then(() => undefined);
}

useStore.subscribe((s, prev) => {
  if (!s.autoSave || s.draft === prev.draft) return;
  const id = s.activeTab;
  clearTimeout(autoSaveTimers.get(id));
  autoSaveTimers.set(
    id,
    setTimeout(() => void autoSaveTab(id), AUTO_SAVE_DELAY),
  );
});

/** Adds to the console, counting it as unseen when the console is closed. */
export const consoleLog = (entry: Parameters<typeof log>[0]) => log(entry, useLayout.getState().consoleOpen);

/** A gRPC call's address and method, such as grpc://host:50051 shop.v1.Shop/Get. */
export const grpcTarget = (url: string, method: string | null | undefined) =>
  method ? `${url.replace(/\/+$/, "")} ${method}` : url;

/** The body as written in the editor, for the console; files and forms are described rather than shown. */
function draftBody(draft: Draft): string | undefined {
  // JSON goes out without its comments.
  if (draft.bodyMode === "json") return stripJsonc(draft.raw) || undefined;
  if (isTextMode(draft.bodyMode) || draft.bodyMode === "graphql") return draft.raw || undefined;
  if (draft.bodyMode === "form") return draft.form.filter((r) => r.enabled && r.name).map((r) => `${r.name}=${r.value}`).join("&");
  if (draft.bodyMode === "multipart") {
    return draft.parts.filter((p) => p.enabled && p.name).map((p) => `${p.name}: ${p.file ? `file ${p.value}` : p.value}`).join("\n");
  }
  if (draft.bodyMode === "file") return draft.filePath ? `(the file ${draft.filePath})` : undefined;
  return undefined;
}

function logResponse(draft: Draft, response: Response, started: number) {
  consoleLog({
    at: started,
    kind: "http",
    method: response.sent.method,
    url: response.sent.url,
    status: response.status,
    reason: response.reason,
    timeMs: response.timing.total,
    size: response.size,
    source: draft.name,
    network: {
      httpVersion: response.version,
      remoteAddress: response.remoteAddr,
      encodedSize: response.encodedSize,
      timing: response.timing,
    },
    // As it went out: encrypted fields encrypted, script changes made.
    request: { headers: response.sent.headers, body: response.sentBody ?? draftBody(draft), bodySize: response.sent.bodySize },
    response: {
      headers: response.headers,
      body: response.bodyBase64 ? "(binary data)" : response.events ? `(${response.events.length} events)` : cut(response.body),
      redirects: response.redirects,
    },
    logs: response.console,
    scriptErrors: response.scriptErrors,
  });
}

function logFailure(draft: Draft, error: RequestError, started: number) {
  consoleLog({
    at: started,
    kind: "http",
    method: draft.method,
    url: draft.url,
    timeMs: Date.now() - started,
    source: draft.name,
    error: error.kind === "skipped" ? `Not sent: ${error.message}` : error.message,
    request: { headers: [], body: draftBody(draft) },
    logs: error.console ?? [],
    scriptErrors: error.scriptErrors ?? [],
  });
}

/** Collections and folders, flattened with their depth, for pickers. */
export function folders(tree: TreeNode[], depth = 0): { path: string; name: string; depth: number }[] {
  return tree.flatMap((n) =>
    n.kind === "request" ? [] : [{ path: n.path, name: n.name, depth }, ...folders(n.children ?? [], depth + 1)],
  );
}

/** Every saved request, for search. */
export function requests(tree: TreeNode[]): TreeNode[] {
  return tree.flatMap((n) => (n.kind === "request" ? [n] : requests(n.children ?? [])));
}

/** The cache key of a gRPC request's methods: where they come from. */
export const grpcKey = (d: Draft) => `${d.url.trim()}|${(d.grpc.protos ?? []).join(",")}`;

/** A method's description, by its package.Service/Method path. */
export const methodInfo = (services: ServiceInfo[] | undefined, path: string) =>
  services?.flatMap((s) => s.methods).find((m) => m.path === path);
