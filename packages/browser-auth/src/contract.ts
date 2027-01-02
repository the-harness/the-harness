import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

export const BrowserKindSchema = z.enum(["chrome", "edge", "firefox"]);
export type BrowserKind = z.infer<typeof BrowserKindSchema>;

export const ChromeProfileInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  dir: z.string(),
  browser: BrowserKindSchema.optional(),
  gaiaName: z.string().nullable().optional(),
  userName: z.string().nullable().optional(),
  hasCookies: z.boolean(),
  hasPasswords: z.boolean(),
});
export type ChromeProfileInfo = z.infer<typeof ChromeProfileInfoSchema>;

export const ChromeSiteSummarySchema = z.object({
  domain: z.string(),
  cookieCount: z.number().int().nonnegative(),
  loginCount: z.number().int().nonnegative(),
  usernames: z.array(z.string()).readonly(),
});
export type ChromeSiteSummary = z.infer<typeof ChromeSiteSummarySchema>;

export const CredentialSummarySchema = z.object({
  id: z.string(),
  origin: z.string(),
  hostname: z.string(),
  username: z.string(),
});
export type CredentialSummary = z.infer<typeof CredentialSummarySchema>;

export const CredentialSecretSchema = CredentialSummarySchema.extend({
  password: z.string(),
});
export type CredentialSecret = z.infer<typeof CredentialSecretSchema>;

export const ChromeImportOptionsSchema = z.object({
  profileDir: z.string().min(1),
  password: z.string().optional(),
  domains: z.array(z.string().min(1)).readonly().optional(),
  importCookies: z.boolean().optional(),
  importPasswords: z.boolean().optional(),
});
export type ChromeImportOptions = z.infer<typeof ChromeImportOptionsSchema>;

export const ChromeImportResultSchema = z.object({
  cookiesImported: z.number().int().nonnegative(),
  passwordsImported: z.number().int().nonnegative(),
});
export type ChromeImportResult = z.infer<typeof ChromeImportResultSchema>;

export const SaveCredentialInputSchema = z.object({
  origin: z.string().min(1),
  username: z.string(),
  password: z.string(),
});
export type SaveCredentialInput = z.infer<typeof SaveCredentialInputSchema>;

export const DetectedLoginFormSchema = z.object({
  formIndex: z.number().int().nonnegative(),
  hasUsername: z.boolean(),
  hasPassword: z.boolean(),
  usernameName: z.string().nullable(),
  usernameAutocomplete: z.string().nullable(),
  passwordName: z.string().nullable(),
  action: z.string().nullable(),
  rect: z.object({
    top: z.number(),
    left: z.number(),
    width: z.number(),
    height: z.number(),
  }),
});
export type DetectedLoginForm = z.infer<typeof DetectedLoginFormSchema>;

export const BrowserAuthRpcContract = defineRpcContract("browser-auth", {
  listChromeProfiles: rpc.call(
    z.object({ baseDir: z.string().optional() }).optional(),
    z.array(ChromeProfileInfoSchema).readonly(),
  ),
  listChromeSites: rpc.call(
    z.object({ profileDir: z.string().min(1) }),
    z.array(ChromeSiteSummarySchema).readonly(),
  ),
  importFromChrome: rpc.call(ChromeImportOptionsSchema, ChromeImportResultSchema),
  listCredentials: rpc.call(
    z.object({ origin: z.string().optional() }).optional(),
    z.array(CredentialSummarySchema).readonly(),
  ),
  getCredential: rpc.call(
    z.object({ id: z.string().min(1), expectedOrigin: z.string().min(1) }),
    CredentialSecretSchema.nullable(),
  ),
  saveCredential: rpc.call(SaveCredentialInputSchema, CredentialSummarySchema),
  deleteCredential: rpc.call(z.object({ id: z.string().optional() }).optional(), z.void()),
});
