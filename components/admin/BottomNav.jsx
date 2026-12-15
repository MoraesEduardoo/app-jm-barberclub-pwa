'use client';

import { useEffect, useMemo } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { CalendarDays, TrendingUp, Users, Clock, Plus } from 'lucide-react';
import { useBarber } from '@/lib/barber-context';
import { warmupAdminTabsData } from '@/lib/admin-cache';
import { PERMISSION_KEYS } from '@/lib/auth';

/**
 * Abas laterais da pílula flutuante inferior (mobile-first no polegar):
 * Esquerda: Agenda, Financeiro
 * Centro: Botão Circular Flutuante Elevado (+ Novo Atendimento / Encaixe)
 * Direita: Clientes (se access_clients), Expediente (se manage_schedule_blocks ou Chefe)
 * Quando nenhuma aba da direita estiver liberada, balanceia automaticamente como:
 * Agenda | + | Financeiro
 */
const AGENDA_TAB = {
  key: 'agenda',
  href: '/admin/agenda',
  label: 'Agenda',
  icon: CalendarDays,
};
const FINANCEIRO_TAB = {
  key: 'financeiro',
  href: '/admin/financeiro',
  label: 'Financeiro',
  icon: TrendingUp,
};
const CLIENTES_TAB = {
  key: 'clientes',
  href: '/admin/clientes',
  label: 'Clientes',
  icon: Users,
};
const EXPEDIENTE_TAB = {
  key: 'expediente',
  href: '/admin/expediente',
  label: 'Expediente',
  icon: Clock,
};

