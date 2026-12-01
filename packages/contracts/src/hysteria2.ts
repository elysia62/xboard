import { z } from "./validation";

/** Public UDP endpoints, independently forwarded to one node listening port. */
export function normalizeHysteriaPorts(value: string): string {
  if (value === "") return "";
  const pieces = value.split(",");
  if (value.length > 383 || pieces.length > 32)
    throw new Error("跳跃端口最多 32 段");
  const ranges = pieces
    .map((piece) => {
      if (!/^[1-9][0-9]{0,4}(?:-[1-9][0-9]{0,4})?(?![\s\S])/.test(piece))
        throw new Error("端口格式为 443,20000-21000，不接受空格或空项");
      const [first, last = first] = piece.split("-").map(Number);
      if (first! > last! || last! > 65535)
        throw new Error("跳跃端口须为 1–65535 的升序范围");
      return [first!, last!] as const;
    })
    .sort((a, b) => a[0] - b[0]);
  if (
    ranges.some(
      (range, index) => index > 0 && range[0] <= ranges[index - 1]![1],
    )
  )
    throw new Error("跳跃端口不可重复或重叠");
  if (ranges.reduce((total, [first, last]) => total + last - first + 1, 0) < 2)
    throw new Error("端口跳跃至少需要两个不同端口");
  return ranges
    .map(([first, last]) =>
      first === last ? String(first) : `${first}-${last}`,
    )
    .join(",");
}

export const hysteriaPorts = z
  .string()
  .max(383)
  .transform((value, ctx) => {
    try {
      return normalizeHysteriaPorts(value);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message: error instanceof Error ? error.message : "跳跃端口无效",
      });
      return z.NEVER;
    }
  });
