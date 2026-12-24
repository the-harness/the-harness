import { AccessPrincipal } from "@harness/access";
import type { FieldKey } from "@harness/variants";
import { SessionDigest } from "./types.ts";

export const sessionCreatorPrincipalField: FieldKey<SessionDigest, AccessPrincipal> =
  SessionDigest.defineField("core:session:creatorPrincipal", AccessPrincipal.schema());
