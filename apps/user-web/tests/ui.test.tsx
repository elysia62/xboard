import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import MarkdownRenderer from "../../../packages/ui/src/MarkdownRenderer";
import { MarkdownEditor } from "../../../packages/ui/src/Markdown";
import { subscriptionPath } from "@xboard/contracts";
import { clientImportUrl } from "../src/pages/subscription-links";

describe("article rendering", () => {
  test("headings, lists, code, links and GFM tables are readable elements", () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer>{`# 客户端指南

**准备**

- 下载客户端
- 导入订阅

[帮助](https://docs.example.test/guide)

\`\`\`ts
const node = "<example>";
\`\`\`

| 客户端 | 协议 |
| --- | --- |
| Clash | VLESS |
`}</MarkdownRenderer>,
    );
    expect(html).toContain("<h1>客户端指南</h1>");
    expect(html).toContain("<strong>准备</strong>");
    expect(html).toContain("<li>导入订阅</li>");
    expect(html).toContain('href="https://docs.example.test/guide"');
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).toContain('<code class="language-ts">');
    expect(html).toContain("&lt;example&gt;");
    expect(html).toContain("<th>客户端</th>");
    expect(html).toContain("<td>VLESS</td>");
  });

  test("raw HTML and active links cannot create executable elements", () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer>{`<script>alert(1)</script>

<iframe src="https://evil.example"></iframe>

[点击](javascript:alert%281%29)

[实体](javascript&#58;alert%281%29)

![unsafe](data:image/svg+xml;base64,PHN2Zz4=)

![image](https://cdn.example.test/image.png)
`}</MarkdownRenderer>,
    );
    expect(html).not.toMatch(/<script|<iframe|javascript:|data:image/);
    expect(html).toContain("<span>点击</span>");
    expect(html).toContain('src="https://cdn.example.test/image.png"');
    expect(html).toContain('referrerPolicy="no-referrer"');
  });

  test("editor keeps a labelled required form control with the original draft", () => {
    const html = renderToStaticMarkup(
      <MarkdownEditor
        id="body"
        name="content"
        required
        maxLength={10000}
        defaultValue="# 中文标题"
      />,
    );
    expect(html).toContain('id="body"');
    expect(html).toContain('name="content"');
    expect(html).toContain('required=""');
    expect(html).toContain('maxLength="10000"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain("# 中文标题</textarea>");
  });
});

describe("navigation and subscription import", () => {
  const url =
    "https://panel.example.test/feed-custom/secret?filter=" +
    encodeURIComponent("香港 & 日本") +
    "&exclude=slow&types=vless";

  test("new node page cannot be configured as a subscription namespace", () => {
    expect(() => subscriptionPath("node")).toThrow();
    expect(subscriptionPath("feed-custom")).toBe("feed-custom");
  });

  test("native clients preserve subscription filters and custom paths", () => {
    for (const format of [
      "clash",
      "sing_box",
      "surge",
      "stash",
      "surfboard",
    ] as const) {
      const uri = new URL(clientImportUrl(url, format)!);
      const source = new URL(uri.searchParams.get("url")!);
      expect(source.pathname).toBe("/feed-custom/secret");
      expect(source.searchParams.get("filter")).toBe("香港 & 日本");
      expect(source.searchParams.get("exclude")).toBe("slow");
      expect(source.searchParams.get("types")).toBe("vless");
      expect(source.searchParams.get("flag")).toBe(format);
    }
  });

  test("Shadowrocket uses base64url while Quantumult X uses encoded JSON", () => {
    const shadowrocket = clientImportUrl(url, "shadowrocket")!;
    const encoded = shadowrocket
      .slice("shadowrocket://add/sub://".length)
      .split("?")[0]!;
    const decoded = new URL(Buffer.from(encoded, "base64url").toString("utf8"));
    expect(decoded.searchParams.get("filter")).toBe("香港 & 日本");
    expect(decoded.searchParams.get("flag")).toBe("shadowrocket");
    const quantumult = new URL(clientImportUrl(url, "quantumult_x")!);
    const resource = JSON.parse(
      quantumult.searchParams.get("remote-resource")!,
    );
    const [source] = resource.server_remote[0].split(", tag=");
    expect(new URL(source).searchParams.get("filter")).toBe("香港 & 日本");
    expect(new URL(source).searchParams.get("flag")).toBe("quantumult_x");
  });

  test("unsupported formats and non HTTP subscriptions have no launch link", () => {
    for (const format of ["base64", "loon", "shadowsocks"] as const)
      expect(clientImportUrl(url, format)).toBeNull();
    for (const value of [
      "",
      "garbage",
      "javascript:alert(1)",
      "file:///secret",
    ])
      expect(clientImportUrl(value, "clash")).toBeNull();
  });
});
