'use client';

import { useEffect, useState, useCallback, useMemo } from 'react';
import Link from 'next/link';
import {
  Plus,
  Lock,
  ShieldCheck,
  SlidersHorizontal,
  Users2,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Loader2,
} from 'lucide-react';
import { useBarber } from '@/lib/barber-context';
import { cacheKeys, hasCache } from '@/lib/admin-cache';
import { reorderTeamMembers } from '@/lib/actions/team';
import { toast } from '@/lib/toast';
import TeamMemberCard from '@/components/admin/TeamMemberCard';
import AddMemberSheet from '@/components/admin/AddMemberSheet';
import BarberPermissionsSheet from '@/components/admin/BarberPermissionsSheet';

export default function EquipePage() {
  const { isChefe, team, setTeam, refreshTeam } = useBarber();
  const [loading, setLoading] = useState(() =>
    isChefe ? !(hasCache(cacheKeys.team()) || team.length > 0) : false
  );
  const [sheetOpen, setSheetOpen] = useState(false);
  const [permissionsTarget, setPermissionsTarget] = useState(null);
  const [savingOrder, setSavingOrder] = useState(false);

  const load = useCallback(
    async ({ silent = false, force = false } = {}) => {
      if (!isChefe) return;
      if (!silent && !hasCache(cacheKeys.team())) {
        setLoading(true);
      }
      try {
        await refreshTeam({ force });
      } finally {
        setLoading(false);
      }
    },
    [isChefe, refreshTeam]
  );

  const handleMemberRemoved = useCallback(
    (memberId) => {
      if (!memberId) return;
      setTeam((prev) => prev.filter((item) => item.id !== memberId));
    },
    [setTeam]
  );

  const handlePermissionsSaved = useCallback(
    ({ id, role, permissions }) => {
      setTeam((prev) =>
        prev.map((item) =>
          String(item.id) === String(id)
            ? {
                ...item,
                role: role || item.role,
                permissions: permissions || item.permissions,
              }
            : item
        )
      );
      load({ silent: true, force: true });
    },
    [setTeam, load]
  );

  useEffect(() => {
    if (!isChefe) return;
    if (hasCache(cacheKeys.team())) {
      setLoading(false);
      load({ silent: true, force: false });
    } else {
      load({ silent: false, force: true });
    }
  }, [isChefe, load]);

  // Lista ordenada completa para controle de exibição (1º, 2º, 3º...) no Chatbot e no Painel
  const orderedTeam = useMemo(() => {
    return [...(team || [])].sort((a, b) => {
      const ordA = Number.isFinite(Number(a?.display_order)) ? Number(a.display_order) : 9999;
      const ordB = Number.isFinite(Number(b?.display_order)) ? Number(b.display_order) : 9999;
      if (ordA !== ordB) return ordA - ordB;
      if (a.role === 'admin' && b.role !== 'admin') return -1;
      if (b.role === 'admin' && a.role !== 'admin') return 1;
      return String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR');
    });
  }, [team]);

  // Destaca primeiro os barbeiros da equipe (ex.: William) e depois a administração (Chefe)
  const { teamBarbers, chiefMembers } = useMemo(() => {
    const barbersList = [];
    const chiefsList = [];
    for (const m of orderedTeam) {
      if (m.role === 'admin') chiefsList.push(m);
      else barbersList.push(m);
    }
    return { teamBarbers: barbersList, chiefMembers: chiefsList };
  }, [orderedTeam]);

  const handleMoveMember = useCallback(
    async (index, direction) => {
      if (!isChefe || savingOrder) return;
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= orderedTeam.length) return;

      const previousTeam = team;
      const nextOrdered = [...orderedTeam];
      const [moved] = nextOrdered.splice(index, 1);
      nextOrdered.splice(targetIndex, 0, moved);

      const withOrder = nextOrdered.map((member, idx) => ({
        ...member,
        display_order: idx + 1,
      }));
      setTeam(withOrder);
      setSavingOrder(true);

      try {
        const res = await reorderTeamMembers(withOrder.map((m) => m.id));
        if (res?.warning) {
          toast.warning(res.warning);
        } else {
          toast.success('Ordem de exibição atualizada no painel e no chatbot!');
        }
        await load({ silent: true, force: true });
      } catch (err) {
        console.error('[EquipePage] Erro ao reordenar profissionais:', err);
        setTeam(previousTeam);
        toast.error(err?.message || 'Não foi possível salvar a ordem dos profissionais.');
      } finally {
        setSavingOrder(false);
      }
    },
    [isChefe, savingOrder, orderedTeam, team, setTeam, load]
  );

  // Bloqueio explícito para qualquer perfil que não seja Chefe (Matheus)
  if (!isChefe) {
    return (
      <div className="mx-auto max-w-md px-4 pt-12 pb-8">
        <div className="rounded-2xl bg-surface border border-zinc-800 p-6 text-center space-y-4">
          <div className="h-12 w-12 rounded-2xl bg-zinc-900 border border-zinc-800 text-zinc-400 flex items-center justify-center mx-auto">
            <Lock size={22} />
          </div>
          <div className="space-y-1">
            <h1 className="text-base font-bold text-white">Acesso exclusivo do Chefe</h1>
            <p className="text-xs text-zinc-400 leading-relaxed">
              A gestão da equipe, comissões e permissões dos barbeiros é restrita ao administrador da barbearia.
            </p>
          </div>
          <Link
            href="/admin/agenda"
            className="min-h-[44px] w-full rounded-xl bg-accent hover:bg-accent-light text-white text-xs font-bold inline-flex items-center justify-center active:scale-95 transition-all touch-manipulation"
          >
            Voltar para a Agenda
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-3.5 sm:px-4 pt-4 pb-8 space-y-4">
      {/* Cabeçalho centralizado de Equipe & Permissões (Exclusivo do Chefe) */}
      <div className="rounded-2xl bg-surface border border-zinc-800/90 p-4 space-y-3">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="h-10 w-10 rounded-xl bg-blue-500/15 border border-blue-500/35 text-blue-300 flex items-center justify-center shrink-0">
              <Users2 size={19} />
            </span>
            <div className="min-w-0">
              <h1 className="text-base font-bold text-white leading-tight truncate">
                Equipe & Permissões
              </h1>
              <p className="text-xs text-zinc-400 truncate">
                {team.length} {team.length === 1 ? 'profissional' : 'profissionais'} na barbearia
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            className="min-h-[42px] px-3.5 rounded-xl bg-accent hover:bg-accent-light text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-md shadow-red-900/30 active:scale-95 transition-all touch-manipulation shrink-0"
          >
            <Plus size={15} strokeWidth={2.5} />
            <span>Adicionar</span>
          </button>
        </div>

        <div className="rounded-xl bg-zinc-950 border border-zinc-800/80 px-3 py-2.5 flex items-start gap-2 text-[11px] text-zinc-400 leading-snug">
          <SlidersHorizontal size={14} className="text-accent-light shrink-0 mt-0.5" />
          <span>
            Defina exatamente o que cada barbeiro pode acessar no painel. <b className="text-zinc-200">Catálogo de Camisas</b> e <b className="text-zinc-200">Equipe & Permissões</b> permanecem sempre travados para o Chefe.
          </span>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2.5">
          {[...Array(2)].map((_, i) => (
            <div key={i} className="h-32 rounded-2xl bg-surface animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="space-y-5">
          {/* Controle de Ordem de Exibição (1º, 2º, 3º...) — reflete no Chatbot e no Painel */}
          {orderedTeam.length > 1 && (
            <section className="rounded-2xl bg-surface border border-zinc-800/90 p-3.5 sm:p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <ArrowUpDown size={14} className="text-accent-light shrink-0" />
                  <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-200 truncate">
                    Ordem de Exibição no Chatbot
                  </h2>
                </div>
                {savingOrder ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-accent-light shrink-0">
                    <Loader2 size={12} className="animate-spin" />
                    Salvando…
                  </span>
                ) : (
                  <span className="text-[10.5px] text-zinc-500 shrink-0">
                    1º aparece primeiro
                  </span>
                )}
              </div>

              <div className="space-y-1.5">
                {orderedTeam.map((member, idx) => (
                  <div
                    key={member.id}
                    className="flex items-center justify-between gap-2 rounded-xl bg-zinc-950/90 border border-zinc-800/85 px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="h-7 w-7 rounded-lg bg-zinc-900 border border-zinc-700/80 text-xs font-bold text-white flex items-center justify-center shrink-0">
                        {idx + 1}º
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-semibold text-white truncate leading-tight">
                          {member.name}
                        </p>
                        <p className="text-[10px] text-zinc-500 truncate">
                          {member.role === 'admin'
                            ? 'Chefe'
                            : member.role === 'manager'
                            ? 'Gerente'
                            : 'Barbeiro'}
                          {member.active === false ? ' · Inativo' : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={savingOrder || idx === 0}
                        onClick={() => handleMoveMember(idx, -1)}
                        aria-label={`Subir ${member.name} na ordem`}
                        title="Subir posição"
                        className="h-11 w-11 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 disabled:opacity-30 flex items-center justify-center active:scale-95 transition-all touch-manipulation"
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        type="button"
                        disabled={savingOrder || idx === orderedTeam.length - 1}
                        onClick={() => handleMoveMember(idx, 1)}
                        aria-label={`Descer ${member.name} na ordem`}
                        title="Descer posição"
                        className="h-11 w-11 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 disabled:opacity-30 flex items-center justify-center active:scale-95 transition-all touch-manipulation"
                      >
                        <ArrowDown size={15} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Seção 1: Barbeiros da Equipe (ex.: William) em destaque no topo */}
          {teamBarbers.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                  Barbeiros da Equipe ({teamBarbers.length})
                </h2>
                <span className="text-[11px] text-zinc-500">Permissões configuráveis</span>
              </div>

              <div className="space-y-3">
                {teamBarbers.map((member) => (
                  <TeamMemberCard
                    key={member.id}
                    member={member}
                    onChanged={handleMemberRemoved}
                    onUpdated={() => load({ silent: true, force: true })}
                    onOpenPermissions={() => setPermissionsTarget(member)}
                  />
                ))}
              </div>
            </section>
          )}

          {/* Seção 2: Chefe / Administração */}
          {chiefMembers.length > 0 && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-xs font-bold uppercase tracking-wider text-amber-400/90 flex items-center gap-1.5">
                  <ShieldCheck size={13} />
                  Administração (Chefe)
                </h2>
                <span className="text-[11px] text-zinc-500">Acesso total</span>
              </div>

              <div className="space-y-3">
                {chiefMembers.map((member) => (
                  <TeamMemberCard
                    key={member.id}
                    member={member}
                    onChanged={handleMemberRemoved}
                    onUpdated={() => load({ silent: true, force: true })}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      <AddMemberSheet
        open={sheetOpen}
        onClose={() => {
          setSheetOpen(false);
          load({ silent: true, force: true });
        }}
      />

      <BarberPermissionsSheet
        open={Boolean(permissionsTarget)}
        onClose={() => setPermissionsTarget(null)}
        member={permissionsTarget}
        onSaved={handlePermissionsSaved}
      />
    </div>
  );
}
