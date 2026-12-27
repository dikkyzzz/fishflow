import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileCheck2,
  FileText,
  Link2,
  Loader2,
  Paperclip,
  RefreshCw,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import type { CompletionFileRef, GroupRole, TaskCompletionProof } from "@/types";
import { PERSONAL_GROUP_ID } from "@/types";
import { useTaskStore } from "@/stores/taskStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useGroupStore } from "@/stores/groupStore";
import { canStaffMoveHere } from "@/lib/permissions";
import {
  MAX_PROOF_COMMENT_LEN,
  MAX_PROOF_FILES,
  MAX_PROOF_FILE_BYTES,
  formatProofFileSize,
  formatProofLinkLabel,
  normalizeProofUrl,
  validateCompletionDraft,
} from "@/lib/completionProof";
import {
  fetchProofFileBase64,
  openCompletionLink,
  openProofFileDownload,
  readBrowserProofFiles,
  saveProofFileDownload,
  type PreparedProofFile,
} from "@/desktop/proofFiles";
import { computeInsertionPosition } from "@/lib/ordering";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Avatar } from "@/components/Avatar";
import { PriorityBadge } from "@/components/PriorityBadge";
import { columnLabelById, formatRelativeTimeLocalized, useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

function useBoardCloudContext() {
  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const groups = useGroupStore((s) => s.groups);
  const user = useGroupStore((s) => s.user);
  const isCloud = activeGroupId !== PERSONAL_GROUP_ID;
  const group = isCloud ? groups.find((g) => g.id === activeGroupId) ?? null : null;
  const myRole: GroupRole | null = group
    ? ((group.members.find((m) => m.id === user?.id)?.role as GroupRole | undefined) ?? group.role ?? null)
    : null;
  return {
    isCloud,
    groupId: isCloud ? activeGroupId : null,
    myRole,
    user,
    requireDoneApproval: Boolean(group?.requireDoneApproval),
    requireDoneProof: group?.requireDoneProof !== false,
  };
}

function computeDonePosition(taskId: string, dropIndexInOthers: number | null): string | null {
  const all = useTaskStore.getState().tasks;
  const doneOthers = all
    .filter((t) => t.status === "done" && t.id !== taskId)
    .sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0));
  if (dropIndexInOthers !== null && doneOthers.length > 0) {
    try {
      return computeInsertionPosition(
        new Map(all.map((t) => [t.id, t])),
        doneOthers.map((t) => t.id),
        dropIndexInOthers,
      );
    } catch {
      return null;
    }
  }
  return null;
}

