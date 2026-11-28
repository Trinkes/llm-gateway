import { apiGet, MemberView } from "../lib/api";
import { MobileNav } from "./MobileNav";
import { authClient } from "@contentgrowth/content-auth";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  FlaskConical,
  Boxes,
  Gauge,
  KeyRound,
  LayoutDashboard,
  ListTree,
  LogOut,
  Mail,
  PlugZap,
  ScrollText,
  Settings,
  Users,
} from "lucide-react";
import { useState } from "react";
import { NavLink, Navigate, Outlet, useNavigate } from "react-router-dom";

interface OrgInfo {
  id: string;
  name: string;
}

function useSession() {
  return useQuery({
    queryKey: ["session"],
    queryFn: async () => {
      const { data } = await authClient.getSession();
      return data;
    },
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  });
}

const NAV: {
  to: string;
  label: string;
  icon: typeof Users;
  /** [fork] W24: shown to owners/admins only. */
  adminOnly?: boolean;
}[] = [
  { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { to: "/providers", label: "Providers", icon: Boxes },
  { to: "/api-keys", label: "API Keys", icon: KeyRound },
  { to: "/playground", label: "Playground", icon: FlaskConical }, // [fork] W23
  { to: "/analytics", label: "Analytics", icon: Activity },
  { to: "/live", label: "Live", icon: Gauge }, // [fork] W11
  { to: "/power", label: "Power", icon: PlugZap }, // [fork] W13
  { to: "/requests", label: "Requests", icon: ListTree },
  { to: "/email", label: "Email", icon: Mail },
  { to: "/team", label: "Team", icon: Users },
  { to: "/audit", label: "Audit log", icon: ScrollText, adminOnly: true }, // [fork] W24
  { to: "/settings", label: "Settings", icon: Settings },
];

export function AppShell() {
  const navigate = useNavigate();
  const session = useSession();
  const [signingOut, setSigningOut] = useState(false);

  const orgs = useQuery({
    queryKey: ["organizations"],
    queryFn: async () => {
      const { data } = await authClient.organization.list();
      return (data ?? []) as OrgInfo[];
    },
    enabled: !!session.data,
    staleTime: 60_000,
  });

  // [fork] W24: the caller's role, from the same query the Team page uses.
  const members = useQuery({
    queryKey: ["team-members"],
    queryFn: () => apiGet<{ members: MemberView[] }>("/api/team/members"),
    enabled: !!session.data?.session,
    staleTime: 60_000,
  });
  const selfRole = members.data?.members.find((m) => m.self)?.role;
  const isAdmin = selfRole === "owner" || selfRole === "admin";

  if (session.isLoading) {
    return (
      <div className="flex h-screen items-center justify-center text-sm text-gray-400">
        Loading…
      </div>
    );
  }

  if (!session.data?.session || !session.data.user) {
    return <Navigate to="/signin" replace />;
  }

  const user = session.data.user;

  const handleSignOut = async () => {
    setSigningOut(true);
    await authClient.signOut();
    navigate("/signin", { replace: true });
  };

  // [fork] W28: shared by the sidebar and the narrow-screen menu.
  const brand = (
    <>
      <img src="/favicon.svg" alt="" className="h-8 w-8 rounded-md" />
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-gray-900">
          {orgs.data?.find(
            (o) =>
              o.id ===
              (session.data?.session as { activeOrganizationId?: string })
                ?.activeOrganizationId,
          )?.name ?? "Open LLM Proxy"}
        </p>
        <p className="text-xs text-gray-400">Console</p>
      </div>
    </>
  );
  const menu = (
    <>
      <nav className="flex-1 space-y-0.5 overflow-y-auto p-2">
        {NAV.filter((item) => !item.adminOnly || isAdmin).map(
          ({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition ${
                  isActive
                    ? "bg-indigo-50 text-indigo-700"
                    : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"
                }`
              }
            >
              <Icon size={16} />
              {label}
            </NavLink>
          ),
        )}
      </nav>

      <div className="border-t border-gray-100 p-3">
        <div className="mb-2 flex items-center gap-2 rounded-md px-2 py-1.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-gray-200 text-xs font-semibold text-gray-600">
            {(user.name || user.email || "?")[0]?.toUpperCase()}
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-medium text-gray-800">
              {user.name}
            </p>
            <p className="truncate text-[11px] text-gray-400">{user.email}</p>
          </div>
        </div>
        <button
          onClick={handleSignOut}
          disabled={signingOut}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium text-gray-500 hover:bg-gray-100 hover:text-gray-800"
        >
          <LogOut size={14} />
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
      </div>
    </>
  );

  return (
    <div className="flex h-full min-h-screen flex-col lg:flex-row">
      <MobileNav brand={brand}>{menu}</MobileNav>
      <aside className="hidden w-56 shrink-0 flex-col border-r border-gray-200 bg-white lg:flex">
        <div className="flex items-center gap-2 border-b border-gray-100 px-4 py-4">
          {brand}
        </div>
        {menu}
      </aside>

      <main className="flex-1 overflow-y-auto bg-gray-50 p-4 sm:p-6">
        <Outlet />
      </main>
    </div>
  );
}
