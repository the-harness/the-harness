<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: QuickInputShell, QuickPick, Breadcrumbs, Button, IconButton
  Adaptation: Unified file and directory picker modal with live path navigation, breadcrumbs, hidden-entry toggle, and keyboard navigation in the path field and listing.
-->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useId, watch } from "vue";
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from "reka-ui";
import { Button, ContextMenu, IconButton, Notice } from "@harness/ui-components-base";
import { useScope } from "@harness/ui-di";
import type { OsFsPath } from "@harness/fs";
import type { FilePickerEntry, FilePickerListing } from "@harness/workspace-fs/file-picker-contract";
import { UiFilePickerService, type FilePickerSession, type FilePickerMenuContext } from "./service.ts";

const scope = useScope();
const picker = computed(() => scope.get(UiFilePickerService));
const session = computed(() => picker.value.activeSession.value);

const isOpen = computed({
  get: () => session.value !== null,
  set: (value: boolean) => {
    if (!value && session.value) {
      session.value.resolve(undefined);
    }
  },
});

const listing = shallowRef<FilePickerListing | null>(null);
const loading = ref(false);
const errorMessage = ref("");
const pathInput = ref("");
const editingPath = ref(true);
const includeHidden = ref(false);
const activeIndex = ref(-1);
const selectedPaths = shallowRef<readonly OsFsPath[]>([]);
const addedFolders = shallowRef<readonly OsFsPath[]>([]);
const fileName = ref("");
const filterIndex = ref(0);
const saving = ref(false);
const creatingFolder = ref(false);
const creatingFolderBusy = ref(false);
const newFolderName = ref("");

const pathInputRef = ref<HTMLInputElement>();
const nameInputRef = ref<HTMLInputElement>();
const newFolderInputRef = ref<HTMLInputElement>();
const listRef = ref<HTMLElement>();
const breadcrumbsRef = ref<HTMLElement>();
const listId = useId();
const optionId = (index: number) => `${listId}-option-${index}`;

let requestSeq = 0;
let draftTimer: ReturnType<typeof setTimeout> | undefined;
const pendingDirectory = ref<string>();
const directoryPending = computed(() => loading.value || !!pendingDirectory.value);

const currentOsPath = computed(() => listing.value?.path);
const currentPath = computed(() => listing.value?.path.path ?? "");
const homePath = computed(() => listing.value?.home.path ?? "");
const sep = computed(() => listing.value?.separator ?? "/");
const isMultiDirectory = computed(
  () => session.value?.mode === "directory" && !!session.value?.multiple,
);

function hasOsPath(list: readonly OsFsPath[], target: OsFsPath): boolean {
  return list.some((item) => item.equals(target));
}

function isPathLikeValue(value: string): boolean {
  const s = sep.value;
  return value.startsWith(s) || value.startsWith("~") || /^[A-Za-z]:[\\/]/.test(value);
}

const typedPath = computed(() => {
  const raw = pathInput.value.trim();
  if (!raw || !isPathLikeValue(raw)) return undefined;
  const committed = formatDisplayPath(currentPath.value);
  const s = sep.value;
  if (
    raw === committed ||
    raw === `${committed}${s}` ||
    raw === currentPath.value ||
    raw === `${currentPath.value}${s}`
  ) {
    return undefined;
  }
  return raw;
});
const matchedTypedRow = computed(() => {
  if (!typedPath.value || !filterFragment.value || directoryPending.value) return undefined;
  const target = filterFragment.value.toLowerCase();
  return rows.value.find(
    (row) => row.entry?.type === "directory" && row.entry.name.toLowerCase() === target,
  )?.entry;
});
const targetAddPath = computed<OsFsPath | undefined>(() =>
  isMultiDirectory.value
    ? (selectedPaths.value[0] ?? matchedTypedRow.value?.path ?? currentOsPath.value)
    : currentOsPath.value,
);
const targetAddName = computed(() =>
  targetAddPath.value ? splitFolderPath(targetAddPath.value.path).name : "",
);
const showPathInput = computed(
  () => editingPath.value || Boolean(filterFragment.value),
);
const filters = computed(() => Object.entries(session.value?.filters ?? {}));
const extensions = computed(() => filters.value[filterIndex.value]?.[1] ?? []);
const canConfirm = computed(() => {
  if (loading.value) return false;
  if (pendingDirectory.value && !(session.value?.mode === "directory" && typedPath.value)) {
    return false;
  }
  switch (session.value?.mode) {
    case "save":
      return !saving.value && !!currentPath.value && !!fileName.value.trim();
    case "directory":
      return isMultiDirectory.value
        ? addedFolders.value.length > 0 || !!typedPath.value || !!currentPath.value
        : !!typedPath.value || !!currentPath.value;
    default:
      return selectedPaths.value.length > 0;
  }
});

function matchesFilter(entry: FilePickerEntry): boolean {
  if (entry.type === "directory" || extensions.value.length === 0) return true;
  const name = entry.name.toLowerCase();
  return extensions.value.some(
    (extension) => extension === "*" || name.endsWith(`.${extension.toLowerCase()}`),
  );
}

function canSelectEntry(entry: FilePickerEntry, current: FilePickerSession): boolean {
  if (current.mode === "save") return false;
  if (current.mode === "directory") return entry.type === "directory";
  return entry.type === "directory"
    ? current.mode !== "file" && !!current.selectDirectoryRows
    : true;
}

