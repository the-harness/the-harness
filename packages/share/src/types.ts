import { AccessGrant, AccessPrincipal } from "@harness/access";
import type { Branded } from "@harness/brand";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

export type ShareId = Branded<"ShareId">;

export const ShareIdSchema = z.string().regex(/^[A-Za-z0-9]{16}$/) as unknown as z.ZodType<
  ShareId,
  ShareId
>;

@variant("core:share:principal")
export class ShareAccessPrincipal extends AccessPrincipal.withFields({
  shareId: z.custom<ShareId>((v) => typeof v === "string"),
}) {

  override equals(other: AccessPrincipal): boolean {
    return (
      other instanceof ShareAccessPrincipal &&
      !ExtensibleVariants.isFallback(this) &&
      !ExtensibleVariants.isFallback(other) &&
      this.shareId === other.shareId
    );
  }
}

export interface ShareRecord {
  readonly id: ShareId;
  readonly label?: string;
  readonly grants: readonly AccessGrant[];
  readonly createdAt: number;
}

const LabelSchema = z.string().trim().max(200);

export const ShareRecordSchema: z.ZodType<ShareRecord> = z.object({
  id: ShareIdSchema,
  label: z.string().optional(),
  grants: z.array(AccessGrant.schema()).readonly(),
  createdAt: z.number().int().nonnegative(),
});

export interface CreateShareInput {
  readonly label?: string;
  readonly grants: readonly AccessGrant[];
}

export const CreateShareInputSchema: z.ZodType<CreateShareInput> = z.object({
  label: LabelSchema.optional(),
  grants: z.array(AccessGrant.schema()).min(1).readonly(),
});

export interface CreatedShare {
  readonly share: ShareRecord;
  readonly secret: string;
}

export const CreatedShareSchema: z.ZodType<CreatedShare> = z.object({
  share: ShareRecordSchema,
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export interface UpdateShareInput {
  readonly id: ShareId;
  readonly label?: string;
  readonly grants?: readonly AccessGrant[];
}

export const UpdateShareInputSchema: z.ZodType<UpdateShareInput> = z.object({
  id: ShareIdSchema,
  label: LabelSchema.optional(),
  grants: z.array(AccessGrant.schema()).min(1).readonly().optional(),
});
