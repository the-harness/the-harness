```ts
class DirectTransportClient extends TransportClient {
  constructor(server: ServerTransport, defaultMeta?: TransportMeta); // Dispatches directly to server routes in-process with optional default request metadata
}
```