function formatDisplayPath(fullPath: string): string {
  const home = homePath.value;
  if (home && (fullPath === home || fullPath.startsWith(`${home}${sep.value}`))) {
    return `~${fullPath.slice(home.length)}`;
  }
  return fullPath;
}

function splitFolderPath(fullPath: string): { name: string; parent: string } {
  const formatted = formatDisplayPath(fullPath);
  const s = sep.value;
  const trimmed = formatted.length > 1 && formatted.endsWith(s) ? formatted.slice(0, -1) : formatted;
  const idx = trimmed.lastIndexOf(s);
  if (idx < 0) return { name: trimmed, parent: "" };
  if (idx === 0) return { name: trimmed.slice(1) || s, parent: s };
  return { name: trimmed.slice(idx + 1), parent: trimmed.slice(0, idx) };
}

function isAddedFolder(path: OsFsPath): boolean {
  return hasOsPath(addedFolders.value, path);
}

function addFolder(path: OsFsPath | undefined) {
  if (!path || isAddedFolder(path)) return;
  const focused = document.activeElement;
  const row = focused instanceof HTMLElement && focused.closest(".fp-row-wrap");
  addedFolders.value = [...addedFolders.value, path];
  if (row) void nextTick(() => row.querySelector<HTMLElement>(".fp-row")?.focus());
}

function removeAddedFolder(path: OsFsPath) {
  const focused = document.activeElement;
  const restoreFocus = focused instanceof HTMLElement &&
    focused.closest(".fp-added-item")?.querySelector("button") === focused;
  const dialog = focused instanceof HTMLElement ? focused.closest(".fp-dialog") : undefined;
  const index = addedFolders.value.findIndex((item) => item.equals(path));
  addedFolders.value = addedFolders.value.filter((item) => !item.equals(path));
  if (!restoreFocus) return;
  void nextTick(() => {
    const buttons = dialog?.querySelectorAll<HTMLElement>(".fp-added-remove") ?? [];
    const remaining = buttons[Math.min(index, buttons.length - 1)];
    const fallback = dialog?.querySelector<HTMLElement>(
      ".fp-add-current:not(:disabled), .fp-footer button:not(:disabled)",
    );
    (remaining ?? fallback)?.focus();
  });
}

function toggleAddedFolder(path: OsFsPath) {
  if (isAddedFolder(path)) removeAddedFolder(path);
  else addFolder(path);
}

const breadcrumbs = computed(() => {
  const full = currentPath.value;
  if (!full) return [];
  const home = homePath.value;
  const s = sep.value;
  const items: { label: string; path: string }[] = [];

  if (home && (full === home || full.startsWith(`${home}${s}`))) {
    items.push({ label: "~", path: home });
    const rest = full.slice(home.length).split(s).filter(Boolean);
    let acc = home;
    for (const part of rest) {
      acc = acc.endsWith(s) ? `${acc}${part}` : `${acc}${s}${part}`;
      items.push({ label: part, path: acc });
    }
    return items;
  }

  const root = s === "\\"
    ? /^[A-Za-z]:\\/.exec(full)?.[0] ?? /^\\\\[^\\]+\\[^\\]+\\?/.exec(full)?.[0] ?? (full.startsWith(s) ? s : "")
    : full.startsWith(s) ? s : "";
  const parts = full.slice(root.length).split(s).filter(Boolean);
  if (root) items.push({ label: root, path: root });
  let acc = root;
  for (const part of parts) {
    acc = acc ? `${acc}${acc.endsWith(s) ? "" : s}${part}` : part;
    items.push({ label: part, path: acc });
  }
  return items;
});

const filterFragment = computed(() => {
  const raw = pathInput.value.trim();
  const committed = formatDisplayPath(currentPath.value);
  if (!raw || raw === committed || raw === `${committed}${sep.value}`) {
    return "";
  }
  const s = sep.value;
  const lastSep = raw.lastIndexOf(s);
  if (lastSep !== -1) {
    return raw.slice(lastSep + 1);
  }
  return raw;
});

interface RowItem {
  readonly kind: "parent" | "entry";
  readonly label: string;
  readonly entry?: FilePickerEntry;
}

const rows = computed<RowItem[]>(() => {
  const result: RowItem[] = [];
  if (listing.value?.parent && !filterFragment.value) {
    result.push({ kind: "parent", label: ".." });
  }
  const q = filterFragment.value.toLowerCase();
  for (const entry of listing.value?.entries ?? []) {
    if (!matchesFilter(entry)) continue;
    if (q && !entry.name.toLowerCase().includes(q)) continue;
    result.push({ kind: "entry", label: entry.name, entry });
  }
  return result;
});

watch(rows, (list) => {
  if (filterFragment.value) {
    activeIndex.value = list.length ? 0 : -1;
  } else if (activeIndex.value >= list.length) {
    activeIndex.value = list.length - 1;
  }
  void nextTick(revealActive);
});

watch([showPathInput, currentPath], () => nextTick(() => {
  const element = breadcrumbsRef.value;
  if (element) element.scrollLeft = element.scrollWidth;
}));

watch([listing, filterIndex], ([currentListing]) => {
  const current = session.value;
  if (!current) return;
  const allowed = new Set(
    currentListing?.entries
      .filter((entry) => matchesFilter(entry) && canSelectEntry(entry, current))
      .map((entry) => entry.path.key),
  );
  selectedPaths.value = selectedPaths.value.filter((path) => allowed.has(path.key));
});

