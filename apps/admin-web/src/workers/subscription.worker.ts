import { generateSubscription } from "@xboard/wasm/browser";
import type { SubscriptionInput } from "@xboard/contracts";
self.onmessage = async (event: MessageEvent<SubscriptionInput>) => {
  try {
    self.postMessage({
      ok: true,
      result: await generateSubscription(event.data),
    });
  } catch (error) {
    self.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : "生成失败",
    });
  }
};
