import { z } from "./validation";
const id = z.number().int().positive().max(2147483647);
const templateFormat = z.enum(["clash", "sing_box", "surge", "stash"]);
const templateRevision = z
  .number()
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER - 1);
const metadata = {
  id: id.optional(),
  revision: templateRevision.optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((value) => !/[\x00-\x1f\x7f]/.test(value), "Invalid template name"),
  format: templateFormat,
};
const objectInput = z
  .strictObject({ ...metadata, content: z.record(z.string(), z.unknown()) })
  .refine((value) => value.id === undefined || value.revision !== undefined, {
    message: "Updating a template requires revision",
    path: ["revision"],
  });

export const templateSourceSyntax = z.enum(["json", "yaml", "ini"]);
export type TemplateSourceSyntax = z.infer<typeof templateSourceSyntax>;
const sourceInput = z
  .strictObject({
    ...metadata,
    syntax: templateSourceSyntax,
    source: z
      .string()
      .min(1)
      .max(65536)
      .refine(
        (value) => new TextEncoder().encode(value).length <= 65536,
        "Template exceeds 64 KiB",
      ),
  })
  .superRefine((value, context) => {
    if (value.id !== undefined && value.revision === undefined)
      context.addIssue({
        code: "custom",
        path: ["revision"],
        message: "Updating a template requires revision",
      });
    if (value.syntax === "yaml" && !["clash", "stash"].includes(value.format))
      context.addIssue({
        code: "custom",
        path: ["syntax"],
        message: "YAML input is supported only for Clash/Mihomo and Stash",
      });
    if (value.syntax === "ini" && value.format !== "surge")
      context.addIssue({
        code: "custom",
        path: ["syntax"],
        message: "INI input is supported only for Surge",
      });
  });
/** Native text is mutually exclusive with the established JSON-object payload. */
export const nativeSubscriptionTemplateInput = z.union([
  objectInput,
  sourceInput,
]);
