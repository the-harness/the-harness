import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

export abstract class HmrShape extends ExtensibleVariants {
  get baseLabel(): string {
    return "base-v1";
  }
}

@variant("fixture:hmr-client:circle")
export class HmrCircle extends HmrShape.withFields({
  radius: z.number(),
}) {

  describe(): string {
    return `v1:${this.radius}`;
  }
}
