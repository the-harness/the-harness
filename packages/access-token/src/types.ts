import { AccessGrant, AccessPrincipal } from "@harness/access";
import type { Branded } from "@harness/brand";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

export type AccessTokenId = Branded<"AccessTokenId">;

export const AccessTokenIdSchema = z.string().regex(/^[A-Za-z0-9]{12}$/) as unknown as z.ZodType<
  AccessTokenId,
  AccessTokenId
>;

@variant("core:access-token:principal")
export class AccessTokenPrincipal extends AccessPrincipal.withFields({
  tokenId: z.custom<AccessTokenId>((v) => typeof v === "string"),
  name: z.string(),
}) {

  override equals(other: AccessPrincipal): boolean {
    return (
      other instanceof AccessTokenPrincipal &&
      !ExtensibleVariants.isFallback(other) &&
      !ExtensibleVariants.isFallback(this) &&
      this.tokenId === other.tokenId
    );
  }
}

export interface AccessTokenSummary {
  readonly id: AccessTokenId;
  readonly name: string;
  readonly tokenPrefix: string;
  readonly grants: readonly AccessGrant[];
  readonly createdAt: number;
  readonly lastUsedAt?: number;
}

export const AccessTokenSummarySchema: z.ZodType<AccessTokenSummary> = z.object({
  id: AccessTokenIdSchema,
  name: z.string().min(1),
  tokenPrefix: z.string().min(1),
  grants: z.array(AccessGrant.schema()).readonly(),
  createdAt: z.number().int().nonnegative(),
  lastUsedAt: z.number().int().nonnegative().optional(),
});

export interface CreateAccessTokenInput {
  readonly name: string;
  readonly grants: readonly AccessGrant[];
}

export const CreateAccessTokenInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  grants: z.array(AccessGrant.schema()).min(1).readonly(),
});

export interface CreatedAccessToken {
  readonly summary: AccessTokenSummary;
  readonly token: string;
}

export const CreatedAccessTokenSchema = z.object({
  summary: AccessTokenSummarySchema,
  token: z.string().regex(/^htk_[A-Za-z0-9]{12}_[A-Za-z0-9_-]{43}$/),
});