export function CompleteTaskDialog() {
  const { t } = useI18n();
  const completingTaskId = useSettingsStore((s) => s.ui.completingTaskId);
  const completingDropIndex = useSettingsStore((s) => s.ui.completingDropIndex);
  const closeCompleteTask = useSettingsStore((s) => s.closeCompleteTask);
  const task = useTaskStore((s) => s.tasks.find((t) => t.id === completingTaskId) ?? null);
  const { isCloud, myRole, user, requireDoneApproval, requireDoneProof } = useBoardCloudContext();

  const [linkInput, setLinkInput] = useState("");
  const [comment, setComment] = useState("");
  const [files, setFiles] = useState<PreparedProofFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [picking, setPicking] = useState(false);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragOverFiles, setDragOverFiles] = useState(false);

  useEffect(() => {
    if (completingTaskId) {
      setLinkInput("");
      setComment("");
      setFiles([]);
      setError(null);
      setSubmitting(false);
      setPicking(false);
    }
  }, [completingTaskId]);

  const permissionCheck = useMemo(() => {
    if (!task || !isCloud) return { ok: true };
    if (task.status === "done") {
      // Updating proof on an already-done card: owner/lead only (or same rules as moving)
      return {
        ok: myRole === "owner" || myRole === "lead",
        reasonKey: myRole === "viewer" ? "noCreate" : myRole === "staff" ? "permStaffCommentOnly" : undefined,
      };
    }
    return canStaffMoveHere(myRole, user?.id, task, "done", requireDoneApproval);
  }, [task, isCloud, myRole, user?.id, requireDoneApproval]);

  if (!task) {
    return <Dialog open={false} onOpenChange={(v) => !v && closeCompleteTask()} />;
  }

  const isUpdatingExisting = task.status === "done";
  const draftCheck = validateCompletionDraft({ linkUrl: linkInput, comment, files });
  const attachmentReady = Boolean(normalizeProofUrl(linkInput)) || files.length > 0;
  const commentReady = comment.trim().length > 0;

  const handleBrowserFiles = async (fileList: FileList | ReadonlyArray<File>) => {
    setPicking(true);
    setError(null);
    try {
      const remaining = MAX_PROOF_FILES - files.length;
      if (remaining <= 0) {
        setError(t("proof.proofTooManyFiles", { max: MAX_PROOF_FILES }));
        return;
      }
      const picked = await readBrowserProofFiles(fileList, remaining);
      if (picked.rejected.some((r) => r.reason === "size")) {
        setError(t("proof.proofFileTooLarge", { mb: "2" }));
      } else if (picked.rejected.length > 0) {
        setError(t("proof.fileReadFailed"));
      }
      setFiles((prev) => {
        const seen = new Set(prev.map((f) => f.name));
        const next = [...prev];
        for (const f of picked.files) {
          if (!seen.has(f.name) && next.length < MAX_PROOF_FILES) {
            next.push(f);
            seen.add(f.name);
          }
        }
        return next;
      });
    } finally {
      setPicking(false);
    }
  };

  const handleOpenDraftLink = async () => {
    const url = normalizeProofUrl(linkInput);
    if (!url) {
      setError(t("proof.proofLinkInvalid"));
      return;
    }
    try {
      await openCompletionLink(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (!permissionCheck.ok) {
      const rk = permissionCheck.reasonKey as "permStaffCommentOnly" | "permDoneApproval" | "permStaffPicOnly" | undefined;
      const msg = rk ? t(`perm.${rk}`) : t("perm.permStaffPicOnly");
      setError(msg);
      toast.error(msg);
      return;
    }
    // Validate comment first so user immediately sees comment focus if missing
    if (!comment.trim()) {
      setError(t("proof.proofCommentRequired"));
      commentRef.current?.focus();
      return;
    }
    if (linkInput.trim() && !normalizeProofUrl(linkInput)) {
      setError(t("proof.proofLinkInvalid"));
      linkRef.current?.focus();
      return;
    }
    if (requireDoneProof && !attachmentReady) {
      setError(t("proof.proofRequired"));
      linkRef.current?.focus();
      return;
    }
    if (!draftCheck.ok && draftCheck.reasonKey && draftCheck.reasonKey !== "proofRequired") {
      setError(t(`proof.${draftCheck.reasonKey}`, { max: MAX_PROOF_FILES }));
      return;
    }

    setSubmitting(true);
    setError(null);
    const position = computeDonePosition(task.id, completingDropIndex);
    const res = await useTaskStore.getState().completeTaskWithProof(task.id, {
      linkUrl: normalizeProofUrl(linkInput),
      comment,
      files: files.map((f) => ({ name: f.name, mime: f.mime, size: f.size, dataBase64: f.dataBase64 })),
      position,
      requireAttachment: requireDoneProof,
    });
    setSubmitting(false);
    if (res.ok) {
      toast.success(isUpdatingExisting ? t("proof.proofUpdatedToast") : t("proof.completedToast"), {
        description: task.title,
      });
      closeCompleteTask();
    } else {
      setError(res.error || t("proof.completeFailedTitle"));
    }
  };

  return (
    <Dialog
      open={Boolean(completingTaskId)}
      onOpenChange={(v) => {
        if (!v && !submitting) closeCompleteTask();
      }}
    >
      <DialogContent
        className="flex max-h-[94vh] max-w-lg flex-col gap-0 overflow-hidden rounded-md p-0"
        data-testid="complete-task-dialog"
      >
        {/* Fixed header with a single logo-blue accent line */}
        <div className="shrink-0 px-5 pt-0 pb-3">
          <div className="brand-stripe -mx-5 mb-3 h-[4px] w-[calc(100%+2.5rem)]" aria-hidden="true" />
          <DialogHeader className="space-y-1.5 text-left">
            <DialogTitle className="flex items-center gap-2 pr-7 text-base">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#0284c7]/12 text-[#0284c7] dark:bg-[#0284c7]/20 dark:text-[#38bdf8]">
                <ShieldCheck className="h-4 w-4" />
              </span>
              {isUpdatingExisting ? t("proof.updateTitle") : t("proof.dialogTitle")}
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">
              {requireDoneProof ? t("proof.dialogDescRequired") : t("proof.dialogDescOptionalProof")}
            </DialogDescription>
          </DialogHeader>
        </div>

        {/* Scrollable body */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-3 kanban-scroll" data-testid="complete-task-body">
          {/* Task summary box */}
          <div className="rounded-md border border-border bg-muted/35 px-3 py-2">
            <p className="text-sm font-semibold leading-snug text-foreground break-words [overflow-wrap:anywhere]" data-testid="complete-task-title">
              {task.title}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
              <PriorityBadge priority={task.priority} compact />
              <span className="rounded bg-background px-1.5 py-0.5 border border-border">
                {columnLabelById(task.status)} → {columnLabelById("done")}
              </span>
            </div>
          </div>

          {isUpdatingExisting && task.completionProof && (
            <div className="rounded-md border border-[#0284c7]/20 bg-[#0284c7]/5 px-3 py-2 text-[11px] text-muted-foreground dark:bg-[#0284c7]/10">
              {t("proof.previousProofNote")}
            </div>
          )}

          {!permissionCheck.ok ? (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-destructive" data-testid="complete-permission-denied">
              {permissionCheck.reasonKey
                ? t(`perm.${permissionCheck.reasonKey}` as `perm.permStaffPicOnly` | `perm.permStaffCommentOnly` | `perm.permDoneApproval` | `perm.noCreate`)
                : t("perm.permStaffPicOnly")}
            </div>
          ) : (
            <div className="space-y-3">
            {/* Proof requirement checklist indicator */}
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium">
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2 py-0.5 border",
                  attachmentReady
                    ? "border-[#0284c7]/35 bg-[#0284c7]/10 text-[#0369a1] dark:text-[#7dd3fc]"
                    : "border-border bg-muted/50 text-muted-foreground",
                )}
                data-testid="proof-attachment-status"
              >
                <Paperclip className="h-3 w-3" />
                {attachmentReady ? t("proof.attachmentReady") : requireDoneProof ? t("proof.attachmentMissingRequired") : t("proof.attachmentOptional")}
              </span>
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2 py-0.5 border",
                  commentReady
                    ? "border-[#0284c7]/35 bg-[#0284c7]/10 text-[#0369a1] dark:text-[#7dd3fc]"
                    : "border-border bg-muted/50 text-muted-foreground",
                )}
                data-testid="proof-comment-status"
              >
                <CheckCircle2 className="h-3 w-3" />
                {commentReady ? t("proof.commentReady") : t("proof.commentMissingRequired")}
              </span>
            </div>

            {/* Link proof */}
            <div className="space-y-1.5">
              <Label htmlFor="completion-link-input" className="text-xs font-semibold flex items-center gap-1.5">
                <Link2 className="h-3.5 w-3.5 text-[#0284c7] dark:text-[#38bdf8]" />
                {t("proof.linkLabel")}
              </Label>
              <div className="flex gap-1.5">
                <Input
                  ref={linkRef}
                  id="completion-link-input"
                  type="url"
                  inputMode="url"
                  value={linkInput}
                  onChange={(e) => {
                    setLinkInput(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder={t("proof.linkPlaceholder")}
                  className="h-9 text-xs"
                  maxLength={2048}
                  data-testid="proof-link-input"
                />
                {linkInput.trim() && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9 shrink-0 px-2.5"
                    onClick={() => void handleOpenDraftLink()}
                    title={t("proof.openLink")}
                    data-testid="proof-open-draft-link"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>

            {/* File proof */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs font-semibold flex items-center gap-1.5">
                  <FileText className="h-3.5 w-3.5 text-[#0284c7]" />
                  {t("proof.fileLabel")}
                </Label>
                <span className="text-[10px] text-muted-foreground">
                  {t("proof.fileRules", { max: MAX_PROOF_FILES, mb: 2 })}
                </span>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".png,.jpg,.jpeg,.webp,.gif,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip,image/*,application/pdf,text/plain"
                className="hidden"
                data-testid="proof-file-input"
                onChange={(e) => {
                  const fl = e.target.files;
                  if (fl && fl.length > 0) void handleBrowserFiles(fl);
                  e.target.value = "";
                }}
              />
              <div
                className={cn(
                  "flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2.5 transition-colors",
                  dragOverFiles
                    ? "border-[#0284c7] bg-[#0284c7]/10"
                    : "border-[#0284c7]/35 bg-muted/25 dark:border-[#38bdf8]/35",
                )}
                onDragOver={(e) => {
                  if (e.dataTransfer?.types?.includes("Files")) {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverFiles(true);
                  }
                }}
                onDragLeave={() => setDragOverFiles(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragOverFiles(false);
                  if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
                    void handleBrowserFiles(e.dataTransfer.files);
                  }
                }}
                data-testid="proof-dropzone"
              >
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 border-[#0284c7]/40 text-[#0284c7] hover:bg-[#0284c7]/5 dark:text-[#38bdf8]"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={picking || submitting || files.length >= MAX_PROOF_FILES}
                  data-testid="proof-pick-file-btn"
                >
                  {picking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                  {t("proof.pickFileButton")}
                </Button>
                <div className="flex flex-col items-end text-[11px] text-muted-foreground">
                  <span>{t("proof.filesSelectedCount", { n: files.length, max: MAX_PROOF_FILES })}</span>
                  <span className="text-[10px]">{t("proof.dragDropHint")}</span>
                </div>
              </div>

              {files.length > 0 && (
                <ul className="space-y-1.5 pt-0.5" data-testid="proof-file-list">
                  {files.map((f) => (
                    <li
                      key={f.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-1.5"
                      data-testid="proof-file-item"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <FileCheck2 className="h-3.5 w-3.5 shrink-0 text-[#0284c7]" />
                        <span className="truncate text-xs font-medium text-foreground" title={f.name}>
                          {f.name}
                        </span>
                        <span className="shrink-0 text-[10px] text-muted-foreground">{formatProofFileSize(f.size)}</span>
                      </div>
                      <button
                        type="button"
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        aria-label={t("proof.removeFile", { name: f.name })}
                        onClick={() => setFiles((prev) => prev.filter((x) => x.id !== f.id))}
                        data-testid={`proof-remove-file-${f.id}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Mandatory comment */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="completion-comment-input" className="text-xs font-semibold">
                  {t("proof.commentLabel")} <span className="text-destructive">*</span>
                </Label>
                <span className={cn("text-[10px]", comment.length > MAX_PROOF_COMMENT_LEN ? "text-destructive" : "text-muted-foreground")}>
                  {comment.length}/{MAX_PROOF_COMMENT_LEN}
                </span>
              </div>
              <Textarea
                ref={commentRef}
                id="completion-comment-input"
                rows={3}
                value={comment}
                onChange={(e) => {
                  setComment(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={t("proof.commentPlaceholder")}
                className="min-h-[68px] text-xs"
                maxLength={MAX_PROOF_COMMENT_LEN}
                data-testid="proof-comment-input"
              />
              <p className="text-[11px] text-muted-foreground leading-snug">{t("proof.commentHint")}</p>
            </div>

            {error && (
              <p
                className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive leading-snug"
                role="alert"
                data-testid="proof-error-message"
              >
                {error}
              </p>
            )}
            </div>
          )}
        </div>

        {/* Fixed footer — always reachable even at 560x420 */}
        <DialogFooter className="shrink-0 flex-row items-center justify-end gap-2 space-x-0 border-t border-border bg-muted/25 px-5 py-3">
          <Button type="button" variant="outline" onClick={closeCompleteTask} disabled={submitting} data-testid="proof-cancel-btn">
            {t("common.cancel")}
          </Button>
          {permissionCheck.ok && (
            <Button
              type="button"
              className="bg-[#0284c7] text-white hover:bg-[#0369a1] dark:bg-[#0284c7] dark:hover:bg-[#0369a1]"
              onClick={() => void handleSubmit()}
              disabled={submitting}
              data-testid="proof-submit-btn"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("proof.submitting")}
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {isUpdatingExisting ? t("proof.updateSubmit") : t("proof.submitButton")}
                </>
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Read-only proof card rendered inside TaskDetailDialog when task.completionProof exists. */
export function CompletionProofCard({
  proof,
  isCloud,
  groupId,
  canEditProof = false,
  onEditProof,
}: {
  proof: TaskCompletionProof;
  isCloud: boolean;
  groupId?: string | null;
  canEditProof?: boolean;
  onEditProof?: () => void;
}) {
  const { t } = useI18n();
  const [busyFileId, setBusyFileId] = useState<string | null>(null);

  const loadBytes = async (f: CompletionFileRef) => fetchProofFileBase64(f, { isCloud, groupId });

  const handleOpenFile = async (f: CompletionFileRef) => {
    setBusyFileId(f.id);
    try {
      const b64 = await loadBytes(f);
      await openProofFileDownload(f.name, b64);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("proof.fileDownloadFailed"));
    } finally {
      setBusyFileId(null);
    }
  };

  const handleSaveFile = async (f: CompletionFileRef) => {
    setBusyFileId(f.id);
    try {
      const b64 = await loadBytes(f);
      const ok = await saveProofFileDownload(f.name, b64);
      if (ok) toast.success(t("proof.fileSavedToast"), { description: f.name });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("proof.fileDownloadFailed"));
    } finally {
      setBusyFileId(null);
    }
  };

  return (
    <div
      className="mt-3 overflow-hidden rounded-md border border-[#0284c7]/30 bg-[#f0f9ff]/70 dark:border-[#38bdf8]/30 dark:bg-[#0284c7]/10"
      data-testid="completion-proof-card"
    >
      <div className="brand-stripe h-[3px] w-full" aria-hidden="true" />
      <div className="p-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0369a1] dark:text-[#7dd3fc]">
            <ShieldCheck className="h-3.5 w-3.5" />
            {t("proof.cardTitle")}
          </p>
          {canEditProof && onEditProof && (
            <button
              type="button"
              onClick={onEditProof}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
              data-testid="edit-proof-button"
            >
              <RefreshCw className="h-3 w-3" /> {t("proof.updateProofShort")}
            </button>
          )}
        </div>

        <p className="text-xs leading-relaxed text-foreground whitespace-pre-wrap break-words [overflow-wrap:anywhere]" data-testid="proof-card-comment">
          {proof.comment}
        </p>

        {proof.url && (
          <button
            type="button"
            onClick={() => void openCompletionLink(proof.url!).catch((e) => toast.error(String(e?.message || e)))}
            className="flex w-full items-center gap-1.5 rounded border border-[#0284c7]/25 bg-background/80 px-2 py-1.5 text-left text-[11px] font-medium text-[#0284c7] hover:bg-[#0284c7]/10 dark:border-[#38bdf8]/40 dark:text-[#7dd3fc]"
            title={proof.url}
            data-testid="proof-card-link"
          >
            <Link2 className="h-3 w-3 shrink-0" />
            <span className="truncate">{formatProofLinkLabel(proof.url)}</span>
            <ExternalLink className="ml-auto h-3 w-3 shrink-0 opacity-70" />
          </button>
        )}

        {proof.files && proof.files.length > 0 && (
          <ul className="space-y-1">
            {proof.files.map((f) => (
              <li
                key={f.id}
                className="flex items-center justify-between gap-2 rounded border border-border bg-background/80 px-2 py-1.5"
                data-testid="proof-card-file"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-[#0284c7] dark:text-[#38bdf8]" />
                  <span className="truncate text-[11px] font-medium text-foreground" title={f.name}>
                    {f.name}
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">{formatProofFileSize(f.size)}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={busyFileId === f.id}
                    onClick={() => void handleOpenFile(f)}
                    className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                    title={t("proof.openFile")}
                    aria-label={`${t("proof.openFile")} ${f.name}`}
                    data-testid={`proof-open-file-${f.id}`}
                  >
                    <ExternalLink className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    disabled={busyFileId === f.id}
                    onClick={() => void handleSaveFile(f)}
                    className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                    title={t("proof.saveFileAs")}
                    aria-label={`${t("proof.saveFileAs")} ${f.name}`}
                    data-testid={`proof-save-file-${f.id}`}
                  >
                    <Download className="h-3 w-3" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted-foreground pt-0.5">
          <span className="inline-flex items-center gap-1">
            {proof.completedByName && <Avatar name={proof.completedByName} size={14} />}
            {proof.completedByName}
          </span>
          <span>{formatRelativeTimeLocalized(proof.completedAt)}</span>
        </div>
      </div>
    </div>
  );
}

export const __PROOF_LIMITS_FOR_TEST = { MAX_PROOF_FILE_BYTES };
