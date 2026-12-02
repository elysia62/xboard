import { z } from "./validation";
const id = z.number().int().positive().max(2147483647);
export const templateFormat = z.enum([
  "sing_box",
  "clash",
  "clashmeta",
  "stash",
  "surge",
  "surfboard",
]);
export type TemplateFormat = z.infer<typeof templateFormat>;
export const templateClients = {
  sing_box: { name: "Sing-box", syntax: "json" },
  clash: { name: "Clash", syntax: "yaml" },
  clashmeta: { name: "Clash Meta", syntax: "yaml" },
  stash: { name: "Stash", syntax: "yaml" },
  surge: { name: "Surge", syntax: "ini" },
  surfboard: { name: "Surfboard", syntax: "ini" },
} as const satisfies Record<
  TemplateFormat,
  { name: string; syntax: "json" | "yaml" | "ini" }
>;
export interface TemplateEditorValue {
  format: TemplateFormat;
  source: string;
  id: number | null;
  revision: number | null;
}
// These are the editable native forms of the built-in profiles.
const clashDefaults =
  "mixed-port: 7890\nallow-lan: false\nbind-address: 127.0.0.1\n";
const yamlGroups =
  "mode: rule\nproxies: []\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies: []\nrules:\n  - MATCH,PROXY\n";
const iniDefaults =
  "[General]\n\n[Proxy]\n$proxies\n\n[Proxy Group]\nPROXY = select, $proxy_group, DIRECT\n\n[Rule]\nFINAL,PROXY\n";
export const defaultTemplateSources: Record<TemplateFormat, string> = {
  sing_box:
    JSON.stringify(
      {
        log: { level: "warn" },
        inbounds: [
          {
            type: "mixed",
            tag: "mixed-in",
            listen: "127.0.0.1",
            listen_port: 7890,
          },
        ],
        outbounds: [
          { type: "selector", tag: "PROXY", outbounds: [] },
          { type: "direct", tag: "direct" },
        ],
        route: { final: "PROXY" },
      },
      null,
      2,
    ) + "\n",
  clash: clashDefaults + yamlGroups,
  clashmeta: clashDefaults + yamlGroups,
  stash: yamlGroups,
  surge: iniDefaults,
  surfboard: iniDefaults.replace(
    "[General]\n",
    "[General]\nloglevel = notify\n",
  ),
};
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
    if (
      value.syntax !== "json" &&
      value.syntax !== templateClients[value.format].syntax
    )
      context.addIssue({
        code: "custom",
        path: ["syntax"],
        message: "输入语法与客户端格式不匹配",
      });
  });
/** Native text is mutually exclusive with the established JSON-object payload. */
export const nativeSubscriptionTemplateInput = z.union([
  objectInput,
  sourceInput,
]);
