import type { StackType, CommandName } from "./stacks";

export interface CommonCommand {
  name: CommandName;
  cmd: string;
}

export interface DetectionResult {
  projectRoot: string | null;
  detectedStack: StackType | null;
  stackName: string | null;
  indicator: string | null;
  commands: CommonCommand[];
  warnings: string[];
  allIndicators: Array<{ indicator: string; stack: StackType }>;
}
