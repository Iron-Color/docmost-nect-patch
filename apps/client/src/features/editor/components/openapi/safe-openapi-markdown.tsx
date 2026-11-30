import DOMPurify from "dompurify";
import { marked } from "marked";
import { useMemo } from "react";

// Descriptions are untrusted page content. Preserve Markdown formatting but
// never render elements that can fetch resources during page display.
export function sanitizeOpenApiMarkdown(source: string): string {
  return DOMPurify.sanitize(marked.parse(source, { async: false }), {
    ALLOWED_TAGS: [
      "p",
      "br",
      "ul",
      "ol",
      "li",
      "strong",
      "em",
      "b",
      "i",
      "del",
      "s",
      "code",
      "pre",
      "blockquote",
      "hr",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "a",
    ],
    ALLOWED_ATTR: ["href", "title"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
}

export function SafeOpenApiMarkdown({
  source,
  className,
}: {
  source?: string;
  className?: string;
}) {
  const html = useMemo(
    () => sanitizeOpenApiMarkdown(typeof source === "string" ? source : ""),
    [source],
  );
  return (
    <div
      className={className ? `markdown ${className}` : "markdown"}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
