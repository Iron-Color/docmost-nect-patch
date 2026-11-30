import React, { useEffect, useMemo, useState } from "react";
import { useDebouncedValue } from "@mantine/hooks";
import { Group, MultiSelect, MultiSelectProps, Text } from "@mantine/core";
import { IGroup } from "@/features/group/types/group.types.ts";
import { useSearchSuggestionsQuery } from "@/features/search/queries/search-query.ts";
import { CustomAvatar } from "@/components/ui/custom-avatar.tsx";
import { IUser } from "@/features/user/types/user.types.ts";
import { IconGroupCircle } from "@/components/icons/icon-people-circle.tsx";
import { useTranslation } from "react-i18next";

interface MultiMemberSelectProps {
  value?: string[];
  onChange: (value: string[]) => void;
}

const renderMultiSelectOption: MultiSelectProps["renderOption"] = ({
  option,
}) => (
  <Group gap="sm" wrap="nowrap">
    {option["type"] === "user" && (
      <CustomAvatar
        avatarUrl={option["avatarUrl"]}
        size={20}
        name={option.label}
      />
    )}
    {option["type"] === "group" && <IconGroupCircle />}
    <div>
      <Text size="sm" lineClamp={1}>
        {option.label}
      </Text>
      {option["type"] === "user" && option["email"] && (
        <Text size="xs" c="dimmed" lineClamp={1}>
          {option["email"]}
        </Text>
      )}
    </div>
  </Group>
);

export function MultiMemberSelect({ value, onChange }: MultiMemberSelectProps) {
  const { t } = useTranslation();
  const [searchValue, setSearchValue] = useState("");
  const [debouncedQuery] = useDebouncedValue(searchValue, 500);
  const { data: suggestion, isLoading } = useSearchSuggestionsQuery({
    query: debouncedQuery,
    includeUsers: true,
    includeGroups: true,
  });
  const [knownMembers, setKnownMembers] = useState<
    Record<
      string,
      {
        value: string;
        label: string;
        type: string;
        avatarUrl?: string;
        email?: string;
      }
    >
  >({});
  const [uncontrolledValue, setUncontrolledValue] = useState<string[]>([]);
  const selected = value ?? uncontrolledValue;

  useEffect(() => {
    if (suggestion) {
      // Extract user and group items
      const userItems = (suggestion.users ?? []).map((user: IUser) => ({
        value: `user-${user.id}`,
        label: user.name,
        email: user.email,
        avatarUrl: user.avatarUrl,
        type: "user",
      }));

      const groupItems = (suggestion.groups ?? []).map((group: IGroup) => ({
        value: `group-${group.id}`,
        label: group.name,
        type: "group",
      }));

      setKnownMembers((previous) => ({
        ...previous,
        ...Object.fromEntries(
          [...userItems, ...groupItems].map((member) => [member.value, member]),
        ),
      }));
    }
  }, [suggestion]);

  const data = useMemo(() => {
    const visible = new Set([
      ...selected,
      ...(suggestion?.users ?? []).map((user) => `user-${user.id}`),
      ...(suggestion?.groups ?? []).map((group) => `group-${group.id}`),
    ]);
    const entries = [...visible].map(
      (id) =>
        knownMembers[id] ?? {
          value: id,
          label: id.replace(/^(user|group)-/, ""),
          type: id.startsWith("user-") ? "user" : "group",
        },
    );
    return [
      {
        group: t("Select a user"),
        items: entries.filter((entry) => entry.type === "user"),
      },
      {
        group: t("Select a group"),
        items: entries.filter((entry) => entry.type === "group"),
      },
    ].filter((group) => group.items.length);
  }, [selected, suggestion, knownMembers, t]);

  return (
    <MultiSelect
      data={data}
      value={selected}
      renderOption={renderMultiSelectOption}
      hidePickedOptions
      maxDropdownHeight={300}
      label={t("Add members")}
      placeholder={t("Search for users and groups")}
      searchable
      searchValue={searchValue}
      onSearchChange={setSearchValue}
      filter={({ options }) => options}
      clearable
      variant="filled"
      onChange={(next) => {
        setUncontrolledValue(next);
        onChange(next);
      }}
      maxValues={50}
    />
  );
}
