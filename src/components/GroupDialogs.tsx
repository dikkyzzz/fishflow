import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Crown,
  LogOut,
  RefreshCw,
  Trash2,
  UserMinus,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import type { CloudGroup } from "@/types";
import { PERSONAL_GROUP_ID } from "@/types";
import { useGroupStore } from "@/stores/groupStore";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/Avatar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

export function CreateGroupDialog() {
  const { t } = useI18n();
  const open = useGroupStore((s) => s.createGroupOpen);
  const setOpen = useGroupStore((s) => s.setCreateGroupOpen);
  const createGroup = useGroupStore((s) => s.createGroup);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setBusy(false);
    }
  }, [open]);

  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    const g = await createGroup(name);
    setBusy(false);
    if (g) setName("");
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
      <DialogContent className="max-w-md" data-testid="create-group-dialog">
        <DialogHeader>
          <DialogTitle>{t("group.createTitle")}</DialogTitle>
          <DialogDescription>{t("group.createDesc")}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="space-y-4"
        >
          <div className="space-y-1.5">
            <Label htmlFor="new-group-name">{t("group.groupNameLabel")}</Label>
            <Input
              id="new-group-name"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("group.groupNamePlaceholder")}
              maxLength={60}
              data-testid="group-name-input"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={!name.trim() || busy} data-testid="create-group-submit">
              {busy ? t("group.creating") : t("group.createAction")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function JoinGroupDialog() {
  const { t } = useI18n();
  const open = useGroupStore((s) => s.joinGroupOpen);
  const setOpen = useGroupStore((s) => s.setJoinGroupOpen);
  const joinGroup = useGroupStore((s) => s.joinGroup);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setCode("");
      setBusy(false);
    }
  }, [open]);

  const submit = async () => {
    const clean = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (clean.length < 4 || busy) return;
    setBusy(true);
    const g = await joinGroup(clean);
    setBusy(false);
    if (g) setCode("");
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
      <DialogContent className="max-w-md" data-testid="join-group-dialog">
        <DialogHeader>
          <DialogTitle>{t("group.joinTitle")}</DialogTitle>
          <DialogDescription>{t("group.joinDesc")}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="space-y-4"
        >
          <div className="space-y-1.5">
            <Label htmlFor="invite-code-input">{t("group.codeLabel")}</Label>
            <Input
              id="invite-code-input"
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8))}
              placeholder={t("group.codePlaceholder")}
              maxLength={8}
              className="font-mono text-xl tracking-[0.3em] text-center uppercase h-12"
              data-testid="invite-code-input"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={code.replace(/[^A-Za-z0-9]/g, "").length < 4 || busy}
              data-testid="join-group-submit"
            >
              {busy ? t("group.joining") : t("group.joinAction")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function GroupManageDialog() {
  const { t } = useI18n();
  const open = useGroupStore((s) => s.groupManageOpen);
  const setOpen = useGroupStore((s) => s.setGroupManageOpen);
  const groups = useGroupStore((s) => s.groups);
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const user = useGroupStore((s) => s.user);

  const renameGroup = useGroupStore((s) => s.renameGroup);
  const regenerateInviteCode = useGroupStore((s) => s.regenerateInviteCode);
  const removeMember = useGroupStore((s) => s.removeMember);
  const leaveGroup = useGroupStore((s) => s.leaveGroup);
  const deleteGroup = useGroupStore((s) => s.deleteGroup);
  const importPersonalTasksToActiveGroup = useGroupStore((s) => s.importPersonalTasksToActiveGroup);

  // Prefer viewing active group, else first group
  const group: CloudGroup | null =
    groups.find((g) => g.id === activeGroupId) ??
    groups.find((g) => g.id !== PERSONAL_GROUP_ID) ??
    null;

  const [copied, setCopied] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [memberToRemove, setMemberToRemove] = useState<{ id: string; name: string } | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (group) setNameDraft(group.name);
  }, [group?.id, group?.name, group]);

  if (!group) {
    return (
      <Dialog open={false} onOpenChange={setOpen}>
        <span />
      </Dialog>
    );
  }

  const isOwner = group.role === "owner" || group.members.find((m) => m.id === user?.id)?.role === "owner";
  const onlineIds = new Set(group.onlineUserIds ?? []);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(group.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.info(`${t("group.inviteCode")}: ${group.code}`);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto kanban-scroll" data-testid="group-manage-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="h-4 w-4 text-blue-500" /> {group.name}
            </DialogTitle>
            <DialogDescription>
              {t("group.membersCount", { n: group.memberCount })} ·{" "}
              {t("group.onlineCount", { n: group.members.filter((m) => m.online || onlineIds.has(m.id)).length })}
            </DialogDescription>
          </DialogHeader>

          {/* Invite code */}
          <div className="rounded-xl border border-border bg-muted/40 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-foreground">{t("group.inviteCode")}</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">{t("group.inviteHint")}</p>
              </div>
              <div className="flex items-center gap-1.5">
                <code
                  className="rounded-md border border-border bg-background px-3 py-1.5 font-mono text-base font-bold tracking-[0.2em] text-foreground"
                  data-testid="group-invite-code"
                >
                  {group.code}
                </code>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => void copyCode()}
                  aria-label={t("group.copyCode")}
                  title={t("group.copyCode")}
                >
                  {copied ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                </Button>
              </div>
            </div>
            {isOwner && (
              <div className="mt-2 flex justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] text-muted-foreground"
                  onClick={() => void regenerateInviteCode(group.id)}
                >
                  <RefreshCw className="h-3 w-3" /> {t("group.resetCode")}
                </Button>
              </div>
            )}
          </div>

          {/* Rename (owner only) */}
          {isOwner && (
            <div className="space-y-1.5">
              <Label htmlFor="rename-group-input">{t("group.renameGroup")}</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="rename-group-input"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  maxLength={60}
                  className="text-xs"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!nameDraft.trim() || nameDraft.trim() === group.name}
                  onClick={() => void renameGroup(group.id, nameDraft)}
                >
                  {t("group.saveName")}
                </Button>
              </div>
            </div>
          )}

          <Separator />

          {/* Members */}
          <div>
            <p className="text-xs font-semibold text-foreground mb-2">{t("group.members")}</p>
            <div className="space-y-1.5" data-testid="group-members-list">
              {group.members.map((m) => {
                const isOnline = m.online || onlineIds.has(m.id);
                return (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card px-2.5 py-2"
                    data-member-id={m.id}
                    data-member-online={isOnline ? "true" : "false"}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar name={m.name} picture={m.picture} size={30} online={isOnline} />
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-foreground truncate flex items-center gap-1.5">
                          <span className="truncate">{m.name}</span>
                          {m.id === user?.id && (
                            <span className="text-[10px] text-muted-foreground font-normal">({t("group.you")})</span>
                          )}
                        </p>
                        <p className="text-[10.5px] text-muted-foreground truncate">{m.email}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium",
                          m.role === "owner"
                            ? "bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300"
                            : "bg-muted text-muted-foreground",
                        )}
                      >
                        {m.role === "owner" && <Crown className="h-2.5 w-2.5" />}
                        {m.role === "owner" ? t("group.roleOwner") : t("group.roleEditor")}
                      </span>
                      {isOwner && m.id !== user?.id && (
                        <button
                          type="button"
                          onClick={() => setMemberToRemove({ id: m.id, name: m.name })}
                          title={t("group.removeMember")}
                          aria-label={`${t("group.removeMember")} ${m.name}`}
                          data-testid={`remove-member-${m.id}`}
                          className="rounded-md p-1 text-muted-foreground hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10 cursor-pointer"
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {group.id === activeGroupId && (
            <div className="rounded-lg border border-border bg-muted/30 p-3">
              <p className="text-[11px] text-muted-foreground mb-2">{t("group.importLocalDesc")}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs"
                onClick={() => void importPersonalTasksToActiveGroup()}
              >
                {t("group.importTasks")}
              </Button>
            </div>
          )}

          <Separator />

          <div className="flex flex-wrap items-center justify-between gap-2">
            {!isOwner ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-destructive border-destructive/30 hover:bg-destructive/10"
                onClick={() => setConfirmLeave(true)}
                data-testid="leave-group-button"
              >
                <LogOut className="h-3.5 w-3.5" /> {t("group.leaveGroup")}
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-destructive border-destructive/30 hover:bg-destructive/10"
                onClick={() => setConfirmDelete(true)}
                data-testid="delete-group-button"
              >
                <Trash2 className="h-3.5 w-3.5" /> {t("group.deleteGroup")}
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
              {t("common.close")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(memberToRemove)} onOpenChange={(v) => !v && setMemberToRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("group.removeConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("group.removeConfirmDesc", { name: memberToRemove?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (memberToRemove) void removeMember(group.id, memberToRemove.id);
                setMemberToRemove(null);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmLeave} onOpenChange={setConfirmLeave}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("group.leaveConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("group.leaveConfirmDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void leaveGroup(group.id)}>
              {t("group.leaveAction")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("group.deleteConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("group.deleteConfirmDesc", { name: group.name })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void deleteGroup(group.id)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("group.deleteAction")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
