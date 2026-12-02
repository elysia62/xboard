import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";

/** Start from the subscriber's visible dashboard action and follow its issued URL through the same Worker. */
export async function openQuickSubscription(
  page: Page,
  origin: string,
): Promise<URL> {
  await page.goto(origin);
  const info = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/user/getSubscribe" &&
      response.status() === 200,
  );
  await page.getByRole("button", { name: /一键订阅/ }).click();
  await expect(
    page.getByRole("button", { name: "复制订阅地址", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "高级订阅", exact: true }),
  ).toHaveCount(0);
  const payload = await (await info).json();
  const url = new URL(payload.data.subscribe_url);
  assert.equal(url.origin, origin);
  return url;
}

export async function deliveredSubscription(
  page: Page,
  url: URL,
  params: Record<string, string> = {},
  status = 200,
) {
  const target = new URL(url);
  for (const [key, value] of Object.entries(params))
    target.searchParams.set(key, value);
  const response = await page.request.get(target.href);
  assert.equal(
    response.status(),
    status,
    "user subscription " + (params.flag ?? ""),
  );
  return response;
}
