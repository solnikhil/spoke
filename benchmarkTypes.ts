import type { Board } from "./model.ts";
import type { StudioResult } from "./studio.ts";

export type Benchmark = {
  id: string;
  turns: string[];
  initial?: Board;
  assess(results: StudioResult[]): Record<string, boolean>;
};
