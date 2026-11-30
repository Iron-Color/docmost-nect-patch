import api from "@/lib/api-client";
import { IPage } from "@/features/page/types/page.types";

import {
  ICreateShare,
  IShare,
  ISharedItem,
  ISharedPage,
  ISharedPageTree,
  IShareForPage,
  IShareInfoInput,
  IUpdateShare,
  ShareAccessStatus,
} from "@/features/share/types/share.types.ts";
import { IPagination, QueryParams } from "@/lib/types.ts";

export async function getShares(
  params?: QueryParams,
): Promise<IPagination<ISharedItem>> {
  const req = await api.post("/shares", params);
  return req.data;
}

export async function createShare(data: ICreateShare): Promise<any> {
  const req = await api.post<any>("/shares/create", data);
  return req.data;
}

export async function getShareInfo(shareId: string): Promise<IShare> {
  const req = await api.post<IShare>("/shares/info", { shareId });
  return req.data;
}

export async function updateShare(data: IUpdateShare): Promise<any> {
  const req = await api.post<any>("/shares/update", data);
  return req.data;
}

export async function getShareForPage(
  pageId: string,
): Promise<IShareForPage | null> {
  const req = await api.post<any>("/shares/for-page", { pageId });
  return req.data ?? null;
}

export async function getSharePageInfo(
  shareInput: Partial<IShareInfoInput>,
): Promise<ISharedPage> {
  const req = await api.post<ISharedPage>("/shares/page-info", shareInput);
  return req.data;
}

export async function deleteShare(shareId: string): Promise<void> {
  await api.post("/shares/delete", { shareId });
}

export async function getSharedPageTree(
  shareId: string,
): Promise<ISharedPageTree> {
  const req = await api.post<ISharedPageTree>("/shares/tree", { shareId });
  return req.data;
}

// Use a same-origin POST so credentials never appear in a URL or query cache.
async function sharePost<T>(path: string, body: object): Promise<T> {
  const response = await fetch(`/api/shares/${path}`, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("Share access request failed");
  const result = await response.json();
  return result.data;
}

export function getShareAccess(shareId: string) {
  return sharePost<ShareAccessStatus>("access", { shareId });
}

export function unlockShare(shareId: string, password: string) {
  return sharePost<ShareAccessStatus>("unlock", { shareId, password });
}

export function startDiscordShareAccess(shareId: string) {
  return sharePost<{ authorizationUrl: string }>("discord/start", { shareId });
}
