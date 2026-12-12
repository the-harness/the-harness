declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent;
  export default component;
}

declare module "virtual:harness-host-api" {
  export const hostApi: Readonly<Record<string, string>>;
}
