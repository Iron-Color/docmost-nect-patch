import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TransclusionLookupProvider,
  useTransclusionLookup,
} from "./transclusion-lookup-context";
import { lookupTransclusionForShare } from "@/features/transclusion/services/transclusion-api";

vi.mock("@/features/transclusion/services/transclusion-api", () => ({
  lookupTransclusion: vi.fn(),
  lookupTransclusionForPublicSpace: vi.fn(),
  lookupTransclusionForShare: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Viewer() {
  const { result } = useTransclusionLookup("source", "reference");
  return (
    <div>
      {result
        ? "content" in result
          ? String(result.content)
          : result.status
        : "pending"}
    </div>
  );
}

describe("public transclusion revalidation", () => {
  it("discards previously returned content when access is revoked", async () => {
    vi.mocked(lookupTransclusionForShare).mockResolvedValueOnce({
      items: [
        {
          sourcePageId: "source",
          transclusionId: "reference",
          content: "Previously authorized content",
          sourceUpdatedAt: "2026-11-30",
        },
      ],
    });
    vi.mocked(lookupTransclusionForShare).mockRejectedValue(
      new Error("Access revoked"),
    );
    render(
      <TransclusionLookupProvider shareId="shared-page">
        <Viewer />
      </TransclusionLookupProvider>,
    );
    await screen.findByText("Previously authorized content");
    fireEvent.focus(window);
    await screen.findByText("no_access");
    expect(screen.queryByText("Previously authorized content")).toBeNull();
  });
});
