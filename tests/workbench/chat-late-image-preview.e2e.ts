import { parseJsonFrame } from "../helpers/transport-frames.ts";
import { expect, test } from "./fixtures.ts";
import { chatAuditOptions, evidence, mount } from "./chat-audit.helpers.ts";

test.setTimeout(120_000);
test.use(chatAuditOptions);

test("an open transcript image preview follows late attachment reads without changing the selected image",async({page}) => {
  const replies=new Map<string,()=>void>();
  await page.routeWebSocket(url => url.pathname==="/api/transport/ws",socket => {
    const server=socket.connectToServer();const requests=new Map<string,string>();
    socket.onMessage(message => {const frame=parseJsonFrame(message);if(frame.type==="request" && frame.route==="rpc:images.read")requests.set(frame.id,frame.body.id);server.send(message);});
    server.onMessage(message => {const frame=parseJsonFrame(message);const id=requests.get(frame.id);if(frame.type==="response" && id){requests.delete(frame.id);replies.set(id,()=>socket.send(message));}else socket.send(message);});
  });
  const [first,second]=await mount(page,"",true);
  await expect.poll(()=>replies.size).toBe(2);
  replies.get(second!)!();
  await page.getByRole("button",{name:"Preview second.png",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Image preview"});
  replies.get(first!)!();
  await expect(page.getByRole("button",{name:"Preview first.png",exact:true})).toBeVisible();
  await expect(dialog.locator("img")).toHaveAttribute("alt","second.png");
  await evidence(page,"late-image");
  await expect(dialog.getByRole("button",{name:"Previous image",exact:true})).toBeVisible();
  await dialog.getByRole("button",{name:"Previous image",exact:true}).click();
  await expect(dialog.locator("img")).toHaveAttribute("alt","first.png");
  await expect(dialog.locator("img")).toHaveJSProperty("naturalWidth",160);
});
