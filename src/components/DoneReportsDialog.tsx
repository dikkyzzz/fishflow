import { useMemo, useState } from "react";
import { toast } from "sonner";
import { CalendarDays, Check, Copy, Download, FileText, Search } from "lucide-react";
import type { Language } from "@/types";
import { useTaskStore } from "@/stores/taskStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useI18n } from "@/i18n";
import {
  archiveHaystack,
  buildArchiveEntries,
  buildDailyEntries,
  buildArchiveCsv,
  buildDailySummaryText,
  formatDoneDate,
  localDateKey,
  type DoneEntry,
} from "@/lib/doneTracking";
import { saveCsvDownload } from "@/desktop/proofFiles";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type ReportTab = "daily" | "archive";

function todayLocalKey(): string {
  return localDateKey(Date.now());
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function EntryRow({ entry, lang, testid }: { entry: DoneEntry; lang: Language; testid: string }) {
  const pics = entry.task.assignees?.length
    ? entry.task.assignees.map((a) => a.name).join(", ")
    : entry.task.assigneeName || "";
  return (
    <div
      data-testid={testid}
      className="flex items-start justify-between gap-2 rounded-md border border-border/60 bg-card px-2.5 py-1.5"
    >
      <div className="min-w-0">
        <p className={cn("text-[12.5px] font-medium leading-snug break-words [overflow-wrap:anywhere] text-foreground")}>
          {entry.task.title}
        </p>
        {pics && <p className="mt-0.5 text-[11px] text-muted-foreground truncate">PIC: {pics}</p>}
      </div>
      <span className="shrink-0 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
        {formatDoneDate(entry.completedAtMs, lang)}
      </span>
    </div>
  );
}

/** v1.4.2: daily completion report (copy-ready summary) + full done archive with CSV export. */
export function DoneReportsDialog() {
  const { t, lang } = useI18n();
  const open = useSettingsStore((s) => s.ui.doneReportsOpen);
  const close = useSettingsStore((s) => s.closeDoneReports);
  const tasks = useTaskStore((s) => s.tasks);

  const [tab, setTab] = useState<ReportTab>("daily");
  const [dayKey, setDayKey] = useState<string>(() => todayLocalKey());
  const [search, setSearch] = useState("");
  const [fromKey, setFromKey] = useState("");
  const [toKey, setToKey] = useState("");
  const [exporting, setExporting] = useState(false);

  const dailyEntries = useMemo(() => (open ? buildDailyEntries(tasks, dayKey) : []), [tasks, dayKey, open]);
  const dailySummary = useMemo(() => buildDailySummaryText(dailyEntries, lang), [dailyEntries, lang]);

  const archiveEntries = useMemo(() => {
    if (!open) return [];
    const q = search.trim().toLowerCase();
    return buildArchiveEntries(tasks).filter((e) => {
      if (q && !archiveHaystack(e.task).includes(q)) return false;
      const d = localDateKey(e.completedAtMs);
      if (fromKey && d < fromKey) return false;
      if (toKey && d > toKey) return false;
      return true;
    });
  }, [tasks, search, fromKey, toKey, open]);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(dailySummary);
    if (ok) toast.success(t("report.copied"));
    else toast.error(t("report.copyFailed"));
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const csv = buildArchiveCsv(archiveEntries, lang);
      const stamp = todayLocalKey();
      const saved = await saveCsvDownload(`fishflow-arsip-${stamp}.csv`, csv);
      if (saved) toast.success(t("report.exported"));
    } catch (err) {
      toast.error(t("report.exportFailed"), { description: err instanceof Error ? err.message : String(err) });
    } finally {
      setExporting(false);
    }
  };

  const tabButton = (id: ReportTab, label: string, icon: React.ReactNode, testid: string) => (
    <button
      type="button"
      data-testid={testid}
      aria-pressed={tab === id}
      onClick={() => setTab(id)}
      className={cn(
        "flex flex-1 items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer",
        tab === id
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent
        data-testid="done-reports-dialog"
        className="max-h-[92vh] overflow-y-auto sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4 text-[#0284c7]" />
            {t("report.title")}
          </DialogTitle>
          <DialogDescription className="text-xs">{t("report.subtitle")}</DialogDescription>
        </DialogHeader>

        <div className="flex gap-1.5" data-testid="report-tabs">
          {tabButton("daily", t("report.tabDaily"), <CalendarDays className="h-3.5 w-3.5" />, "report-tab-daily")}
          {tabButton("archive", t("report.tabArchive"), <FileText className="h-3.5 w-3.5" />, "report-tab-archive")}
        </div>

        {tab === "daily" ? (
          <div className="space-y-3" data-testid="report-daily-panel">
            <div>
              <label className="mb-1 block text-xs font-semibold text-foreground" htmlFor="report-date">
                {t("report.dateLabel")}
              </label>
              <Input
                id="report-date"
                type="date"
                data-testid="report-date-input"
                value={dayKey}
                onChange={(e) => setDayKey(e.target.value || todayLocalKey())}
                className="h-8 text-xs"
              />
            </div>

            <div className="max-h-44 space-y-1.5 overflow-y-auto pr-0.5" data-testid="report-entry-list">
              {dailyEntries.length === 0 ? (
                <p className="py-3 text-center text-xs text-muted-foreground" data-testid="report-empty">
                  {t("report.emptyDaily")}
                </p>
              ) : (
                dailyEntries.map((e) => (
                  <EntryRow key={e.task.id} entry={e} lang={lang} testid="report-entry-row" />
                ))
              )}
            </div>

            <div>
              <p className="mb-1 text-xs font-semibold text-foreground">{t("report.previewLabel")}</p>
              <pre
                data-testid="report-summary-preview"
                className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-border/60 bg-muted/40 p-2.5 text-[11px] leading-relaxed text-foreground"
              >
                {dailySummary}
              </pre>
            </div>

            <Button
              type="button"
              data-testid="report-copy-button"
              onClick={() => void handleCopy()}
              disabled={dailyEntries.length === 0}
              className="w-full gap-1.5"
            >
              <Copy className="h-3.5 w-3.5" />
              {t("report.copy")}
            </Button>
          </div>
        ) : (
          <div className="space-y-3" data-testid="report-archive-panel">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("report.searchPlaceholder")}
                aria-label={t("report.searchPlaceholder")}
                data-testid="archive-search-input"
                className="pl-8 h-8 text-xs bg-card"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted-foreground" htmlFor="archive-from">
                  {t("report.fromLabel")}
                </label>
                <Input
                  id="archive-from"
                  type="date"
                  data-testid="archive-from-input"
                  value={fromKey}
                  onChange={(e) => setFromKey(e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted-foreground" htmlFor="archive-to">
                  {t("report.toLabel")}
                </label>
                <Input
                  id="archive-to"
                  type="date"
                  data-testid="archive-to-input"
                  value={toKey}
                  onChange={(e) => setToKey(e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
            </div>

            <div className="max-h-52 space-y-1.5 overflow-y-auto pr-0.5" data-testid="archive-list">
              {archiveEntries.length === 0 ? (
                <p className="py-3 text-center text-xs text-muted-foreground" data-testid="archive-empty">
                  {t("report.emptyArchive")}
                </p>
              ) : (
                archiveEntries.map((e) => (
                  <EntryRow key={e.task.id} entry={e} lang={lang} testid="archive-row" />
                ))
              )}
            </div>

            <p className="text-[11px] text-muted-foreground" data-testid="archive-count">
              {t("report.count", { n: archiveEntries.length })}
            </p>

            <Button
              type="button"
              variant="outline"
              data-testid="archive-export-button"
              onClick={() => void handleExport()}
              disabled={archiveEntries.length === 0 || exporting}
              className="w-full gap-1.5"
            >
              {exporting ? <Check className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
              {t("report.exportCsv")}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
