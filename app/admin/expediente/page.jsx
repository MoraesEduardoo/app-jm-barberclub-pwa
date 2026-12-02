"use client";

import { useEffect, useState, useCallback } from "react";
import { CalendarOff, Plus, Trash2, Save, Loader2, Lock } from "lucide-react";
import { useBarber } from "@/lib/barber-context";
import { PERMISSION_KEYS } from "@/lib/auth";
import { WEEKDAYS } from "@/lib/constants/schedule";
import {
  listSchedule,
  saveScheduleBatch,
  listExceptions,
  createException,
  deleteException,
} from "@/lib/actions/schedule";
import {
  cacheKeys,
  getCache,
  setCache,
  invalidateCache,
} from "@/lib/admin-cache";
import ScheduleDayRow from "@/components/admin/ScheduleDayRow";
import BottomSheet from "@/components/admin/BottomSheet";
import {
  FormField,
  TextInput,
  PrimaryButton,
} from "@/components/admin/FormField";
import { toast } from "@/lib/toast";

function buildDefaultWeekSchedule(barberId = null) {
  return WEEKDAYS.map((w) => ({
    barber_id: barberId,
    day_of_week: w.value,
    active: true,
    is_working: true,
    start_time: w.value === "segunda" ? "14:30" : "09:00",
    end_time: w.value === "domingo" ? "12:30" : "19:00",
    has_lunch_break: false,
    lunch_start: "12:00",
    lunch_end: "13:00",
  }));
}

function resolveDefaultBarberId(selectedBarberId, team, barber) {
  if (selectedBarberId) {
    if (!Array.isArray(team) || team.length === 0 || team.some((m) => m.id === selectedBarberId)) {
      return selectedBarberId;
    }
  }
  if (Array.isArray(team) && team.length > 0) {
    const loggedInMember = barber?.id ? team.find((m) => m.id === barber.id) : null;
    return loggedInMember ? loggedInMember.id : team[0].id;
  }
  return barber?.id || null;
}

