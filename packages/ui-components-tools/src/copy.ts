import { useCopyAction } from "@harness/ui-components-base";

export type ToolCopyHandler = (text?: string) => boolean | void | Promise<boolean | void>;

export function useToolCopy(key: () => unknown, getOnCopy: () => ToolCopyHandler | undefined) {
  const { copied, run } = useCopyAction({ key });

  function copy(text?: string): void {
    void run(async () => {
      const onCopy = getOnCopy();
      if (onCopy) return await onCopy(text);
      if (text === undefined) return false;
      await navigator.clipboard.writeText(text);
      return true;
    });
  }

  return { copied, copy };
}
