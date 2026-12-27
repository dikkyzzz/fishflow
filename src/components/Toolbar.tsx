import { useRef } from "react";
import { ArrowUpDown, BarChart3, Check, Filter, RotateCcw, Search, UserCheck, X } from "lucide-react";
import type { DeadlineFilter, FilterState, SortMode } from "@/types";
import { PERSONAL_GROUP_ID, PRIORITIES } from "@/types";
import { useSettingsStore } from "@/stores/settingsStore";
import { useGroupStore } from "@/stores/groupStore";
import { hasActiveFilters } from "@/lib/filters";
import { priorityLabel, useI18n } from "@/i18n";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

interface ToolbarProps {
  searchInputRef?: React.RefObject<HTMLInputElement>;
  filteredCount: number;
  totalCount: number;
  compact?: boolean;
  dense?: boolean;
  progressSlot?: React.ReactNode;
}

export function Toolbar({ searchInputRef, filteredCount, totalCount, compact = false, dense = false, progressSlot }: ToolbarProps) {
  const { t } = useI18n();
  const filter = useSettingsStore((s) => s.filter);
  const setFilter = useSettingsStore((s) => s.setFilter);
  const togglePriorityFilter = useSettingsStore((s) => s.togglePriorityFilter);
  const resetFilter = useSettingsStore((s) => s.resetFilter);
  const openDoneReports = useSettingsStore((s) => s.openDoneReports);

  const internalRef = useRef<HTMLInputElement>(null);
  const inputRef = searchInputRef ?? internalRef;
  const active = hasActiveFilters(filter);
  const assigneeFilter = filter.assigneeFilter || "all";
  const hasNonSearchFilter =
    filter.priorities.length > 0 ||
    filter.deadline !== "all" ||
    assigneeFilter !== "all" ||
    filter.doneDate !== "all";

  const activeGroupId = useGroupStore((s) => s.activeGroupId);
  const groups = useGroupStore((s) => s.groups);
  const user = useGroupStore((s) => s.user);
  const isCloud = activeGroupId !== PERSONAL_GROUP_ID;
  const members = isCloud
    ? (groups.find((g) => g.id === activeGroupId)?.members ?? [])
    : [];

  const sortLabels: Record<SortMode, string> = {
    manual: t("toolbar.sortManual"),
    priority: t("toolbar.sortPriority"),
    deadline: t("toolbar.sortDeadline"),
    created: t("toolbar.sortCreated"),
    title: t("toolbar.sortTitle"),
  };
  const sortShort: Record<SortMode, string> = {
    manual: t("toolbar.sortManualShort"),
    priority: t("toolbar.sortPriorityShort"),
    deadline: t("toolbar.sortDeadlineShort"),
    created: t("toolbar.sortCreatedShort"),
    title: t("toolbar.sortTitleShort"),
  };

  const deadlineOptions: Array<{ value: DeadlineFilter; label: string }> = [
    { value: "all", label: t("toolbar.allDeadlines") },
    { value: "today", label: t("toolbar.dueToday") },
    { value: "week", label: t("toolbar.dueWeek") },
    { value: "overdue", label: t("toolbar.overdue") },
    { value: "has_deadline", label: t("toolbar.hasDeadline") },
    { value: "no_deadline", label: t("toolbar.noDeadline") },
  ];

  const doneDateOptions: Array<{ value: FilterState["doneDate"]; label: string; testid: string }> = [
    { value: "all", label: t("toolbar.doneAll"), testid: "done-date-option-all" },
    { value: "today", label: t("toolbar.doneToday"), testid: "done-date-option-today" },
    { value: "week", label: t("toolbar.doneWeek"), testid: "done-date-option-week" },
    { value: "date", label: t("toolbar.donePickDate"), testid: "done-date-option-date" },
  ];

  return (
    <div data-tour="toolbar" className={cn("flex w-full items-center gap-1.5", compact ? "flex-nowrap" : "flex-nowrap")}>
      {/* Search */}
      <div className="relative flex-1 min-w-0 max-w-[360px]" data-tour="search">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={inputRef}
          value={filter.search}
          onChange={(e) => setFilter({ search: e.target.value })}
          placeholder={compact ? t("toolbar.searchAria") : t("toolbar.searchPlaceholder")}
          aria-label={t("toolbar.searchAria")}
          className={cn("pl-8 pr-7 text-xs bg-card", dense ? "h-7 text-[11px]" : "h-8")}
        />
        {filter.search && (
          <button
            type="button"
            onClick={() => setFilter({ search: "" })}
            aria-label={t("toolbar.clearSearch")}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Filter popover */}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant={hasNonSearchFilter ? "secondary" : "outline"}
            size="sm"
            aria-label={t("toolbar.filter")}
            data-testid="filter-menu-trigger"
            data-tour="filter-menu"
            className={cn(dense ? "h-7 px-2 shrink-0" : "h-8 shrink-0 px-2.5", "gap-1.5", hasNonSearchFilter && "ring-1 ring-ring/30")}
            title={t("toolbar.filter")}
          >
            <Filter className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("toolbar.filter")}</span>
            {hasNonSearchFilter && (
              <span className="ml-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                {filter.priorities.length +
                  (filter.deadline !== "all" ? 1 : 0) +
                  (assigneeFilter !== "all" ? 1 : 0) +
                  (filter.doneDate !== "all" ? 1 : 0)}
              </span>
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-3.5">
          <div className="space-y-4">
            <div>
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs font-semibold text-foreground">{t("toolbar.priority")}</p>
                {filter.priorities.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setFilter({ priorities: [] })}
                    className="text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    {t("common.clear")}
                  </button>
                )}
              </div>
              <div className="flex gap-1.5">
                {PRIORITIES.map((p) => {
                  const selected = filter.priorities.includes(p);
                  return (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => togglePriorityFilter(p)}
                      className={cn(
                        "flex-1 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                        selected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      {priorityLabel(p, "short")}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs font-semibold text-foreground">{t("toolbar.deadline")}</p>
              <div className="space-y-0.5">
                {deadlineOptions.map((opt) => {
                  const selected = filter.deadline === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setFilter({ deadline: opt.value })}
                      className={cn(
                        "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer",
                        selected
                          ? "bg-accent text-foreground font-medium"
                          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                      )}
                    >
                      {opt.label}
                      {selected && <Check className="h-3.5 w-3.5" />}
                    </button>
                  );
                })}
              </div>
            </div>

            <div data-testid="done-date-filter-section">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs font-semibold text-foreground">{t("toolbar.doneSection")}</p>
                {filter.doneDate !== "all" && (
                  <button
                    type="button"
                    onClick={() => setFilter({ doneDate: "all", doneDateValue: "" })}
                    className="text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    {t("common.clear")}
                  </button>
                )}
              </div>
              <div className="space-y-0.5">
                {doneDateOptions.map((opt) => {
                  const selected = filter.doneDate === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      data-testid={opt.testid}
                      onClick={() =>
                        setFilter({
                          doneDate: opt.value,
                          doneDateValue: opt.value === "date" ? filter.doneDateValue || toLocalDateInputValue(new Date()) : "",
                        })
                      }
                      className={cn(
                        "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer",
                        selected
                          ? "bg-accent text-foreground font-medium"
                          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                      )}
                    >
                      {opt.label}
                      {selected && <Check className="h-3.5 w-3.5" />}
                    </button>
                  );
                })}
              </div>
              {filter.doneDate === "date" && (
                <input
                  type="date"
                  data-testid="done-date-input"
                  aria-label={t("toolbar.donePickDate")}
                  value={filter.doneDateValue}
                  onChange={(e) => setFilter({ doneDateValue: e.target.value })}
                  className="mt-2 h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                />
              )}
            </div>

            {isCloud && (
              <div data-testid="assignee-filter-section">
                <p className="mb-2 text-xs font-semibold text-foreground">{t("toolbar.assigneeFilter")}</p>
                <select
                  value={assigneeFilter}
                  onChange={(e) => setFilter({ assigneeFilter: e.target.value })}
                  aria-label={t("toolbar.assigneeFilter")}
                  data-testid="assignee-filter-select"
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                >
                  <option value="all">{t("toolbar.allAssignees")}</option>
                  {user && <option value="me">{t("toolbar.onlyMine")}</option>}
                  <option value="unassigned">{t("toolbar.unassignedOnly")}</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {active && (
              <Button variant="outline" size="sm" className="w-full" onClick={resetFilter}>
                <RotateCcw className="h-3.5 w-3.5" /> {t("toolbar.resetAll")}
              </Button>
            )}
          </div>
        </PopoverContent>
      </Popover>

      {/* My Tasks quick filter (Cloud groups only) */}
      {isCloud && (
        <Button
          variant={assigneeFilter === "me" ? "secondary" : "outline"}
          size="sm"
          onClick={() => setFilter({ assigneeFilter: assigneeFilter === "me" ? "all" : "me" })}
          aria-pressed={assigneeFilter === "me"}
          title={t("toolbar.myTasksTip")}
          aria-label={t("toolbar.myTasks")}
          data-testid="my-tasks-filter-button"
          data-tour="my-tasks"
          className={cn(
            dense ? "h-7 px-2 shrink-0" : "h-8 shrink-0 px-2.5",
            "gap-1.5",
            assigneeFilter === "me" && "ring-1 ring-ring/30",
          )}
        >
          <UserCheck className="h-3.5 w-3.5" />
          <span className={dense ? "hidden xl:inline" : "hidden lg:inline"}>{t("toolbar.myTasks")}</span>
        </Button>
      )}

      {/* Sort dropdown */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant={filter.sortMode !== "manual" ? "secondary" : "outline"}
            size="sm"
            className={cn(dense ? "h-7 px-2 shrink-0" : "h-8 shrink-0 px-2.5", "gap-1.5")}
            title={t("toolbar.sortBy")}
            aria-label={t("toolbar.sortBy")}
          >
            <ArrowUpDown className="h-3.5 w-3.5" />
            <span className="hidden md:inline">{sortShort[filter.sortMode]}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          <DropdownMenuLabel className="text-[11px]">{t("toolbar.sortBy")}</DropdownMenuLabel>
          {(Object.keys(sortLabels) as SortMode[]).map((key) => (
            <DropdownMenuItem
              key={key}
              onSelect={() => setFilter({ sortMode: key })}
              className="justify-between"
            >
              <span>{sortLabels[key]}</span>
              {filter.sortMode === key && <Check className="h-3.5 w-3.5" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      {active && (
        <Button
          variant="ghost"
          size="sm"
          className="h-8 shrink-0 px-2"
          onClick={resetFilter}
          title={`${t("toolbar.showing", { filtered: filteredCount, total: totalCount })} — ${t("common.reset")}`}
          aria-label={t("toolbar.resetAll")}
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </Button>
      )}

      {/* v1.4.2: done-task daily report & archive */}
      <Button
        variant="outline"
        size="sm"
        onClick={openDoneReports}
        title={t("report.title")}
        aria-label={t("report.title")}
        data-testid="done-reports-button"
        data-tour="done-reports"
        className={cn(dense ? "h-7 px-2 shrink-0" : "h-8 shrink-0 px-2.5", "gap-1.5")}
      >
        <BarChart3 className="h-3.5 w-3.5" />
        <span className={dense ? "hidden xl:inline" : "hidden lg:inline"}>{t("report.shortTitle")}</span>
      </Button>

      {progressSlot}
    </div>
  );
}

function toLocalDateInputValue(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
