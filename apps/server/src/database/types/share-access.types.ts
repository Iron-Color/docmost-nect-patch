export const SHARE_ACCESS_MODES = [
  'public',
  'password',
  'members',
  'discord',
] as const;
export type ShareAccessMode = (typeof SHARE_ACCESS_MODES)[number];

export interface ShareAccessPolicy {
  shareId: string;
  mode: Exclude<ShareAccessMode, 'public'>;
  version: string;
  passwordHash: string | null;
  userIds: string[];
  groupIds: string[];
  discordGuildIds: string[];
  discordUserIds: string[];
}
