import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";
import type { TrajectorySnapshot } from "./types.ts";

export const TrajectoryStreamContract = defineStreamContract("trajectory", {
  subscribe: stream.channel(z.void(), z.custom<TrajectorySnapshot>()),
});
