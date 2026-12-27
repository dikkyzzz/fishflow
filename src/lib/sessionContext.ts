import type { UserProfile } from "@/types";

let currentUser: UserProfile | null = null;
let memberDirectory: Array<{ id: string; name: string; picture: string }> = [];

/** Kept in sync by groupStore so taskStore never imports groupStore (avoids circular imports). */
export function setSessionContext(user: UserProfile | null, members?: Array<{ id: string; name: string; picture: string }>): void {
  currentUser = user;
  if (members) memberDirectory = members;
}

export function getSessionUser(): UserProfile | null {
  return currentUser;
}

export function findSessionMember(userId: string): { id: string; name: string; picture: string } | undefined {
  return memberDirectory.find((m) => m.id === userId);
}
