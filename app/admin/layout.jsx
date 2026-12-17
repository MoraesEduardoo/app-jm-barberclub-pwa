"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import dynamic from "next/dynamic";
import { Loader2 } from "lucide-react";
import { endSession } from "@/lib/session";
import { PERMISSION_KEYS } from "@/lib/auth";
import { getCurrentBarber } from "@/lib/actions/session";
import { BarberProvider, useBarber } from "@/lib/barber-context";
import { NotificationProvider } from "@/lib/notifications";
import { cacheKeys, getCache, setCache, invalidateCache } from "@/lib/admin-cache";
import Header from "@/components/admin/Header";
import BottomNav from "@/components/admin/BottomNav";
import ToastStack from "@/components/admin/ToastStack";
import HamburgerDrawer from "@/components/admin/HamburgerDrawer";

// Modais globais carregados sob demanda (somente quando abertos), evitando peso em todas as rotas
const ProfileSheet = dynamic(() => import("@/components/admin/ProfileSheet"), { ssr: false });
const ClientCyclesSheet = dynamic(
  () => import("@/components/admin/ClientCyclesSheet"),
  { ssr: false }
);
const CommissionSettlementSheet = dynamic(
  () => import("@/components/admin/CommissionSettlementSheet"),
  { ssr: false }
);
const BarterManagementSheet = dynamic(
  () => import("@/components/admin/BarterManagementSheet"),
  { ssr: false }
);

function resolveTabFromPathname(pathname) {
  if (!pathname || pathname === "/" || pathname === "/admin" || pathname.startsWith("/admin/agenda")) {
    return "agenda";
  }
  if (pathname.startsWith("/admin/servicos")) return "servicos";
  if (pathname.startsWith("/admin/camisas")) return "camisas";
  if (pathname.startsWith("/admin/expediente")) return "expediente";
  if (pathname.startsWith("/admin/equipe")) return "equipe";
  if (pathname.startsWith("/admin/financeiro")) return "financeiro";
  if (pathname.startsWith("/admin/clientes")) return "clientes";
  if (pathname.startsWith("/admin/cancelados")) return "cancelados";
  if (pathname.startsWith("/admin/galeria")) return "galeria";
  return "agenda";
}

// Vive DENTRO do BarberProvider para poder usar useBarber().
function AdminShell({ children, onProfileUpdated }) {
  const pathname = usePathname();
  const [profileOpen, setProfileOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [recorrenciasOpen, setRecorrenciasOpen] = useState(false);
  const [settlementOpen, setSettlementOpen] = useState(false);
  const [barterOpen, setBarterOpen] = useState(false);
  const {
    barber,
    isChefe,
    can,
    selectedBarberId,
    selectBarber,
    setActiveTab,
  } = useBarber();
  const canViewAllSchedules = can(PERMISSION_KEYS.VIEW_ALL_SCHEDULES);
  const canViewGlobalFinance = can(PERMISSION_KEYS.VIEW_GLOBAL_FINANCE);

  const isDefaultRoot = !pathname || pathname === "/" || pathname === "/admin";
  const effectivePathname = isDefaultRoot ? "/admin/agenda" : pathname;

  useEffect(() => {
    setActiveTab(resolveTabFromPathname(pathname));
  }, [pathname, setActiveTab]);

  // Evento global para abrir Ciclos de Retorno a partir da Agenda sem duplicar o modal
  useEffect(() => {
    const handleOpenCycles = () => setRecorrenciasOpen(true);
    window.addEventListener("jm:open-cycles", handleOpenCycles);
    return () => window.removeEventListener("jm:open-cycles", handleOpenCycles);
  }, []);

  // Notificações isoladas estritamente pelo barbeiro logado (v2.8.2): cada profissional recebe apenas alertas da sua agenda
  return (
    <NotificationProvider barberId={barber.id}>
      <div className="min-h-screen bg-black flex flex-col">
        <Header
          pathname={effectivePathname}
          onOpenProfile={() => setProfileOpen(true)}
          onOpenMenu={() => setDrawerOpen(true)}
        />
        <ToastStack />
        <main className="flex-1 pb-[calc(env(safe-area-inset-bottom,0px)+100px)]">
          {children}
        </main>
        <BottomNav />
      </div>

      <HamburgerDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onOpenRecorrencias={() => setRecorrenciasOpen(true)}
        onOpenSettlement={() => setSettlementOpen(true)}
        onOpenBarter={() => setBarterOpen(true)}
      />

      {isChefe && barterOpen && (
        <BarterManagementSheet
          open={barterOpen}
          onClose={() => setBarterOpen(false)}
        />
      )}

      {recorrenciasOpen && (
        <ClientCyclesSheet
          open={recorrenciasOpen}
          onClose={() => setRecorrenciasOpen(false)}
          scopeBarberId={canViewAllSchedules ? selectedBarberId : barber.id}
        />
      )}

      {canViewGlobalFinance && settlementOpen && (
        <CommissionSettlementSheet
          open={settlementOpen}
          onClose={() => setSettlementOpen(false)}
        />
      )}

      {profileOpen && (
        <ProfileSheet
          open={profileOpen}
          onClose={() => setProfileOpen(false)}
          barber={barber}
          isChefe={isChefe}
          onProfileUpdated={onProfileUpdated}
          selectedBarberId={selectedBarberId}
          onSelectBarber={selectBarber}
        />
      )}
    </NotificationProvider>
  );
}

export default function AdminLayout({ children }) {
  const cachedBarber = getCache(cacheKeys.sessionBarber()) || null;
  const [status, setStatus] = useState(() => (cachedBarber ? "ok" : "loading")); // loading | ok
  const [barber, setBarber] = useState(() => cachedBarber);

  const refreshBarber = useCallback(async () => {
    const res = await getCurrentBarber();
    if (res?.error || !res?.barber) {
      return null;
    }
    setCache(cacheKeys.sessionBarber(), res.barber);
    setBarber(res.barber);
    return res.barber;
  }, []);

  useEffect(() => {
    let active = true;

    async function authenticate() {
      const res = await getCurrentBarber();
      if (!active) return;
      if (res?.error || !res?.barber) {
        invalidateCache();
        await endSession();
        return;
      }
      setCache(cacheKeys.sessionBarber(), res.barber);
      setBarber(res.barber);
      setStatus("ok");
    }

    authenticate();
    return () => {
      active = false;
    };
  }, []);

  const handleSignOut = async () => {
    invalidateCache();
    await endSession();
  };

  if (status === "loading" || !barber) {
    return (
      <div className="min-h-screen bg-black flex flex-col items-center justify-center gap-3">
        <Loader2 className="animate-spin text-accent" size={28} />
        <p className="text-zinc-500 text-sm">Carregando painel…</p>
      </div>
    );
  }

  return (
    <BarberProvider
      barber={barber}
      signOut={handleSignOut}
      refreshBarber={refreshBarber}
    >
      <AdminShell
        onProfileUpdated={(updated) => {
          setCache(cacheKeys.sessionBarber(), updated);
          setBarber(updated);
        }}
      >
        {children}
      </AdminShell>
    </BarberProvider>
  );
}
