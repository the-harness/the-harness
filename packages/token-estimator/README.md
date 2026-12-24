```ts
interface TokenSample {
  readonly content: readonly ContentBlock[];
  readonly tokens: number;
}
interface TokenObservation {
  readonly modelId: ModelId;
  readonly delta?: TokenSample;
  readonly output?: TokenSample;
}
class TokenEstimatorService {
  observe(observation: TokenObservation): void;
  estimate(content: readonly ContentBlock[], modelId: ModelId): number;
}
```