async function loadDirectory(targetPath?: string, syncInput = true, initialName?: string) {
  clearTimeout(draftTimer);
  pendingDirectory.value = undefined;
  const currentSession = session.value;
  if (!currentSession) return false;

  const seq = ++requestSeq;
  const draft = pathInput.value;
  const isCurrentRequest = () =>
    seq === requestSeq && session.value === currentSession &&
    (pathInput.value === draft || (!listing.value && !pendingDirectory.value));
  loading.value = true;
  errorMessage.value = "";
  try {
    const res = await picker.value.list({
      path: targetPath,
      includeFiles: currentSession.mode !== "directory",
      includeHidden: includeHidden.value,
    });
    if (!isCurrentRequest()) return false;
    if (!listing.value?.path.equals(res.path)) {
      selectedPaths.value = [];
      if (!creatingFolderBusy.value) {
        creatingFolder.value = false;
        newFolderName.value = "";
      }
    }
    listing.value = res;
    if (initialName && pathInput.value === draft) {
      const initial = res.entries.find((entry) => entry.name === initialName);
      if (initial && canSelectEntry(initial, currentSession) && matchesFilter(initial))
        selectedPaths.value = [initial.path];
    }
    if (syncInput && pathInput.value === draft) {
      pathInput.value = formatDisplayPath(res.path.path);
    }
    const initialRowIndex = initialName
      ? rows.value.findIndex((row) => row.entry?.name === initialName)
      : -1;
    activeIndex.value = initialRowIndex >= 0
      ? initialRowIndex
      : filterFragment.value && res.entries.length
        ? 0
        : -1;
    if (initialRowIndex >= 0) void nextTick(revealActive);
    return true;
  } catch (err) {
    if (!isCurrentRequest()) return false;
    if (!listing.value && targetPath) {
      void loadDirectory(undefined, syncInput && pathInput.value === draft, initialName);
      return false;
    }
    errorMessage.value = err instanceof Error ? err.message : String(err);
    return false;
  } finally {
    if (seq === requestSeq && session.value === currentSession) {
      loading.value = false;
    }
  }
}

watch(
  session,
  (next) => {
    clearTimeout(draftTimer);
    pendingDirectory.value = undefined;
    listing.value = null;
    selectedPaths.value = [];
    addedFolders.value = [];
    editingPath.value = next?.mode !== "save";
    const initialPathStr = next?.initialPath ?? "";
    pathInput.value = initialPathStr;
    fileName.value = next?.initialName ?? "";
    filterIndex.value = 0;
    saving.value = false;
    creatingFolder.value = false;
    creatingFolderBusy.value = false;
    newFolderName.value = "";
    if (!next) {
      loading.value = false;
      errorMessage.value = "";
      return;
    }
    void loadDirectory(initialPathStr || undefined, true, next.initialName);
  },
  { immediate: true },
);

function focusRequestInput() {
  if (session.value?.mode === "save") {
    editingPath.value = false;
    nameInputRef.value?.focus();
    nameInputRef.value?.select();
    return;
  }
  void startEditingPath();
}

watch(session, async (next, previous) => {
  if (!next || !previous) return;
  await nextTick();
  if (session.value === next) focusRequestInput();
});

function onOpenAutoFocus(event: Event) {
  event.preventDefault();
  focusRequestInput();
}

async function startEditingPath() {
  editingPath.value = true;
  await nextTick();
  pathInputRef.value?.focus();
  pathInputRef.value?.select();
}

function onDialogKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "l") {
    event.preventDefault();
    void startEditingPath();
  }
}

watch(includeHidden, () => {
  if (session.value && currentPath.value) {
    void loadDirectory(currentPath.value, false);
  }
});

function onPathInput(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  pathInput.value = value;
  selectedPaths.value = [];
  clearTimeout(draftTimer);
  pendingDirectory.value = undefined;

  const s = sep.value;
  const trimmed = value.trim();
  if (!isPathLikeValue(trimmed)) return;

  const lastSep = trimmed.lastIndexOf(s);
  const isDriveRoot = /^[A-Za-z]:\\/.test(trimmed) && lastSep === 2;
  const dirPart = isDriveRoot ? trimmed.slice(0, 3)
    : lastSep > 0 ? trimmed.slice(0, lastSep)
    : trimmed === "~" ? "~" : s;
  if (!dirPart) return;

  if (listing.value && (dirPart === currentPath.value || dirPart === formatDisplayPath(currentPath.value))) {
    return;
  }

  pendingDirectory.value = dirPart;
  draftTimer = setTimeout(() => {
    void loadDirectory(dirPart, false);
  }, 180);
}

function moveActive(delta: number) {
  if (!rows.value.length) return;
  const index = activeIndex.value < 0
    ? delta > 0 ? 0 : rows.value.length - 1
    : (activeIndex.value + delta + rows.value.length) % rows.value.length;
  setActive(index);
}

function setActive(index: number) {
  activeIndex.value = index;
  if (isMultiDirectory.value) {
    const row = rows.value[activeIndex.value];
    selectedPaths.value = row?.entry?.type === "directory" ? [row.entry.path] : [];
  }
  void nextTick(revealActive);
}

function revealActive() {
  listRef.value
    ?.querySelector<HTMLElement>(`[data-row-index="${activeIndex.value}"]`)
    ?.scrollIntoView({ block: "nearest" });
}

