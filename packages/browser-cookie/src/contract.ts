import { z } from "zod";

export const CookieSameSiteSchema = z.enum(["Strict", "Lax", "None"]);
export type CookieSameSite = z.infer<typeof CookieSameSiteSchema>;

export const CookieRecordSchema = z.object({
  name: z.string().min(1),
  value: z.string(),
  domain: z.string().min(1),
  hostOnly: z.boolean(),
  path: z.string().startsWith("/"),
  expiresAt: z.number().nullable(),
  secure: z.boolean(),
  httpOnly: z.boolean(),
  sameSite: CookieSameSiteSchema,
  partitionTag: z.string().regex(/^t-[0-9a-f]{16}$/).optional(),
  updatedAt: z.number(),
});
export type CookieRecord = z.infer<typeof CookieRecordSchema>;

export type CookieImportRecord = Omit<CookieRecord, "updatedAt"> & {
  readonly updatedAt?: number;
};

export const ClientCookieSyncRecordSchema = z.object({
  name: z.string().min(1),
  value: z.string(),
  domain: z.string().min(1),
  hostOnly: z.boolean(),
  path: z.string().startsWith("/"),
  expiresAt: z.number().nullable(),
});
export type ClientCookieSyncRecord = z.infer<typeof ClientCookieSyncRecordSchema>;

export interface CookieRequestContext {
  readonly partitionTag?: string;
  readonly isTopLevelNavigation?: boolean;
  readonly siteOrigin?: string;
  readonly method?: string;
}

export const CookieJarStatsSchema = z.object({
  total: z.number().int().nonnegative(),
  domainCount: z.number().int().nonnegative(),
  domains: z
    .array(
      z.object({
        domain: z.string(),
        count: z.number().int().nonnegative(),
      }),
    )
    .readonly(),
});
export type CookieJarStats = z.infer<typeof CookieJarStatsSchema>;
