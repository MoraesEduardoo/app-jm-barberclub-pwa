"use client";

import { useState, useEffect } from "react";
import { Coffee } from "lucide-react";

export default function ScheduleDayRow({ day, entry, onChange, disabled = false }) {
  const active = entry?.active ?? false;
  const hasLunch = entry?.has_lunch_break ?? false;

  // Estados locais para evitar re-renders pesados e travamentos ao digitar horários
  const [start, setStart] = useState(entry?.start_time?.slice(0, 5) ?? "09:00");
  const [end, setEnd] = useState(entry?.end_time?.slice(0, 5) ?? "19:00");
  const [lunchStart, setLunchStart] = useState(
    entry?.lunch_start?.slice(0, 5) ?? "12:00",
  );
  const [lunchEnd, setLunchEnd] = useState(
    entry?.lunch_end?.slice(0, 5) ?? "13:00",
  );

  // Sincroniza se os dados externos mudarem
  useEffect(() => {
    setStart(entry?.start_time?.slice(0, 5) ?? "09:00");
    setEnd(entry?.end_time?.slice(0, 5) ?? "19:00");
    setLunchStart(entry?.lunch_start?.slice(0, 5) ?? "12:00");
    setLunchEnd(entry?.lunch_end?.slice(0, 5) ?? "13:00");
  }, [entry]);

  function emit(partial) {
    if (disabled) return;
    onChange?.({
      active,
      start_time: start,
      end_time: end,
      has_lunch_break: hasLunch,
      lunch_start: lunchStart,
      lunch_end: lunchEnd,
      ...partial,
    });
  }

  function handleStartChange(nextVal) {
    setStart(nextVal);
    if (/^\d{2}:\d{2}/.test(nextVal)) {
      emit({ start_time: nextVal.slice(0, 5) });
    }
  }

  function handleEndChange(nextVal) {
    setEnd(nextVal);
    if (/^\d{2}:\d{2}/.test(nextVal)) {
      emit({ end_time: nextVal.slice(0, 5) });
    }
  }

  function handleLunchStartChange(nextVal) {
    setLunchStart(nextVal);
    if (/^\d{2}:\d{2}/.test(nextVal)) {
      emit({ lunch_start: nextVal.slice(0, 5) });
    }
  }

  function handleLunchEndChange(nextVal) {
    setLunchEnd(nextVal);
    if (/^\d{2}:\d{2}/.test(nextVal)) {
      emit({ lunch_end: nextVal.slice(0, 5) });
    }
  }

  return (
    <div className={`bg-surface border border-zinc-800 rounded-xl px-3.5 py-3.5 ${disabled ? "opacity-80" : ""}`}>
      {/* Linha 1: Switch + Nome completo do dia + Status (sem espremer em 360px) */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <button
            type="button"
            role="switch"
            aria-checked={active}
            aria-label={`Alternar expediente de ${day.label}`}
            disabled={disabled}
            onClick={() => emit({ active: !active })}
            className={`relative shrink-0 w-11 h-6 rounded-full transition-all touch-manipulation ${
              disabled ? "opacity-55 cursor-not-allowed" : "active:scale-95"
            } ${active ? "bg-accent" : "bg-zinc-700"}`}
          >
            <span
              className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform ${
                active ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>

          <p
            className={`text-sm font-semibold truncate ${active ? "text-white" : "text-zinc-400"}`}
          >
            {day.label}
          </p>
        </div>

        <span
          className={`shrink-0 text-[11px] font-medium px-2 py-0.5 rounded-full border ${
            active
              ? "border-blue-500/30 bg-blue-500/10 text-blue-300"
              : "border-zinc-800 bg-zinc-900/70 text-zinc-500"
          }`}
        >
          {active ? "Aberto" : "Fechado"}
        </span>
      </div>

      {/* Linha 2: Horários de início e fim com largura confortável para 16px no mobile */}
      {active && (
        <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
          <input
            type="time"
            aria-label={`Abertura ${day.label}`}
            value={start}
            disabled={disabled}
            onChange={(e) => handleStartChange(e.target.value)}
            onBlur={() => emit({ start_time: start })}
            className="w-full min-w-0 min-h-[44px] bg-elevated border border-zinc-700 rounded-xl px-2.5 py-2 text-base text-white focus:outline-none focus:ring-1 focus:ring-accent touch-manipulation disabled:opacity-60 disabled:cursor-not-allowed"
          />
          <span className="text-zinc-500 text-xs font-medium px-0.5">às</span>
          <input
            type="time"
            aria-label={`Fechamento ${day.label}`}
            value={end}
            disabled={disabled}
            onChange={(e) => handleEndChange(e.target.value)}
            onBlur={() => emit({ end_time: end })}
            className="w-full min-w-0 min-h-[44px] bg-elevated border border-zinc-700 rounded-xl px-2.5 py-2 text-base text-white focus:outline-none focus:ring-1 focus:ring-accent touch-manipulation disabled:opacity-60 disabled:cursor-not-allowed"
          />
        </div>
      )}

      {active && (
        <div className="mt-3 pt-3 border-t border-zinc-800/80 space-y-2.5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={hasLunch}
              aria-label={`Alternar pausa de almoço em ${day.label}`}
              disabled={disabled}
              onClick={() => emit({ has_lunch_break: !hasLunch })}
              className={`relative shrink-0 w-9 h-5 rounded-full transition-all touch-manipulation ${
                disabled ? "opacity-55 cursor-not-allowed" : "active:scale-95"
              } ${hasLunch ? "bg-accent" : "bg-zinc-700"}`}
            >
              <span
                className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform ${
                  hasLunch ? "translate-x-4" : "translate-x-0"
                }`}
              />
            </button>

            <div className="flex-1 flex items-center gap-1.5 text-zinc-300 text-xs font-medium">
              <Coffee size={13} className={hasLunch ? "text-accent-light" : "text-zinc-500"} />
              Intervalo / Almoço
            </div>
          </div>

          {hasLunch && (
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
              <input
                type="time"
                aria-label={`Início do almoço ${day.label}`}
                value={lunchStart}
                disabled={disabled}
                onChange={(e) => handleLunchStartChange(e.target.value)}
                onBlur={() => emit({ lunch_start: lunchStart })}
                className="w-full min-w-0 min-h-[44px] bg-elevated border border-zinc-700 rounded-xl px-2.5 py-2 text-base text-white focus:outline-none focus:ring-1 focus:ring-accent touch-manipulation disabled:opacity-60 disabled:cursor-not-allowed"
              />
              <span className="text-zinc-500 text-xs font-medium px-0.5">às</span>
              <input
                type="time"
                aria-label={`Fim do almoço ${day.label}`}
                value={lunchEnd}
                disabled={disabled}
                onChange={(e) => handleLunchEndChange(e.target.value)}
                onBlur={() => emit({ lunch_end: lunchEnd })}
                className="w-full min-w-0 min-h-[44px] bg-elevated border border-zinc-700 rounded-xl px-2.5 py-2 text-base text-white focus:outline-none focus:ring-1 focus:ring-accent touch-manipulation disabled:opacity-60 disabled:cursor-not-allowed"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
