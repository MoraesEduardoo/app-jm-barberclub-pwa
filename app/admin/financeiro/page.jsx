"use client";

import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import {
  QrCode,
  CreditCard,
  Banknote,
  TrendingUp,
  AlertCircle,
  Percent,
  Wallet,
  ChevronRight,
  ChevronLeft,
  Calendar,
  RotateCcw,
} from "lucide-react";
import { useBarber } from "@/lib/barber-context";
import { endSession } from "@/lib/session";
import {
  financeRange,
  currentMonthInShop,
  shiftMonth,
  formatMonthYearPT,
  listSelectableMonths,
  currentWeekStartInShop,
  shiftWeek,
  formatWeekRangePT,
  listSelectableWeeks,
} from "@/lib/dates";
import { PERMISSION_KEYS } from "@/lib/auth";
import { getFinanceSummary } from "@/lib/actions/finance";
import { cacheKeys, getCache, setCache, invalidateCache } from "@/lib/admin-cache";
import FinanceRow from "@/components/admin/FinanceRow";
import CommissionSettlementSheet from "@/components/admin/CommissionSettlementSheet";
import PendingClientDebtSheet, {
  groupPendingAppointmentsByClient,
  PendingClientRow,
} from "@/components/admin/PendingClientDebtSheet";
import PaymentSheet from "@/components/admin/PaymentSheet";
import RevenueBreakdownSheet from "@/components/admin/RevenueBreakdownSheet";

const RANGES = [
  { key: "hoje", label: "Hoje" },
  { key: "semana", label: "Semana" },
  { key: "mes", label: "Mês" },
];

const METHOD_ICON = { pix: QrCode, cartao: CreditCard, dinheiro: Banknote };
const METHOD_LABEL = { pix: "Pix", cartao: "Cartão", dinheiro: "Dinheiro" };

function formatBRL(value) {
  return `R$ ${Number(value || 0)
    .toFixed(2)
    .replace(".", ",")}`;
}

