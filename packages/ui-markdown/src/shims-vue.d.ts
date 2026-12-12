declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<any, any, any>;
  export default component;
}

declare module "*?worker&type=module" {
  const workerConstructor: { new (): Worker };
  export default workerConstructor;
}
