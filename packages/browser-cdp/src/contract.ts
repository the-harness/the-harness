import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";

export const BrowserCdpTabStateSchema = z.object({
  id: z.string(),
  url: z.string(),
  title: z.string(),
  loading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
});

export type BrowserCdpTabState = z.infer<typeof BrowserCdpTabStateSchema>;

export const BrowserCdpScreencastFrameSchema = z.object({
  sessionId: z.string(),
  mimeType: z.enum(["image/png", "image/jpeg"]).optional(),
  data: z.string(),
  width: z.number(),
  height: z.number(),
  timestamp: z.number(),
});

export type BrowserCdpScreencastFrame = z.infer<typeof BrowserCdpScreencastFrameSchema>;

export const BrowserCdpInputEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mouse"),
    action: z.enum(["move", "down", "up"]),
    x: z.number(),
    y: z.number(),
    button: z.enum(["left", "middle", "right"]).optional(),
    clickCount: z.number().int().positive().optional(),
    buttons: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("wheel"),
    x: z.number(),
    y: z.number(),
    deltaX: z.number(),
    deltaY: z.number(),
  }),
  z.object({
    type: z.literal("key"),
    action: z.enum(["down", "up", "char"]),
    key: z.string(),
    code: z.string().optional(),
    text: z.string().optional(),
    modifiers: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("text"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("resize"),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    deviceScaleFactor: z.number().min(1).max(4).optional(),
  }),
]);

export type BrowserCdpInputEvent = z.infer<typeof BrowserCdpInputEventSchema>;

const jsonOnly = { binaryInput: false, binaryOutput: false } as const;

export const BrowserCdpRpcContract = defineRpcContract("browser-cdp", {
  listTabs: rpc.call(z.void(), z.array(BrowserCdpTabStateSchema), jsonOnly),
  openTab: rpc.call(
    z.object({
      url: z.string().optional(),
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
      deviceScaleFactor: z.number().min(1).max(4).optional(),
    }),
    BrowserCdpTabStateSchema,
    jsonOnly,
  ),
  closeTab: rpc.call(z.object({ sessionId: z.string().min(1) }), z.void(), jsonOnly),
  navigate: rpc.call(
    z.object({
      sessionId: z.string().min(1),
      url: z.string(),
      width: z.number().int().positive().optional(),
      height: z.number().int().positive().optional(),
      deviceScaleFactor: z.number().min(1).max(4).optional(),
    }),
    z.void(),
    jsonOnly,
  ),
  goBack: rpc.call(z.object({ sessionId: z.string().min(1) }), z.void(), jsonOnly),
  goForward: rpc.call(z.object({ sessionId: z.string().min(1) }), z.void(), jsonOnly),
  reload: rpc.call(z.object({ sessionId: z.string().min(1) }), z.void(), jsonOnly),
  sendInput: rpc.call(
    z.object({ sessionId: z.string().min(1), event: BrowserCdpInputEventSchema }),
    z.void(),
    jsonOnly,
  ),
});

export const BrowserCdpStreamContract = defineStreamContract("browser-cdp", {
  frames: stream.channel(
    z.object({ sessionId: z.string().min(1) }),
    BrowserCdpScreencastFrameSchema,
    { binaryInput: false } as const,
  ),
  tabs: stream.channel(z.void(), z.array(BrowserCdpTabStateSchema), { binaryInput: false } as const),
});
