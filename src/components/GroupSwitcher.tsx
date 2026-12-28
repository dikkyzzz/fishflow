import { Check, ChevronDown, Cloud, Laptop, Plus, Settings2, UserPlus, Users } from "lucide-react";
import { PERSONAL_GROUP_ID } from "@/types";
import { isWebRuntime } from "@/db/client";
import { useGroupStore } from "@/stores/groupStore";
import { cn } from "@/lib/utils";
import { useI18n } from "@/i18n";
import { roleLabelKey } from "@/lib/permissions";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function GroupSwitcher({ compact = false, tiny = false }: { compact?: boolean; tiny?: boolean }) {
  const { t, lang } = useI18n();
  const webRuntime = isWebRuntime();
  const user = useGroupStore((s) => s.user);
  const groups = useGroupStore((s) => s.groups);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const connectionStatus = useGroupStore((s) => s.connectionStatus);
  const selectPersonalBoard = useGroupStore((s) => s.selectPersonalBoard);
  const selectCloudGroup = useGroupStore((s) => s.selectCloudGroup);
  const setCreateGroupOpen = useGroupStore((s) => s.setCreateGroupOpen);
  const setJoinGroupOpen = useGroupStore((s) => s.setJoinGroupOpen);
  const setAuthDialogOpen = useGroupStore((s) => s.setAuthDialogOpen);
  const setGroupManageOpen = useGroupStore((s) => s.setGroupManageOpen);

  const activeCloudGroup =
    activeGroupId === PERSONAL_GROUP_ID
      ? null
      : groups.find((g) => g.id === activeGroupId) ?? null;
  // v1.6.0: the auto-provisioned cloud personal board ("Papan Pribadi")
  const personalCloudGroup = groups.find((g) => g.kind === "personal") ?? null;
  const teamGroups = groups.filter((g) => g.kind !== "personal");
  const isPersonalKindActive = activeCloudGroup?.kind === "personal";

  const label = activeCloudGroup
    ? isPersonalKindActive
      ? t("group.personal")
      : activeCloudGroup.name
    : t("group.personal");
  const activeTitle = activeCloudGroup
    ? isPersonalKindActive
      ? t("group.personalCloudDesc")
      : `Grup Cloud: ${activeCloudGroup.name}`
    : t("group.personalDesc");

  const handleRequireAuthOr = (action: () => void) => {
    if (!user) {
      setAuthDialogOpen(true);
      return;
    }
    action();
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-tauri-drag-region="false"
          aria-label={t("group.switchGroup")}
          data-testid="group-switcher-trigger"
          data-tour="group-switcher"
          title={activeTitle}
          className={cn(
            "group flex items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1 text-xs font-medium text-foreground shadow-xs hover:bg-accent transition-colors cursor-pointer min-w-0 shrink",
            tiny ? "max-w-[120px] h-7 px-1.5 gap-1 text-[11px]" : compact ? "max-w-[165px] h-7" : "max-w-[230px] h-8",
          )}
        >
          {activeCloudGroup ? (
            <Cloud className="h-3.5 w-3.5 shrink-0 text-[#0284c7] dark:text-[#38bdf8]" />
          ) : (
            <Laptop className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{label}</span>
          {activeCloudGroup && (
            <span
              className={cn(
                "h-1.5 w-1.5 shrink-0 rounded-full",
                connectionStatus === "online" ? "bg-[#0284c7]" : "bg-amber-500",
              )}
              title={
                connectionStatus === "online"
                  ? t("group.synced")
                  : connectionStatus === "reconnecting"
                    ? t("group.reconnecting")
                    : t("group.connecting")
              }
            />
          )}
          <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel className="text-[11px]">{t("group.switchGroup")}</DropdownMenuLabel>
        {user && personalCloudGroup ? (
          // v1.6.0: signed in → the cloud personal board replaces the local one
          <DropdownMenuItem
            onSelect={() => void selectCloudGroup(personalCloudGroup.id)}
            className="flex items-center justify-between gap-2"
            data-testid="group-item-personal-cloud"
          >
            <span className="flex items-center gap-2 min-w-0">
              <Cloud className="h-3.5 w-3.5 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
              <span className="flex flex-col min-w-0">
                <span className="truncate font-medium">{t("group.personal")}</span>
                <span className="truncate text-[10px] font-normal text-muted-foreground">
                  {t("group.personalCloudDesc")}
                </span>
              </span>
            </span>
            {activeGroupId === personalCloudGroup.id && <Check className="h-3.5 w-3.5 shrink-0" />}
          </DropdownMenuItem>
        ) : (
          !webRuntime && (
            <DropdownMenuItem
              onSelect={() => void selectPersonalBoard()}
              className="flex items-center justify-between gap-2"
              data-testid="group-item-personal"
            >
              <span className="flex items-center gap-2 min-w-0">
                <Laptop className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span className="flex flex-col min-w-0">
                  <span className="truncate font-medium">{t("group.personal")}</span>
                  <span className="truncate text-[10px] font-normal text-muted-foreground">
                    {t("group.personalDesc")}
                  </span>
                </span>
              </span>
              {activeGroupId === PERSONAL_GROUP_ID && <Check className="h-3.5 w-3.5 shrink-0" />}
            </DropdownMenuItem>
          )
        )}

        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[11px]">{t("group.cloudGroups")}</DropdownMenuLabel>

        {user && groups.length === 0 && (
          <div className="px-2 py-2 text-[11px] text-muted-foreground">
            {t("auth.emptyGroupsHint")}
          </div>
        )}

        {teamGroups.map((g) => {
          const isActive = g.id === activeGroupId;
          const onlineCount = g.onlineUserIds?.length ?? g.members.filter((m) => m.online).length;
          return (
            <DropdownMenuItem
              key={g.id}
              onSelect={() => void selectCloudGroup(g.id)}
              className="flex items-center justify-between gap-2"
              data-group-id={g.id}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Cloud className="h-3.5 w-3.5 text-[#0284c7] dark:text-[#38bdf8] shrink-0" />
                <span className="flex flex-col min-w-0">
                  <span className="truncate font-medium">{g.name}</span>
                  <span className="text-[10px] font-normal text-muted-foreground">
                    {g.code ? `${g.code} · ` : ""}
                    {t(roleLabelKey(g.role))} · {g.memberCount} {lang === "id" ? "anggota" : "members"}
                    {onlineCount > 0 ? ` · ${onlineCount} online` : ""}
                  </span>
                </span>
              </span>
              {isActive && <Check className="h-3.5 w-3.5 shrink-0" />}
            </DropdownMenuItem>
          );
        })}

        <DropdownMenuSeparator />

        <DropdownMenuItem onSelect={() => handleRequireAuthOr(() => setCreateGroupOpen(true))} data-testid="menu-create-group">
          <Plus className="h-3.5 w-3.5" /> {t("group.newGroup")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => handleRequireAuthOr(() => setJoinGroupOpen(true))} data-testid="menu-join-group">
          <UserPlus className="h-3.5 w-3.5" /> {t("group.joinGroup")}
        </DropdownMenuItem>

        {activeCloudGroup && (
          <DropdownMenuItem onSelect={() => setGroupManageOpen(true)} data-testid="menu-manage-group" data-tour="manage-group">
            <Users className="h-3.5 w-3.5" /> {t("group.openMembers")}
          </DropdownMenuItem>
        )}

        <DropdownMenuItem onSelect={() => setAuthDialogOpen(true)} data-testid="menu-open-account">
          <Settings2 className="h-3.5 w-3.5" /> {user ? (lang === "id" ? "Akun & Server Cloud" : "Account & Cloud Server") : t("auth.signInGoogle")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export { Button as GroupActionButton };
