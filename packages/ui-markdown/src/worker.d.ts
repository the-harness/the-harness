declare module "*?worker&type=module" {
  const workerConstructor: { new (): Worker };
  export default workerConstructor;
}
