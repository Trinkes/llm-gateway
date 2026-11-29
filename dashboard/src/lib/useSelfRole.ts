// [fork] W31: the caller's role in the organization, to decide what to show.
// The server enforces access on its own.
import { apiGet, MemberView } from "./api";
import { useQuery } from "@tanstack/react-query";

/** undefined while it loads or when it cannot be read. */
export function useSelfRole(enabled = true): string | undefined {
  // The same query the Team page uses.
  const members = useQuery({
    queryKey: ["team-members"],
    queryFn: () => apiGet<{ members: MemberView[] }>("/api/team/members"),
    enabled,
    staleTime: 60_000,
  });
  return members.data?.members.find((m) => m.self)?.role;
}

export function isAdminRole(role: string | undefined): boolean {
  return role === "owner" || role === "admin";
}
