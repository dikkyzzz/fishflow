import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import type { CompletionFileRef } from "@/types";
import { isTauriRuntime } from "@/db/client";
import { readLocalProofFileData } from "@/db/tasks";
import { MAX_PROOF_FILE_BYTES } from "@/lib/completionProof";
import { normalizeServerUrl } from "@/db/cloudAuth";
import { useGroupStore } from "@/stores/groupStore";

export interface PreparedProofFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  dataBase64: string;
}

export function createProofFileId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `pf-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export interface PickProofFilesResult {
  files: PreparedProofFile[];
  rejected: Array<{ name: string; reason: "size" | "read" }>;
}

/** Opens native file picker and reads up to `maxCount` files (<= 2 MB each). */
export async function readBrowserProofFiles(
  fileList: FileList | ReadonlyArray<File>,
  maxCount: number,
): Promise<PickProofFilesResult> {
  const filesArr = Array.from(fileList as ArrayLike<File>);
  const out: PreparedProofFile[] = [];
  const rejected: PickProofFilesResult["rejected"] = [];

  for (const f of filesArr.slice(0, Math.max(0, maxCount))) {
    try {
      const buf = await f.arrayBuffer();
      const size = buf.byteLength;
      if (size <= 0 || size > MAX_PROOF_FILE_BYTES) {
        rejected.push({ name: f.name, reason: "size" });
        continue;
      }
      out.push({
        id: createProofFileId(),
        name: f.name,
        mime: f.type || guessMime(f.name),
        size,
        dataBase64: arrayBufferToBase64(buf),
      });
    } catch {
      rejected.push({ name: f.name, reason: "read" });
    }
  }
  return { files: out, rejected };
}

function guessMime(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    pdf: "application/pdf",
    txt: "text/plain",
    zip: "application/zip",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  };
  return map[ext] || "application/octet-stream";
}

/** Fetch proof file bytes from cloud server (authorized) or local SQLite for Personal board. */
export async function fetchProofFileBase64(
  file: CompletionFileRef,
  opts: { isCloud: boolean; groupId?: string | null },
): Promise<string> {
  if (!opts.isCloud || !opts.groupId) {
    const local = await readLocalProofFileData(file.id);
    if (!local) throw new Error("File bukti tidak ditemukan di database lokal");
    return local;
  }
  const { serverUrl, token } = useGroupStore.getState();
  if (!token) throw new Error("Sesi login tidak ditemukan");
  const base = normalizeServerUrl(serverUrl);
  const res = await fetch(
    `${base}/groups/${encodeURIComponent(opts.groupId)}/proof-files/${encodeURIComponent(file.id)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) {
    let msg = `Gagal mengambil file bukti (HTTP ${res.status})`;
    try {
      const j = await res.json();
      if (j?.error) msg = String(j.error);
    } catch {
      // keep default message
    }
    throw new Error(msg);
  }
  const buf = await res.arrayBuffer();
  return arrayBufferToBase64(buf);
}

export async function openCompletionLink(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("open_external_url", { url });
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export async function openProofFileDownload(name: string, dataBase64: string): Promise<void> {
  if (!isTauriRuntime()) {
    const bytes = base64ToUint8Array(dataBase64);
    const blob = new Blob([bytes.buffer as ArrayBuffer]);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
    return;
  }
  await invoke("open_proof_file", { name, dataBase64 });
}

export async function saveProofFileDownload(name: string, dataBase64: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  const dest = await save({
    defaultPath: name,
    title: "Simpan file bukti",
  });
  if (!dest) return false;
  await invoke("save_proof_file", { name, dataBase64, destPath: dest });
  return true;
}

/** v1.4.2: save a text file (CSV archive export) via the native save dialog. */
export async function saveCsvDownload(name: string, csvText: string): Promise<boolean> {
  if (!isTauriRuntime()) {
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
    return true;
  }
  const dest = await save({ defaultPath: name, title: "Ekspor CSV" });
  if (!dest) return false;
  const bytes = new TextEncoder().encode(csvText);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  await invoke("save_proof_file", { name, dataBase64: btoa(binary), destPath: dest });
  return true;
}
