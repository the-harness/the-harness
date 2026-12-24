# Write a Harness plugin

Create a folder on the Harness host with these three files to add a weather tool and its chat card. [Weather API](https://github.com/chubin/wttr.in#one-line-output)

`package.json`

```json
{
  "name": "weather",
  "version": "0.1.0",
  "type": "module",
  "exports": {
    ".": "./server.ts",
    "./web": "./web.ts"
  }
}
```

The root export runs on the server. Harness Web bundles the optional `./web` export and its imports on activation in both modes.

`server.ts` registers the tool.

```ts
import { inject, optionalInject } from "@harness/di";
import { TextBlock } from "@harness/llm";
import { SessionManager } from "@harness/session-manager";
import { AgentManager } from "@harness/subagent";
import { functionTool, ToolCallService } from "@harness/tool-call";
import { z } from "zod";

export function setup(): void {
  const weather = functionTool({
    name: "get_weather",
    description: "Get the current weather for a city.",
    parameters: z.object({
      city: z.string(),
    }),
    async execute({ city }, { signal }) {
      const url = `https://wttr.in/${encodeURIComponent(city)}?format=3`;
      const response = await fetch(url, { signal });
      if (!response.ok) {
        throw new Error(`Weather lookup failed (${response.status})`);
      }
      const summary = (await response.text()).trim();
      return [TextBlock.create({ text: summary })];
    },
  });

  inject(SessionManager).useSessionSetup(() => {
    inject(AgentManager).hooks.setup.use((_, next) => {
      next();
      optionalInject(ToolCallService)?.useTool(weather);
    });
  });
}
```

## Add a tool card

In `web.ts`, use `ChatToolCallSlot` to render `get_weather` calls and delegate other tools to the next renderer. If you bundle the entry, keep `vue` and `@harness/ui-chat` external.

```ts
import { h } from "vue";
import { ChatToolCallSlot } from "@harness/ui-chat";

export function setup(): void {
  ChatToolCallSlot.use(({ tool }, { slots }) => {
    if (tool.name !== "get_weather") return slots.default?.();
    const title = tool.status === "error" ? "Weather lookup failed" : "Weather";
    const pending = tool.status === "running";
    const output = tool.output ?? (pending ? "Checking weather…" : "");
    return h("section", { "aria-label": title }, [
      h("strong", title),
      h("div", output),
    ]);
  });
}
```

Sign in as an owner, then select the folder under **Extensions → … → Install from Folder…**. Ask Pi or Codex to use `get_weather` for Beijing and expand the tool calls to see the card. **Reload** picks up source edits. **Disable** restores the generic card for past calls.
