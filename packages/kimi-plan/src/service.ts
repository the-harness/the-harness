import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Context, ContextState } from "@harness/context";
import { CwdService } from "@harness/cwd";
import { inject, optionalInject } from "@harness/di";
import { SyncedValueHost } from "@harness/state-sync";
import { computed, watch, type ComputedRef } from "reactivity";
import { z } from "zod";

const KimiPlanPersistedSchema = z.object({
  active: z.boolean(),
  id: z.string().optional(),
  wasActive: z.boolean(),
});

type KimiPlanPersistedState = z.infer<typeof KimiPlanPersistedSchema>;

export const KimiPlanStateField = ContextState.defineField(
  "kimi:plan:state",
  KimiPlanPersistedSchema,
);

export interface KimiPlanOptions {
  readonly planDir?: string;
}

function resolveCanonical(filePath: string): string {
  const abs = resolve(filePath);
  if (existsSync(abs)) {
    try {
      return realpathSync(abs);
    } catch {
      return abs;
    }
  }
  const parent = dirname(abs);
  if (existsSync(parent)) {
    try {
      return join(realpathSync(parent), abs.slice(parent.length + 1));
    } catch {
      return abs;
    }
  }
  return abs;
}

export class KimiPlanService {
  private readonly context = inject(Context);
  private readonly cwdService = optionalInject(CwdService);
  private readonly customPlanDir: string | undefined;

  readonly active = new SyncedValueHost<boolean>(false);
  readonly planId: ComputedRef<string | undefined> = computed(
    () => this.context.state.get(KimiPlanStateField)?.id,
  );

  constructor(options: KimiPlanOptions = {}) {
    this.customPlanDir = options.planDir;
    watch(
      () => this.context.state.get(KimiPlanStateField)?.active ?? false,
      (active) => {
        this.active.value = active;
      },
      { immediate: true, flush: "sync" },
    );
  }

  private get cwd(): string {
    return this.cwdService?.cwd ?? process.cwd();
  }

  private get currentState(): KimiPlanPersistedState {
    return this.context.state.get(KimiPlanStateField) ?? { active: false, wasActive: false };
  }

  get planFilePath(): string | undefined {
    const id = this.planId.value;
    if (!id) return undefined;
    const baseDir = this.customPlanDir ?? join(this.cwd, ".kimi", "plans");
    return join(baseDir, `${id}.md`);
  }

  enter(): void {
    const cur = this.currentState;
    const id = cur.id ?? crypto.randomUUID().slice(0, 8);
    this.context.state.set(KimiPlanStateField, {
      active: true,
      id,
      wasActive: cur.wasActive,
    });
  }

  exit(): void {
    const cur = this.currentState;
    if (!cur.active) return;
    this.context.state.set(KimiPlanStateField, {
      active: false,
      ...(cur.id !== undefined ? { id: cur.id } : {}),
      wasActive: cur.wasActive,
    });
  }

  clear(): void {
    const filePath = this.planFilePath;
    if (!filePath || !existsSync(filePath)) return;
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, "", "utf8");
  }

  readPlanContent(): string {
    const filePath = this.planFilePath;
    if (!filePath || !existsSync(filePath)) return "";
    return readFileSync(filePath, "utf8");
  }

  isPlanFile(targetPath: string): boolean {
    const planPath = this.planFilePath;
    if (!planPath) return false;
    const resolvedTarget = isAbsolute(targetPath) ? targetPath : resolve(this.cwd, targetPath);
    return resolveCanonical(resolvedTarget) === resolveCanonical(planPath);
  }

  executeSlashCommand(args?: string): void {
    const arg = (args ?? "").trim().toLowerCase();
    if (arg === "clear") {
      this.clear();
      return;
    }
    if (arg === "on") {
      this.enter();
      return;
    }
    if (arg === "off") {
      this.exit();
      return;
    }
    if (this.active.value) {
      this.exit();
    } else {
      this.enter();
    }
  }

  consumeReminder(): string | undefined {
    const cur = this.currentState;
    const isActive = cur.active;
    if (!isActive && cur.wasActive) {
      this.context.state.set(KimiPlanStateField, {
        active: false,
        ...(cur.id !== undefined ? { id: cur.id } : {}),
        wasActive: false,
      });
      return "Plan mode has exited. You may now proceed with implementation.";
    }
    if (!isActive) return undefined;

    const isEnter = !cur.wasActive;
    if (isEnter) {
      this.context.state.set(KimiPlanStateField, {
        active: true,
        ...(cur.id !== undefined ? { id: cur.id } : {}),
        wasActive: true,
      });
    }

    const planPath = this.planFilePath ?? "(plan file)";
    if (isEnter) {
      const hasContent = this.readPlanContent().trim().length > 0;
      const actionLine = hasContent
        ? `A plan already exists at ${planPath}. Review and update it as needed using Write or Edit.`
        : `Write your complete implementation plan to ${planPath} using Write or Edit.`;
      return [
        "Plan mode is active. You are in a read-only planning phase until the user approves your plan.",
        "Explore the codebase using read-only tools (Read, Glob, Grep, WebSearch, FetchURL). Do not modify repository files or run mutating commands.",
        actionLine,
        "When your plan is ready, call ExitPlanMode (do not paste the full plan as plain text or ask for approval in prose).",
      ].join("\n");
    }

    return `Plan mode is active. Update ${planPath} if needed and call ExitPlanMode when ready; do not edit non-plan files.`;
  }
}
