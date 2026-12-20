import type { Board } from "./model.ts";
import type { StudioResult } from "./studio.ts";

export type Benchmark = {
  id: string;
  turns: string[];
  initial?: Board;
  // The optional model lets offline tests score local or fixture results; live benchmarks use the default Nexus model.
  assess(results: StudioResult[], model?: string): Record<string, boolean>;
};
