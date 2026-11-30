import {
  ActionIcon,
  Anchor,
  Button,
  Group,
  Indicator,
  Popover,
  Alert,
  PasswordInput,
  Select,
  Stack,
  Switch,
  TagsInput,
  Text,
  TextInput,
} from "@mantine/core";
import { IconExternalLink, IconWorld, IconLock } from "@tabler/icons-react";
import React, { useEffect, useMemo, useState } from "react";
import {
  useDeleteShareMutation,
  useShareForPageQuery,
} from "@/features/share/queries/share-query.ts";
import {
  createShare,
  updateShare,
} from "@/features/share/services/share-service";
import { ShareAccessMode } from "@/features/share/types/share.types";
import { MultiMemberSelect } from "@/features/space/components/multi-member-select";
import { useQueryClient } from "@tanstack/react-query";
import { notifications } from "@mantine/notifications";
import { Link, useNavigate, useParams } from "react-router-dom";
import { extractPageSlugId, getPageIcon } from "@/lib";
import { useTranslation } from "react-i18next";
import { usePageQuery } from "@/features/page/queries/page-query.ts";
import CopyTextButton from "@/components/common/copy.tsx";
import { getAppUrl, isCloud } from "@/lib/config.ts";
import { buildPageUrl } from "@/features/page/page.utils.ts";
import classes from "@/features/share/components/share.module.css";
import useTrial from "@/ee/hooks/use-trial.tsx";
import { useAtom } from "jotai";
import { workspaceAtom } from "@/features/user/atoms/current-user-atom.ts";
import { useSpaceQuery } from "@/features/space/queries/space-query.ts";

