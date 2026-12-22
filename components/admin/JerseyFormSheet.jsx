'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Check,
  Copy,
  Crown,
  Loader2,
  Percent,
  Shirt,
  Sparkles,
  Trash2,
  TrendingUp,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import BottomSheet from './BottomSheet';
import { FormField, GhostButton, PrimaryButton, TextInput } from './FormField';
import {
  createStoreJersey,
  deleteStoreJersey,
  removeStoreJerseyPhoto,
  updateStoreJersey,
  uploadStoreJerseyPhoto,
} from '@/lib/actions/jerseys';
import { isChefe } from '@/lib/auth';
import {
  DEFAULT_BASIC_COST_PRICE,
  DEFAULT_PIX_DISCOUNT_PERCENT,
  JERSEY_LEAGUE_SUGGESTIONS,
  JERSEY_LINES,
  JERSEY_LINE_KEYS,
  JERSEY_SIZES,
  calculateJerseyProfit,
  calculatePixPrice,
  computeTotalStockFromSizeStock,
  formatBRL,
  mergeAllConfiguredSizes,
  normalizeSizeStock,
} from '@/lib/constants/jerseys';
import { compressImage } from '@/lib/image-compress';
import { toast } from '@/lib/toast';

function sanitizeDecimalInput(raw) {
  if (raw === null || raw === undefined) return '';
  const normalized = String(raw).replace(/,/g, '.').replace(/[^0-9.]/g, '');
  const parts = normalized.split('.');
  if (parts.length <= 2) return normalized;
  return `${parts[0]}.${parts.slice(1).join('')}`;
}

