import { create } from "zustand";

export const TOUR_STORAGE_PREFIX = "taskflow.tour.completed.v1.";

export function hasCompletedTour(userId: string): boolean {
  try {
    return localStorage.getItem(`${TOUR_STORAGE_PREFIX}${userId}`) === "1";
  } catch {
    return false;
  }
}

export function markTourCompleted(userId: string): void {
  try {
    localStorage.setItem(`${TOUR_STORAGE_PREFIX}${userId}`, "1");
  } catch {
    // ignore storage errors
  }
}

interface TourStoreState {
  active: boolean;
  stepIndex: number;
  userId: string | null;
  start: (userId: string) => void;
  next: () => void;
  prev: () => void;
  stop: () => void;
}

export const useTourStore = create<TourStoreState>((set, get) => ({
  active: false,
  stepIndex: 0,
  userId: null,
  start: (userId) => set({ active: true, stepIndex: 0, userId }),
  next: () => set((s) => ({ stepIndex: s.stepIndex + 1 })),
  prev: () => set((s) => ({ stepIndex: Math.max(0, s.stepIndex - 1) })),
  stop: () => {
    const uid = get().userId;
    if (uid) markTourCompleted(uid);
    set({ active: false, stepIndex: 0 });
  },
}));
