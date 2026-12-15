'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Copy,
  Crown,
  ExternalLink,
  Eye,
  EyeOff,
  GripVertical,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Shirt,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Reorder, useDragControls } from 'framer-motion';
import {
  deleteStoreJersey,
  listStoreJerseys,
  reorderStoreJerseys,
  toggleStoreJerseyActive,
} from '@/lib/actions/jerseys';
import {
  DEFAULT_PIX_DISCOUNT_PERCENT,
  JERSEY_LINE_KEYS,
  STORE_PUBLIC_URL,
  calculatePixPrice,
  formatBRL,
  getJerseyLineMeta,
  mergeAllConfiguredSizes,
  normalizeSizeStock,
} from '@/lib/constants/jerseys';
import { cacheKeys, getCache, setCache } from '@/lib/admin-cache';
import { useBarber } from '@/lib/barber-context';
import { isChefe, isLeadership } from '@/lib/auth';
import { toast } from '@/lib/toast';
import JerseyFormSheet from '@/components/admin/JerseyFormSheet';

const STORE_JERSEYS_KEY = cacheKeys.storeJerseys();

const LINE_FILTERS = [
  { key: 'all', label: 'Todas' },
  { key: JERSEY_LINE_KEYS.PREMIUM, label: 'Linha Premium 1:1' },
  { key: JERSEY_LINE_KEYS.BASIC, label: 'Linha Básica' },
];