export default function ExpedientePage() {
  const {
    barber,
    can,
    selectedBarberId,
    selectBarber,
    setSelectionGuard,
    team,
    refreshTeam,
  } = useBarber();

  const canManageSchedule = can(PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS);

  // Barbeiro selecionado por defeito ao abrir a aba (sem exigir clique manual)
  const [activeBarberId, setActiveBarberId] = useState(() =>
    canManageSchedule
      ? resolveDefaultBarberId(selectedBarberId, team, barber)
      : barber?.id || null
  );

  const schedKey = cacheKeys.schedule(activeBarberId);
  const excKey = cacheKeys.exceptions(activeBarberId);

  const [schedule, setSchedule] = useState(() => {
    const cached = getCache(schedKey);
    return Array.isArray(cached) && cached.length > 0
      ? cached
      : buildDefaultWeekSchedule(activeBarberId);
  });
  const [exceptions, setExceptions] = useState(() => {
    const cached = getCache(excKey);
    return Array.isArray(cached) ? cached : [];
  });

  const [sheetOpen, setSheetOpen] = useState(false);
  const [blockDate, setBlockDate] = useState("");
  const [blockNote, setBlockNote] = useState("");
  const [blockAllBarbers, setBlockAllBarbers] = useState(false);

  const [hasChanges, setHasChanges] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Garante que a lista da equipe esteja carregada quando o usuário pode gerenciar expedientes
  useEffect(() => {
    if (canManageSchedule && (!Array.isArray(team) || team.length === 0)) {
      refreshTeam?.();
    }
  }, [canManageSchedule, team, refreshTeam]);

  useEffect(() => {
    if (!canManageSchedule) {
      if (barber?.id && activeBarberId !== barber.id) {
        setActiveBarberId(barber.id);
      }
      return;
    }

    const nextDefault = resolveDefaultBarberId(selectedBarberId, team, barber);
    if (!nextDefault) return;

    const currentValidInTeam =
      !Array.isArray(team) ||
      team.length === 0 ||
      team.some((m) => m.id === activeBarberId);

    if (!activeBarberId || !currentValidInTeam) {
      setActiveBarberId(nextDefault);
      if (!selectedBarberId) {
        selectBarber(nextDefault);
      }
    } else if (selectedBarberId && selectedBarberId !== activeBarberId) {
      setActiveBarberId(selectedBarberId);
    }
  }, [canManageSchedule, selectedBarberId, team, barber, activeBarberId, selectBarber]);

  const loadScheduleForBarber = useCallback(async (barberId) => {
    if (!barberId) return;
    const sKey = cacheKeys.schedule(barberId);
    const eKey = cacheKeys.exceptions(barberId);

    // Exibe imediatamente os dados em cache (se existirem) ou o padrão de 7 dias
    const cachedSched = getCache(sKey);
    const cachedExc = getCache(eKey);
    if (Array.isArray(cachedSched) && cachedSched.length > 0) {
      setSchedule(cachedSched);
    } else {
      setSchedule(buildDefaultWeekSchedule(barberId));
    }
    if (Array.isArray(cachedExc)) {
      setExceptions(cachedExc);
    }

    try {
      const [schedRes, excRes] = await Promise.allSettled([
        listSchedule(barberId),
        listExceptions(barberId),
      ]);

      if (schedRes.status === "fulfilled") {
        const nextSched =
          Array.isArray(schedRes.value) && schedRes.value.length > 0
            ? schedRes.value
            : buildDefaultWeekSchedule(barberId);
        setSchedule(nextSched);
        setCache(sKey, nextSched);
      }

      if (excRes.status === "fulfilled") {
        const nextExc = Array.isArray(excRes.value) ? excRes.value : [];
        setExceptions(nextExc);
        setCache(eKey, nextExc);
      }

      setHasChanges(false);
    } catch (err) {
      console.error("[ExpedientePage] Erro ao carregar horários:", err);
    }
  }, []);

  useEffect(() => {
    if (activeBarberId) {
      loadScheduleForBarber(activeBarberId);
    }
  }, [activeBarberId, loadScheduleForBarber]);

  // Bloqueia a troca de profissional se houver alterações pendentes
  useEffect(() => {
    setSelectionGuard(() => !hasChanges);
    return () => setSelectionGuard(null);
  }, [hasChanges, setSelectionGuard]);

  function handleSelectBarber(memberId) {
    if (!canManageSchedule || !memberId || memberId === activeBarberId) return;
    if (hasChanges) {
      toast.warning("Salve as alterações atuais antes de trocar de profissional.");
      return;
    }
    setActiveBarberId(memberId);
    selectBarber(memberId);
  }

  function handleDayChange(dayValue, values) {
    if (!canManageSchedule) return;
    setSchedule((prev) => {
      const index = prev.findIndex((s) => s.day_of_week === dayValue);
      if (index >= 0) {
        const copy = [...prev];
        copy[index] = { ...copy[index], ...values };
        return copy;
      }
      return [...prev, { barber_id: activeBarberId, day_of_week: dayValue, ...values }];
    });
    setHasChanges(true);
  }

  async function handleSaveChanges() {
    if (!canManageSchedule || !activeBarberId) return;
    setIsSaving(true);
    try {
      const res = await saveScheduleBatch(activeBarberId, schedule);
      if (res?.error) {
        throw new Error(res.error);
      }
      setHasChanges(false);
      setCache(schedKey, schedule);
      invalidateCache("schedule:week:");
      invalidateCache(cacheKeys.bootstrapStatus());
      await loadScheduleForBarber(activeBarberId);
      toast.success("Escala de expediente salva com sucesso!");
    } catch (error) {
      console.error("Erro ao salvar horários:", error);
      toast.error(error?.message || "Ocorreu um erro ao salvar as mudanças. Tente novamente.");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleAddBlock(e) {
    e.preventDefault();
    if (!canManageSchedule || !blockDate || !activeBarberId) return;
    try {
      await createException(activeBarberId, {
        date: blockDate,
        reason: blockNote,
        applyToAll: blockAllBarbers,
      });
      setBlockDate("");
      setBlockNote("");
      setBlockAllBarbers(false);
      setSheetOpen(false);
      invalidateCache("schedule:week:");
      invalidateCache("schedule:exceptions:");
      await loadScheduleForBarber(activeBarberId);
      toast.success(
        blockAllBarbers
          ? "Data bloqueada para toda a barbearia!"
          : "Data bloqueada com sucesso!"
      );
    } catch (err) {
      toast.error(err?.message || "Não foi possível bloquear a data.");
    }
  }

  async function handleRemoveBlock(id) {
    if (!canManageSchedule) return;
    setExceptions((prev) => {
      const next = prev.filter((exc) => exc.id !== id);
      setCache(excKey, next);
      return next;
    });
    try {
      await deleteException(id);
      invalidateCache("schedule:week:");
      await loadScheduleForBarber(activeBarberId);
    } catch (err) {
      toast.error(err?.message || "Erro ao remover bloqueio.");
    }
  }

  const scheduleByDay = Object.fromEntries(
    schedule.map((s) => [s.day_of_week, s])
  );

  return (
    <div
      className={`px-4 pt-4 pb-16 ${
        hasChanges ? "mb-[calc(env(safe-area-inset-bottom,0px)+148px)]" : ""
      }`}
    >
      {canManageSchedule && team.length > 0 && (
        <div className="mb-4 -mx-1 flex gap-2 overflow-x-auto pb-1 scroll-touch no-scrollbar">
          {team.map((member) => {
            const isSelected = activeBarberId === member.id;
            return (
              <button
                key={member.id}
                type="button"
                onClick={() => handleSelectBarber(member.id)}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium border transition-all touch-manipulation select-none active:scale-95 ${
                  isSelected
                    ? "bg-accent border-accent text-white shadow-sm"
                    : "border-zinc-700 text-zinc-400 active:bg-zinc-800"
                }`}
              >
                {member.name}
              </button>
            );
          })}
        </div>
      )}

      {!canManageSchedule && (
        <div className="mb-4 flex items-center gap-2.5 rounded-xl border border-zinc-800 bg-zinc-900/70 px-3.5 py-2.5 text-xs text-zinc-400">
          <Lock size={14} className="shrink-0 text-zinc-500" />
          <span>
            Visualização somente leitura. Fale com o Matheus para alterar horários, folgas ou bloqueios.
          </span>
        </div>
      )}

      <h3 className="text-zinc-500 text-xs font-medium uppercase tracking-wide mb-2 px-1">
        Dias de funcionamento
      </h3>

      <div className="space-y-2">
        {WEEKDAYS.map((day) => (
          <ScheduleDayRow
            key={day.value}
            day={day}
            entry={scheduleByDay[day.value]}
            disabled={!canManageSchedule}
            onChange={(values) => handleDayChange(day.value, values)}
          />
        ))}
      </div>

      <div className="flex items-center justify-between mt-6 mb-2 px-1">
        <h3 className="text-zinc-400 text-xs font-medium uppercase tracking-wide">
          Bloqueios e folgas
        </h3>
        {canManageSchedule && (
          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            className="min-h-[44px] px-2.5 -mr-1.5 flex items-center gap-1.5 rounded-xl text-accent-light hover:bg-accent/10 active:scale-95 text-xs font-semibold transition-all touch-manipulation"
          >
            <Plus size={15} /> Bloquear data
          </button>
        )}
      </div>

      {exceptions.length === 0 ? (
        <p className="text-zinc-500 text-sm text-center py-6">
          Nenhuma data bloqueada nos próximos dias.
        </p>
      ) : (
        <div className="space-y-2">
          {exceptions.map((exc) => (
            <div
              key={exc.id}
              className="flex items-center gap-3 bg-surface border border-zinc-800 rounded-xl pl-4 pr-2 py-2.5"
            >
              <CalendarOff size={16} className="text-accent-light shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-white text-sm font-medium">
                  {new Date(
                    exc.exception_date + "T00:00:00"
                  ).toLocaleDateString("pt-BR", {
                    day: "2-digit",
                    month: "long",
                  })}
                </p>
                {exc.reason && (
                  <p className="text-zinc-400 text-xs truncate">{exc.reason}</p>
                )}
              </div>
              {canManageSchedule && (
                <button
                  type="button"
                  onClick={() => handleRemoveBlock(exc.id)}
                  className="h-11 w-11 shrink-0 rounded-xl flex items-center justify-center text-zinc-400 hover:text-accent-light hover:bg-red-950/30 active:scale-95 active:text-accent-light transition-all touch-manipulation"
                  aria-label="Remover bloqueio"
                  title="Remover bloqueio"
                >
                  <Trash2 size={17} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {canManageSchedule && (
        <BottomSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title="Bloquear data"
        >
          <form onSubmit={handleAddBlock}>
            <FormField label="Data">
              <TextInput
                type="date"
                value={blockDate}
                onChange={(e) => setBlockDate(e.target.value)}
                required
              />
            </FormField>
            <FormField label="Motivo (opcional)">
              <TextInput
                value={blockNote}
                onChange={(e) => {
                  const val = e.target.value;
                  setBlockNote(val);
                  if (/feriado/i.test(val) && !blockAllBarbers) {
                    setBlockAllBarbers(true);
                  }
                }}
                placeholder="Ex.: Feriado, viagem, consulta"
              />
            </FormField>
            <label className="flex items-center gap-2.5 px-3 py-2.5 mb-3 rounded-xl bg-surface border border-zinc-800 text-xs text-zinc-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={blockAllBarbers}
                onChange={(e) => setBlockAllBarbers(e.target.checked)}
                className="h-4 w-4 rounded accent-red-600"
              />
              <span>Aplicar para toda a barbearia (todos os profissionais)</span>
            </label>
            <PrimaryButton type="submit">Bloquear data</PrimaryButton>
          </form>
        </BottomSheet>
      )}

      {canManageSchedule && hasChanges && (
        <div className="fixed bottom-[calc(env(safe-area-inset-bottom,0px)+100px)] left-0 right-0 px-4 z-30 pointer-events-none">
          <div className="mx-auto max-w-md">
            <button
              type="button"
              onClick={handleSaveChanges}
              disabled={isSaving}
              className="pointer-events-auto w-full flex items-center justify-center gap-2 h-14 rounded-full bg-accent text-white font-semibold shadow-xl shadow-accent/30 ring-2 ring-black/80 active:scale-[0.98] active:bg-accent-dark transition-all touch-manipulation select-none disabled:opacity-70"
            >
              {isSaving ? (
                <Loader2 size={20} className="animate-spin" />
              ) : (
                <Save size={20} />
              )}
              {isSaving ? "Salvando alterações..." : "Salvar mudanças"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
