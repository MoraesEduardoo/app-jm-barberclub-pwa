'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Crown,
  Loader2,
  Shirt,
  Sparkles,
  Trash2,
  Upload,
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
import {
  DEFAULT_PIX_DISCOUNT_PERCENT,
  JERSEY_LEAGUE_SUGGESTIONS,
  JERSEY_LINES,
  JERSEY_LINE_KEYS,
  JERSEY_SIZES,
  calculatePixPrice,
  formatBRL,
  normalizeJerseySizes,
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

function parsePriceValue(raw) {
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

export default function JerseyFormSheet({ open, onClose, jersey = null, onSaved }) {
  const isEditing = Boolean(jersey?.id);
  const fileInputRef = useRef(null);

  const [name, setName] = useState('');
  const [club, setClub] = useState('');
  const [league, setLeague] = useState('');
  const [line, setLine] = useState(JERSEY_LINE_KEYS.PREMIUM);
  const [priceInput, setPriceInput] = useState('');
  const [description, setDescription] = useState('');
  const [sizes, setSizes] = useState(['P', 'M', 'G', 'GG']);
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

    if (jersey?.id) {
      setName(jersey.name || '');
      setClub(jersey.club || '');
      setLeague(jersey.league || '');
      setLine(
        jersey.line === JERSEY_LINE_KEYS.BASIC
          ? JERSEY_LINE_KEYS.BASIC
          : JERSEY_LINE_KEYS.PREMIUM
      );
      setPriceInput(formatPriceForInput(jersey.price));
      setDescription(jersey.description || '');
      const normalized = normalizeJerseySizes(jersey.sizes);
      setSizes(normalized.length > 0 ? normalized : ['P', 'M', 'G', 'GG']);
      setStockQuantity(
        jersey.stock_quantity !== null && jersey.stock_quantity !== undefined
          ? String(jersey.stock_quantity)
          : ''
      );
      setIsActive(jersey.is_active !== false);
      setPreviewUrl(jersey.image_url || null);
    } else {
      setName('');
      setClub('');
      setLeague('');
      setLine(JERSEY_LINE_KEYS.PREMIUM);
      setPriceInput('');
      setDescription('');
      setSizes(['P', 'M', 'G', 'GG']);
      setStockQuantity('');
      setIsActive(true);
      setPreviewUrl(null);
    }
  }, [open, jersey]);

  // Limpa URLs blob criadas localmente
  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(previewUrl);
        } catch {}
      }
    };
  }, [previewUrl]);

  const parsedPrice = useMemo(() => parsePriceValue(priceInput), [priceInput]);
  const pixPrice = useMemo(
    () =>
      Number.isFinite(parsedPrice) && parsedPrice > 0
        ? calculatePixPrice(parsedPrice, DEFAULT_PIX_DISCOUNT_PERCENT)
        : 0,
    [parsedPrice]
  );

  function handleToggleSize(size) {
    setSizes((prev) => {
      if (prev.includes(size)) {
        return prev.filter((s) => s !== size);
      }
      return JERSEY_SIZES.filter((s) => s === size || prev.includes(s));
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

    const numericPrice = parsePriceValue(priceInput);
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
      setError('Informe um preço válido em reais (ex.: 349,90 ou 149,90).');
      return;
    }

    if (sizes.length === 0) {
      setError('Selecione pelo menos um tamanho disponível.');
      return;
    }

    let cleanStock = null;
    if (stockQuantity.trim() !== '') {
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
        description: description.trim(),
        sizes,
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

      let savedItem = res.item;

      // Upload ou remoção de foto no bucket dedicado `store-jerseys`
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

      toast.success(isEditing ? 'Camisa atualizada no catálogo!' : 'Camisa cadastrada na loja!');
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
      title={isEditing ? 'Editar Camisa' : 'Nova Camisa da Loja'}
    >
      <form onSubmit={handleSubmit} className="space-y-4 pb-2">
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
          <div className="flex items-center gap-3.5">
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
                    className="absolute top-1.5 right-1.5 h-6 w-6 rounded-full bg-black/80 text-zinc-200 hover:text-white border border-zinc-700 flex items-center justify-center active:scale-95 transition-transform"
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
                <span>{previewUrl ? 'Trocar foto' : 'Selecionar foto'}</span>
              </button>
              <p className="text-[11px] text-zinc-500 leading-tight">
                JPG, PNG ou WebP (otimizada automaticamente antes do envio).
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
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors touch-manipulation ${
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
                  }}
                  className={`min-h-[60px] p-3 rounded-xl border text-left transition-all active:scale-[0.98] touch-manipulation ${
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
                        className={selected ? 'text-amber-300' : 'text-zinc-500'}
                      />
                    ) : (
                      <Shirt
                        size={14}
                        className={selected ? 'text-blue-300' : 'text-zinc-500'}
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

        {/* 5. Preço (R$) + Cálculo Automático de 5% OFF no PIX */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
          <FormField label="Preço (R$) *">
            <TextInput
              type="text"
              inputMode="decimal"
              value={priceInput}
              onChange={(e) => setPriceInput(e.target.value)}
              placeholder={line === JERSEY_LINE_KEYS.PREMIUM ? '349,90' : '149,90'}
              required
            />
          </FormField>

          <div className="rounded-xl bg-emerald-950/30 border border-emerald-500/35 px-3.5 py-2.5 sm:mt-[22px]">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
              <Sparkles size={12} />
              <span>5% OFF no PIX (automático)</span>
            </div>
            <p className="text-base font-extrabold text-emerald-200 tabular-nums mt-0.5">
              {pixPrice > 0 ? formatBRL(pixPrice) : 'R$ 0,00'}
            </p>
          </div>
        </div>

        {/* 6. Tamanhos disponíveis + Estoque opcional */}
        <div className="space-y-3">
          <FormField label="Tamanhos disponíveis *">
            <div className="grid grid-cols-5 gap-2">
              {JERSEY_SIZES.map((size) => {
                const active = sizes.includes(size);
                return (
                  <button
                    key={size}
                    type="button"
                    onClick={() => handleToggleSize(size)}
                    className={`min-h-[44px] rounded-xl border text-xs font-bold flex items-center justify-center gap-1 transition-all active:scale-95 touch-manipulation ${
                      active
                        ? 'bg-accent/20 border-accent text-white shadow-sm'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300'
                    }`}
                  >
                    {active && <Check size={12} className="text-accent-light" />}
                    <span>{size}</span>
                  </button>
                );
              })}
            </div>
          </FormField>

          <FormField
            label="Quantidade em estoque (opcional)"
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
            <p className="text-[11px] text-zinc-400">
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
            className={`shrink-0 min-h-[36px] px-3 rounded-xl border text-xs font-bold transition-all active:scale-95 touch-manipulation ${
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
                      className="min-h-[42px] rounded-xl bg-zinc-900 border border-zinc-700 text-zinc-200 text-xs font-semibold"
                    >
                      Voltar
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleConfirmDelete}
                      className="min-h-[42px] rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold"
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
