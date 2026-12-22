import { isRecord } from "./parse.ts";

const RPC_UNAVAILABLE = "rpc.unavailable";

// A new chat's first read can arrive while the server is still loading the location's plugins.
// Three spaced retries cover that startup window without polling while idle.
export const RPC_UNAVAILABLE_RETRY_DELAYS_MS: ReadonlyArray<number> = [200, 500, 1_000];

export function isRpcUnavailable(error: unknown): boolean {
  return isRecord(error) && error["type"] === RPC_UNAVAILABLE;
}

type Wait = (ms: number) => Promise<void>;
const sleep: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function retryRpcUnavailable<T>(
  call: () => Promise<T>,
  options: { delaysMs?: ReadonlyArray<number>; wait?: Wait } = {},
): Promise<T> {
  const delays = options.delaysMs ?? RPC_UNAVAILABLE_RETRY_DELAYS_MS;
  const wait = options.wait ?? sleep;
  let attempt = 0;

  while (true) {
    try {
      return await call();
    } catch (error) {
      const delay = delays[attempt];
      if (!isRpcUnavailable(error) || delay === undefined) {
        throw error;
      }
      attempt += 1;
      await wait(delay);
    }
  }
}