function JerseyCardContent({
  jersey,
  index,
  total,
  canReorder,
  dragControls,
  busyId,
  confirmDeleteId,
  onEdit,
  onDuplicate,
  onToggleActive,
  onMove,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}) {
  const lineMeta = getJerseyLineMeta(jersey.line);
  const isPremium = jersey.line === JERSEY_LINE_KEYS.PREMIUM;
  const pixDiscountPercent = Number(
    jersey.pix_discount_percent ?? DEFAULT_PIX_DISCOUNT_PERCENT
  );
  const pixPrice =
    jersey.pix_price ?? calculatePixPrice(jersey.price, pixDiscountPercent);
  const sizeStock = normalizeSizeStock(jersey.size_stock);
  const displaySizes = mergeAllConfiguredSizes(jersey.all_sizes || jersey.sizes, sizeStock);
  const isBusy = busyId === jersey.id;
  const isConfirmingDelete = confirmDeleteId === jersey.id;

  return (
    <div
      className={`rounded-2xl border p-3.5 transition-all ${
        jersey.is_active
          ? 'bg-surface border-zinc-800/90'
          : 'bg-zinc-950/70 border-zinc-800/50 opacity-85'
      }`}
    >
      <div className="flex items-start gap-2.5 sm:gap-3">
        {/* Handle de arraste (quando em modo reordenação) */}
        {canReorder && dragControls && (
          <button
            type="button"
            onPointerDown={(e) => dragControls.start(e)}
            aria-label="Arrastar para reordenar"
            title="Arraste para reordenar"
            className="mt-1 h-10 w-7 shrink-0 rounded-lg flex items-center justify-center text-zinc-600 hover:text-zinc-300 cursor-grab active:cursor-grabbing touch-none"
          >
            <GripVertical size={16} />
          </button>
        )}

        {/* Miniatura da Foto */}
        <div className="relative h-20 w-20 rounded-xl bg-zinc-900 border border-zinc-800 overflow-hidden shrink-0 flex items-center justify-center">
          {jersey.image_url ? (
            <img
              src={jersey.image_url}
              alt={jersey.name}
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover"
            />
          ) : (
            <Shirt size={24} className="text-zinc-600" />
          )}
          {!jersey.is_active && (
            <span className="absolute inset-x-0 bottom-0 bg-black/85 text-[9px] font-bold uppercase tracking-wider text-zinc-300 text-center py-0.5">
              Oculta
            </span>
          )}
        </div>

        {/* Informações principais */}
        <div className="flex-1 min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                isPremium
                  ? 'bg-amber-500/15 border-amber-400/40 text-amber-300'
                  : 'bg-blue-500/15 border-blue-400/40 text-blue-300'
              }`}
            >
              {isPremium ? <Crown size={10} /> : <Shirt size={10} />}
              {lineMeta.shortLabel}
            </span>

            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                jersey.is_active
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                  : 'bg-zinc-900 border-zinc-700 text-zinc-400'
              }`}
            >
              {jersey.is_active ? 'Ativa na Loja' : 'Oculta (Esgotada)'}
            </span>

            {jersey.stock_quantity !== null && jersey.stock_quantity !== undefined && (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-zinc-900 border border-zinc-800 text-zinc-300 tabular-nums">
                Est.: {jersey.stock_quantity}
              </span>
            )}
          </div>

          <h3 className="text-sm font-bold text-white leading-snug break-words">
            {jersey.name}
          </h3>

          {(jersey.club || jersey.league) && (
            <p className="text-xs text-zinc-400 truncate">
              {[jersey.club, jersey.league].filter(Boolean).join(' • ')}
            </p>
          )}

          {/* Preço normal + desconto PIX configurável */}
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 pt-0.5">
            <span className="text-sm font-extrabold text-white tabular-nums">
              {formatBRL(jersey.price)}
            </span>
            {pixDiscountPercent > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-300 tabular-nums">
                <Sparkles size={11} className="shrink-0" />
                PIX {String(pixDiscountPercent).replace('.', ',')}% OFF: {formatBRL(pixPrice)}
              </span>
            )}
          </div>

          {/* Tamanhos ativos e eventuais esgotados */}
          {displaySizes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              {displaySizes.map((size) => {
                const qty = sizeStock[size];
                const isSoldOut = qty === 0;
                return (
                  <span
                    key={size}
                    className={`px-2 py-0.5 rounded-md border text-[10px] font-bold tabular-nums ${
                      isSoldOut
                        ? 'bg-amber-950/30 border-amber-500/40 text-amber-300 line-through'
                        : 'bg-zinc-900 border-zinc-800 text-zinc-200'
                    }`}
                  >
                    {size}
                    {qty !== undefined && qty > 0 ? `: ${qty}` : isSoldOut ? ' · Esg.' : ''}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Barra de ações rápidas (ergonômica em 360px+) */}
      <div className="mt-3 pt-2.5 border-t border-zinc-800/70">
        {!isConfirmingDelete ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onEdit(jersey)}
                className="min-h-[42px] px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 text-xs font-semibold inline-flex items-center gap-1.5 active:scale-95 transition-all touch-manipulation"
              >
                <Pencil size={13} />
                <span>Editar</span>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => onDuplicate(jersey)}
                className="min-h-[42px] px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 text-xs font-semibold inline-flex items-center gap-1.5 active:scale-95 transition-all touch-manipulation"
              >
                <Copy size={13} />
                <span>Duplicar</span>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => onToggleActive(jersey)}
                className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 active:scale-95 transition-all touch-manipulation ${
                  jersey.is_active
                    ? 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-zinc-300'
                    : 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/40 text-emerald-300'
                }`}
              >
                {isBusy ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : jersey.is_active ? (
                  <EyeOff size={13} />
                ) : (
                  <Eye size={13} />
                )}
                <span>{jersey.is_active ? 'Ocultar' : 'Ativar'}</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5 ml-auto">
              {canReorder && total > 1 && (
                <>
                  <button
                    type="button"
                    disabled={isBusy || index === 0}
                    onClick={() => onMove(index, -1)}
                    aria-label="Mover camisa para cima"
                    title="Subir na ordem"
                    className="h-11 w-11 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 disabled:opacity-30 flex items-center justify-center active:scale-95 transition-all touch-manipulation"
                  >
                    <ArrowUp size={15} />
                  </button>
                  <button
                    type="button"
                    disabled={isBusy || index === total - 1}
                    onClick={() => onMove(index, 1)}
                    aria-label="Mover camisa para baixo"
                    title="Descer na ordem"
                    className="h-11 w-11 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 disabled:opacity-30 flex items-center justify-center active:scale-95 transition-all touch-manipulation"
                  >
                    <ArrowDown size={15} />
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={isBusy}
                onClick={() => onRequestDelete(jersey.id)}
                aria-label="Excluir camisa"
                title="Excluir camisa"
                className="h-11 w-11 rounded-xl bg-red-950/25 hover:bg-red-950/50 border border-red-500/30 text-red-300 flex items-center justify-center active:scale-95 transition-all touch-manipulation"
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-red-950/45 border border-red-500/45 px-3 py-2">
            <span className="text-xs font-semibold text-red-200">
              Excluir esta camisa?
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={isBusy}
                onClick={onCancelDelete}
                className="min-h-[40px] px-3 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-200 text-xs font-semibold touch-manipulation"
              >
                Não
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onConfirmDelete(jersey)}
                className="min-h-[40px] px-3.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold inline-flex items-center gap-1 touch-manipulation"
              >
                {isBusy && <Loader2 size={12} className="animate-spin" />}
                <span>Excluir</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ReorderableJerseyItem(props) {
  const dragControls = useDragControls();
  return (
    <Reorder.Item
      value={props.jersey}
      id={props.jersey.id}
      dragListener={false}
      dragControls={dragControls}
      whileDrag={{
        scale: 1.015,
        boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.7)',
        zIndex: 40,
      }}
      transition={{ duration: 0.18 }}
      className="relative select-none list-none touch-pan-y"
      style={{ touchAction: 'pan-y' }}
    >
      <JerseyCardContent {...props} dragControls={dragControls} />
    </Reorder.Item>
  );
}

export default function CamisasPage() {
  const { barber } = useBarber();
  // Acesso estritamente restrito ao Matheus / Liderança (`isChefe` / `isLeadership`).
  // Barbeiros comuns (como o William) não enxergam nem acessam este módulo.
  const canAccessStore = isChefe(barber) || isLeadership(barber);

  const [jerseys, setJerseys] = useState(() => {
    if (!canAccessStore) return [];
    const cached = getCache(STORE_JERSEYS_KEY);
    return Array.isArray(cached) ? cached : [];
  });
  const [loading, setLoading] = useState(() => {
    if (!canAccessStore) return false;
    const cached = getCache(STORE_JERSEYS_KEY);
    return !(Array.isArray(cached) && cached.length > 0);
  });
  const [errorMsg, setErrorMsg] = useState('');
  const [tableMissing, setTableMissing] = useState(false);

  const [lineFilter, setLineFilter] = useState('all'); // 'all' | 'premium' | 'basic'
  const [searchQuery, setSearchQuery] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingJersey, setEditingJersey] = useState(null);
  const [duplicatingJersey, setDuplicatingJersey] = useState(null);

  const [busyId, setBusyId] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [saveOrderStatus, setSaveOrderStatus] = useState(null); // 'saving' | 'saved' | null
  const orderTimerRef = useRef(null);

  const loadJerseys = useCallback(
    async ({ silent = false } = {}) => {
      if (!canAccessStore) return;
      if (!silent) setLoading(true);
      setErrorMsg('');
      setTableMissing(false);
      try {
        const res = await listStoreJerseys();
        if (res?.tableMissing) {
          setTableMissing(true);
          setErrorMsg(res.error || 'Tabela store_jerseys pendente no Supabase.');
          setJerseys([]);
          return;
        }
        if (res?.error) {
          setErrorMsg(res.error);
          return;
        }
        const next = Array.isArray(res?.items) ? res.items : [];
        setJerseys(next);
        setCache(STORE_JERSEYS_KEY, next);
      } catch {
        setErrorMsg('Falha de comunicação ao carregar o catálogo de camisas.');
      } finally {
        setLoading(false);
      }
    },
    [canAccessStore]
  );

  useEffect(() => {
    if (!canAccessStore) return undefined;
    const cached = getCache(STORE_JERSEYS_KEY);
    loadJerseys({ silent: Array.isArray(cached) && cached.length > 0 });
    return () => {
      if (orderTimerRef.current) clearTimeout(orderTimerRef.current);
    };
  }, [canAccessStore, loadJerseys]);

  const stats = useMemo(() => {
    let active = 0;
    let premium = 0;
    let basic = 0;
    for (const item of jerseys) {
      if (item.is_active) active += 1;
      if (item.line === JERSEY_LINE_KEYS.BASIC) basic += 1;
      else premium += 1;
    }
    return { total: jerseys.length, active, premium, basic };
  }, [jerseys]);

  const filteredJerseys = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return jerseys.filter((item) => {
      if (lineFilter !== 'all' && item.line !== lineFilter) return false;
      if (!q) return true;
      const haystack = `${item.name} ${item.club} ${item.league}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [jerseys, lineFilter, searchQuery]);

  const canReorderNow = canAccessStore && lineFilter === 'all' && !searchQuery.trim();

  const persistOrder = useCallback(async (orderedList) => {
    setSaveOrderStatus('saving');
    if (orderTimerRef.current) clearTimeout(orderTimerRef.current);
    const res = await reorderStoreJerseys(orderedList.map((j) => j.id));
    if (res?.error) {
      toast.error(res.error);
      setSaveOrderStatus(null);
      return;
    }
    setSaveOrderStatus('saved');
    toast.success('Ordem do catálogo salva!');
    orderTimerRef.current = setTimeout(() => setSaveOrderStatus(null), 2200);
  }, []);

  function handleReorderDrag(nextList) {
    setJerseys(nextList);
    setCache(STORE_JERSEYS_KEY, nextList);
    if (orderTimerRef.current) clearTimeout(orderTimerRef.current);
    orderTimerRef.current = setTimeout(() => {
      persistOrder(nextList);
    }, 450);
  }

  function handleMoveItem(index, delta) {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= jerseys.length) return;
    const nextList = jerseys.slice();
    const [moved] = nextList.splice(index, 1);
    nextList.splice(targetIdx, 0, moved);
    setJerseys(nextList);
    setCache(STORE_JERSEYS_KEY, nextList);
    persistOrder(nextList);
  }

  async function handleToggleActive(jersey) {
    setBusyId(jersey.id);
    try {
      const nextActive = !jersey.is_active;
      const res = await toggleStoreJerseyActive(jersey.id, nextActive);
      if (res?.error || !res?.item) {
        toast.error(res?.error || 'Não foi possível atualizar o status.');
        return;
      }
      setJerseys((prev) => {
        const updated = prev.map((item) => (item.id === jersey.id ? res.item : item));
        setCache(STORE_JERSEYS_KEY, updated);
        return updated;
      });
      toast.success(nextActive ? 'Camisa ativada na loja!' : 'Camisa ocultada (esgotada).');
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmDelete(jersey) {
    setBusyId(jersey.id);
    try {
      const res = await deleteStoreJersey(jersey.id);
      if (res?.error) {
        toast.error(res.error);
        return;
      }
      setJerseys((prev) => {
        const updated = prev.filter((item) => item.id !== jersey.id);
        setCache(STORE_JERSEYS_KEY, updated);
        return updated;
      });
      setConfirmDeleteId(null);
      toast.success('Camisa excluída do catálogo.');
    } finally {
      setBusyId(null);
    }
  }

  function handleOpenNew() {
    setEditingJersey(null);
    setDuplicatingJersey(null);
    setSheetOpen(true);
  }

  function handleOpenEdit(item) {
    setDuplicatingJersey(null);
    setEditingJersey(item);
    setSheetOpen(true);
  }

  function handleOpenDuplicate(item) {
    setEditingJersey(null);
    setDuplicatingJersey(item);
    setSheetOpen(true);
  }

  function handleSaved(savedItem, mode) {
    setJerseys((prev) => {
      let next;
      if (mode === 'delete') {
        next = prev.filter((item) => item.id !== savedItem.id);
      } else if (mode === 'update') {
        next = prev.map((item) => (item.id === savedItem.id ? savedItem : item));
      } else {
        next = [...prev, savedItem];
      }
      setCache(STORE_JERSEYS_KEY, next);
      return next;
    });
  }

  // Bloqueio explícito para barbeiros comuns (como o William)
  if (!canAccessStore) {
    return (
      <div className="mx-auto max-w-md px-4 pt-12 pb-8">
        <div className="rounded-2xl bg-surface border border-zinc-800 p-6 text-center space-y-4">
          <div className="h-12 w-12 rounded-2xl bg-zinc-900 border border-zinc-800 text-zinc-400 flex items-center justify-center mx-auto">
            <Lock size={22} />
          </div>
          <div className="space-y-1">
            <h1 className="text-base font-bold text-white">Acesso restrito</h1>
            <p className="text-xs text-zinc-400 leading-relaxed">
              O gerenciamento do catálogo de camisas da loja é exclusivo da administração.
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
      {/* Cabeçalho e Ações Principais (responsivo em 360px+) */}
      <div className="rounded-2xl bg-surface border border-zinc-800/90 p-3.5 sm:p-4 space-y-3">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="h-10 w-10 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-300 flex items-center justify-center shrink-0">
              <Shirt size={19} />
            </span>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold text-white leading-tight truncate">
                Catálogo de Camisas
              </h1>
              <p className="text-xs text-zinc-400 truncate">
                Loja jm-barberclub-store
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => loadJerseys({ silent: false })}
            aria-label="Atualizar catálogo"
            title="Atualizar catálogo"
            className="h-11 w-11 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 flex items-center justify-center active:scale-95 transition-all touch-manipulation shrink-0"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>

        {/* Barra de CTAs principais: Ver Loja Online + Nova Camisa */}
        <div className="grid grid-cols-2 gap-2">
          <a
            href={STORE_PUBLIC_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[44px] px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5 active:scale-95 transition-all touch-manipulation text-center"
          >
            <ExternalLink size={14} className="text-amber-300 shrink-0" />
            <span className="truncate">Ver Loja Online</span>
          </a>

          <button
            type="button"
            disabled={tableMissing}
            onClick={handleOpenNew}
            className="min-h-[44px] px-3 rounded-xl bg-accent hover:bg-accent-light text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-md shadow-red-900/30 active:scale-95 transition-all touch-manipulation disabled:opacity-45 text-center"
          >
            <Plus size={15} strokeWidth={2.6} className="shrink-0" />
            <span className="truncate">Nova Camisa</span>
          </button>
        </div>

        {/* Faixa de isolamento */}
        <div className="flex items-center gap-2 rounded-xl bg-zinc-950 border border-zinc-800/80 px-3 py-2 text-[11px] text-zinc-400 leading-snug">
          <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
          <span>
            Módulo 100% independente — camisas não entram em comissões, repasses ou caixa dos barbeiros.
          </span>
        </div>

        {/* Resumo numérico */}
        <div className="grid grid-cols-4 gap-1.5 sm:gap-2">
          <div className="rounded-xl bg-zinc-950 border border-zinc-800/80 px-1.5 py-2 text-center">
            <p className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold truncate">
              Total
            </p>
            <p className="text-base font-extrabold text-white tabular-nums">{stats.total}</p>
          </div>
          <div className="rounded-xl bg-zinc-950 border border-zinc-800/80 px-1.5 py-2 text-center">
            <p className="text-[10px] uppercase tracking-wider text-emerald-400 font-semibold truncate">
              Ativas
            </p>
            <p className="text-base font-extrabold text-emerald-300 tabular-nums">{stats.active}</p>
          </div>
          <div className="rounded-xl bg-zinc-950 border border-zinc-800/80 px-1.5 py-2 text-center">
            <p className="text-[10px] uppercase tracking-wider text-amber-400 font-semibold truncate">
              Premium
            </p>
            <p className="text-base font-extrabold text-amber-300 tabular-nums">{stats.premium}</p>
          </div>
          <div className="rounded-xl bg-zinc-950 border border-zinc-800/80 px-1.5 py-2 text-center">
            <p className="text-[10px] uppercase tracking-wider text-blue-400 font-semibold truncate">
              Básica
            </p>
            <p className="text-base font-extrabold text-blue-300 tabular-nums">{stats.basic}</p>
          </div>
        </div>
      </div>

      {/* Erro ou alerta de migration pendente */}
      {errorMsg && (
        <div className="rounded-2xl bg-amber-950/35 border border-amber-500/40 p-3.5 flex items-start gap-2.5 text-xs text-amber-200 leading-snug">
          <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 min-w-0">
            <p className="font-semibold text-amber-100">{errorMsg}</p>
            {tableMissing && (
              <p className="text-[11px] text-amber-200/80 break-words">
                Rode <code className="font-mono">supabase/migrations/33_store_jerseys_catalog.sql</code> e <code className="font-mono">34_store_jerseys_size_stock.sql</code> no SQL Editor do Supabase e toque em Atualizar.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Filtros rápidos + busca */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {LINE_FILTERS.map((f) => {
            const active = lineFilter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => setLineFilter(f.key)}
                className={`min-h-[42px] px-3.5 rounded-xl border text-xs font-semibold transition-all active:scale-95 touch-manipulation ${
                  active
                    ? 'bg-white text-black border-white'
                    : 'bg-surface border-zinc-800 text-zinc-300 hover:border-zinc-700'
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>

        <div className="relative">
          <Search
            size={15}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500 pointer-events-none"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar por nome, clube ou liga…"
            className="w-full min-h-[44px] rounded-xl bg-surface border border-zinc-800 pl-9 pr-3.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-accent/70"
          />
        </div>

        {canReorderNow && jerseys.length > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 px-1">
            <span className="inline-flex items-center gap-1.5">
              <ArrowUpDown size={12} className="shrink-0" />
              <span>Arraste ou use as setas para definir a ordem na loja</span>
            </span>
            {saveOrderStatus === 'saving' && (
              <span className="inline-flex items-center gap-1 text-zinc-300 shrink-0">
                <Loader2 size={11} className="animate-spin" />
                Salvando…
              </span>
            )}
            {saveOrderStatus === 'saved' && (
              <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold shrink-0">
                <Check size={12} />
                Ordem salva
              </span>
            )}
          </div>
        )}
      </div>

      {/* Lista de Camisas */}
      {loading && jerseys.length === 0 ? (
        <div className="rounded-2xl bg-surface border border-zinc-800/80 py-14 flex flex-col items-center justify-center gap-2.5 text-zinc-400 text-xs">
          <Loader2 size={22} className="animate-spin text-accent" />
          <span>Carregando catálogo de camisas…</span>
        </div>
      ) : filteredJerseys.length === 0 ? (
        <div className="rounded-2xl bg-surface border border-zinc-800/80 py-12 px-4 text-center space-y-3">
          <div className="h-12 w-12 rounded-2xl bg-zinc-900 border border-zinc-800 text-zinc-500 flex items-center justify-center mx-auto">
            <Shirt size={24} />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-white">
              {jerseys.length === 0
                ? 'Nenhuma camisa cadastrada ainda'
                : 'Nenhuma camisa encontrada neste filtro'}
            </p>
            <p className="text-xs text-zinc-400 max-w-xs mx-auto">
              {jerseys.length === 0
                ? 'Cadastre as primeiras camisas (Linha Premium 1:1 ou Linha Básica) para publicar na jm-barberclub-store.'
                : 'Tente alterar o filtro de linha ou limpar a busca.'}
            </p>
          </div>
          {jerseys.length === 0 && !tableMissing && (
            <button
              type="button"
              onClick={handleOpenNew}
              className="min-h-[44px] px-4 rounded-xl bg-accent hover:bg-accent-light text-white text-xs font-bold inline-flex items-center gap-1.5 active:scale-95 transition-all touch-manipulation"
            >
              <Plus size={15} />
              <span>Cadastrar primeira camisa</span>
            </button>
          )}
        </div>
      ) : canReorderNow ? (
        <Reorder.Group
          axis="y"
          values={jerseys}
          onReorder={handleReorderDrag}
          className="space-y-2.5"
        >
          {jerseys.map((jersey, idx) => (
            <ReorderableJerseyItem
              key={jersey.id}
              jersey={jersey}
              index={idx}
              total={jerseys.length}
              canReorder={true}
              busyId={busyId}
              confirmDeleteId={confirmDeleteId}
              onEdit={handleOpenEdit}
              onDuplicate={handleOpenDuplicate}
              onToggleActive={handleToggleActive}
              onMove={handleMoveItem}
              onRequestDelete={(id) => setConfirmDeleteId(id)}
              onCancelDelete={() => setConfirmDeleteId(null)}
              onConfirmDelete={handleConfirmDelete}
            />
          ))}
        </Reorder.Group>
      ) : (
        <div className="space-y-2.5">
          {filteredJerseys.map((jersey, idx) => (
            <JerseyCardContent
              key={jersey.id}
              jersey={jersey}
              index={idx}
              total={filteredJerseys.length}
              canReorder={false}
              busyId={busyId}
              confirmDeleteId={confirmDeleteId}
              onEdit={handleOpenEdit}
              onDuplicate={handleOpenDuplicate}
              onToggleActive={handleToggleActive}
              onMove={handleMoveItem}
              onRequestDelete={(id) => setConfirmDeleteId(id)}
              onCancelDelete={() => setConfirmDeleteId(null)}
              onConfirmDelete={handleConfirmDelete}
            />
          ))}
        </div>
      )}

      {/* Modal de Cadastro / Edição / Duplicação */}
      <JerseyFormSheet
        open={sheetOpen}
        onClose={() => {
          setSheetOpen(false);
          setEditingJersey(null);
          setDuplicatingJersey(null);
        }}
        jersey={editingJersey}
        duplicateFrom={duplicatingJersey}
        onSaved={handleSaved}
      />
    </div>
  );
}
