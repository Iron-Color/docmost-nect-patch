import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { MemoryRouter } from "react-router-dom";
import ShareAccessGate from "./share-access-gate";
import { getShareAccess, unlockShare } from "../services/share-service";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../services/share-service", () => ({
  getShareAccess: vi.fn(),
  unlockShare: vi.fn(),
  startDiscordShareAccess: vi.fn(),
}));
vi.mock("@/components/ui/error-404", () => ({
  Error404: () => <div>Not found</div>,
}));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: vi.fn().mockImplementation(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
});
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as any;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function show(shareId = "test-link") {
  return render(
    <MantineProvider env="test">
      <MemoryRouter initialEntries={[`/share/${shareId}`]}>
        <ShareAccessGate shareId={shareId}>
          <div>Private page body</div>
        </ShareAccessGate>
      </MemoryRouter>
    </MantineProvider>,
  );
}

describe("page share access gate", () => {
  it("does not mount content while waiting for access or when password is required", async () => {
    vi.mocked(getShareAccess).mockResolvedValue({
      mode: "password",
      authorized: false,
      shareId: "test-link",
    });
    show();
    expect(screen.queryByText("Private page body")).toBeNull();
    await screen.findByText("Restricted shared page");
    expect(screen.queryByText("Private page body")).toBeNull();
  });

  it("unlocks the required ancestor and rechecks the original link before displaying content", async () => {
    vi.mocked(getShareAccess)
      .mockResolvedValueOnce({
        mode: "password",
        authorized: false,
        shareId: "ancestor",
      })
      .mockResolvedValue({
        mode: "password",
        authorized: true,
        shareId: "test-link",
      });
    vi.mocked(unlockShare).mockResolvedValue({
      mode: "password",
      authorized: true,
      shareId: "ancestor",
    });
    show();
    fireEvent.change(await screen.findByLabelText("Password"), {
      target: { value: "test-only-password" },
    });
    fireEvent.click(screen.getByText("Unlock page"));
    await screen.findByText("Private page body");
    expect(unlockShare).toHaveBeenCalledWith("ancestor", "test-only-password");
    expect(getShareAccess).toHaveBeenCalledWith("test-link");
  });

  it("fails closed on an unsuccessful access request", async () => {
    vi.mocked(getShareAccess).mockRejectedValue(new Error("Denied"));
    show();
    await waitFor(() => expect(screen.queryByText("Not found")).not.toBeNull());
    expect(screen.queryByText("Private page body")).toBeNull();
  });
});
