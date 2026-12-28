import Database from "@tauri-apps/plugin-sql";
import { DEFAULT_COLUMNS } from "@/types";
import { generateInitialPositions } from "@/lib/ordering";
import { createId } from "@/lib/utils";

export const DB_URL = "sqlite:taskflow.db";

let dbPromise: Promise<Database> | null = null;

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * True when the app runs as the web build (browser without the Tauri IPC bridge).
 * The web runtime never touches local SQLite: cloud group boards + localStorage
 * settings are the only persistence layers available.
 */
export function isWebRuntime(): boolean {
  return typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window);
}

export function getDatabase(): Promise<Database> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await Database.load(DB_URL);
      // SQLite pragmas for durability and concurrency safety
      await db.execute("PRAGMA foreign_keys = ON;");
      await db.execute("PRAGMA busy_timeout = 5000;");
      try {
        await db.execute("PRAGMA journal_mode = WAL;");
      } catch {
        // WAL may already be set by pool; non-fatal
      }
      return db;
    })().catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

/**
 * Ensure the three Kanban columns exist and seed a small set of realistic
 * starter tasks on the very first run only.
 */
export async function ensureSeedData(): Promise<void> {
  const db = await getDatabase();

  for (const col of DEFAULT_COLUMNS) {
    await db.execute("INSERT OR IGNORE INTO columns (id, title, position) VALUES ($1, $2, $3)", [
      col.id,
      col.title,
      col.position,
    ]);
  }

  const meta = await db.select<Array<{ value: string }>>(
    "SELECT value FROM meta WHERE key = 'seed_version'",
  );
  if (meta.length > 0) return;

  const now = new Date();
  const todayEvening = new Date(now);
  todayEvening.setHours(17, 0, 0, 0);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(10, 0, 0, 0);

  const toLocal = (d: Date) => {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const positions = generateInitialPositions(5);
  let isIndonesian = true;
  try {
    const cached = localStorage.getItem("taskflow.settings.cache.v1");
    if (cached) {
      isIndonesian = (JSON.parse(cached) as { language?: string }).language !== "en";
    }
  } catch {
    // default id
  }

  const starterTasks = isIndonesian
    ? [
        {
          title: "Selamat datang di FishFlow — geser kartu antar kolom",
          description:
            "Geser kartu antara Belum Dikerjakan, Sedang Dikerjakan, dan Selesai. Perubahan tersimpan otomatis di SQLite.",
          status: "in_progress",
          priority: "high",
          deadline: toLocal(todayEvening),
        },
        {
          title: "Klik kartu untuk mengubah detail, prioritas, dan tenggat",
          description:
            "Buka detail task untuk mengatur tenggat, prioritas, atau catatan. Tekan N untuk task baru.",
          status: "todo",
          priority: "medium",
          deadline: toLocal(tomorrow),
        },
        {
          title: "Tekan Ctrl + K untuk mencari dan memfilter task",
          description: "Filter berdasarkan prioritas, tenggat, atau kata kunci di judul dan catatan.",
          status: "todo",
          priority: "low",
          deadline: null,
        },
        {
          title: "Sematkan FishFlow dengan tombol Selalu di Atas",
          description:
            "Gunakan Always on Top agar papan tetap di atas jendela lain, atau sembunyikan ke system tray.",
          status: "todo",
          priority: "medium",
          deadline: null,
        },
        {
          title: "Jelajahi system tray, Pengaturan, dan Grup Cloud",
          description:
            "Klik kanan ikon tray untuk aksi cepat, atau login dengan Google untuk berkolaborasi dengan grup.",
          status: "done",
          priority: "low",
          deadline: null,
        },
      ]
    : [
        {
          title: "Welcome to FishFlow — drag me across columns",
          description:
            "Drag cards between To Do, In Progress, and Done. Your changes and ordering are saved automatically in SQLite.",
          status: "in_progress",
          priority: "high",
          deadline: toLocal(todayEvening),
        },
        {
          title: "Click a card to edit details, priority, and deadline",
          description:
            "Open task details to set a deadline, switch priority, or write notes. Press N to create a new task.",
          status: "todo",
          priority: "medium",
          deadline: toLocal(tomorrow),
        },
        {
          title: "Press Ctrl + K to search and filter tasks",
          description: "Filter by priority, deadline range, or search text across titles and notes.",
          status: "todo",
          priority: "low",
          deadline: null,
        },
        {
          title: "Pin FishFlow on top with the Pin button",
          description:
            "Use Always on Top to keep the board floating above other windows, or minimize to the system tray.",
          status: "todo",
          priority: "medium",
          deadline: null,
        },
        {
          title: "Explore system tray & settings",
          description: "Right-click the tray icon for quick actions, or open Settings for theme and startup options.",
          status: "done",
          priority: "low",
          deadline: null,
        },
      ];

  for (let i = 0; i < starterTasks.length; i++) {
    const t = starterTasks[i];
    const created = new Date(now.getTime() - (starterTasks.length - i) * 60_000).toISOString();
    await db.execute(
      `INSERT INTO tasks (id, title, description, status, priority, deadline, position, created_at, updated_at, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        createId(),
        t.title,
        t.description,
        t.status,
        t.priority,
        t.deadline,
        positions[i],
        created,
        created,
        t.status === "done" ? created : null,
      ],
    );
  }

  await db.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('seed_version', '1')");
}