interface ShareModalProps {
  readOnly: boolean;
}
export default function ShareModal({ readOnly }: ShareModalProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pageSlug } = useParams();
  const pageSlugId = extractPageSlugId(pageSlug);
  const { data: page } = usePageQuery({ pageId: pageSlugId });
  const pageId = page?.id;
  const { data: share } = useShareForPageQuery(pageId);
  const { spaceSlug } = useParams();
  const { isTrial } = useTrial();
  const [workspace] = useAtom(workspaceAtom);
  const { data: space } = useSpaceQuery(spaceSlug);
  const workspaceDisabled = workspace?.settings?.sharing?.disabled === true;
  const spaceDisabled = space?.settings?.sharing?.disabled === true;
  const sharingDisabled = workspaceDisabled || spaceDisabled;
  const queryClient = useQueryClient();
  const deleteShareMutation = useDeleteShareMutation();
  // pageIsShared means that the share exists and its level equals zero.
  const pageIsShared = share && share.level === 0;
  // if level is greater than zero, then it is a descendant page from a shared page
  const isDescendantShared = share && share.level > 0;

  // A root link must not reveal the document title before authentication.
  const publicLink = isDescendantShared
    ? `${getAppUrl()}/share/${share?.key}/p/${page?.slugId}`
    : `${getAppUrl()}/share/${share?.key}`;

  const isPagePublic = Boolean(share);
  const [accessMode, setAccessMode] = useState<ShareAccessMode>("password");
  const [password, setPassword] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  const [guildIds, setGuildIds] = useState<string[]>([]);
  const [discordUsers, setDiscordUsers] = useState<string[]>([]);
  const [includeSubPages, setIncludeSubPages] = useState(false);
  const [searchIndexing, setSearchIndexing] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const ownShare = share?.level === 0 ? share : null;
    setAccessMode(ownShare ? (ownShare.accessMode ?? "public") : "password");
    setPassword("");
    setMembers([
      ...(ownShare?.userIds ?? []).map((id) => `user-${id}`),
      ...(ownShare?.groupIds ?? []).map((id) => `group-${id}`),
    ]);
    setGuildIds(ownShare?.discordGuildIds ?? []);
    setDiscordUsers(ownShare?.discordUserIds ?? []);
    setIncludeSubPages(ownShare?.includeSubPages ?? false);
    setSearchIndexing(ownShare?.searchIndexing ?? false);
  }, [share, pageId]);

  const needsPassword =
    accessMode === "password" &&
    (!pageIsShared || share.accessMode !== "password");
  const invalidDiscordIds = [...guildIds, ...discordUsers].some(
    (id) => !/^\d{17,20}$/.test(id),
  );
  const invalid =
    !pageId ||
    (needsPassword && password.length < 8) ||
    (!!password && password.length < 8) ||
    new TextEncoder().encode(password).length > 256 ||
    (accessMode === "members" && !members.length) ||
    (accessMode === "discord" &&
      ((!guildIds.length && !discordUsers.length) ||
        guildIds.length + discordUsers.length > 10 ||
        invalidDiscordIds));
  const save = async () => {
    if (invalid || saving || readOnly) return;
    setSaving(true);
    try {
      const settings = {
        accessMode,
        includeSubPages,
        searchIndexing: accessMode === "public" && searchIndexing,
        ...(accessMode === "password" && password ? { password } : {}),
        ...(accessMode === "members"
          ? {
              userIds: members
                .filter((id) => id.startsWith("user-"))
                .map((id) => id.slice(5)),
              groupIds: members
                .filter((id) => id.startsWith("group-"))
                .map((id) => id.slice(6)),
            }
          : {}),
        ...(accessMode === "discord"
          ? { discordGuildIds: guildIds, discordUserIds: discordUsers }
          : {}),
      };
      if (pageIsShared) await updateShare({ ...settings, shareId: share.id });
      else await createShare({ ...settings, pageId });
      await queryClient.invalidateQueries({
        predicate: (item) =>
          ["share-for-page", "share-list"].includes(item.queryKey[0] as string),
      });
      notifications.show({ message: t("Share settings saved") });
    } catch (error) {
      const message = error?.["response"]?.data?.message;
      notifications.show({
        message:
          typeof message === "string"
            ? message
            : t("Failed to save share settings"),
        color: "red",
      });
    } finally {
      setPassword("");
      setSaving(false);
    }
  };

  const shareLink = useMemo(
    () => (
      <Group my="sm" gap={4} wrap="nowrap">
        <TextInput
          variant="filled"
          value={publicLink}
          readOnly
          rightSection={<CopyTextButton text={publicLink} />}
          style={{ width: "100%" }}
        />
        <ActionIcon
          component="a"
          variant="default"
          target="_blank"
          rel="noopener noreferrer"
          href={publicLink}
          size="sm"
        >
          <IconExternalLink size={16} />
        </ActionIcon>
      </Group>
    ),
    [publicLink],
  );

  return (
    <Popover
      width={390}
      position="bottom"
      withArrow
      shadow="md"
      onClose={() => setPassword("")}
    >
      <Popover.Target>
        <Button
          size="compact-sm"
          leftSection={
            <Indicator
              color="green"
              offset={5}
              disabled={!isPagePublic}
              withBorder
            >
              <IconWorld size={20} stroke={1.5} />
            </Indicator>
          }
          color="dark"
          variant="subtle"
        >
          {t("Share")}
        </Button>
      </Popover.Target>
      <Popover.Dropdown style={{ userSelect: "none" }}>
        {isCloud() && isTrial ? (
          <>
            <Group justify="center" mb="sm">
              <IconLock size={20} stroke={1.5} />
            </Group>
            <Text size="sm" ta="center" fw={500} mb="xs">
              {t("Upgrade to share pages")}
            </Text>
            <Text size="sm" c="dimmed" ta="center" mb="sm">
              {t(
                "Page sharing is available on paid plans. Upgrade to share your pages publicly.",
              )}
            </Text>
            <Button
              size="xs"
              onClick={() => navigate("/settings/billing")}
              fullWidth
            >
              {t("Upgrade Plan")}
            </Button>
          </>
        ) : sharingDisabled ? (
          <>
            <Group justify="center" mb="sm">
              <IconLock size={20} stroke={1.5} />
            </Group>
            <Text size="sm" ta="center" fw={500} mb="xs">
              {t("Public sharing is disabled")}
            </Text>
            <Text size="sm" c="dimmed" ta="center">
              {workspaceDisabled
                ? t("Public sharing has been disabled at the workspace level.")
                : t("Public sharing has been disabled for this space.")}
            </Text>
          </>
        ) : (
          <>
            {isDescendantShared && (
              <>
                <Text size="sm">{t("Inherits public sharing from")}</Text>
                <Anchor
                  size="sm"
                  underline="never"
                  style={{
                    cursor: "pointer",
                    color: "var(--mantine-color-text)",
                  }}
                  component={Link}
                  to={buildPageUrl(
                    spaceSlug,
                    share.sharedPage.slugId,
                    share.sharedPage.title,
                  )}
                >
                  <Group gap="4" wrap="nowrap" my="sm">
                    {getPageIcon(share.sharedPage.icon)}
                    <div className={classes.shareLinkText}>
                      <Text fz="sm" fw={500} lineClamp={1}>
                        {share.sharedPage.title || t("untitled")}
                      </Text>
                    </div>
                  </Group>
                </Anchor>

                {shareLink}
              </>
            )}
            <Stack gap="sm">
              <Text fw={600} size="sm">
                {pageIsShared
                  ? t("Shared to web")
                  : isDescendantShared
                    ? t("Create a separate share link")
                    : t("Share to web")}
              </Text>
              {pageIsShared && shareLink}
              {!readOnly && (
                <>
                  {isDescendantShared && (
                    <Text size="xs" c="dimmed">
                      {t(
                        "This page also inherits access restrictions from any shared ancestor.",
                      )}
                    </Text>
                  )}
                  <Select
                    label={t("Who can view this link?")}
                    value={accessMode}
                    allowDeselect={false}
                    onChange={(value) => {
                      if (value) {
                        setAccessMode(value as ShareAccessMode);
                        setPassword("");
                      }
                    }}
                    data={[
                      { value: "public", label: t("Anyone with the link") },
                      { value: "password", label: t("Password protected") },
                      {
                        value: "members",
                        label: t("Specific Docmost users or groups"),
                      },
                      {
                        value: "discord",
                        label: t("Discord users or server members"),
                      },
                    ]}
                  />
                  {accessMode === "password" && (
                    <PasswordInput
                      label={t("Password")}
                      description={
                        needsPassword
                          ? t("Use a password of at least 8 characters.")
                          : t("Leave blank to keep the existing password.")
                      }
                      autoComplete="new-password"
                      maxLength={256}
                      value={password}
                      onChange={(event) =>
                        setPassword(event.currentTarget.value)
                      }
                      required={needsPassword}
                    />
                  )}
                  {accessMode === "members" && (
                    <MultiMemberSelect value={members} onChange={setMembers} />
                  )}
                  {accessMode === "discord" && (
                    <>
                      <TagsInput
                        label={t("Allowed Discord server IDs")}
                        description={t(
                          "Enter a Discord server ID and press Enter.",
                        )}
                        value={guildIds}
                        onChange={setGuildIds}
                        maxTags={10}
                      />
                      <TagsInput
                        label={t("Allowed Discord user IDs")}
                        description={t(
                          "Enter a Discord user ID and press Enter. Either a listed user or a member of a listed server can view the page.",
                        )}
                        value={discordUsers}
                        onChange={setDiscordUsers}
                        maxTags={10}
                        error={
                          invalidDiscordIds
                            ? t("Enter valid numeric Discord IDs.")
                            : undefined
                        }
                      />
                      <Text size="xs" c="dimmed">
                        {t(
                          "Discord OAuth must be configured in the server settings.",
                        )}
                      </Text>
                    </>
                  )}
                  {accessMode === "public" ? (
                    <Alert color="yellow">
                      {t(
                        "Anyone with this link can view the page without signing in.",
                      )}
                    </Alert>
                  ) : (
                    <Text size="xs" c="dimmed">
                      {t(
                        "Existing Docmost page permissions still apply. A restricted link cannot make a separately public copy private.",
                      )}
                    </Text>
                  )}
                  <Switch
                    label={t("Include sub-pages")}
                    checked={includeSubPages}
                    onChange={(event) =>
                      setIncludeSubPages(event.currentTarget.checked)
                    }
                  />
                  {accessMode === "public" && (
                    <Switch
                      label={t("Search engine indexing")}
                      checked={searchIndexing}
                      onChange={(event) =>
                        setSearchIndexing(event.currentTarget.checked)
                      }
                    />
                  )}
                  <Button onClick={save} disabled={invalid} loading={saving}>
                    {pageIsShared
                      ? t("Save share settings")
                      : t("Create share link")}
                  </Button>
                  {pageIsShared && (
                    <Button
                      variant="subtle"
                      color="red"
                      onClick={() => deleteShareMutation.mutate(share.id)}
                      loading={deleteShareMutation.isPending}
                    >
                      {t("Delete share")}
                    </Button>
                  )}
                </>
              )}
            </Stack>
          </>
        )}
      </Popover.Dropdown>
    </Popover>
  );
}
