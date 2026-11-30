import { Button, Stack, Text } from "@mantine/core";
import { IconLock } from "@tabler/icons-react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { isCloud } from "@/lib/config";
import useTrial from "@/ee/hooks/use-trial";
import SharePublishSettings from "@/features/share/components/share-publish-settings";

type PublishTabProps = {
  pageId: string;
  readOnly?: boolean;
  isRestricted?: boolean;
  workspaceSharingDisabled?: boolean;
  spaceSharingDisabled?: boolean;
};

export function PublishTab({
  pageId,
  readOnly,
  isRestricted,
  workspaceSharingDisabled,
  spaceSharingDisabled,
}: PublishTabProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isTrial } = useTrial();

  // Preserve the upstream plan and sharing restrictions. The common settings
  // form is the single implementation for creating/editing a public link.
  if (isCloud() && isTrial) {
    return (
      <Stack align="center" py="md">
        <IconLock size={20} stroke={1.5} />
        <Text size="sm" ta="center" fw={500}>
          {t("Upgrade to share pages")}
        </Text>
        <Text size="sm" c="dimmed" ta="center">
          {t(
            "Page sharing is available on paid plans. Upgrade to share your pages publicly.",
          )}
        </Text>
        <Button size="xs" onClick={() => navigate("/settings/billing")}>
          {t("Upgrade Plan")}
        </Button>
      </Stack>
    );
  }

  if (workspaceSharingDisabled || spaceSharingDisabled) {
    return (
      <Stack align="center" py="md">
        <IconLock size={20} stroke={1.5} />
        <Text size="sm" ta="center" fw={500}>
          {t("Public sharing is disabled")}
        </Text>
        <Text size="sm" c="dimmed" ta="center">
          {workspaceSharingDisabled
            ? t("Public sharing has been disabled at the workspace level.")
            : t("Public sharing has been disabled for this space.")}
        </Text>
      </Stack>
    );
  }

  if (isRestricted) {
    return (
      <Stack align="center" py="md">
        <IconLock size={20} stroke={1.5} />
        <Text size="sm" ta="center" fw={500}>
          {t("Restricted page")}
        </Text>
        <Text size="sm" c="dimmed" ta="center">
          {t("Restricted pages cannot be shared publicly.")}
        </Text>
      </Stack>
    );
  }

  return (
    <SharePublishSettings key={pageId} pageId={pageId} readOnly={readOnly} />
  );
}
