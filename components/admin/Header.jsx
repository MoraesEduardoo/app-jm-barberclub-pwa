'use client';

import { useEffect, useState } from 'react';
import { LogOut, ShieldCheck, Eye, X, Menu } from 'lucide-react';
import { useBarber } from '@/lib/barber-context';
import { PERMISSION_KEYS } from '@/lib/auth';
import { getOptimizedStorageUrl } from '@/lib/image-url';
import NotificationBell from './NotificationBell';

const TITLES = {
  '/admin/agenda': 'Agenda',
  '/admin/servicos': 'Serviços & Preços',
  '/admin/camisas': 'Camisas • Loja',
  '/admin/expediente': 'Expediente',
  '/admin/financeiro/completo': 'Despesas & Faturamento',
  '/admin/financeiro': 'Caixa & Faturamento',
  '/admin/equipe': 'Equipe & Permissões',
  '/admin/galeria': 'Galeria de Cortes',
  '/admin/clientes': 'Clientes',
  '/admin/cancelados': 'Cancelados',
  '/admin': 'Agenda',
};

function isScopedPath(pathname) {
  if (!pathname) return true;
  if (pathname.startsWith('/admin/financeiro/completo')) return false;
  return (
    pathname === '/admin' ||
    pathname.startsWith('/admin/agenda') ||
    pathname.startsWith('/admin/expediente') ||
    pathname.startsWith('/admin/financeiro')
  );
}

/**
 * Header:
 * Cabeçalho principal mobile-first do painel administrativo.
 */
export default function Header({ pathname, onOpenProfile, onOpenMenu }) {
  const { barber, isChefe, isManager, can, signOut, isViewingOther, viewedBarber, resetView } = useBarber();
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);

  useEffect(() => {
    if (!confirmingSignOut) return undefined;
    const timer = setTimeout(() => setConfirmingSignOut(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmingSignOut]);
  const canViewOthers =
    can(PERMISSION_KEYS.VIEW_ALL_SCHEDULES) ||
    can(PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS) ||
    can(PERMISSION_KEYS.VIEW_GLOBAL_FINANCE);
  const showViewBanner = canViewOthers && isViewingOther && isScopedPath(pathname);

  const title =
    Object.entries(TITLES).find(([path]) => pathname?.startsWith(path))?.[1] ?? 'Agenda';

  return (
    <header className="sticky top-0 z-30 safe-top bg-black/95 backdrop-blur-md border-b border-zinc-800 select-none">
      <div className="flex items-center justify-between px-3 h-14">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onOpenMenu}
            aria-label="Abrir menu de navegação"
            className="h-9 w-9 rounded-xl flex items-center justify-center text-zinc-300 hover:text-white hover:bg-zinc-800/80 active:scale-95 transition-all touch-manipulation shrink-0"
          >
            <Menu size={21} />
          </button>

          <div className="flex flex-col leading-tight min-w-0">
            <span className="text-white font-semibold text-base truncate">{title}</span>
            <span className="text-zinc-500 text-xs truncate">
              {isChefe ? 'Acesso total' : isManager ? 'Gerência e agenda' : 'Meus atendimentos'} • v2.8.2
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isChefe ? (
            <span className="flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-300 shrink-0">
              <ShieldCheck size={12} />
              Chefe
            </span>
          ) : isManager ? (
            <span className="flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-400 shrink-0">
              <ShieldCheck size={12} />
              Gerente
            </span>
          ) : null}

          {/* Sininho com indicador de push ativo e modal de controle */}
          <NotificationBell />

          {/* Avatar e Perfil */}
          <button
            type="button"
            onClick={onOpenProfile}
            aria-label="Abrir meu perfil"
            className="h-8 w-8 rounded-full bg-elevated border border-zinc-700 overflow-hidden flex items-center justify-center text-xs font-semibold text-white active:scale-95 active:opacity-80 transition-transform touch-manipulation"
          >
            {barber?.avatar_url ? (
              <img
                src={getOptimizedStorageUrl(barber.avatar_url, { width: 96, quality: 80 })}
                alt=""
                loading="lazy"
                decoding="async"
                onError={(e) => {
                  if (e.currentTarget.src !== barber.avatar_url) {
                    e.currentTarget.src = barber.avatar_url;
                  }
                }}
                className="h-full w-full object-cover"
              />
            ) : (
              barber?.name?.charAt(0)?.toUpperCase() ?? '?'
            )}
          </button>

          {/* Sair do painel (confirmação em 2 toques para evitar clique acidental ao lado do avatar) */}
          {!confirmingSignOut ? (
            <button
              type="button"
              onClick={() => setConfirmingSignOut(true)}
              aria-label="Sair do painel"
              title="Sair do painel"
              className="h-9 w-9 rounded-full flex items-center justify-center text-zinc-500 hover:text-zinc-200 active:scale-95 active:text-accent-light active:bg-zinc-900 transition-all touch-manipulation"
            >
              <LogOut size={16} />
            </button>
          ) : (
            <div className="flex items-center gap-1 rounded-full bg-red-950/70 border border-red-500/40 pl-2.5 pr-1 py-0.5">
              <button
                type="button"
                onClick={() => {
                  setConfirmingSignOut(false);
                  signOut();
                }}
                aria-label="Confirmar saída do painel"
                className="text-[11px] font-bold text-red-200 hover:text-white active:scale-95 transition-all touch-manipulation py-1"
              >
                Sair?
              </button>
              <button
                type="button"
                onClick={() => setConfirmingSignOut(false)}
                aria-label="Cancelar saída"
                className="h-6 w-6 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-800/80 transition-all touch-manipulation"
              >
                <X size={12} />
              </button>
            </div>
          )}
        </div>
      </div>

      {showViewBanner && (
        <div className="flex items-center justify-between gap-3 px-4 py-1.5 bg-accent/10 border-t border-accent/30">
          <span className="flex items-center gap-1.5 min-w-0 text-xs text-accent-light">
            <Eye size={13} className="shrink-0" />
            <span className="truncate">
              Visualizando agenda de <strong className="font-semibold">{viewedBarber?.name || 'outro profissional'}</strong>
            </span>
          </span>
          <button
            type="button"
            onClick={resetView}
            className="shrink-0 flex items-center gap-1 rounded-full border border-accent/40 px-2.5 py-0.5 text-[11px] font-medium text-accent-light active:bg-accent/20"
          >
            <X size={11} />
            Minha agenda
          </button>
        </div>
      )}
    </header>
  );
}