export default function FinanceiroPage() {
  const { barber, can, selectedBarberId, selectBarber, team } = useBarber();
  const canViewGlobalFinance = can(PERMISSION_KEYS.VIEW_GLOBAL_FINANCE);

  const currentMonth = useMemo(() => currentMonthInShop(), []);
  const currentWeekStart = useMemo(() => currentWeekStartInShop(), []);

  const [range, setRange] = useState("hoje");
  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const [selectedWeekStart, setSelectedWeekStart] = useState(currentWeekStart);
  const [tab, setTab] = useState("pagos");

  const scopeId = canViewGlobalFinance ? (selectedBarberId ?? "todos") : barber.id;
  const effectiveScope = canViewGlobalFinance
    ? scopeId === "todos"
      ? null
      : scopeId
    : barber.id;

  const { from: initialFrom, to: initialTo } = useMemo(
    () => financeRange(range, new Date(), selectedMonth, selectedWeekStart),
    [range, selectedMonth, selectedWeekStart]
  );
  const financeCacheKey = cacheKeys.finance(initialFrom, initialTo, effectiveScope);

  const [summary, setSummary] = useState(() => getCache(financeCacheKey) || null);
  const [loading, setLoading] = useState(() => !getCache(financeCacheKey));
  const [settlementOpen, setSettlementOpen] = useState(false);
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  const [selectedClientKey, setSelectedClientKey] = useState(null);
  const [paymentTarget, setPaymentTarget] = useState(null);
  const requestIdRef = useRef(0);

  const monthOptions = useMemo(() => listSelectableMonths(new Date(), 24, 3), []);

  const weekOptions = useMemo(() => {
    const base = listSelectableWeeks(new Date(), 26, 8);
    if (!base.some((w) => w.value === selectedWeekStart)) {
      return [
        {
          value: selectedWeekStart,
          label: formatWeekRangePT(selectedWeekStart, true),
          shortLabel: formatWeekRangePT(selectedWeekStart, true),
          offset: null,
          isCurrent: selectedWeekStart === currentWeekStart,
        },
        ...base,
      ].sort((a, b) => b.value.localeCompare(a.value));
    }
    return base;
  }, [selectedWeekStart, currentWeekStart]);

  const isCurrentWeek = selectedWeekStart === currentWeekStart;

  // Agrupamento consolidado de pendências por cliente
  const pendingClientGroups = useMemo(
    () => groupPendingAppointmentsByClient(summary?.pendentes || []),
    [summary?.pendentes]
  );

  const selectedClientGroup = useMemo(
    () =>
      pendingClientGroups.find((g) => g.key === selectedClientKey) || null,
    [pendingClientGroups, selectedClientKey]
  );

  const activePeriodLabel = useMemo(() => {
    if (range === "hoje") return "Hoje";
    if (range === "semana") return `Semana · ${formatWeekRangePT(selectedWeekStart, true)}`;
    if (range === "mes") return `Mês · ${formatMonthYearPT(selectedMonth)}`;
    return "Período";
  }, [range, selectedWeekStart, selectedMonth]);

  const activeBarberLabel = useMemo(() => {
    if (!effectiveScope) return "Todos os barbeiros";
    const found = team.find((m) => String(m.id) === String(effectiveScope));
    if (found?.name) return found.name;
    if (barber && String(barber.id) === String(effectiveScope)) return barber.name;
    return "Barbeiro selecionado";
  }, [effectiveScope, team, barber]);

  function changeScope(id) {
    if (!canViewGlobalFinance) return;
    selectBarber(id === "todos" ? null : id);
  }

  const load = useCallback(
    async ({ silent = false } = {}) => {
      const requestId = ++requestIdRef.current;
      const { from, to } = financeRange(
        range,
        new Date(),
        selectedMonth,
        selectedWeekStart
      );
      const currentKey = cacheKeys.finance(from, to, effectiveScope);
      const cached = getCache(currentKey);

      if (cached) {
        setSummary(cached);
        setLoading(false);
      } else if (!silent) {
        setLoading(true);
      }

      try {
        const data = await getFinanceSummary({ from, to, scopeBarberId: effectiveScope });
        if (requestId !== requestIdRef.current) return;
        setCache(currentKey, data);
        setSummary(data);
        setLoading(false);
      } catch (error) {
        if (requestId !== requestIdRef.current) return;
        if (String(error?.message).includes("AUTH_EXPIRED")) {
          endSession();
          return;
        }
        setLoading(false);
      }
    },
    [range, selectedMonth, selectedWeekStart, effectiveScope]
  );

  useEffect(() => {
    const cached = getCache(financeCacheKey);
    if (cached) {
      setSummary(cached);
      setLoading(false);
      load({ silent: true });
    } else {
      load({ silent: false });
    }
  }, [financeCacheKey, load]);

  return (
    <div className="px-4 pt-4 pb-10">
      {canViewGlobalFinance && team.length > 0 && (
        <div className="mb-3 -mx-1 flex gap-2 overflow-x-auto pb-1 scroll-touch no-scrollbar">
          <button
            onClick={() => changeScope("todos")}
            className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium border transition-all touch-manipulation select-none active:scale-95 ${
              scopeId === "todos"
                ? "bg-accent border-accent text-white"
                : "border-zinc-700 text-zinc-400 active:bg-zinc-800"
            }`}
          >
            Todos
          </button>
          {team.map((member) => (
            <button
              key={member.id}
              onClick={() => changeScope(member.id)}
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium border transition-all touch-manipulation select-none active:scale-95 ${
                scopeId === member.id
                  ? "bg-accent border-accent text-white"
                  : "border-zinc-700 text-zinc-400 active:bg-zinc-800"
              }`}
            >
              {member.name}
            </button>
          ))}
        </div>
      )}

      <div className="flex gap-2 mb-3">
        {RANGES.map((r) => (
          <button
            key={r.key}
            onClick={() => setRange(r.key)}
            className={`flex-1 h-9 rounded-lg text-xs font-medium border transition-all touch-manipulation select-none active:scale-95 ${
              range === r.key
                ? "bg-accent border-accent text-white"
                : "border-zinc-700 text-zinc-400 active:bg-zinc-800"
            }`}
          >
            {r.label}
          </button>
        ))}
      </div>

      {/* Seletor de Semanas (Navegação Temporal Passada / Futura + Botão Semana Atual) */}
      {range === "semana" && (
        <div className="bg-[#09090d] border border-zinc-800/95 rounded-2xl p-2.5 mb-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setSelectedWeekStart((prev) => shiftWeek(prev, -1))}
              aria-label="Semana anterior"
              title="Semana anterior"
              className="h-9 w-9 rounded-xl bg-zinc-900 border border-zinc-800 hover:border-zinc-700 flex items-center justify-center text-zinc-200 active:scale-95 transition-all touch-manipulation shrink-0"
            >
              <ChevronLeft size={16} />
            </button>

            <div className="relative flex-1 min-w-0 py-0.5">
              <div className="flex flex-col items-center justify-center pointer-events-none">
                <div className="flex items-center gap-1.5">
                  <Calendar size={13} className="text-blue-400 shrink-0" />
                  <span className="font-mono tabular-nums text-white font-bold text-xs sm:text-sm truncate">
                    {formatWeekRangePT(selectedWeekStart, true)}
                  </span>
                </div>
                <span className="text-[10px] font-medium text-zinc-400 mt-0.5">
                  {isCurrentWeek
                    ? "Semana atual (Seg a Dom) · Toque para escolher"
                    : "Semana selecionada (Seg a Dom) · Toque para escolher"}
                </span>
              </div>

              <select
                aria-label="Selecionar semana"
                value={selectedWeekStart}
                onChange={(e) => setSelectedWeekStart(e.target.value)}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              >
                {weekOptions.map((w) => (
                  <option key={w.value} value={w.value} className="bg-zinc-950 text-white">
                    {w.label}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => setSelectedWeekStart((prev) => shiftWeek(prev, 1))}
              aria-label="Próxima semana"
              title="Próxima semana"
              className="h-9 w-9 rounded-xl bg-zinc-900 border border-zinc-800 hover:border-zinc-700 flex items-center justify-center text-zinc-200 active:scale-95 transition-all touch-manipulation shrink-0"
            >
              <ChevronRight size={16} />
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-zinc-800/80 px-1">
            {isCurrentWeek ? (
              <div className="w-full flex items-center justify-center py-0.5">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-500/10 border border-blue-500/25 text-[11px] font-semibold text-blue-300 select-none">
                  <span className="h-1.5 w-1.5 rounded-full bg-blue-400" />
                  Exibindo a semana corrente
                </span>
              </div>
            ) : (
              <>
                <span className="text-[11px] text-zinc-400 font-medium truncate">
                  Consultando outro período semanal
                </span>

                <button
                  type="button"
                  onClick={() => setSelectedWeekStart(currentWeekStart)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-accent/15 hover:bg-accent/25 border border-accent/40 text-accent-light active:scale-95 transition-all touch-manipulation select-none shrink-0"
                >
                  <RotateCcw size={11} />
                  <span>Semana Atual</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {range === "mes" && (
        <div className="bg-surface border border-zinc-800 rounded-xl p-2 mb-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setSelectedMonth((prev) => shiftMonth(prev, -1))}
            aria-label="Mês anterior"
            className="h-9 w-9 rounded-lg bg-elevated border border-zinc-800 flex items-center justify-center text-zinc-300 active:scale-95 transition-all touch-manipulation shrink-0"
          >
            <ChevronLeft size={16} />
          </button>

          <div className="relative flex-1 min-w-0">
            <div className="flex items-center justify-center gap-2 pointer-events-none">
              <Calendar size={14} className="text-blue-400 shrink-0" />
              <span className="text-white font-bold text-xs truncate">
                {formatMonthYearPT(selectedMonth)}
              </span>
            </div>
            <select
              aria-label="Selecionar mês"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            >
              {monthOptions.map((m) => (
                <option key={m.value} value={m.value} className="bg-zinc-950 text-white">
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={() => setSelectedMonth((prev) => shiftMonth(prev, 1))}
            aria-label="Próximo mês"
            className="h-9 w-9 rounded-lg bg-elevated border border-zinc-800 flex items-center justify-center text-zinc-300 active:scale-95 transition-all touch-manipulation shrink-0"
          >
            <ChevronRight size={16} />
          </button>
        </div>
      )}

      {loading ? (
        <div className="h-24 rounded-xl bg-surface animate-pulse mb-4" />
      ) : !summary ? (
        <div className="bg-surface border border-zinc-800 rounded-xl p-5 text-center space-y-3 mb-4">
          <p className="text-zinc-300 text-xs font-medium">
            Não foi possível carregar o resumo financeiro deste período.
          </p>
          <button
            type="button"
            onClick={() => load({ silent: false })}
            className="inline-flex items-center justify-center rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white active:scale-95 transition-all"
          >
            Tentar novamente
          </button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2.5 mb-4">
            <button
              type="button"
              onClick={() => setBreakdownOpen(true)}
              aria-label="Ver detalhamento do faturamento por categorias"
              className="group bg-surface hover:bg-zinc-900/90 border border-zinc-800 hover:border-emerald-500/40 rounded-xl p-3.5 text-left transition-all active:scale-[0.98] touch-manipulation select-none focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
            >
              <div className="flex items-center justify-between gap-1.5 mb-1">
                <div className="flex items-center gap-1.5 text-emerald-400 text-xs font-medium">
                  <TrendingUp size={13} /> Faturado
                </div>
                <span className="inline-flex items-center justify-center h-5 w-5 rounded-full bg-zinc-900/90 border border-zinc-800 group-hover:border-emerald-500/40 text-zinc-400 group-hover:text-emerald-400 transition-colors">
                  <ChevronRight size={12} />
                </span>
              </div>
              <p className="text-white font-bold text-lg font-mono tabular-nums">
                {formatBRL(summary.totalFaturado)}
              </p>
              <p className="text-zinc-500 text-[11px] flex items-center justify-between gap-1">
                <span>{summary.pagos.length} pagamento(s)</span>
                <span className="text-[10px] text-emerald-400/80 font-medium">
                  Detalhes
                </span>
              </p>
            </button>
            <div className="bg-surface border border-zinc-800 rounded-xl p-3.5">
              <div className="flex items-center gap-1.5 text-accent-light text-xs font-medium mb-1">
                <AlertCircle size={13} /> A receber
              </div>
              <p className="text-white font-bold text-lg">
                {formatBRL(summary.totalPendente)}
              </p>
              <p className="text-zinc-500 text-[11px]">
                {pendingClientGroups.length}{" "}
                {pendingClientGroups.length === 1 ? "cliente" : "clientes"} ·{" "}
                {summary.pendentes.length} pendência(s)
              </p>
            </div>
          </div>

          {summary.comissao && (
            <div className="bg-surface border border-accent/30 rounded-xl p-3.5 mb-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-9 w-9 rounded-full bg-accent/15 flex items-center justify-center shrink-0">
                  <Percent size={16} className="text-accent-light" />
                </div>
                <div className="min-w-0">
                  <p className="text-zinc-400 text-xs truncate">
                    Comissão ({summary.comissao.ruleLabel || (typeof summary.comissao.percent === "number" ? `${summary.comissao.percent}% do faturado` : "50% serv. + 10% prod.")})
                  </p>
                  <div className="flex items-baseline gap-2.5 flex-wrap">
                    <p className="text-white font-bold text-base">
                      {formatBRL(summary.comissao.valor)}
                    </p>
                    <span className="text-[11px] text-amber-400 font-medium">
                      A receber: {formatBRL(summary.comissao.aReceber ?? 0)}
                    </span>
                  </div>
                </div>
              </div>

              {canViewGlobalFinance && (
                <button
                  type="button"
                  onClick={() => setSettlementOpen(true)}
                  className="shrink-0 flex items-center gap-1 text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg px-3 py-1.5 active:scale-95 transition-all shadow-sm"
                >
                  <Wallet size={12} />
                  <span>Acertar</span>
                  <ChevronRight size={12} />
                </button>
              )}
            </div>
          )}

          {Object.keys(summary.porMetodo).length > 0 && (
            <div className="flex gap-2 mb-5">
              {Object.entries(summary.porMetodo).map(([method, total]) => {
                const Icon = METHOD_ICON[method] || Banknote;
                return (
                  <div
                    key={method}
                    className="flex-1 bg-elevated border border-zinc-800 rounded-lg px-3 py-2.5 text-center"
                  >
                    <Icon size={15} className="mx-auto text-zinc-400 mb-1" />
                    <p className="text-white text-xs font-semibold">
                      {formatBRL(total)}
                    </p>
                    <p className="text-zinc-500 text-[10px]">
                      {METHOD_LABEL[method] || method}
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex border-b border-zinc-800 mb-3">
            <button
              onClick={() => setTab("pagos")}
              className={`flex-1 pb-2.5 text-sm font-medium border-b-2 transition-colors ${
                tab === "pagos"
                  ? "border-accent text-white"
                  : "border-transparent text-zinc-500"
              }`}
            >
              Quem pagou ({summary.pagos.length})
            </button>
            <button
              onClick={() => setTab("pendentes")}
              className={`flex-1 pb-2.5 text-sm font-medium border-b-2 transition-colors ${
                tab === "pendentes"
                  ? "border-accent text-white"
                  : "border-transparent text-zinc-500"
              }`}
            >
              Quem não pagou ({pendingClientGroups.length})
            </button>
          </div>

          <div className="space-y-2.5">
            {tab === "pagos" ? (
              summary.pagos.length === 0 ? (
                <div className="rounded-2xl border border-zinc-800 bg-zinc-900/75 px-5 py-8 text-center">
                  <p className="text-zinc-300 text-sm font-medium">
                    Nenhum pagamento registrado neste período.
                  </p>
                </div>
              ) : (
                summary.pagos.map((appointment) => (
                  <FinanceRow
                    key={appointment.id}
                    appointment={appointment}
                    variant="paid"
                  />
                ))
              )
            ) : pendingClientGroups.length === 0 ? (
              <div className="rounded-2xl border border-zinc-800 bg-zinc-900/75 px-5 py-8 text-center">
                <p className="text-zinc-300 text-sm font-medium">
                  Nenhum cliente com pagamento pendente neste período.
                </p>
              </div>
            ) : (
              pendingClientGroups.map((group) => (
                <PendingClientRow
                  key={group.key}
                  group={group}
                  onSelect={(g) => setSelectedClientKey(g.key)}
                />
              ))
            )}
          </div>
        </>
      )}

      {/* Modal de Visualização Detalhada das Pendências Acumuladas por Cliente */}
      <PendingClientDebtSheet
        open={Boolean(selectedClientGroup)}
        onClose={() => setSelectedClientKey(null)}
        clientGroup={selectedClientGroup}
        onSelectPayment={(appt) => setPaymentTarget(appt)}
        onBatchSettled={() => {
          setSelectedClientKey(null);
          invalidateCache("finance:");
          invalidateCache("appointments:");
          load({ silent: true });
        }}
      />

      {/* Modal de Registro de Pagamento integrado ao Histórico do Cliente */}
      <PaymentSheet
        open={Boolean(paymentTarget)}
        appointment={paymentTarget}
        onClose={() => {
          setPaymentTarget(null);
          invalidateCache("finance:");
          invalidateCache("appointments:");
          load({ silent: true });
        }}
      />

      {/* Modal de Detalhamento do Faturamento por Categorias (Serviços, Produtos, Conveniência) */}
      {breakdownOpen && (
        <RevenueBreakdownSheet
          open={breakdownOpen}
          onClose={() => setBreakdownOpen(false)}
          summary={summary}
          from={initialFrom}
          to={initialTo}
          scopeBarberId={effectiveScope}
          periodLabel={activePeriodLabel}
          barberLabel={activeBarberLabel}
        />
      )}

      {canViewGlobalFinance && settlementOpen && (
        <CommissionSettlementSheet
          open={settlementOpen}
          onClose={() => {
            setSettlementOpen(false);
            load({ silent: true });
          }}
        />
      )}
    </div>
  );
}