function parseDecimalValue(raw) {
  const cleaned = sanitizeDecimalInput(raw);
  if (!cleaned) return NaN;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function formatPriceForInput(price) {
  if (price === null || price === undefined || price === '') return '';
  const num = Number(price);
  if (!Number.isFinite(num)) return '';
  return num.toFixed(2).replace('.', ',');
}

function formatDiscountForInput(discount) {
  if (discount === null || discount === undefined || discount === '') {
    return String(DEFAULT_PIX_DISCOUNT_PERCENT);
  }
  const num = Number(discount);
  if (!Number.isFinite(num)) return String(DEFAULT_PIX_DISCOUNT_PERCENT);
  return Number.isInteger(num) ? String(num) : String(num).replace('.', ',');
}

function buildSizeStockInputMap(rawSizeStock) {
  const normalized = normalizeSizeStock(rawSizeStock);
  const map = {};
  for (const [size, qty] of Object.entries(normalized)) {
    map[size] = String(qty);
  }
  return map;
}

export default function JerseyFormSheet({
  open,
  onClose,
  jersey = null,
  duplicateFrom = null,
  team = [],
  chiefName = 'Matheus',
  onSaved,
}) {
  const isEditing = Boolean(jersey?.id);
  const isDuplicating = !isEditing && Boolean(duplicateFrom);
  const fileInputRef = useRef(null);

  const [name, setName] = useState('');
  const [club, setClub] = useState('');
  const [league, setLeague] = useState('');
  const [line, setLine] = useState(JERSEY_LINE_KEYS.PREMIUM);
  const [priceInput, setPriceInput] = useState('');
  const [costInput, setCostInput] = useState('');
  const [pixDiscountInput, setPixDiscountInput] = useState(
    String(DEFAULT_PIX_DISCOUNT_PERCENT)
  );
  const [profitBeneficiaryId, setProfitBeneficiaryId] = useState('');
  const [description, setDescription] = useState('');
  const [sizes, setSizes] = useState(['P', 'M', 'G', 'GG']);
  const [sizeStockInputs, setSizeStockInputs] = useState({});
  const [showPerSizeStock, setShowPerSizeStock] = useState(false);
  const [stockQuantity, setStockQuantity] = useState('');
  const [isActive, setIsActive] = useState(true);

  const [previewUrl, setPreviewUrl] = useState(null);
  const [pendingBlob, setPendingBlob] = useState(null);
  const [isPhotoRemoved, setIsPhotoRemoved] = useState(false);
  const [compressing, setCompressing] = useState(false);

  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setConfirmingDelete(false);
    setPendingBlob(null);
    setIsPhotoRemoved(false);

    const source = jersey?.id ? jersey : duplicateFrom;
    if (source) {
      const initialName = jersey?.id
        ? source.name || ''
        : `${String(source.name || 'Camisa').replace(/\s*\(Cópia\)\s*$/i, '').trim()} (Cópia)`;
      const initialSizeStock = buildSizeStockInputMap(source.size_stock);
      const mergedSizes = mergeAllConfiguredSizes(
        source.all_sizes || source.sizes,
        source.size_stock
      );
      const initialLine =
        source.line === JERSEY_LINE_KEYS.BASIC
          ? JERSEY_LINE_KEYS.BASIC
          : JERSEY_LINE_KEYS.PREMIUM;

      setName(initialName);
      setClub(source.club || '');
      setLeague(source.league || '');
      setLine(initialLine);
      setPriceInput(formatPriceForInput(source.price));
      setCostInput(
        source.cost_price !== null && source.cost_price !== undefined
          ? formatPriceForInput(source.cost_price)
          : initialLine === JERSEY_LINE_KEYS.BASIC
            ? formatPriceForInput(DEFAULT_BASIC_COST_PRICE)
            : ''
      );
      setPixDiscountInput(formatDiscountForInput(source.pix_discount_percent));
      setProfitBeneficiaryId(source.profit_beneficiary_barber_id || '');
      setDescription(source.description || '');
      setSizes(mergedSizes.length > 0 ? mergedSizes : ['P', 'M', 'G', 'GG']);
      setSizeStockInputs(initialSizeStock);
      setShowPerSizeStock(Object.keys(initialSizeStock).length > 0);
      setStockQuantity(
        source.stock_quantity !== null && source.stock_quantity !== undefined
          ? String(source.stock_quantity)
          : ''
      );
      setIsActive(jersey?.id ? source.is_active !== false : true);
      setPreviewUrl(jersey?.id ? source.image_url || null : null);
    } else {
      setName('');
      setClub('');
      setLeague('');
      setLine(JERSEY_LINE_KEYS.PREMIUM);
      setPriceInput('');
      setCostInput('');
      setPixDiscountInput(String(DEFAULT_PIX_DISCOUNT_PERCENT));
      setProfitBeneficiaryId('');
      setDescription('');
      setSizes(['P', 'M', 'G', 'GG']);
      setSizeStockInputs({});
      setShowPerSizeStock(false);
      setStockQuantity('');
      setIsActive(true);
      setPreviewUrl(null);
    }
  }, [open, jersey, duplicateFrom]);

  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(previewUrl);
        } catch {}
      }
    };
  }, [previewUrl]);

  const parsedPrice = useMemo(() => parseDecimalValue(priceInput), [priceInput]);
  const parsedCost = useMemo(() => {
    if (!costInput.trim()) return null;
    const val = parseDecimalValue(costInput);
    return Number.isFinite(val) && val >= 0 ? val : NaN;
  }, [costInput]);
  const parsedPixDiscount = useMemo(() => {
    if (pixDiscountInput.trim() === '') return DEFAULT_PIX_DISCOUNT_PERCENT;
    const val = parseDecimalValue(pixDiscountInput);
    if (!Number.isFinite(val)) return DEFAULT_PIX_DISCOUNT_PERCENT;
    return Math.min(90, Math.max(0, Number(val.toFixed(2))));
  }, [pixDiscountInput]);

  const pixPrice = useMemo(
    () =>
      Number.isFinite(parsedPrice) && parsedPrice > 0
        ? calculatePixPrice(parsedPrice, parsedPixDiscount)
        : 0,
    [parsedPrice, parsedPixDiscount]
  );

  const profitPreview = useMemo(() => {
    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) return null;
    if (parsedCost === null || Number.isNaN(parsedCost)) return null;
    return calculateJerseyProfit(parsedPrice, parsedCost, parsedPixDiscount);
  }, [parsedPrice, parsedCost, parsedPixDiscount]);

  const beneficiaryOptions = useMemo(() => {
    const list = Array.isArray(team) ? team : [];
    return list.filter(
      (member) =>
        member?.id &&
        ((member.active !== false && !isChefe(member)) ||
          String(member.id) === String(profitBeneficiaryId))
    );
  }, [team, profitBeneficiaryId]);

  const normalizedSizeStockPreview = useMemo(
    () => normalizeSizeStock(sizeStockInputs, sizes),
    [sizeStockInputs, sizes]
  );

  const totalStockFromSizes = useMemo(
    () => computeTotalStockFromSizeStock(normalizedSizeStockPreview),
    [normalizedSizeStockPreview]
  );

  function handleToggleSize(size) {
    setSizes((prev) => {
      if (prev.includes(size)) {
        setSizeStockInputs((cur) => {
          const next = { ...cur };
          delete next[size];
          return next;
        });
        return prev.filter((s) => s !== size);
      }
      return JERSEY_SIZES.filter((s) => s === size || prev.includes(s));
    });
  }

  function handleSizeStockChange(size, rawValue) {
    const digitsOnly = String(rawValue || '').replace(/[^0-9]/g, '').slice(0, 5);
    setSizeStockInputs((prev) => {
      const next = { ...prev };
      if (digitsOnly === '') {
        delete next[size];
      } else {
        next[size] = digitsOnly;
      }
      return next;
    });
  }

  function handleToggleSizeSoldOut(size) {
    setSizeStockInputs((prev) => {
      const isSoldOut = String(prev[size] ?? '').trim() === '0';
      const next = { ...prev };
      if (isSoldOut) {
        delete next[size];
      } else {
        next[size] = '0';
      }
      return next;
    });
  }

  async function handleFileSelect(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    setCompressing(true);

    try {
      const { blob } = await compressImage(file, { maxSide: 1400, quality: 0.84 });
      if (previewUrl && previewUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(previewUrl);
        } catch {}
      }
      const nextUrl = URL.createObjectURL(blob);
      setPreviewUrl(nextUrl);
      setPendingBlob(blob);
      setIsPhotoRemoved(false);
    } catch {
      setError('Não foi possível processar esta imagem. Tente JPG, PNG ou WebP.');
    } finally {
      setCompressing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  function handleRemovePhoto() {
    if (previewUrl && previewUrl.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(previewUrl);
      } catch {}
    }
    setPreviewUrl(null);
    setPendingBlob(null);
    setIsPhotoRemoved(true);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');

    const cleanName = name.trim();
    if (!cleanName) {
      setError('Informe o nome da camisa (ex.: Camisa Flamengo I 26/27).');
      return;
    }

    const numericPrice = parseDecimalValue(priceInput);
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
      setError('Informe um preço válido em reais (ex.: 349,90 ou 149,90).');
      return;
    }

    let numericCost = null;
    if (costInput.trim() !== '') {
      const parsedC = parseDecimalValue(costInput);
      if (!Number.isFinite(parsedC) || parsedC < 0) {
        setError('Informe um valor de compra (custo) válido em reais (ex.: 25,00).');
        return;
      }
      numericCost = Number(parsedC.toFixed(2));
    }

    const numericPixDiscount =
      pixDiscountInput.trim() === ''
        ? DEFAULT_PIX_DISCOUNT_PERCENT
        : parseDecimalValue(pixDiscountInput);
    if (!Number.isFinite(numericPixDiscount) || numericPixDiscount < 0 || numericPixDiscount > 90) {
      setError('O desconto PIX deve ficar entre 0% e 90%.');
      return;
    }

    if (sizes.length === 0) {
      setError('Selecione pelo menos um tamanho disponível.');
      return;
    }

    const cleanSizeStock = normalizeSizeStock(sizeStockInputs, sizes);
    const computedFromSizes = computeTotalStockFromSizeStock(cleanSizeStock);

    let cleanStock = null;
    if (computedFromSizes !== null) {
      cleanStock = computedFromSizes;
    } else if (stockQuantity.trim() !== '') {
      const parsedStock = Number.parseInt(stockQuantity.trim(), 10);
      if (!Number.isFinite(parsedStock) || parsedStock < 0) {
        setError('A quantidade em estoque deve ser um número inteiro maior ou igual a zero.');
        return;
      }
      cleanStock = parsedStock;
    }

    setSaving(true);
    try {
      const payload = {
        name: cleanName,
        club: club.trim(),
        league: league.trim(),
        line,
        price: Number(numericPrice.toFixed(2)),
        cost_price: numericCost,
        profit_beneficiary_barber_id: profitBeneficiaryId || null,
        pix_discount_percent: Number(numericPixDiscount.toFixed(2)),
        description: description.trim(),
        sizes,
        size_stock: cleanSizeStock,
        stock_quantity: cleanStock,
        is_active: isActive,
      };

      const res = isEditing
        ? await updateStoreJersey(jersey.id, payload)
        : await createStoreJersey(payload);

      if (res?.error || !res?.item) {
        setError(res?.error || 'Não foi possível salvar a camisa.');
        return;
      }

      if (Array.isArray(res.migrationPending) && res.migrationPending.length > 0) {
        toast.warning(
          'Camisa salva, mas rode a migration 38 no Supabase para persistir custo e beneficiário.'
        );
      }

      let savedItem = res.item;

      if (pendingBlob) {
        const fd = new FormData();
        const ext = pendingBlob.type === 'image/webp' ? 'webp' : 'jpg';
        fd.append('jerseyId', savedItem.id);
        fd.append('file', pendingBlob, `camisa.${ext}`);
        const uploadRes = await uploadStoreJerseyPhoto(fd);
        if (uploadRes?.error) {
          toast.warning(`Camisa salva, mas a foto falhou: ${uploadRes.error}`);
        } else if (uploadRes?.item) {
          savedItem = uploadRes.item;
        }
      } else if (isEditing && isPhotoRemoved && jersey?.image_url) {
        const removeRes = await removeStoreJerseyPhoto(savedItem.id);
        if (removeRes?.item) {
          savedItem = removeRes.item;
        }
      }

      toast.success(
        isEditing
          ? 'Camisa atualizada no catálogo!'
          : isDuplicating
            ? 'Cópia cadastrada no catálogo!'
            : 'Camisa cadastrada na loja!'
      );
      if (typeof onSaved === 'function') {
        onSaved(savedItem, isEditing ? 'update' : 'create');
      }
      onClose();
    } catch (err) {
      console.error('[JerseyFormSheet] Erro ao salvar:', err);
      setError('Erro inesperado ao salvar a camisa.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!jersey?.id || saving) return;
    setSaving(true);
    setError('');
    try {
      const res = await deleteStoreJersey(jersey.id);
      if (res?.error) {
        setError(res.error);
        setConfirmingDelete(false);
        return;
      }
      toast.success('Camisa removida do catálogo.');
      if (typeof onSaved === 'function') {
        onSaved(jersey, 'delete');
      }
      onClose();
    } catch {
      setError('Não foi possível excluir a camisa.');
      setConfirmingDelete(false);
    } finally {
      setSaving(false);
    }
  }

  return (
    <BottomSheet
      open={open}
      onClose={saving ? () => {} : onClose}
      title={
        isEditing
          ? 'Editar Camisa'
          : isDuplicating
            ? 'Duplicar Camisa'
            : 'Nova Camisa da Loja'
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4 pb-2">
        {isDuplicating && (
          <div className="rounded-xl bg-blue-950/40 border border-blue-500/35 px-3.5 py-2.5 flex items-center gap-2 text-xs text-blue-200 leading-snug">
            <Copy size={14} className="text-blue-300 shrink-0" />
            <span>
              Rascunho duplicado com os mesmos dados. Ajuste o nome, envie a nova foto e salve.
            </span>
          </div>
        )}

        {error && (
          <div className="rounded-xl bg-red-950/50 border border-red-500/40 px-3.5 py-2.5 text-xs text-red-200 leading-snug">
            {error}
          </div>
        )}

        {/* 1. Foto da Camisa com Preview Local */}
        <FormField
          label="Foto da Camisa"
          hint="Enviada ao Storage dedicado (store-jerseys) para exibição em tempo real na loja"
        >
          <div className="flex items-center gap-3">
            <div className="relative h-24 w-24 rounded-2xl bg-zinc-900 border border-zinc-800 overflow-hidden shrink-0 flex items-center justify-center">
              {previewUrl ? (
                <>
                  <img
                    src={previewUrl}
                    alt="Preview da camisa"
                    className="h-full w-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={handleRemovePhoto}
                    aria-label="Remover foto"
                    className="absolute top-1.5 right-1.5 h-7 w-7 rounded-full bg-black/85 text-zinc-200 hover:text-white border border-zinc-700 flex items-center justify-center active:scale-95 transition-transform touch-manipulation"
                  >
                    <X size={13} />
                  </button>
                </>
              ) : (
                <Shirt size={28} className="text-zinc-600" />
              )}
              {compressing && (
                <div className="absolute inset-0 bg-black/70 flex items-center justify-center">
                  <Loader2 size={18} className="animate-spin text-accent" />
                </div>
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleFileSelect}
                className="hidden"
              />
              <button
                type="button"
                disabled={compressing || saving}
                onClick={() => fileInputRef.current?.click()}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-100 text-xs font-semibold px-3 py-2.5 active:scale-[0.98] transition-all touch-manipulation disabled:opacity-50"
              >
                <Upload size={15} className="text-accent-light shrink-0" />
                <span className="truncate">{previewUrl ? 'Trocar foto' : 'Selecionar foto'}</span>
              </button>
              <p className="text-[11px] text-zinc-500 leading-tight">
                JPG, PNG ou WebP (otimizada automaticamente no celular).
              </p>
            </div>
          </div>
        </FormField>

        {/* 2. Nome da Camisa */}
        <FormField label="Nome da camisa *">
          <TextInput
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex.: Camisa Flamengo I 26/27"
            maxLength={140}
            required
          />
        </FormField>

        {/* 3. Clube / Time e Liga / Competição */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <FormField label="Clube / Time">
            <TextInput
              value={club}
              onChange={(e) => setClub(e.target.value)}
              placeholder="Ex.: Flamengo, Real Madrid..."
              maxLength={80}
            />
          </FormField>

          <FormField label="Liga / Competição">
            <TextInput
              value={league}
              onChange={(e) => setLeague(e.target.value)}
              placeholder="Ex.: Brasileirão • 26/27"
              maxLength={80}
            />
          </FormField>
        </div>

        {/* Atalhos rápidos de liga */}
        <div className="flex flex-wrap gap-1.5 -mt-2">
          {JERSEY_LEAGUE_SUGGESTIONS.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setLeague(item)}
              className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors touch-manipulation ${
                league === item
                  ? 'bg-accent/15 border-accent/40 text-accent-light'
                  : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
              }`}
            >
              {item}
            </button>
          ))}
        </div>

        {/* 4. Linha / Categoria */}
        <FormField label="Linha / Categoria *">
          <div className="grid grid-cols-2 gap-2.5">
            {JERSEY_LINES.map((opt) => {
              const selected = line === opt.key;
              const isPremium = opt.key === JERSEY_LINE_KEYS.PREMIUM;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    setLine(opt.key);
                    if (!priceInput.trim()) {
                      setPriceInput(opt.suggestedPrice);
                    }
                    if (
                      opt.key === JERSEY_LINE_KEYS.BASIC &&
                      !costInput.trim() &&
                      opt.defaultCostPrice
                    ) {
                      setCostInput(opt.defaultCostPrice);
                    }
                  }}
                  className={`min-h-[62px] p-3 rounded-xl border text-left transition-all active:scale-[0.98] touch-manipulation ${
                    selected
                      ? isPremium
                        ? 'bg-amber-500/15 border-amber-400/60 text-white'
                        : 'bg-blue-500/15 border-blue-400/60 text-white'
                      : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:border-zinc-700'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    {isPremium ? (
                      <Crown
                        size={14}
                        className={selected ? 'text-amber-300 shrink-0' : 'text-zinc-500 shrink-0'}
                      />
                    ) : (
                      <Shirt
                        size={14}
                        className={selected ? 'text-blue-300 shrink-0' : 'text-zinc-500 shrink-0'}
                      />
                    )}
                    <span className="text-xs font-bold leading-tight">{opt.label}</span>
                  </div>
                  <p className="text-[10.5px] text-zinc-400 mt-1 leading-tight">
                    {opt.subtitle}
                  </p>
                </button>
              );
            })}
          </div>
        </FormField>

        {/* 5. Preço de venda, Valor de compra (custo) + Desconto PIX + Margem/Lucro em tempo real */}
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2.5">
            <FormField label="Valor de venda (R$) *">
              <TextInput
                type="text"
                inputMode="decimal"
                value={priceInput}
                onChange={(e) => setPriceInput(e.target.value)}
                placeholder={line === JERSEY_LINE_KEYS.PREMIUM ? '349,90' : '149,90'}
                required
              />
            </FormField>

            <FormField
              label="Valor de compra (R$)"
              hint={line === JERSEY_LINE_KEYS.BASIC ? 'Padrão R$ 25,00 (editável)' : 'Custo unitário'}
            >
              <TextInput
                type="text"
                inputMode="decimal"
                value={costInput}
                onChange={(e) => setCostInput(e.target.value)}
                placeholder={line === JERSEY_LINE_KEYS.BASIC ? '25,00' : 'Ex.: 120,00'}
              />
            </FormField>
          </div>

          <FormField label="Desconto PIX (%)">
            <div className="relative">
              <TextInput
                type="text"
                inputMode="decimal"
                value={pixDiscountInput}
                onChange={(e) => setPixDiscountInput(e.target.value)}
                placeholder="5"
                className="pr-8"
              />
              <Percent
                size={13}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 pointer-events-none"
              />
            </div>
          </FormField>

          <div className="rounded-xl bg-emerald-950/30 border border-emerald-500/35 px-3.5 py-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300 min-w-0">
                <Sparkles size={13} className="shrink-0" />
                <span className="truncate">
                  {parsedPixDiscount > 0
                    ? `${String(parsedPixDiscount).replace('.', ',')}% OFF no PIX`
                    : 'Sem desconto PIX (0%)'}
                </span>
              </div>
              <p className="text-base font-extrabold text-emerald-200 tabular-nums shrink-0">
                {pixPrice > 0 ? formatBRL(pixPrice) : 'R$ 0,00'}
              </p>
            </div>

            {profitPreview?.hasCost && (
              <div className="pt-2 border-t border-emerald-500/20 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px]">
                <span className="inline-flex items-center gap-1 font-semibold text-zinc-300">
                  <TrendingUp size={12} className="text-emerald-400 shrink-0" />
                  Lucro bruto:
                  <b
                    className={`tabular-nums ${
                      profitPreview.grossProfit > 0
                        ? 'text-emerald-300'
                        : 'text-rose-300'
                    }`}
                  >
                    {formatBRL(profitPreview.grossProfit)}
                  </b>
                  {profitPreview.marginPercent !== null && (
                    <span className="text-zinc-400 tabular-nums">
                      ({String(profitPreview.marginPercent).replace('.', ',')}%)
                    </span>
                  )}
                </span>

                {parsedPixDiscount > 0 && (
                  <span className="text-zinc-300 tabular-nums">
                    No PIX:{' '}
                    <b
                      className={
                        profitPreview.pixProfit > 0 ? 'text-emerald-200' : 'text-rose-300'
                      }
                    >
                      {formatBRL(profitPreview.pixProfit)}
                    </b>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 5b. Responsável / Beneficiário do lucro (opcional — 100% isolado de comissões de serviços) */}
        <FormField
          label="Responsável / Beneficiário do lucro (opcional)"
          hint="Por padrão o lucro pertence exclusivamente ao Chefe. 100% isolado das comissões de cortes e serviços."
        >
          <div className="relative">
            <UserCheck
              size={15}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-amber-300 pointer-events-none"
            />
            <select
              value={profitBeneficiaryId}
              onChange={(e) => setProfitBeneficiaryId(e.target.value)}
              className="w-full min-h-[44px] rounded-xl bg-zinc-950 border border-zinc-800 pl-9 pr-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-accent/70"
            >
              <option value="">
                Chefe ({chiefName}) — padrão exclusivo
              </option>
              {beneficiaryOptions.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                  {member.active === false ? ' (inativo)' : ''}
                </option>
              ))}
            </select>
          </div>
        </FormField>

        {/* 6. Tamanhos disponíveis + Estoque por tamanho (opcional) / Esgotado */}
        <div className="space-y-3">
          <FormField label="Tamanhos disponíveis *">
            <div className="grid grid-cols-5 gap-1.5 sm:gap-2">
              {JERSEY_SIZES.map((size) => {
                const active = sizes.includes(size);
                const isSoldOut = active && String(sizeStockInputs[size] ?? '').trim() === '0';
                return (
                  <button
                    key={size}
                    type="button"
                    onClick={() => handleToggleSize(size)}
                    className={`min-h-[44px] rounded-xl border text-xs font-bold flex items-center justify-center gap-1 transition-all active:scale-95 touch-manipulation ${
                      isSoldOut
                        ? 'bg-amber-950/35 border-amber-500/50 text-amber-200 line-through'
                        : active
                          ? 'bg-accent/20 border-accent text-white shadow-sm'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300'
                    }`}
                  >
                    {active && !isSoldOut && <Check size={12} className="text-accent-light shrink-0" />}
                    <span>{size}</span>
                  </button>
                );
              })}
            </div>
          </FormField>

          {/* Controle opcional por tamanho (quantidade ou marcação rápida de esgotado) */}
          {sizes.length > 0 && (
            <div className="rounded-xl bg-zinc-950 border border-zinc-800/90 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-zinc-200">
                    Estoque / Esgotado por tamanho
                  </p>
                  <p className="text-[11px] text-zinc-500 leading-tight">
                    Opcional — marque tamanhos esgotados (0) ou informe quantidades
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowPerSizeStock((prev) => !prev)}
                  className="shrink-0 min-h-[36px] px-2.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[11px] font-semibold text-zinc-200 touch-manipulation"
                >
                  {showPerSizeStock ? 'Ocultar' : 'Configurar'}
                </button>
              </div>

              {showPerSizeStock && (
                <div className="space-y-2 pt-1 border-t border-zinc-800/80">
                  {sizes.map((size) => {
                    const rawQty = sizeStockInputs[size] ?? '';
                    const isSoldOut = String(rawQty).trim() === '0';
                    return (
                      <div
                        key={size}
                        className="flex items-center justify-between gap-2 bg-zinc-900/60 border border-zinc-800/80 rounded-xl px-2.5 py-2"
                      >
                        <span
                          className={`w-10 text-center text-xs font-extrabold rounded-lg py-1 border shrink-0 ${
                            isSoldOut
                              ? 'bg-amber-950/40 border-amber-500/40 text-amber-300 line-through'
                              : 'bg-zinc-950 border-zinc-700 text-white'
                          }`}
                        >
                          {size}
                        </span>

                        <input
                          type="number"
                          inputMode="numeric"
                          min="0"
                          step="1"
                          value={rawQty}
                          onChange={(e) => handleSizeStockChange(size, e.target.value)}
                          placeholder="Sem limite"
                          aria-label={`Estoque do tamanho ${size}`}
                          className="flex-1 min-w-0 h-10 rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-accent/70 tabular-nums"
                        />

                        <button
                          type="button"
                          onClick={() => handleToggleSizeSoldOut(size)}
                          className={`shrink-0 min-h-[40px] px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 active:scale-95 transition-all touch-manipulation ${
                            isSoldOut
                              ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                              : 'bg-zinc-950 hover:bg-zinc-800 border-zinc-700 text-zinc-300'
                          }`}
                        >
                          <Ban size={12} />
                          <span>{isSoldOut ? 'Esgotado' : 'Esgotar'}</span>
                        </button>
                      </div>
                    );
                  })}

                  {totalStockFromSizes !== null && (
                    <p className="text-[11px] text-zinc-400 text-right tabular-nums">
                      Total somado por tamanho: <b className="text-white">{totalStockFromSizes}</b> un.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {totalStockFromSizes === null && (
            <FormField
              label="Quantidade em estoque geral (opcional)"
              hint="Deixe em branco caso trabalhe sob encomenda ou sem controle unitário"
            >
              <TextInput
                type="number"
                inputMode="numeric"
                min="0"
                step="1"
                value={stockQuantity}
                onChange={(e) => setStockQuantity(e.target.value)}
                placeholder="Ex.: 5 (ou deixe vazio)"
              />
            </FormField>
          )}
        </div>

        {/* 7. Descrição curta (opcional) */}
        <FormField label="Descrição curta (opcional)">
          <textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={500}
            placeholder="Ex.: Tecido dry-fit tailandês 1:1 com escudo bordado e patch oficial."
            className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-accent/70 resize-none"
          />
        </FormField>

        {/* 8. Status rápido: Ativa na Loja vs Oculta (Esgotada) */}
        <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-white">Exibição na loja</p>
            <p className="text-[11px] text-zinc-400 leading-snug">
              {isActive
                ? 'Ativa na Loja — visível imediatamente na jm-barberclub-store'
                : 'Oculta (Esgotada) — não aparece para os clientes'}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={isActive}
            onClick={() => setIsActive((prev) => !prev)}
            className={`shrink-0 min-h-[40px] px-3 rounded-xl border text-xs font-bold transition-all active:scale-95 touch-manipulation ${
              isActive
                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                : 'bg-zinc-900 border-zinc-700 text-zinc-400'
            }`}
          >
            {isActive ? 'Ativa na Loja' : 'Oculta'}
          </button>
        </div>

        {/* Ações do formulário */}
        <div className="pt-2 space-y-2.5">
          <PrimaryButton type="submit" disabled={saving || compressing} className="w-full min-h-[46px]">
            {saving ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 size={16} className="animate-spin" />
                <span>Salvando…</span>
              </span>
            ) : isEditing ? (
              'Salvar alterações'
            ) : isDuplicating ? (
              'Salvar cópia na loja'
            ) : (
              'Cadastrar camisa na loja'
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

          {isEditing && (
            <div className="pt-2 border-t border-zinc-800/80">
              {!confirmingDelete ? (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmingDelete(true)}
                  className="w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-950/20 hover:bg-red-950/40 text-red-300 text-xs font-semibold transition-all touch-manipulation"
                >
                  <Trash2 size={14} />
                  <span>Excluir camisa</span>
                </button>
              ) : (
                <div className="rounded-xl bg-red-950/50 border border-red-500/50 p-3 space-y-2">
                  <p className="text-xs text-red-200 font-semibold text-center">
                    Confirmar exclusão permanente desta camisa?
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setConfirmingDelete(false)}
                      className="min-h-[44px] rounded-xl bg-zinc-900 border border-zinc-700 text-zinc-200 text-xs font-semibold"
                    >
                      Voltar
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleConfirmDelete}
                      className="min-h-[44px] rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold"
                    >
                      Confirmar exclusão
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </form>
    </BottomSheet>
  );
}