function onRowKeydown(row: RowItem, index: number, event: KeyboardEvent) {
  if (directoryPending.value) return;
  void openMenu(row, event);
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === "Enter") {
    event.preventDefault();
    void activateRow(row, true);
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  if (event.key === "Home") setActive(0);
  else if (event.key === "End") setActive(rows.value.length - 1);
  else {
    activeIndex.value = index;
    moveActive(event.key === "ArrowUp" ? -1 : 1);
  }
  void nextTick(() => {
    listRef.value?.querySelector<HTMLElement>(`[data-row-index="${activeIndex.value}"]`)?.focus();
  });
}

async function activateRow(row: RowItem, restorePathFocus = false) {
  if (directoryPending.value) return;
  const entry = row.entry;
  const directory = row.kind === "parent"
    ? listing.value?.parent?.path
    : entry?.type === "directory" ? entry.path.path : undefined;
  if (directory) {
    const current = session.value;
    await loadDirectory(directory, true);
    if (restorePathFocus && session.value === current && currentPath.value === directory) {
      await startEditingPath();
    }
    return;
  }
  if (!entry) return;
  const current = session.value;
  if (!current) return;
  if (current.mode === "save") {
    fileName.value = entry.name;
    void confirmSelection();
  } else if (current.multiple) {
    if (!hasOsPath(selectedPaths.value, entry.path)) {
      selectedPaths.value = [...selectedPaths.value, entry.path];
    }
    void confirmSelection();
  } else if (canSelectEntry(entry, current)) {
    current.resolve([entry.path]);
  }
}

function onRowClick(row: RowItem, index: number) {
  if (directoryPending.value || row.kind === "parent") return;
  activeIndex.value = index;
  const entry = row.entry;
  const current = session.value;
  if (!entry || !current) return;
  if (current.mode === "save") {
    if (entry.type !== "directory") fileName.value = entry.name;
    return;
  }
  if (!canSelectEntry(entry, current)) return;
  if (isMultiDirectory.value || !current.multiple) {
    selectedPaths.value = [entry.path];
  } else if (hasOsPath(selectedPaths.value, entry.path))
    selectedPaths.value = selectedPaths.value.filter((path) => !path.equals(entry.path));
  else selectedPaths.value = [...selectedPaths.value, entry.path];
}

async function onInputKeydown(event: KeyboardEvent) {
  if (loading.value) return;
  if (event.isComposing || event.keyCode === 229) return;
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || (event.shiftKey && event.key !== "Tab")) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    moveActive(1);
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    moveActive(-1);
    return;
  }
  if (event.key === "Tab") {
    if (!event.shiftKey && pendingDirectory.value) {
      event.preventDefault();
      const draft = pathInput.value;
      const current = session.value;
      const loaded = await loadDirectory(pendingDirectory.value, false);
      if (!loaded || session.value !== current || pathInput.value !== draft) return;
    }
    const dialog = pathInputRef.value?.closest(".fp-dialog");
    if (event.shiftKey) {
      event.preventDefault();
      dialog?.querySelector<HTMLElement>(".fp-header-actions button:last-of-type")?.focus();
      return;
    }
    const row = rows.value[activeIndex.value];
    if (row?.kind === "entry" && row.entry?.type === "directory") {
      event.preventDefault();
      void loadDirectory(row.entry.path.path, true);
    } else {
      event.preventDefault();
      if (rows.value.length) {
        setActive(Math.max(0, activeIndex.value));
        await nextTick();
        listRef.value?.querySelector<HTMLElement>(`[data-row-index="${activeIndex.value}"]`)?.focus();
      } else {
        (nameInputRef.value ?? dialog?.querySelector<HTMLElement>(".fp-footer select, .fp-footer button:not(:disabled)"))?.focus();
      }
    }
    return;
  }
  if (event.key === "Backspace") {
    const input = pathInputRef.value;
    const committed = formatDisplayPath(currentPath.value);
    if (
      input &&
      pathInput.value === committed &&
      input.selectionStart === committed.length &&
      input.selectionEnd === committed.length &&
      listing.value?.parent
    ) {
      event.preventDefault();
      void loadDirectory(listing.value.parent.path, true);
    }
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    if (pendingDirectory.value) {
      const draft = pathInput.value;
      const current = session.value;
      const loaded = await loadDirectory(pendingDirectory.value, false);
      if (!loaded || session.value !== current || pathInput.value !== draft) return;
    }
    const row = rows.value[activeIndex.value];
    if (row) {
      void activateRow(row, true);
      return;
    }
    if (typedPath.value) {
      void loadDirectory(typedPath.value, true);
      return;
    }
    void confirmSelection();
  }
}

async function confirmSelection() {
  const currentSession = session.value;
  if (!currentSession || !canConfirm.value) return;
  if (currentSession.mode === "directory") {
    if (isMultiDirectory.value && addedFolders.value.length) {
      currentSession.resolve([...addedFolders.value]);
      return;
    }
    if (selectedPaths.value[0]) {
      currentSession.resolve([selectedPaths.value[0]]);
      return;
    }
    if (typedPath.value) {
      const target = typedPath.value;
      const loaded = await loadDirectory(target, true);
      if (loaded && session.value === currentSession && currentOsPath.value) {
        currentSession.resolve([currentOsPath.value]);
      }
      return;
    }
    if (currentOsPath.value) currentSession.resolve([currentOsPath.value]);
    return;
  }
  if (currentSession.mode !== "save") {
    const chosen = selectedPaths.value.length
      ? [...selectedPaths.value]
      : currentOsPath.value
        ? [currentOsPath.value]
        : undefined;
    currentSession.resolve(chosen);
    return;
  }
  const name = fileName.value.trim();
  const directory = currentPath.value;
  const filter = filterIndex.value;
  const isCurrentDraft = () =>
    session.value === currentSession &&
    currentPath.value === directory &&
    fileName.value.trim() === name &&
    filterIndex.value === filter;
  const suffix = extensions.value[0];
  const target = !name.includes(".") && suffix && suffix !== "*" ? `${name}.${suffix}` : name;
  saving.value = true;
  errorMessage.value = "";
  try {
    const { path, exists } = await picker.value.resolveSavePath(directory, target);
    if (!isCurrentDraft()) return;
    if (!exists || window.confirm(`Replace ${target}?`)) currentSession.resolve([path]);
  } catch (error) {
    if (isCurrentDraft()) {
      errorMessage.value = error instanceof Error ? error.message : String(error);
    }
  } finally {
    if (session.value === currentSession) saving.value = false;
  }
}

