import type { Uri } from "./uri.ts";

export class TabInputText {
  constructor(readonly uri: Uri) {
  }
}

export class TabInputTextDiff {
  constructor(readonly original: Uri, readonly modified: Uri) {
  }
}

export class TabInputTextMultiDiff {
  constructor(readonly textDiffs: readonly TabInputTextDiff[]) {
  }
}

export class TabInputNotebook {
  constructor(readonly uri: Uri, readonly notebookType: string) {
  }
}

export class TabInputNotebookDiff {
  constructor(readonly original: Uri, readonly modified: Uri, readonly notebookType: string) {
  }
}

export class TabInputCustom {
  constructor(readonly uri: Uri, readonly viewType: string) {
  }
}

export class TabInputWebview {
  constructor(readonly viewType: string) {
  }
}

export class TabInputTerminal {}
