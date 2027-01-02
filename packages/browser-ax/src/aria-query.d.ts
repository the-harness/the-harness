declare module "aria-query" {
  export interface AriaRoleDefinition {
    readonly abstract?: boolean;
    readonly nameFrom?: readonly string[];
  }
  export const roles: ReadonlyMap<string, AriaRoleDefinition>;
}
