import { AccessPrincipal } from "@harness/access";
import type { FieldKey } from "@harness/variants";
import { MessageMeta } from "./message.ts";

export const messagePrincipalField: FieldKey<MessageMeta, AccessPrincipal> =
  MessageMeta.defineField("core:llm:principal", AccessPrincipal.schema());