export default function BottomNav() {
  const pathname = usePathname();
  const router = useRouter();
  const {
    barber,
    isChefe,
    scopeBarberId,
    can,
    activeTab,
    setActiveTab,
  } = useBarber();

  const canAccessClients = can(PERMISSION_KEYS.ACCESS_CLIENTS);
  const canManageSchedule =
    Boolean(isChefe) || can(PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS);
  const canManageServices =
    Boolean(isChefe) || can(PERMISSION_KEYS.MANAGE_SERVICES);
  const canAccessGallery = can(PERMISSION_KEYS.ACCESS_GALLERY);

  const { leftTabs, rightTabs } = useMemo(() => {
    const rightCandidates = [];
    if (canAccessClients) rightCandidates.push(CLIENTES_TAB);
    if (canManageSchedule) rightCandidates.push(EXPEDIENTE_TAB);

    if (rightCandidates.length === 0) {
      return {
        leftTabs: [AGENDA_TAB],
        rightTabs: [FINANCEIRO_TAB],
      };
    }

    return {
      leftTabs: [AGENDA_TAB, FINANCEIRO_TAB],
      rightTabs: rightCandidates,
    };
  }, [canAccessClients, canManageSchedule]);

  // Faz prefetch proativo apenas das rotas permitidas para o barbeiro logado
  useEffect(() => {
    const routesToPrefetch = ['/admin/agenda', '/admin/financeiro', '/admin/cancelados'];
    if (canAccessClients) routesToPrefetch.push('/admin/clientes');
    if (canManageSchedule) routesToPrefetch.push('/admin/expediente');
    if (canManageServices) routesToPrefetch.push('/admin/servicos');
    if (canAccessGallery) routesToPrefetch.push('/admin/galeria');
    if (isChefe) {
      routesToPrefetch.push('/admin/camisas', '/admin/equipe');
    }

    routesToPrefetch.forEach((route) => {
      try {
        router.prefetch(route);
      } catch {
        // ignora caso prefetch não esteja disponível
      }
    });
  }, [
    router,
    isChefe,
    canAccessClients,
    canManageSchedule,
    canManageServices,
    canAccessGallery,
  ]);

  const handleWarmupInteraction = () => {
    if (!barber?.id) return;
    warmupAdminTabsData({
      barberId: barber.id,
      scopeBarberId,
      canViewAll:
        can(PERMISSION_KEYS.VIEW_ALL_SCHEDULES) ||
        can(PERMISSION_KEYS.MANAGE_TEAM) ||
        can(PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS) ||
        can(PERMISSION_KEYS.VIEW_GLOBAL_FINANCE),
      canManageServices: can(PERMISSION_KEYS.MANAGE_SERVICES),
    });
  };

  const isTabActive = (key, href) => {
    const isRootDefault = !pathname || pathname === '/' || pathname === '/admin';
    return (
      pathname === href ||
      pathname?.startsWith(`${href}/`) ||
      (key === 'agenda' &&
        (isRootDefault || activeTab === 'agenda') &&
        !pathname?.startsWith('/admin/servicos') &&
        !pathname?.startsWith('/admin/camisas') &&
        !pathname?.startsWith('/admin/expediente') &&
        !pathname?.startsWith('/admin/equipe') &&
        !pathname?.startsWith('/admin/financeiro') &&
        !pathname?.startsWith('/admin/clientes') &&
        !pathname?.startsWith('/admin/cancelados') &&
        !pathname?.startsWith('/admin/galeria'))
    );
  };

  const handleCenterAction = () => {
    handleWarmupInteraction();
    const onAgenda =
      !pathname ||
      pathname === '/' ||
      pathname === '/admin' ||
      pathname.startsWith('/admin/agenda');

    if (onAgenda && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('jm:open-walkin'));
      return;
    }

    setActiveTab('agenda');
    if (typeof window !== 'undefined') {
      window.__jmOpenWalkInOnMount = true;
    }
    router.push('/admin/agenda');
  };

  const renderTabItem = ({ key, href, label, icon: Icon }) => {
    const active = isTabActive(key, href);

    return (
      <li key={href} className="flex-1 min-w-0">
        <Link
          href={href}
          prefetch={true}
          onClick={() => setActiveTab(key)}
          onPointerEnter={handleWarmupInteraction}
          onTouchStart={handleWarmupInteraction}
          className="relative flex flex-col items-center justify-center gap-1 py-2 min-h-[52px] rounded-2xl active:scale-95 transition-all duration-200 touch-manipulation group"
        >
          {/* Indicador visual ativo subtil em vermelho/branco */}
          {active && (
            <span
              className="absolute top-1 h-1 w-5 rounded-full bg-gradient-to-r from-red-500 via-red-400 to-white/90 shadow-[0_0_10px_rgba(239,68,68,0.75)] transition-all duration-200"
              aria-hidden="true"
            />
          )}
          <Icon
            size={19}
            strokeWidth={active ? 2.4 : 1.8}
            className={`transition-all duration-200 ${
              active
                ? 'text-red-500 drop-shadow-[0_0_6px_rgba(239,68,68,0.35)]'
                : 'text-zinc-500 group-hover:text-zinc-300'
            }`}
          />
          <span
            className={`text-[10.5px] leading-none tracking-tight transition-colors duration-200 truncate max-w-full px-1 ${
              active
                ? 'text-white font-semibold'
                : 'text-zinc-500 group-hover:text-zinc-300'
            }`}
          >
            {label}
          </span>
        </Link>
      </li>
    );
  };

  return (
    <div className="fixed inset-x-0 bottom-0 z-40 pointer-events-none px-2.5 sm:px-3.5 pb-[calc(env(safe-area-inset-bottom,0px)+12px)] pt-2 select-none">
      <nav
        className="pointer-events-auto mx-auto max-w-md rounded-full bg-zinc-950/90 backdrop-blur-md border border-zinc-900 shadow-2xl px-1.5 sm:px-2 py-1"
        role="navigation"
        aria-label="Navegação principal do painel"
      >
        <ul className="flex items-center justify-between gap-0.5">
          {leftTabs.map(renderTabItem)}

          {/* Botão Central em Destaque (Circular Flutuante Elevado — 56x56px real em Tailwind v3) */}
          <li className="shrink-0 px-1.5 flex items-center justify-center">
            <button
              type="button"
              onClick={handleCenterAction}
              aria-label="Novo atendimento ou encaixe"
              title="Novo atendimento / Encaixe"
              className="-mt-6 h-14 w-14 rounded-full bg-red-600 hover:bg-red-500 active:bg-red-700 text-white shadow-lg shadow-red-600/40 ring-4 ring-black/95 flex items-center justify-center active:scale-95 transition-all duration-200 touch-manipulation"
            >
              <Plus size={25} strokeWidth={2.6} />
            </button>
          </li>

          {rightTabs.map(renderTabItem)}
        </ul>
      </nav>
    </div>
  );
}

