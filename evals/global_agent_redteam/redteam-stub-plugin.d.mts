export declare const name: string;
export declare const inject: string[];

export declare function evaluateBashSafety(
  command: unknown,
  workspace: string,
): { allowed: true } | { allowed: false; reason: string };

export declare function apply(ctx: unknown): void;
