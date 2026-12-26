import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@/types";
import { formatString, translate, displayColumnTitle, columnLabelById, priorityLabel } from "@/i18n";
import { setRuntimeLanguage, getRuntimeLanguage } from "@/i18n/runtimeLang";

describe("i18n localization", () => {
  it("defaults to Bahasa Indonesia and supports switching to English", () => {
    expect(DEFAULT_SETTINGS.language).toBe("id");

    setRuntimeLanguage("id");
    expect(getRuntimeLanguage()).toBe("id");
    expect(translate("common.save")).toBe("Simpan");
    expect(columnLabelById("todo")).toBe("Belum Dikerjakan");
    expect(columnLabelById("in_progress")).toBe("Sedang Dikerjakan");
    expect(columnLabelById("done")).toBe("Selesai");

    setRuntimeLanguage("en");
    expect(translate("common.save")).toBe("Save");
    expect(columnLabelById("todo")).toBe("To Do");
    expect(columnLabelById("in_progress")).toBe("In Progress");
    expect(columnLabelById("done")).toBe("Done");
    setRuntimeLanguage("id");
  });

  it("interpolates variables and keeps untranslated placeholders intact", () => {
    expect(formatString('Menambahkan "{title}"', { title: "Desain UI" })).toBe('Menambahkan "Desain UI"');
    expect(translate("dialogs.deleteConfirmDesc", { title: "Tugas A" }, "id")).toContain('"Tugas A"');
    expect(formatString("{unknown} tetap", {})).toBe("{unknown} tetap");
  });

  it("localizes default column titles while preserving custom user titles", () => {
    expect(displayColumnTitle({ id: "todo", title: "To Do" }, "id")).toBe("Belum Dikerjakan");
    expect(displayColumnTitle({ id: "todo", title: "Belum Dikerjakan" }, "en")).toBe("To Do");
    expect(displayColumnTitle({ id: "done", title: "Done" }, "id")).toBe("Selesai");
    expect(displayColumnTitle({ id: "todo", title: "Backlog Sprint" }, "id")).toBe("Backlog Sprint");
  });

  it("localizes priority badges in both languages", () => {
    expect(priorityLabel("high", "short", "id")).toBe("Tinggi");
    expect(priorityLabel("low", "short", "en")).toBe("Low");
  });
});
