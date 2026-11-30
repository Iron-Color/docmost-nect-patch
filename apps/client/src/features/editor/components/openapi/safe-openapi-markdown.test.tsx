import { describe, expect, it } from "vitest";
import { sanitizeOpenApiMarkdown } from "./safe-openapi-markdown";

describe("OpenAPI description rendering", () => {
  it("keeps text formatting and ordinary explicit links", () => {
    const html = sanitizeOpenApiMarkdown(
      "**Required** field. [Guide](https://example.invalid/guide)",
    );
    expect(html).toContain("<strong>Required</strong>");
    expect(html).toContain('href="https://example.invalid/guide"');
  });

  it("does not render resource-loading elements or executable attributes", () => {
    const html = sanitizeOpenApiMarkdown(
      '![Diagram](https://example.invalid/diagram.png)\n\n<img src="https://example.invalid/diagram.png"><iframe title="Preview"></iframe>\n\n<p style="color: red">Description</p>',
    );
    const element = document.createElement("div");
    element.innerHTML = html;
    expect(
      element.querySelector("img,iframe,style,script,svg,[src],[style]"),
    ).toBeNull();
    expect(element.textContent).toContain("Description");
  });
});
