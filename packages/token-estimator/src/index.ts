import { onServiceInit, optionalInject } from "@harness/di";
import type { ContentBlock } from "@harness/llm";
import type { ModelId } from "@harness/model";
import { SqliteService } from "@harness/sqlite";
import { extractContent } from "./content.ts";
import { OnlineTokenEstimator } from "./onlineEstimator.ts";
import { tokenEstimatorModelsTable } from "./schema.ts";

export interface TokenSample {
  readonly content: readonly ContentBlock[];
  readonly tokens: number;
}

export interface TokenObservation {
  readonly modelId: ModelId;
  readonly delta?: TokenSample;
  readonly output?: TokenSample;
}

export class TokenEstimatorService {
  private readonly sqlite: SqliteService | undefined;
  private readonly estimator = new OnlineTokenEstimator();

  constructor(options?: { readonly persist?: boolean }) {
    this.sqlite = options?.persist === false ? undefined : optionalInject(SqliteService);
    if (this.sqlite) {
      const sqlite = this.sqlite;
      onServiceInit(async () => {
        await sqlite.ensureTable(tokenEstimatorModelsTable);
        const rows = await sqlite.read<{
          readonly model_id: ModelId;
          readonly state: string;
        }>("SELECT model_id, state FROM token_estimator_models");
        for (const row of rows) {
          this.estimator.loadModel(row.model_id, row.state);
        }
      });
    }
  }

  private persist(modelId: ModelId): void {
    if (!this.sqlite) return;
    const serialized = this.estimator.getSerializedState(modelId);
    if (serialized === undefined) return;
    this.sqlite.write(
      `INSERT INTO token_estimator_models (model_id, state) VALUES (?, ?)
       ON CONFLICT(model_id) DO UPDATE SET state = excluded.state`,
      modelId,
      serialized,
    );
  }

  observe(observation: TokenObservation): void {
    const { modelId } = observation;
    let dirty = false;

    if (observation.delta !== undefined) {
      const extracted = extractContent(observation.delta.content);
      if (
        !extracted.hasMedia &&
        this.estimator.observeChannelB(
          modelId,
          extracted.textFeatures,
          observation.delta.tokens,
        )
      ) {
        dirty = true;
      }
    }

    if (observation.output !== undefined) {
      const extracted = extractContent(observation.output.content);
      if (
        !extracted.hasMedia &&
        this.estimator.observeChannelA(
          modelId,
          extracted.textFeatures,
          observation.output.tokens,
        )
      ) {
        dirty = true;
      }
    }

    if (dirty) {
      this.persist(modelId);
    }
  }

  estimate(content: readonly ContentBlock[], modelId: ModelId): number {
    const extracted = extractContent(content);
    return (
      this.estimator.estimateFeatures(extracted.textFeatures, modelId) + extracted.mediaTokens
    );
  }
}
