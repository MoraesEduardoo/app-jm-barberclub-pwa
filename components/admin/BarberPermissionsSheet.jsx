'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Loader2,
  Lock,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import BottomSheet from './BottomSheet';
import { PrimaryButton, GhostButton } from './FormField';
import { updateTeamMemberPermissionsBatch } from '@/lib/actions/team';
import {
  BARBER_PERMISSION_DEFINITIONS,
  CHIEF_ONLY_AREAS,
  getRolePermissionPreset,
  normalizePermissions,
} from '@/lib/auth';
import { toast } from '@/lib/toast';

/**
 * Modal centralizado de Permissões do Barbeiro (Exclusivo do Chefe / Matheus).
 * Permite ativar/desativar cada área do painel para o barbeiro selecionado
 * e salvar tudo em uma única transação com auditoria.
 */
export default function BarberPermissionsSheet({ open, onClose, member, onSaved }) {
  const [roleDraft, setRoleDraft] = useState('barber');
  const [permsDraft, setPermsDraft] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !member) return;
    setError('');
    const initialRole = member.role === 'manager' ? 'manager' : 'barber';
    const normalized = normalizePermissions(member.permissions, initialRole);
    const initialMap = {};
    for (const def of BARBER_PERMISSION_DEFINITIONS) {
      initialMap[def.key] = Boolean(normalized[def.key]);
    }
    setRoleDraft(initialRole);
    setPermsDraft(initialMap);
  }, [open, member]);

  const activeCount = useMemo(
    () =>
      BARBER_PERMISSION_DEFINITIONS.filter((def) => Boolean(permsDraft[def.key])).length,
    [permsDraft]
  );

  function applyPreset(nextRole) {
    const preset = getRolePermissionPreset(nextRole);
    const nextMap = {};
    for (const def of BARBER_PERMISSION_DEFINITIONS) {
      nextMap[def.key] = Boolean(preset[def.key]);
    }
    setRoleDraft(nextRole);
    setPermsDraft(nextMap);
  }

  function toggleKey(key) {
    setPermsDraft((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }

  async function handleSave() {
    if (!member?.id || saving) return;
    setSaving(true);
    setError('');
    try {
      const res = await updateTeamMemberPermissionsBatch(member.id, permsDraft, {
        role: roleDraft,
      });
      toast.success(`Permissões de ${member.name} atualizadas!`);
      if (typeof onSaved === 'function') {
        onSaved({
          id: member.id,
          role: res?.role || roleDraft,
          permissions: res?.permissions || permsDraft,
        });
      }
      onClose();
    } catch (err) {
      console.error('[BarberPermissionsSheet] Erro ao salvar permissões:', err);
      setError(err?.message || 'Não foi possível salvar as permissões.');
    } finally {
      setSaving(false);
    }
  }

  if (!member) return null;

  return (
    <BottomSheet
      open={open}
      onClose={saving ? () => {} : onClose}
      title={`Permissões • ${member.name}`}
    >
      <div className="space-y-4 pb-2">
        {error && (
          <div className="rounded-xl bg-red-950/50 border border-red-500/40 px-3.5 py-2.5 text-xs text-red-200 leading-snug">
            {error}
          </div>
        )}

        {/* Resumo do profissional */}
        <div className="flex items-center justify-between gap-3 rounded-xl bg-zinc-950 border border-zinc-800/90 p-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-10 w-10 rounded-full bg-elevated border border-zinc-700 flex items-center justify-center text-sm font-bold text-white shrink-0 overflow-hidden">
              {member.avatar_url ? (
                <img src={member.avatar_url} alt="" className="h-full w-full object-cover" />
              ) : (
                member.name?.charAt(0)?.toUpperCase() || '?'
              )}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-white truncate">{member.name}</p>
              <p className="text-[11px] text-zinc-400 truncate">
                {activeCount} de {BARBER_PERMISSION_DEFINITIONS.length} módulos liberados
              </p>
            </div>
          </div>

          <span className="shrink-0 rounded-full border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[10px] font-semibold text-zinc-200">
            {roleDraft === 'manager' ? 'Gerente' : 'Barbeiro'}
          </span>
        </div>

        {/* Atalhos de Perfil (Presets) */}
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold text-zinc-400 flex items-center gap-1.5">
            <ShieldCheck size={13} className="text-accent-light" />
            Atalho rápido de perfil (pode personalizar abaixo)
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => applyPreset('barber')}
              className={`min-h-[56px] p-2.5 rounded-xl border text-left transition-all active:scale-[0.98] touch-manipulation ${
                roleDraft === 'barber'
                  ? 'bg-zinc-800/90 border-zinc-500 text-white'
                  : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:border-zinc-700'
              }`}
            >
              <p className="text-xs font-bold text-white">Barbeiro</p>
              <p className="text-[10.5px] text-zinc-400 mt-0.5 leading-tight">
                Agenda própria, caixa pessoal, conveniência, clientes e galeria
              </p>
            </button>

            <button
              type="button"
              disabled={saving}
              onClick={() => applyPreset('manager')}
              className={`min-h-[56px] p-2.5 rounded-xl border text-left transition-all active:scale-[0.98] touch-manipulation ${
                roleDraft === 'manager'
                  ? 'bg-emerald-500/15 border-emerald-500/60 text-white'
                  : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:border-zinc-700'
              }`}
            >
              <p className="text-xs font-bold text-emerald-300">Gerente</p>
              <p className="text-[10.5px] text-zinc-400 mt-0.5 leading-tight">
                Agenda equipe, serviços, expediente e modo lotado
              </p>
            </button>
          </div>
        </div>

        {/* Switches individuais por módulo */}
        <div className="rounded-2xl bg-zinc-950 border border-zinc-800/90 p-3 space-y-1">
          <div className="flex items-center justify-between pb-2 border-b border-zinc-800/70">
            <span className="text-xs font-bold text-white flex items-center gap-1.5">
              <SlidersHorizontal size={13} className="text-accent-light" />
              O que {member.name.split(' ')[0]} pode acessar
            </span>
            <span className="text-[10px] font-mono text-zinc-400">
              {activeCount}/{BARBER_PERMISSION_DEFINITIONS.length}
            </span>
          </div>

          <div className="divide-y divide-zinc-800/70">
            {BARBER_PERMISSION_DEFINITIONS.map((def) => {
              const checked = Boolean(permsDraft[def.key]);
              return (
                <div
                  key={def.key}
                  className="py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-xs font-semibold leading-tight ${
                        checked ? 'text-white' : 'text-zinc-300'
                      }`}
                    >
                      {def.label}
                    </p>
                    <p className="text-[11px] text-zinc-500 leading-snug mt-0.5">
                      {def.description}
                    </p>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    aria-label={`${def.label} para ${member.name}`}
                    disabled={saving}
                    onClick={() => toggleKey(def.key)}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 border-transparent transition-all touch-manipulation select-none ${
                      checked
                        ? 'bg-accent shadow-sm shadow-accent/35'
                        : 'bg-zinc-800 hover:bg-zinc-700'
                    } ${saving ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer active:scale-95'}`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                        checked ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>
              );
            })}
          </div>

          <p className="text-[10.5px] text-zinc-500 pt-2 border-t border-zinc-800/70 leading-snug">
            Regra preservada: cada barbeiro sempre mantém acesso à própria agenda e aos próprios ganhos/comissões.
          </p>
        </div>

        {/* Áreas permanentemente travadas como exclusivas do Chefe */}
        <div className="rounded-xl bg-amber-950/20 border border-amber-500/30 p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-amber-300">
            <Lock size={13} />
            <span>Exclusivos do Chefe (bloqueados para barbeiros)</span>
          </div>
          <div className="space-y-1.5">
            {CHIEF_ONLY_AREAS.map((area) => (
              <div
                key={area.key}
                className="flex items-start gap-2 text-[11px] text-zinc-300 leading-snug"
              >
                <Lock size={11} className="text-amber-400/80 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <span className="font-semibold text-zinc-200">{area.label}</span>
                  <span className="text-zinc-500"> — {area.description}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Botões de ação */}
        <div className="pt-1 space-y-2">
          <PrimaryButton
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="w-full min-h-[46px]"
          >
            {saving ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 size={16} className="animate-spin" />
                <span>Salvando permissões…</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-2">
                <Check size={16} />
                <span>Salvar permissões</span>
              </span>
            )}
          </PrimaryButton>

          <GhostButton
            type="button"
            disabled={saving}
            onClick={onClose}
            className="w-full min-h-[44px]"
          >
            Cancelar
          </GhostButton>
        </div>
      </div>
    </BottomSheet>
  );
}