const contextMenu = ref<InstanceType<typeof ContextMenu>>();
const menuTarget = shallowRef<{ session: FilePickerSession; context: Pick<FilePickerMenuContext, "directory" | "path"> }>();
const menuGroups = computed(() => {
  const target = menuTarget.value;
  if (!target || target.session !== session.value || !currentOsPath.value || !target.context.directory.equals(currentOsPath.value) || directoryPending.value) return [];
  const { directory, path } = target.context;
  const index = path === undefined ? -1 : rows.value.findIndex((row) => row.entry?.path.equals(path));
  const row = rows.value[index];
  if (path !== undefined && !row) return [];
  return picker.value.menu.resolve({
    directory, path,
    directoryEntry: row?.entry?.type === "directory",
    selectable: isMultiDirectory.value
      ? row?.entry?.type === "directory"
      : !!row?.entry && canSelectEntry(row.entry, target.session),
    selected: isMultiDirectory.value
      ? path !== undefined && isAddedFolder(path)
      : path !== undefined && hasOsPath(selectedPaths.value, path),
    multiple: !!target.session.multiple,
    includeHidden: includeHidden.value,
    open: () => { if (row) activateRow(row); },
    select: () => {
      if (isMultiDirectory.value) {
        if (row?.entry?.type === "directory") toggleAddedFolder(row.entry.path);
      } else if (row) {
        onRowClick(row, index);
      }
    },
    refresh: async () => { await loadDirectory(directory.path, false); },
    toggleHidden: () => { includeHidden.value = !includeHidden.value; },
    createFolder: () => { void startCreatingFolder(); },
  });
});

async function startCreatingFolder() {
  if (!session.value || !currentPath.value || directoryPending.value || creatingFolderBusy.value) return;
  creatingFolder.value = true;
  newFolderName.value = "";
  errorMessage.value = "";
  await nextTick();
  if (listRef.value) listRef.value.scrollTop = 0;
  newFolderInputRef.value?.focus();
  newFolderInputRef.value?.select();
}

function cancelCreatingFolder() {
  if (creatingFolderBusy.value) return;
  creatingFolder.value = false;
  newFolderName.value = "";
  errorMessage.value = "";
  void startEditingPath();
}

function onNewFolderKeydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) {
    if (event.key === "Enter") event.preventDefault();
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    cancelCreatingFolder();
  }
}

async function submitNewFolder() {
  const currentSession = session.value;
  const parent = currentPath.value;
  if (!currentSession || !parent || creatingFolderBusy.value) return;
  const name = newFolderName.value.trim();
  if (!name || name === "." || name === ".." || /[/\\]/.test(name)) {
    errorMessage.value = "Invalid folder name";
    await nextTick();
    newFolderInputRef.value?.focus();
    return;
  }
  creatingFolderBusy.value = true;
  errorMessage.value = "";
  try {
    const created = await picker.value.createDirectory(parent, name);
    if (session.value !== currentSession) return;
    creatingFolder.value = false;
    newFolderName.value = "";
    const loaded = await loadDirectory(parent, true, created.name);
    if (loaded && session.value === currentSession) {
      await nextTick();
      listRef.value?.querySelector<HTMLElement>(`[data-row-index="${activeIndex.value}"]`)?.focus();
    }
  } catch (error) {
    if (session.value === currentSession) {
      errorMessage.value = error instanceof Error ? error.message : String(error);
      await nextTick();
      newFolderInputRef.value?.focus();
    }
  } finally {
    if (session.value === currentSession) creatingFolderBusy.value = false;
  }
}

function onEscapeKeyDown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) {
    event.preventDefault();
    return;
  }
  if (creatingFolder.value) {
    event.preventDefault();
    cancelCreatingFolder();
  }
}

async function openMenu(row: RowItem | undefined, event: MouseEvent | KeyboardEvent) {
  if (!session.value || !currentOsPath.value || directoryPending.value || event.defaultPrevented || (event instanceof KeyboardEvent &&
    (event.isComposing || event.keyCode === 229 ||
      (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))))) return;
  const anchor = event.currentTarget;
  if (!(anchor instanceof HTMLElement)) return;
  menuTarget.value = { session: session.value, context: { directory: currentOsPath.value, path: row?.entry?.path } };
  event.preventDefault();
  event.stopPropagation();
  await nextTick();
  contextMenu.value?.show(event instanceof MouseEvent ? event : anchor, anchor);
}
function runHeaderAction(action: { readonly run: () => void | Promise<void> }) {
  session.value?.resolve(undefined);
  void action.run();
}
</script>

