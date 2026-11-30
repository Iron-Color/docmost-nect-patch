import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageShareModal } from "./page-share-modal";
import {
  createShare,
  getShareForPage,
  updateShare,
} from "@/features/share/services/share-service";
import type { IShareForPage } from "@/features/share/types/share.types";

const mocks = vi.hoisted(() => ({
  pageRestricted: false,
  pagePermissions: false,
  spaceDisabled: false,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("@/features/page/queries/page-query", () => ({
  usePageQuery: () => ({
    data: {
      id: "page-id",
      slugId: "page-slug",
      permissions: { hasRestriction: mocks.pageRestricted },
    },
  }),
}));
vi.mock("@/features/space/queries/space-query", () => ({
  useSpaceQuery: () => ({
    data: { settings: { sharing: { disabled: mocks.spaceDisabled } } },
  }),
}));
vi.mock("@/features/user/atoms/current-user-atom", async () => {
  const { atom } = await import("jotai");
  return { workspaceAtom: atom({ settings: {} }) };
});
vi.mock("@/ee/hooks/use-feature", () => ({
  useHasFeature: () => mocks.pagePermissions,
}));
vi.mock("@/ee/hooks/use-trial", () => ({
  default: () => ({ isTrial: false }),
}));
vi.mock("@/ee/page-permission/queries/page-permission-query", () => ({
  usePageRestrictionInfoQuery: () => ({ data: {}, isLoading: false }),
}));
vi.mock("@/ee/page-permission", () => ({
  PagePermissionTab: () => <div>Internal page permissions</div>,
}));
vi.mock("@/features/share/services/share-service", () => ({
  getShareForPage: vi.fn(),
  createShare: vi.fn(),
  updateShare: vi.fn(),
  deleteShare: vi.fn(),
}));
vi.mock("@/features/space/components/multi-member-select", () => ({
  MultiMemberSelect: ({ onChange }: { onChange: (ids: string[]) => void }) => (
    <button
      type="button"
      onClick={() => onChange(["user-reader-id", "group-team-id"])}
    >
      Select test audience
    </button>
  ),
}));
vi.mock("@/lib", () => ({
  extractPageSlugId: () => "page-slug",
  getPageIcon: () => null,
}));
vi.mock("@/lib/config", () => ({
  isCloud: () => false,
  getAppUrl: () => "https://example.invalid",
}));
vi.mock("@/features/page/page.utils", () => ({
  buildPageUrl: () => "/s/test/p/page-slug",
}));

const publicShare: IShareForPage = {
  id: "share-id",
  key: "public-id",
  pageId: "page-id",
  includeSubPages: true,
  searchIndexing: true,
  creatorId: "user-id",
  spaceId: "space-id",
  workspaceId: "workspace-id",
  createdAt: "2026-11-30T00:00:00Z",
  updatedAt: "2026-11-30T00:00:00Z",
  deletedAt: null,
  level: 0,
  sharedPage: {
    id: "page-id",
    slugId: "page-slug",
    title: "Example",
    icon: null,
  },
  accessMode: "public",
};

function openShareModal(share: IShareForPage | null, readOnly = false) {
  vi.mocked(getShareForPage).mockResolvedValue(share);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData(["share-for-page", "page-id"], share);
  render(
    <QueryClientProvider client={queryClient}>
      <MantineProvider env="test">
        <MemoryRouter initialEntries={["/s/example/p/page-slug"]}>
          <Routes>
            <Route
              path="/s/:spaceSlug/p/:pageSlug"
              element={<PageShareModal readOnly={readOnly} />}
            />
          </Routes>
        </MemoryRouter>
      </MantineProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Share" }));
  fireEvent.click(screen.getByRole("tab", { name: "Publish" }));
}

async function chooseAudience(option: string) {
  fireEvent.click(
    await screen.findByRole("combobox", { name: "Who can view this link?" }),
  );
  fireEvent.click(screen.getByRole("option", { name: option }));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.pageRestricted = false;
  mocks.pagePermissions = false;
  mocks.spaceDisabled = false;
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PageShareModal publish tab", () => {
  it("changes an existing public link to password protection only after explicit save", async () => {
    openShareModal(publicShare);
    const audience = await screen.findByRole("combobox", {
      name: "Who can view this link?",
    });
    expect((audience as HTMLInputElement).value).toBe("Anyone with the link");
    await chooseAudience("Password protected");
    const password = await screen.findByLabelText("Password", { exact: true });
    fireEvent.change(password, { target: { value: "test-only-password" } });
    expect(screen.queryByText("Search engine indexing")).toBeNull();
    expect(updateShare).not.toHaveBeenCalled();
    expect(createShare).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Save share settings" }),
    );
    await waitFor(() =>
      expect(updateShare).toHaveBeenCalledWith({
        shareId: "share-id",
        accessMode: "password",
        password: "test-only-password",
        includeSubPages: true,
        searchIndexing: false,
      }),
    );
    expect(createShare).not.toHaveBeenCalled();
  });

  it("defaults a new page to password protection and never creates an unrestricted link automatically", async () => {
    openShareModal(null);
    const audience = await screen.findByRole("combobox", {
      name: "Who can view this link?",
    });
    expect((audience as HTMLInputElement).value).toBe("Password protected");
    const create = screen.getByRole("button", {
      name: "Create share link",
    }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(createShare).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Password", { exact: true }), {
      target: { value: "test-only-password" },
    });
    expect(create.disabled).toBe(false);
    expect(createShare).not.toHaveBeenCalled();
    fireEvent.click(create);
    await waitFor(() =>
      expect(createShare).toHaveBeenCalledWith({
        pageId: "page-id",
        accessMode: "password",
        password: "test-only-password",
        includeSubPages: false,
        searchIndexing: false,
      }),
    );
    expect(updateShare).not.toHaveBeenCalled();
  });

  it("retains native restricted-page and workspace/space guards", async () => {
    mocks.pageRestricted = true;
    openShareModal(null);
    expect(
      await screen.findByText("Restricted pages cannot be shared publicly."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Create share link" }),
    ).toBeNull();
    expect(createShare).not.toHaveBeenCalled();
  });

  it("prevents public publishing in a space where sharing is disabled", async () => {
    mocks.spaceDisabled = true;
    openShareModal(null);
    expect(
      await screen.findByText(
        "Public sharing has been disabled for this space.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Create share link" }),
    ).toBeNull();
    expect(createShare).not.toHaveBeenCalled();
  });

  it("submits selected Docmost users and groups through the actual publish tab", async () => {
    openShareModal(null);
    await chooseAudience("Specific Docmost users or groups");
    expect(screen.queryByLabelText("Password", { exact: true })).toBeNull();
    const create = screen.getByRole("button", {
      name: "Create share link",
    }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Select test audience" }),
    );
    expect(createShare).not.toHaveBeenCalled();
    fireEvent.click(create);
    await waitFor(() =>
      expect(createShare).toHaveBeenCalledWith({
        pageId: "page-id",
        accessMode: "members",
        userIds: ["reader-id"],
        groupIds: ["team-id"],
        includeSubPages: false,
        searchIndexing: false,
      }),
    );
  });

  it("validates and saves Discord audience IDs without sending a password", async () => {
    openShareModal(publicShare);
    await chooseAudience("Discord users or server members");
    const serverInput = screen.getByRole("combobox", {
      name: "Allowed Discord server IDs",
    });
    const userInput = screen.getByRole("combobox", {
      name: "Allowed Discord user IDs",
    });
    const save = screen.getByRole("button", {
      name: "Save share settings",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.paste(serverInput, {
      clipboardData: { getData: () => "123456789012345678" },
    });
    fireEvent.paste(userInput, {
      clipboardData: { getData: () => "987654321098765432" },
    });
    expect(save.disabled).toBe(false);
    expect(screen.queryByLabelText("Password", { exact: true })).toBeNull();
    expect(updateShare).not.toHaveBeenCalled();
    fireEvent.click(save);
    await waitFor(() =>
      expect(updateShare).toHaveBeenCalledWith({
        shareId: "share-id",
        accessMode: "discord",
        discordGuildIds: ["123456789012345678"],
        discordUserIds: ["987654321098765432"],
        includeSubPages: true,
        searchIndexing: false,
      }),
    );
  });

  it("does not expose editable sharing settings for a read-only viewer", async () => {
    openShareModal(publicShare, true);
    expect(await screen.findByText("Shared to web")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Save share settings" }),
    ).toBeNull();
    expect(updateShare).not.toHaveBeenCalled();
  });
});
