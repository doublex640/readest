// LOCAL CUSTOMIZATION (not upstream): one AI lane for the multi-role passes.
//
// A local model (LM Studio, Ollama) serves one request at a time; a whole-book
// scan saturating it makes every other AI button feel broken — the click sits in
// a queue for minutes, then times out. So a foreground pass (「AI 识别」,
// 「分配音色」, 「清洗」) takes the lane and the background scan yields at the next
// section boundary, resuming when the foreground work is done.

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let foregroundDepth = 0;

export const beginForegroundAi = (): void => {
  foregroundDepth += 1;
};

export const endForegroundAi = (): void => {
  foregroundDepth = Math.max(0, foregroundDepth - 1);
};

export const foregroundAiRunning = (): boolean => foregroundDepth > 0;

/** Wait until no foreground pass is running. Returns false when cancelled. */
export const waitForForegroundAi = async (options?: {
  signal?: AbortSignal;
  pollMs?: number;
}): Promise<boolean> => {
  const pollMs = options?.pollMs ?? 400;
  while (foregroundAiRunning()) {
    if (options?.signal?.aborted) return false;
    await sleep(pollMs);
  }
  return !options?.signal?.aborted;
};

/** Wrap a foreground AI pass so the background scan stands down while it runs. */
export const withForegroundAi = async <T>(run: () => Promise<T>): Promise<T> => {
  beginForegroundAi();
  try {
    return await run();
  } finally {
    endForegroundAi();
  }
};
