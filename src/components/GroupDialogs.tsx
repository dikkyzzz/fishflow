import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Crown,
  Link2,
  LogIn,
  LogOut,
  RefreshCw,
  Smartphone,
  Trash2,
  UserMinus,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import type { CloudGroup, GroupRole, InvitePreview } from "@/types";
import { PERSONAL_GROUP_ID } from "@/types";
import {
  canKickMember,
  canManageColumns,
  canManageGroupWorkflow,
  canTransferOwnership,
  canViewMainCode,
} from "@/lib/permissions";
import { useGroupStore } from "@/stores/groupStore";
import { isWebRuntime } from "@/db/client";
import { storePendingJoinCode } from "@/web/bootState";
import { useI18n } from "@/i18n";
import { Avatar } from "@/components/Avatar";
import { RoleBadge } from "@/components/RoleBadge";
import { buildDeepLink, buildInviteUrl, sanitizeInviteCode } from "@/lib/inviteLink";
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
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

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
  const previewInviteCode = useGroupStore((s) => s.previewInviteCode);
  const setAuthDialogOpen = useGroupStore((s) => s.setAuthDialogOpen);
  const token = useGroupStore((s) => s.token);
  const joinCodePrefill = useGroupStore((s) => s.joinCodePrefill);
  const joinFromLink = useGroupStore((s) => s.joinFromLink);

  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [previewState, setPreviewState] = useState<"idle" | "loading" | "ok" | "invalid">("idle");

  useEffect(() => {
    if (open) {
      setCode(sanitizeInviteCode(joinCodePrefill));
      setBusy(false);
    }
    // Only re-seed when dialog opens or external prefill changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, joinCodePrefill]);

  const cleanCode = sanitizeInviteCode(code);

  useEffect(() => {
    if (!open || !token || cleanCode.length < 4) {
      setPreview(null);
      setPreviewState("idle");
      return;
    }
    let cancelled = false;
    setPreviewState("loading");
    const timer = setTimeout(() => {
      void previewInviteCode(cleanCode).then((res) => {
        if (cancelled) return;
        if (res?.preview) {
          setPreview(res.preview);
          setPreviewState("ok");
        } else {
          setPreview(null);
          setPreviewState("invalid");
        }
      });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, token, cleanCode, previewInviteCode]);

  const submit = async () => {
    if (cleanCode.length < 4 || busy) return;
    if (!token) {
      useGroupStore.setState({ joinCodePrefill: cleanCode, joinGroupOpen: true });
      // Web: the Google OAuth redirect reloads the page — stash the typed code
      // so the join panel can be restored after coming back.
      if (isWebRuntime()) storePendingJoinCode(cleanCode);
      setAuthDialogOpen(true);
      toast.info(t("group.loginFirstForInvite"));
      return;
    }
    setBusy(true);
    const g = await joinGroup(cleanCode);
    setBusy(false);
    if (g) setCode("");
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
      <DialogContent className="max-w-md overflow-hidden p-0 gap-0" data-testid="join-group-dialog" data-from-link={joinFromLink ? "true" : "false"}>
        <div className="brand-stripe h-1.5 w-full" aria-hidden="true" />
        <div className="p-6 space-y-4">
          <DialogHeader>
            <DialogTitle>{t("group.joinTitle")}</DialogTitle>
            <DialogDescription>{t("group.joinDesc")}</DialogDescription>
          </DialogHeader>
          {joinFromLink && cleanCode && (
            <div
              className="rounded-md border border-[#0284c7]/30 bg-[#f0f9ff] px-3 py-2 text-[11.5px] leading-snug text-[#0369a1] dark:border-[#38bdf8]/35 dark:bg-[#0284c7]/15 dark:text-[#7dd3fc]"
              data-testid="join-link-banner"
            >
              {t("group.joinLinkBanner")}
            </div>
          )}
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
                onChange={(e) => {
                  setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8));
                  useGroupStore.getState().setJoinCodePrefill("");
                }}
                placeholder={t("group.codePlaceholder")}
                maxLength={8}
                className="font-mono text-xl tracking-[0.3em] text-center uppercase h-12 rounded-md"
                data-testid="invite-code-input"
              />
            </div>

            {token && cleanCode.length >= 4 && previewState !== "idle" && (
              <div
                className="rounded-md border border-border bg-muted/40 px-3 py-2.5 text-xs"
                data-testid="join-invite-preview"
                data-preview-state={previewState}
              >
                {previewState === "loading" && <span className="text-muted-foreground">{t("group.connecting")}</span>}
                {previewState === "invalid" && <span className="text-destructive">{t("auth.joinFailed")}</span>}
                {previewState === "ok" && preview && (
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 font-semibold text-foreground break-words">{preview.name}</p>
                      <RoleBadge role={preview.roleIfJoining} />
                    </div>
                    <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">
                      {t("group.membersCount", { n: preview.memberCount })} ·{" "}
                      {preview.roleIfJoining === "viewer" ? t("group.joinRoleViewerPreview") : t("group.joinRoleStaffPreview")}
                    </p>
                  </div>
                )}
              </div>
            )}

            {!token && (
              <div className="space-y-2 rounded-md border border-[#0284c7]/20 bg-[#f0f9ff] p-3 dark:border-[#38bdf8]/30 dark:bg-[#0284c7]/10">
                <p className="text-[11.5px] leading-snug text-muted-foreground">{t("group.loginFirstForInvite")}</p>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full rounded-md border-[#0284c7]/40 bg-background font-semibold text-[#0284c7] hover:bg-[#f0f9ff] dark:text-[#7dd3fc]"
                  onClick={() => {
                    useGroupStore.setState({ joinCodePrefill: cleanCode, joinGroupOpen: true });
                    setAuthDialogOpen(true);
                  }}
                  data-testid="join-login-google"
                >
                  <LogIn className="h-3.5 w-3.5" /> {t("auth.signInGoogle")}
                </Button>
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" className="rounded-md" onClick={() => setOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                className="rounded-md"
                disabled={cleanCode.length < 4 || busy}
                data-testid="join-group-submit"
              >
                {busy ? t("group.joining") : t("group.joinAction")}
              </Button>
            </DialogFooter>
          </form>
        </div>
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
  const updateMemberRole = useGroupStore((s) => s.updateMemberRole);
  const transferOwnership = useGroupStore((s) => s.transferOwnership);
  const updateGroupSettings = useGroupStore((s) => s.updateGroupSettings);
  const removeMember = useGroupStore((s) => s.removeMember);
  const leaveGroup = useGroupStore((s) => s.leaveGroup);
  const deleteGroup = useGroupStore((s) => s.deleteGroup);
  const importPersonalTasksToActiveGroup = useGroupStore((s) => s.importPersonalTasksToActiveGroup);

  const group: CloudGroup | null =
    groups.find((g) => g.id === activeGroupId) ??
    groups.find((g) => g.id !== PERSONAL_GROUP_ID) ??
    null;

  const [copiedKind, setCopiedKind] = useState<"main" | "viewer" | "link" | "deeplink" | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [memberToRemove, setMemberToRemove] = useState<{ id: string; name: string } | null>(null);
  const [memberToTransfer, setMemberToTransfer] = useState<{ id: string; name: string } | null>(null);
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

  const myRole: GroupRole =
    (group.members.find((m) => m.id === user?.id)?.role as GroupRole | undefined) ||
    group.role ||
    "staff";
  const isOwner = myRole === "owner";
  // v1.6.0: the cloud personal board has no invite codes, no workflow toggles,
  // and cannot be left/deleted — it always belongs to its single owner.
  const isPersonal = group.kind === "personal";
  const showCodes = canViewMainCode(myRole) && !isPersonal;
  const onlineIds = new Set(group.onlineUserIds ?? []);

  const copyCode = async (code: string, kind: "main" | "viewer") => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedKind(kind);
      setTimeout(() => setCopiedKind(null), 1800);
    } catch {
      toast.info(`${t("group.inviteCode")}: ${code}`);
    }
  };

  const copyLink = async (text: string, kind: "link" | "deeplink") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKind(kind);
      setTimeout(() => setCopiedKind(null), 1800);
      toast.success(t("group.inviteLinkCopied"));
    } catch {
      toast.info(text);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto kanban-scroll" data-testid="group-manage-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="h-4 w-4 text-[#0284c7] dark:text-[#38bdf8]" /> {group.name}
            </DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-2">
              <span>
                {t("group.membersCount", { n: group.memberCount })} ·{" "}
                {t("group.onlineCount", { n: group.members.filter((m) => m.online || onlineIds.has(m.id)).length })}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                {t("group.viewRoleBadge")}
                <RoleBadge role={myRole} compact />
              </span>
            </DialogDescription>
          </DialogHeader>

          {/* Invite codes — visible ONLY to owner/lead (server also hides them from staff/viewer) */}
          {showCodes ? (
            <div className="space-y-2.5">
              <div className="rounded-xl border border-border bg-muted/40 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-foreground">{t("group.mainInviteCode")}</p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">{t("group.mainInviteHint")}</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <code
                      className="rounded-md border border-border bg-background px-3 py-1.5 font-mono text-base font-bold tracking-[0.2em] text-foreground"
                      data-testid="group-invite-code"
                    >
                      {group.code || "—"}
                    </code>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => group.code && void copyCode(group.code, "main")}
                      aria-label={t("group.copyCode")}
                      title={t("group.copyCode")}
                    >
                      {copiedKind === "main" ? <Check className="h-4 w-4 text-[#0284c7] dark:text-[#38bdf8]" /> : <Copy className="h-3.5 w-3.5" />}
                    </Button>
                  </div>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
                  <span className="text-[11px] text-muted-foreground">{t("group.inviteLinkHint")}</span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="default"
                      size="sm"
                      className="h-7 text-[11px]"
                      onClick={() => group.code && void copyLink(buildInviteUrl(group.code), "link")}
                      data-testid="copy-invite-link"
                    >
                      {copiedKind === "link" ? <Check className="h-3 w-3" /> : <Link2 className="h-3 w-3" />}
                      {t("group.copyInviteLink")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 text-[11px]"
                      title={group.code ? buildDeepLink(group.code) : undefined}
                      onClick={() => group.code && void copyLink(buildDeepLink(group.code), "deeplink")}
                      data-testid="copy-deeplink"
                    >
                      {copiedKind === "deeplink" ? <Check className="h-3 w-3" /> : <Smartphone className="h-3 w-3" />}
                      {t("group.copyDeepLink")}
                    </Button>
                  </div>
                </div>
                <div className="mt-1 flex justify-end">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 text-[11px] text-muted-foreground"
                    onClick={() => void regenerateInviteCode(group.id, "main")}
                  >
                    <RefreshCw className="h-3 w-3" /> {t("group.resetCode")}
                  </Button>
                </div>
              </div>

              <div className="rounded-xl border border-border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-foreground">{t("group.viewerInviteCode")}</p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">{t("group.viewerInviteHint")}</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <code
                      className="rounded-md border border-border bg-background px-3 py-1.5 font-mono text-base font-bold tracking-[0.2em] text-foreground"
                      data-testid="group-viewer-code"
                    >
                      {group.viewerCode || "—"}
                    </code>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => group.viewerCode && void copyCode(group.viewerCode, "viewer")}
                      aria-label={t("group.copyCode")}
                      title={t("group.copyCode")}
                    >
                      {copiedKind === "viewer" ? <Check className="h-4 w-4 text-[#0284c7] dark:text-[#38bdf8]" /> : <Copy className="h-3.5 w-3.5" />}
                    </Button>
                  </div>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
                  <span className="text-[11px] text-muted-foreground">{t("group.inviteLinkHint")}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-[11px]"
                    onClick={() => group.viewerCode && void copyLink(buildInviteUrl(group.viewerCode), "link")}
                    data-testid="copy-viewer-invite-link"
                  >
                    <Link2 className="h-3 w-3" /> {t("group.copyInviteLink")}
                  </Button>
                </div>
                <div className="mt-1 flex justify-end">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 text-[11px] text-muted-foreground"
                    onClick={() => void regenerateInviteCode(group.id, "viewer")}
                  >
                    <RefreshCw className="h-3 w-3" /> {t("group.regenerateViewerCode")}
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-muted/30 px-3.5 py-2.5 text-[11px] text-muted-foreground">
              {t("group.noCodePermission")}
            </div>
          )}

          {/* Rename (owner only; not for the cloud personal board) */}
          {isOwner && !isPersonal && (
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

          {/* Done approval & completion proof workflow (owner/lead) */}
          {canManageGroupWorkflow(myRole) && !isPersonal && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-card px-3.5 py-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-foreground">{t("group.requireDoneProof")}</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                    {t("group.requireDoneProofDesc")}
                  </p>
                </div>
                <Switch
                  checked={group.requireDoneProof !== false}
                  onCheckedChange={(v) => void updateGroupSettings(group.id, { requireDoneProof: v })}
                  aria-label={t("group.requireDoneProof")}
                  data-testid="require-done-proof-switch"
                />
              </div>
              <div className="flex items-center justify-between gap-4 rounded-md border border-border bg-card px-3.5 py-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-foreground">{t("group.requireDoneApproval")}</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                    {t("group.requireDoneApprovalDesc")}
                  </p>
                </div>
                <Switch
                  checked={Boolean(group.requireDoneApproval)}
                  onCheckedChange={(v) => void updateGroupSettings(group.id, { requireDoneApproval: v })}
                  aria-label={t("group.requireDoneApproval")}
                  data-testid="require-done-approval-switch"
                />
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
                const targetRole = m.role as GroupRole;
                const canChangeThisRole = isOwner && targetRole !== "owner" && m.id !== user?.id;
                return (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card px-2.5 py-2"
                    data-member-id={m.id}
                    data-member-role={targetRole}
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
                      {canChangeThisRole ? (
                        <Select
                          value={targetRole}
                          onValueChange={(v) =>
                            void updateMemberRole(group.id, m.id, v as "lead" | "staff" | "viewer")
                          }
                        >
                          <SelectTrigger
                            className="h-7 w-[112px] text-[11px]"
                            aria-label={`Role ${m.name}`}
                            data-testid={`member-role-select-${m.id}`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="lead">{t("group.roleLead")}</SelectItem>
                            <SelectItem value="staff">{t("group.roleStaff")}</SelectItem>
                            <SelectItem value="viewer">{t("group.roleViewer")}</SelectItem>
                          </SelectContent>
                        </Select>
                      ) : (
                        <RoleBadge role={targetRole} compact />
                      )}

                      {canTransferOwnership(myRole, user?.id, m.id) && (
                        <button
                          type="button"
                          onClick={() => setMemberToTransfer({ id: m.id, name: m.name })}
                          title={t("group.transferOwnership")}
                          aria-label={`${t("group.transferOwnership")} ${m.name}`}
                          data-testid={`transfer-owner-${m.id}`}
                          className="rounded-md p-1 text-[#0284c7] hover:bg-[#f0f9ff] dark:text-[#38bdf8] dark:hover:bg-[#0284c7]/10 cursor-pointer"
                        >
                          <Crown className="h-3.5 w-3.5" />
                        </button>
                      )}

                      {canKickMember(myRole, targetRole) && m.id !== user?.id && (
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

          {group.id === activeGroupId && canManageColumns(myRole) && (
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
            {isPersonal ? (
              <span className="text-[11px] text-muted-foreground">{t("group.personalManageHint")}</span>
            ) : myRole !== "owner" ? (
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

      <AlertDialog open={Boolean(memberToTransfer)} onOpenChange={(v) => !v && setMemberToTransfer(null)}>
        <AlertDialogContent data-testid="transfer-ownership-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("group.transferConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("group.transferConfirmDesc", { name: memberToTransfer?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (memberToTransfer) void transferOwnership(group.id, memberToTransfer.id);
                setMemberToTransfer(null);
              }}
              data-testid="confirm-transfer-ownership"
            >
              {t("group.transferConfirmAction")}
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