<template>
  <DialogRoot v-model:open="isOpen">
    <DialogPortal>
      <DialogOverlay class="dialog-overlay" />
      <DialogContent
        class="fp-dialog"
        @open-auto-focus="onOpenAutoFocus"
        @escape-key-down="onEscapeKeyDown"
        @keydown="onDialogKeydown"
      >
        <DialogTitle class="sr-only">{{ session?.title ?? "Select" }}</DialogTitle>
        <DialogDescription class="sr-only">
          Browse directories and select a path.
        </DialogDescription>

        <header class="fp-header">
          <span class="fp-title">{{ session?.title }}</span>
          <div class="fp-header-actions">
            <IconButton
              v-for="action in session?.headerActions"
              :key="action.id"
              :icon="action.icon"
              :label="action.title"
              @click="runHeaderAction(action)"
            />
            <IconButton
              icon="i-codicon-new-folder"
              label="New Folder"
              title="New Folder"
              :disabled="directoryPending || creatingFolderBusy || !currentPath"
              @click="startCreatingFolder"
            />
            <IconButton
              :icon="includeHidden ? 'i-codicon-eye' : 'i-codicon-eye-closed'"
              :label="includeHidden ? 'Hide hidden files' : 'Show hidden files'"
              :active="includeHidden"
              :disabled="directoryPending"
              @click="includeHidden = !includeHidden"
            />
            <IconButton icon="i-codicon-close" label="Close" @click="session?.resolve(undefined)" />
          </div>
        </header>

        <div class="fp-progress-slot">
          <div v-if="loading" class="fp-progress" role="progressbar" aria-label="Loading" />
        </div>

        <div class="fp-pathbar">
          <input
            v-if="showPathInput"
            ref="pathInputRef"
            :value="pathInput"
            type="text"
            class="fp-path-input"
            role="combobox"
            aria-expanded="true"
            aria-label="Path"
            aria-autocomplete="list"
            :aria-controls="listId"
            :aria-activedescendant="!loading && rows[activeIndex] ? optionId(activeIndex) : undefined"
            placeholder="Type a path or filter..."
            spellcheck="false"
            autocomplete="off"
            @focus="editingPath = true"
            @blur="editingPath = false"
            @input="onPathInput"
            @keydown="onInputKeydown"
          />
          <div
            v-else
            class="fp-address-bar"
            @click="startEditingPath"
          >
            <nav v-if="breadcrumbs.length" ref="breadcrumbsRef" class="fp-breadcrumbs" aria-label="Path breadcrumbs">
              <template v-for="(crumb, index) in breadcrumbs" :key="crumb.path">
                <span
                  v-if="index > 0"
                  class="fp-crumb-sep i-codicon-chevron-right"
                  aria-hidden="true"
                />
                <button
                  type="button"
                  class="fp-crumb"
                  :disabled="directoryPending"
                  @click.stop="loadDirectory(crumb.path, true)"
                >
                  {{ crumb.label }}
                </button>
              </template>
            </nav>
            <span v-else class="fp-address-placeholder">{{ formatDisplayPath(currentPath) }}</span>
            <span class="spacer" />
            <IconButton
              class="fp-address-edit"
              icon="i-codicon-edit"
              label="Edit path or filter"
              title="Edit path or filter (⌘L)"
              @click.stop="startEditingPath"
            />
          </div>
        </div>

        <Notice v-if="errorMessage" severity="error" variant="banner" class="fp-error">{{
          errorMessage
        }}</Notice>

        <div
          :id="listId"
          ref="listRef"
          class="fp-list"
          tabindex="-1"
          @contextmenu="openMenu(undefined, $event)"
          @keydown="openMenu(undefined, $event)"
          role="listbox"
          aria-label="Files and folders"
          :aria-busy="loading"
          :aria-multiselectable="(session?.multiple && !isMultiDirectory) || undefined"
        >
          <form
            v-if="creatingFolder"
            class="fp-new-folder-row"
            @submit.prevent="submitNewFolder"
          >
            <span class="fp-row-icon i-codicon-folder" aria-hidden="true" />
            <input
              ref="newFolderInputRef"
              v-model="newFolderName"
              type="text"
              class="fp-new-folder-input"
              aria-label="New folder name"
              placeholder="Folder name"
              :disabled="creatingFolderBusy"
              spellcheck="false"
              autocomplete="off"
              @keydown="onNewFolderKeydown"
            />
            <IconButton
              type="submit"
              class="fp-new-folder-action"
              icon="i-codicon-check"
              label="Create folder"
              :disabled="creatingFolderBusy || !newFolderName.trim()"
            />
            <IconButton
              type="button"
              class="fp-new-folder-action"
              icon="i-codicon-close"
              label="Cancel new folder"
              :disabled="creatingFolderBusy"
              @click="cancelCreatingFolder"
            />
          </form>
          <div
            v-for="(row, index) in rows"
            :key="row.kind === 'parent' ? '..' : row.entry!.path.key"
            class="fp-row-wrap"
            :class="{
              active: index === activeIndex,
              selected: !!row.entry && hasOsPath(selectedPaths, row.entry.path),
              added: isMultiDirectory && !!row.entry && isAddedFolder(row.entry.path),
            }"
          >
            <button
              :id="optionId(index)"
              :data-row-index="index"
              :disabled="directoryPending"
              :tabindex="index === Math.max(0, activeIndex) ? 0 : -1"
              type="button"
              role="option"
              class="fp-row"
              @contextmenu="openMenu(row, $event)"
              @keydown="onRowKeydown(row, index, $event)"
              :class="{
                active: index === activeIndex,
                selected: !!row.entry && hasOsPath(selectedPaths, row.entry.path),
              }"
              :aria-selected="!!row.entry && hasOsPath(selectedPaths, row.entry.path)"
              @click="onRowClick(row, index)"
              @dblclick="activateRow(row)"
            >
              <span
                class="fp-row-icon"
                :class="
                  row.kind === 'parent'
                    ? 'i-codicon-arrow-up'
                    : row.entry?.type === 'directory'
                      ? 'i-codicon-folder'
                      : 'i-codicon-file'
                "
                aria-hidden="true"
              />
              <span class="fp-row-label">{{ row.label }}</span>
            </button>
            <IconButton
              v-if="isMultiDirectory && row.entry?.type === 'directory' && !isAddedFolder(row.entry.path)"
              class="fp-row-add"
              :disabled="directoryPending"
              :tabindex="index === activeIndex ? 0 : -1"
              icon="i-codicon-add"
              :label="`Add ${row.label}`"
              :title="`Add ${row.label}`"
              @click.stop="addFolder(row.entry.path)"
            />
            <span
              v-else-if="isMultiDirectory && row.entry?.type === 'directory'"
              class="fp-row-added i-codicon-check"
              :title="`${row.label} added`"
              aria-hidden="true"
            />
          </div>
          <p v-if="!loading && !creatingFolder && rows.length === 0" class="fp-empty">No matching entries.</p>
        </div>

        <section v-if="isMultiDirectory" class="fp-added" aria-label="Added folders">
          <div class="fp-added-header">
            <span class="fp-added-heading">Added folders</span>
            <Button
              variant="secondary"
              class="fp-add-current"
              :disabled="directoryPending || !targetAddPath || isAddedFolder(targetAddPath)"
              @click="addFolder(targetAddPath)"
            >
              <span class="i-codicon-add" aria-hidden="true" />
              <span>Add "{{ targetAddName || "current" }}"</span>
            </Button>
          </div>
          <ul v-if="addedFolders.length" class="fp-added-list">
            <li v-for="(folder, index) in addedFolders" :key="folder.key" class="fp-added-item">
              <span class="i-codicon-folder fp-added-icon" aria-hidden="true" />
              <span class="fp-added-name">{{ splitFolderPath(folder.path).name }}</span>
              <span v-if="splitFolderPath(folder.path).parent" class="fp-added-parent" :title="folder.display">
                {{ splitFolderPath(folder.path).parent }}
              </span>
              <span v-if="index === 0 && addedFolders.length > 1" class="fp-added-badge">
                primary
              </span>
              <IconButton
                class="fp-added-remove"
                icon="i-codicon-close"
                :label="`Remove ${folder.display}`"
                @click="removeAddedFolder(folder)"
              />
            </li>
          </ul>
          <p v-else class="fp-added-empty">
            Add folders one by one, or confirm to use the current folder.
          </p>
        </section>

        <form
          v-if="session?.mode === 'save'"
          class="fp-create-bar"
          @submit.prevent="confirmSelection"
          @keydown="(event) => { if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault(); }"
        >
          <input
            ref="nameInputRef"
            v-model="fileName"
            type="text"
            class="fp-path-input"
            aria-label="File name"
            placeholder="File name"
            spellcheck="false"
            autocomplete="off"
          />
        </form>
        <footer class="fp-footer">
          <span v-if="listing?.truncated" class="fp-truncated">Showing first 1000 entries</span>
          <select
            v-if="filters.length"
            v-model="filterIndex"
            class="fp-filter"
            aria-label="File type"
          >
            <option v-for="([label], index) in filters" :key="label" :value="index">
              {{ label }}
            </option>
          </select>
          <span class="spacer" />
          <Button variant="secondary" @click="session?.resolve(undefined)">Cancel</Button>
          <Button variant="primary" :disabled="!canConfirm" @click="confirmSelection">
            <span class="fp-confirm-label">
              {{ session?.confirmLabel ?? "Select" }}<template v-if="isMultiDirectory && (addedFolders.length || currentPath || typedPath)">
                ({{ addedFolders.length || 1 }})</template>
            </span>
          </Button>
        </footer>
        <ContextMenu ref="contextMenu" label="File picker actions" :groups="menuGroups"
          :on-error="(error) => { errorMessage = error instanceof Error ? error.message : String(error); }" />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.fp-dialog {
  position: fixed;
  top: 48px;
  left: 50%;
  transform: translateX(-50%);
  width: min(600px, calc(100vw - 32px));
  max-height: min(620px, calc(100dvh - 80px));
  display: flex;
  flex-direction: column;
  background: var(--raised);
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: 6px;
  box-shadow: 0 12px 32px var(--shadow);
  z-index: 2600;
  overflow: hidden;
}
.fp-header {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px 6px 12px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.fp-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  color: var(--strong);
}
.fp-header-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
}
.fp-progress-slot {
  position: relative;
  height: 0;
  flex: none;
}
.fp-progress {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  overflow: hidden;
  pointer-events: none;
  z-index: 1;
  background: color-mix(in srgb, var(--accent) 20%, transparent);
}
.fp-progress::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: -40%;
  width: 40%;
  background: var(--accent);
  animation: fp-busy 1.2s ease-in-out infinite;
}
@keyframes fp-busy {
  from { left: -40%; }
  to { left: 100%; }
}
@media (prefers-reduced-motion: reduce) {
  .fp-progress::after {
    left: 0;
    width: 100%;
    animation: none;
  }
}
.fp-pathbar {
  flex: none;
  padding: 8px 10px 6px;
}
.fp-path-input {
  width: 100%;
  height: 28px;
  padding: 4px 8px;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 12px;
  background: var(--input);
  color: var(--strong);
  border: 1px solid var(--control-border);
  border-radius: 4px;
}
.fp-path-input:focus {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}
.fp-address-bar {
  display: flex;
  align-items: center;
  min-height: 28px;
  padding: 2px 3px 2px 6px;
  background: var(--input);
  border: 1px solid var(--control-border);
  border-radius: 4px;
  cursor: text;
}
.fp-address-bar:hover {
  border-color: color-mix(in srgb, var(--control-border) 60%, var(--muted));
}
.fp-breadcrumbs {
  display: flex;
  align-items: center;
  overflow-x: auto;
  scrollbar-width: none;
  gap: 2px;
  min-width: 0;
  font-size: 12px;
  color: var(--fg);
}
.fp-breadcrumbs > * {
  flex-shrink: 0;
  white-space: nowrap;
}
.fp-address-placeholder {
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 12px;
  color: var(--muted);
  padding: 0 2px;
}
.fp-address-edit {
  width: 22px;
  height: 22px;
  padding: 3px;
  font-size: 13px;
  opacity: 0.7;
}
.fp-address-bar:hover .fp-address-edit {
  opacity: 1;
}
.fp-crumb {
  padding: 1px 5px;
  border-radius: 3px;
  line-height: 18px;
}
.fp-crumb:hover {
  background: var(--hover);
  color: var(--strong);
}
.fp-crumb-sep {
  font-size: 10px;
  color: var(--muted);
  opacity: 0.7;
}
.fp-create-bar {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  padding: 4px 10px 6px;
}
.fp-filter {
  min-width: 0;
  background: var(--input);
  border: 1px solid var(--control-border);
  color: var(--fg);
  border-radius: 3px;
  padding: 3px 6px;
}
.fp-error {
  margin: 0 10px 6px;
}
.fp-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 2px 6px 6px;
}
.fp-row-wrap {
  display: flex;
  align-items: center;
  border-radius: 3px;
}
.fp-row-wrap:hover {
  background: var(--hover);
}
.fp-row-wrap.active {
  background: var(--selected);
}
.fp-row-wrap.selected {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}
.fp-row {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 24px;
  padding: 0 8px;
  border-radius: 3px;
  text-align: left;
  font-size: 13px;
}
.fp-row.active {
  color: var(--strong);
}
.fp-row-add {
  opacity: 0;
  margin-right: 2px;
  width: 20px;
  height: 20px;
  padding: 2px;
  font-size: 14px;
}
.fp-row-wrap:hover .fp-row-add,
.fp-row-wrap:focus-within .fp-row-add,
.fp-row-wrap.active .fp-row-add {
  opacity: 1;
}
.fp-row-added {
  flex: none;
  margin-right: 5px;
  font-size: 13px;
  color: var(--muted);
}
@media (hover: none), (pointer: coarse) {
  .fp-row-add {
    opacity: 1;
  }
}
.fp-row-icon {
  font-size: 15px;
  color: var(--muted);
  flex-shrink: 0;
}
.fp-row-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fp-new-folder-row {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 2px 4px 2px 8px;
  margin-bottom: 2px;
  border-radius: 3px;
  background: var(--selected);
}
.fp-new-folder-input {
  flex: 1;
  min-width: 0;
  height: 22px;
  padding: 0 6px;
  font-size: 12px;
  background: var(--input);
  color: var(--strong);
  border: 1px solid var(--selection-border);
  border-radius: 3px;
}
.fp-new-folder-input:focus {
  outline: none;
}
.fp-new-folder-action {
  flex: none;
  width: 20px;
  height: 20px;
  padding: 2px;
  font-size: 13px;
}
.fp-empty {
  padding: 16px;
  text-align: center;
  font-size: 12px;
  color: var(--muted);
}
.fp-added {
  flex-shrink: 0;
  max-height: min(190px, 35dvh);
  min-height: 0;
  border-top: 1px solid var(--border);
  background: var(--surface);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.fp-added-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.fp-added-heading {
  font-size: 11px;
  font-weight: 600;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.fp-add-current {
  max-width: 60%;
  padding: 2px 8px;
  font-size: 12px;
  line-height: 18px;
}
.fp-add-current span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fp-added-list {
  min-height: 0;
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 112px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.fp-added-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  padding: 0 4px 0 6px;
  border-radius: 3px;
  background: var(--bg);
  border: 1px solid var(--border);
}
.fp-added-icon {
  flex: none;
  font-size: 14px;
  color: var(--accent);
}
.fp-added-name {
  flex: none;
  max-width: 42%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--strong);
  font-size: 12px;
  font-weight: 500;
}
.fp-added-parent {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 11px;
}
.fp-added-badge {
  flex: none;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--raised);
  border: 1px solid var(--border);
  color: var(--muted);
  font-size: 10px;
  line-height: 15px;
}
.fp-added-remove {
  width: 20px;
  height: 20px;
  padding: 2px;
  font-size: 13px;
}
.fp-added-empty {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.4;
}
.fp-footer {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-top: 1px solid var(--border);
  background: var(--surface);
}
.fp-footer :deep(button) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fp-confirm-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fp-footer :deep(.secondary-button) {
  flex: none;
}
.fp-truncated {
  font-size: 11px;
  color: var(--muted);
}
@media (max-height: 400px) {
  .fp-dialog {
    top: 8px;
    max-height: calc(100dvh - 16px);
  }
}
</style>
