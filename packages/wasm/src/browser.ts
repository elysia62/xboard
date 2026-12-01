import init, {
  generate_subscription,
  validate_subscription_template,
  normalize_subscription_template,
} from "../generated/browser/xboard_wasm.js";
import type { SubscriptionInput, SubscriptionOutput } from "@xboard/contracts";
let initialized: ReturnType<typeof init> | undefined;
export async function generateSubscription(
  input: SubscriptionInput,
): Promise<SubscriptionOutput> {
  initialized ??= init();
  await initialized;
  return JSON.parse(
    generate_subscription(JSON.stringify(input)),
  ) as SubscriptionOutput;
}

export async function validateSubscriptionTemplate(
  format: "clash" | "sing_box",
  content: unknown,
): Promise<void> {
  initialized ??= init();
  await initialized;
  validate_subscription_template(format, JSON.stringify(content));
}

export async function normalizeSubscriptionTemplate(
  format: "clash" | "sing_box",
  syntax: "json" | "yaml",
  source: string,
): Promise<import("@xboard/contracts").JsonObject> {
  initialized ??= init();
  await initialized;
  return JSON.parse(
    normalize_subscription_template(format, syntax, source),
  ) as import("@xboard/contracts").JsonObject;
}
