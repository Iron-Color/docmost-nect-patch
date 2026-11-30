import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Alert,
  Button,
  Center,
  Loader,
  Paper,
  PasswordInput,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { IconLock } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { Error404 } from "@/components/ui/error-404";
import {
  getShareAccess,
  startDiscordShareAccess,
  unlockShare,
} from "../services/share-service";
import type { ShareAccessStatus } from "../types/share.types";

export default function ShareAccessGate({
  shareId,
  children,
}: {
  shareId?: string;
  children: ReactNode;
}) {
  if (!shareId) return <>{children}</>;
  return (
    <ShareAccessCheck key={shareId} shareId={shareId}>
      {children}
    </ShareAccessCheck>
  );
}

function ShareAccessCheck({
  shareId,
  children,
}: {
  shareId: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const [status, setStatus] = useState<ShareAccessStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const result = await getShareAccess(shareId);
      setStatus(result);
      setFailed(false);
    } catch {
      setStatus(null);
      setFailed(true);
    }
  }, [shareId]);

  useEffect(() => {
    void refresh();
    // Access grants are short-lived and administrators may revoke a share.
    const interval = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  async function unlock(event: React.FormEvent) {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError("");
    try {
      await unlockShare(status?.shareId ?? shareId, password);
      await refresh();
    } catch {
      setError(t("Incorrect password or access is temporarily limited."));
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  async function authorizeDiscord() {
    setBusy(true);
    setError("");
    try {
      const { authorizationUrl } = await startDiscordShareAccess(
        status?.shareId ?? shareId,
      );
      const url = new URL(authorizationUrl);
      if (
        url.origin !== "https://discord.com" ||
        url.pathname !== "/oauth2/authorize"
      )
        throw new Error();
      window.location.assign(url.href);
    } catch {
      setError(t("Discord authorization could not be started."));
      setBusy(false);
    }
  }

  if (failed) return <Error404 />;
  if (!status)
    return (
      <Center mih="50vh">
        <Loader />
      </Center>
    );
  if (status.authorized) return <>{children}</>;

  const loginUrl = `/login?${new URLSearchParams({ redirect: location.pathname }).toString()}`;
  const discordDenied =
    new URLSearchParams(location.search).get("discord") === "denied";
  return (
    <Center mih="80vh" p="md">
      <Paper withBorder radius="md" p="xl" w="100%" maw={420}>
        <Stack gap="md">
          <Center>
            <IconLock size={32} stroke={1.5} />
          </Center>
          <Title order={3} ta="center">
            {t("Restricted shared page")}
          </Title>
          {status.mode === "password" && (
            <form onSubmit={unlock}>
              <Stack>
                <Text size="sm" c="dimmed">
                  {t(
                    "Enter the password provided by the person who shared this page.",
                  )}
                </Text>
                <PasswordInput
                  label={t("Password")}
                  aria-label={t("Password")}
                  autoComplete="off"
                  value={password}
                  onChange={(event) => setPassword(event.currentTarget.value)}
                  required
                  maxLength={256}
                />
                {error && <Alert color="red">{error}</Alert>}
                <Button type="submit" loading={busy} disabled={!password}>
                  {t("Unlock page")}
                </Button>
              </Stack>
            </form>
          )}
          {status.mode === "members" && (
            <>
              <Text size="sm" c="dimmed">
                {t(
                  "Only the specified Docmost accounts or groups can view this page. Sign in with an authorized account.",
                )}
              </Text>
              <Button component="a" href={loginUrl}>
                {t("Sign in to Docmost")}
              </Button>
              <Button variant="subtle" onClick={refresh}>
                {t("Check access again")}
              </Button>
            </>
          )}
          {status.mode === "discord" && (
            <>
              <Text size="sm" c="dimmed">
                {t(
                  "Sign in with an allowed Discord account. A Docmost account is not required.",
                )}
              </Text>
              {(error || discordDenied) && (
                <Alert color="red">
                  {error ||
                    t(
                      "This Discord account does not have access to the shared page.",
                    )}
                </Alert>
              )}
              <Button onClick={authorizeDiscord} loading={busy}>
                {t("Continue with Discord")}
              </Button>
            </>
          )}
        </Stack>
      </Paper>
    </Center>
  );
}
