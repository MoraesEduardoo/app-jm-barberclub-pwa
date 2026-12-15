'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  X,
  Link2,
  Copy,
  Check,
  ExternalLink,
  Users,
  Users2,
  CalendarX2,
  RefreshCw,
  TrendingUp,
  HelpCircle,
  AlertTriangle,
  LogOut,
  ShieldCheck,
  Scissors,
  ChevronRight,
  Sparkles,
  Wallet,
  Receipt,
  Handshake,
  Shirt,
  Images,
  Clock,
} from 'lucide-react';
import { useBarber } from '@/lib/barber-context';
import { PERMISSION_KEYS } from '@/lib/auth';
import { CHATBOT_URL } from '@/lib/site-url';
import { toast } from '@/lib/toast';
import HelpConfigModal from './HelpConfigModal';

export default function HamburgerDrawer({
  open,
  onClose,
  onOpenRecorrencias,
  onOpenSettlement,
  onOpenBarter,
}) {
  const pathname = usePathname();
  const { barber, isChefe, isManager, can, signOut } = useBarber();
  const canViewGlobalFinance = can(PERMISSION_KEYS.VIEW_GLOBAL_FINANCE);
  const canAccessClients = can(PERMISSION_KEYS.ACCESS_CLIENTS);
  const canAccessGallery = can(PERMISSION_KEYS.ACCESS_GALLERY);
  const canManageServices = isChefe || can(PERMISSION_KEYS.MANAGE_SERVICES);
  const canManageSchedule = isChefe || can(PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS);
  // Exclusivos do Chefe (Matheus): Catálogo de Camisas e Gestão de Equipe/Permissões
  const canAccessStore = Boolean(isChefe);
  const canManageTeam = Boolean(isChefe);
  const [copied, setCopied] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  if (!open) return null;

  async function handleCopyChatbotLink() {
    try {
      await navigator.clipboard.writeText(CHATBOT_URL);
      setCopied(true);
      toast.success('Link do chatbot copiado!');
      setTimeout(() => setCopied(false), 2500);
    } catch {
      toast.error('Não foi possível copiar o link.');
    }
  }

  function handleReportError() {
    const barberName = barber?.name ? ` (${barber.name})` : '';
    const text = encodeURIComponent(
      `Olá! Estou no Painel do Barbeiro do JM Barberclub${barberName} e gostaria de relatar um erro encontrado no sistema:`
    );
    window.open(`https://wa.me/5583986841090?text=${text}`, '_blank', 'noopener,noreferrer');
  }

  const roleLabel = isChefe ? 'Chefe / Admin' : isManager ? 'Gerente' : 'Barbeiro';
  const roleBadgeColor = isChefe
    ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
    : isManager
    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
    : 'border-zinc-700 bg-zinc-800 text-zinc-300';

  return (
    <>
      <div className="fixed inset-0 z-50 flex">
        {/* Backdrop escuro */}
        <div
          className="fixed inset-0 bg-black/75 backdrop-blur-sm transition-opacity"
          onClick={onClose}
          aria-hidden="true"
        />

        {/* Painel lateral deslizante */}
        <aside
          role="dialog"
          aria-modal="true"
          aria-label="Menu principal"
          className="relative w-full max-w-[320px] bg-zinc-950 border-r border-zinc-800 h-full flex flex-col z-10 shadow-2xl safe-top safe-bottom overflow-hidden"
        >
          {/* Topo da barra lateral */}
          <div className="flex items-center justify-between p-4 border-b border-zinc-800/80">
            <div className="flex items-center gap-2">
              <span className="h-8 w-8 rounded-lg bg-accent/20 border border-accent/40 flex items-center justify-center text-accent font-bold text-sm">
                JM
              </span>
              <div>
                <h2 className="text-white font-bold text-sm tracking-wide">JM BARBERCLUB</h2>
                <p className="text-zinc-500 text-[10px]">Painel da Barbearia</p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar menu"
              className="h-10 w-10 rounded-full flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors touch-manipulation shrink-0"
            >
              <X size={18} />
            </button>
          </div>

          {/* Perfil do Barbeiro Logado */}
          <div className="p-4 bg-zinc-900/50 border-b border-zinc-800/60">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-full bg-elevated border border-zinc-700 overflow-hidden flex items-center justify-center text-sm font-semibold text-white shrink-0">
                {barber?.avatar_url ? (
                  <img src={barber.avatar_url} alt="" className="h-full w-full object-cover" />
                ) : (
                  barber?.name?.charAt(0)?.toUpperCase() ?? '?'
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-white font-semibold text-sm truncate">{barber?.name}</p>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${roleBadgeColor}`}
                  >
                    <ShieldCheck size={11} />
                    {roleLabel}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Conteúdo com rolagem do menu */}
          <div className="flex-1 overflow-y-auto p-3 space-y-4">
            {/* Bloco: Meu Link (Chatbot Oficial) */}
            <div className="bg-elevated/70 border border-zinc-800/90 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                  <Link2 size={15} className="text-accent" />
                  <span>Meu Link (Chatbot)</span>
                </div>
                <span className="text-[10px] bg-accent/15 text-accent-light px-2 py-0.5 rounded-full font-medium">
                  Oficial
                </span>
              </div>

              <div className="bg-black/80 rounded-xl px-2.5 py-1.5 border border-zinc-800 text-[11px] font-mono text-zinc-400 truncate">
                {CHATBOT_URL}
              </div>

              <div className="grid grid-cols-2 gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={handleCopyChatbotLink}
                  className="flex items-center justify-center gap-1.5 bg-accent text-black font-semibold text-xs py-2 px-3 rounded-xl hover:bg-accent-light active:scale-95 transition-all touch-manipulation"
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copied ? 'Copiado!' : 'Copiar'}</span>
                </button>

                <a
                  href={CHATBOT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-center gap-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium text-xs py-2 px-3 rounded-xl border border-zinc-700 active:scale-95 transition-all touch-manipulation"
                >
                  <ExternalLink size={13} />
                  <span>Abrir</span>
                </a>
              </div>
            </div>

            {/* Navegação Principal */}
            <div className="space-y-1">
              <p className="px-2 text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">
                Gestão & Ferramentas
              </p>

              {/* Clientes (Respeita permissão access_clients) */}
              {canAccessClients && (
                <Link
                  href="/admin/clientes"
                  onClick={onClose}
                  className={`flex items-center justify-between p-2.5 rounded-xl transition-all ${
                    pathname === '/admin/clientes'
                      ? 'bg-accent/15 text-white font-medium border border-accent/30'
                      : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div className="h-8 w-8 rounded-lg bg-zinc-800/80 flex items-center justify-center text-accent">
                      <Users size={16} />
                    </div>
                    <div>
                      <span className="text-xs font-semibold block leading-tight">Clientes</span>
                      <span className="text-[10px] text-zinc-500">Histórico, frequência e WhatsApp</span>
                    </div>
                  </div>
                  <ChevronRight size={14} className="text-zinc-600" />
                </Link>
              )}

              {/* Serviços & Preços (Respeita permissão manage_services) */}
              {canManageServices && (
                <Link
                  href="/admin/servicos"
                  onClick={onClose}
                  className={`flex items-center justify-between p-2.5 rounded-xl transition-all ${
                    pathname?.startsWith('/admin/servicos')
                      ? 'bg-accent/15 text-white font-medium border border-accent/30'
                      : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div className="h-8 w-8 rounded-lg bg-zinc-800/80 flex items-center justify-center text-accent-light">
                      <Scissors size={16} />
                    </div>
                    <div>
                      <span className="text-xs font-semibold block leading-tight">
                        Serviços & Preços
                      </span>
                      <span className="text-[10px] text-zinc-500">
                        Catálogo, produtos e conveniência
                      </span>
                    </div>
                  </div>
                  <ChevronRight size={14} className="text-zinc-600" />
                </Link>
              )}

              {/* Expediente & Bloqueios (Respeita permissão manage_schedule_blocks) */}
              {canManageSchedule && (
                <Link
                  href="/admin/expediente"
                  onClick={onClose}
                  className={`flex items-center justify-between p-2.5 rounded-xl transition-all ${
                    pathname?.startsWith('/admin/expediente')
                      ? 'bg-accent/15 text-white font-medium border border-accent/30'
                      : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div className="h-8 w-8 rounded-lg bg-zinc-800/80 flex items-center justify-center text-sky-400">
                      <Clock size={16} />
                    </div>
                    <div>
                      <span className="text-xs font-semibold block leading-tight">
                        Expediente & Bloqueios
                      </span>
                      <span className="text-[10px] text-zinc-500">
                        Horários da semana, folgas e feriados
                      </span>
                    </div>
                  </div>
                  <ChevronRight size={14} className="text-zinc-600" />
                </Link>
              )}

              {/* Galeria de Cortes (Respeita permissão access_gallery) */}
              {canAccessGallery && (
                <Link
                  href="/admin/galeria"
                  onClick={onClose}
                  className={`flex items-center justify-between p-2.5 rounded-xl transition-all ${
                    pathname?.startsWith('/admin/galeria')
                      ? 'bg-accent/15 text-white font-medium border border-accent/30'
                      : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div className="h-8 w-8 rounded-lg bg-zinc-800/80 flex items-center justify-center text-violet-400">
                      <Images size={16} />
                    </div>
                    <div>
                      <span className="text-xs font-semibold block leading-tight">
                        Galeria de Cortes
                      </span>
                      <span className="text-[10px] text-zinc-500">
                        Fotos de referência e portfólio
                      </span>
                    </div>
                  </div>
                  <ChevronRight size={14} className="text-zinc-600" />
                </Link>
              )}

              {/* Camisas (Catálogo Isolado da Loja jm-barberclub-store — exclusivo Chefe) */}
              {canAccessStore && (
                <Link
                  href="/admin/camisas"
                  onClick={onClose}
                  className={`flex items-center justify-between gap-2 min-h-[48px] p-2.5 rounded-xl transition-all touch-manipulation ${
                    pathname?.startsWith('/admin/camisas')
                      ? 'bg-amber-500/15 text-white font-medium border border-amber-500/35'
                      : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="h-8 w-8 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-300 shrink-0">
                      <Shirt size={16} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold block leading-tight truncate">
                          Camisas
                        </span>
                        <span className="text-[9px] bg-amber-500/20 text-amber-300 px-1.5 py-0.2 rounded font-bold uppercase shrink-0">
                          Chefe
                        </span>
                      </div>
                      <span className="text-[10px] text-zinc-500 block truncate">
                        Catálogo da jm-barberclub-store
                      </span>
                    </div>
                  </div>
                  <ChevronRight size={14} className="text-zinc-600 shrink-0" />
                </Link>
              )}

              {/* Equipe & Permissões (Exclusivo do Chefe / Matheus) */}
              {canManageTeam && (
                <Link
                  href="/admin/equipe"
                  onClick={onClose}
                  className={`flex items-center justify-between gap-2 min-h-[48px] p-2.5 rounded-xl transition-all touch-manipulation ${
                    pathname?.startsWith('/admin/equipe')
                      ? 'bg-blue-500/15 text-white font-medium border border-blue-500/35'
                      : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="h-8 w-8 rounded-lg bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400 shrink-0">
                      <Users2 size={16} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold block leading-tight truncate">
                          Equipe & Permissões
                        </span>
                        <span className="text-[9px] bg-blue-500/20 text-blue-300 px-1.5 py-0.2 rounded font-bold uppercase shrink-0">
                          Chefe
                        </span>
                      </div>
                      <span className="text-[10px] text-zinc-500 block truncate">
                        Barbeiros, comissões e acessos
                      </span>
                    </div>
                  </div>
                  <ChevronRight size={14} className="text-zinc-600 shrink-0" />
                </Link>
              )}

              {/* Cancelados */}
              <Link
                href="/admin/cancelados"
                onClick={onClose}
                className={`flex items-center justify-between p-2.5 rounded-xl transition-all ${
                  pathname === '/admin/cancelados'
                    ? 'bg-accent/15 text-white font-medium border border-accent/30'
                    : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="h-8 w-8 rounded-lg bg-zinc-800/80 flex items-center justify-center text-rose-400">
                    <CalendarX2 size={16} />
                  </div>
                  <div>
                    <span className="text-xs font-semibold block leading-tight">Cancelados</span>
                    <span className="text-[10px] text-zinc-500">Horários desmarcados e motivos</span>
                  </div>
                </div>
                <ChevronRight size={14} className="text-zinc-600" />
              </Link>

              {/* Minhas Recorrências */}
              <button
                type="button"
                onClick={() => {
                  onClose();
                  if (onOpenRecorrencias) onOpenRecorrencias();
                }}
                className="w-full flex items-center justify-between p-2.5 rounded-xl text-zinc-300 hover:bg-zinc-900 hover:text-white transition-all text-left touch-manipulation"
              >
                <div className="flex items-center gap-3">
                  <div className="h-8 w-8 rounded-lg bg-zinc-800/80 flex items-center justify-center text-emerald-400">
                    <RefreshCw size={16} />
                  </div>
                  <div>
                    <span className="text-xs font-semibold block leading-tight">
                      Minhas Recorrências
                    </span>
                    <span className="text-[10px] text-zinc-500">Ciclo de retorno e recall</span>
                  </div>
                </div>
                <ChevronRight size={14} className="text-zinc-600" />
              </button>

              {/* Faturamento */}
              <Link
                href="/admin/financeiro"
                onClick={onClose}
                className={`flex items-center justify-between p-2.5 rounded-xl transition-all ${
                  pathname === '/admin/financeiro'
                    ? 'bg-emerald-500/15 text-white font-medium border border-emerald-500/30'
                    : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="h-8 w-8 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
                    <TrendingUp size={16} />
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold block leading-tight">
                        {canViewGlobalFinance ? 'Faturamento & Caixa' : 'Meus Ganhos'}
                      </span>
                      <span className="text-[9px] bg-emerald-500/15 text-emerald-400 px-1.5 py-0.2 rounded font-bold uppercase">
                        {canViewGlobalFinance ? 'Global' : 'Pessoal'}
                      </span>
                    </div>
                    <span className="text-[10px] text-zinc-500">
                      {canViewGlobalFinance
                        ? 'Entradas, comissões e fechamento'
                        : 'Minhas comissões e cortes realizados'}
                    </span>
                  </div>
                </div>
                <ChevronRight size={14} className="text-zinc-600" />
              </Link>

              {/* Despesas (Exige view_global_finance) */}
              {canViewGlobalFinance && (
                <Link
                  href="/admin/financeiro/completo"
                  onClick={onClose}
                  className={`flex items-center justify-between p-2.5 rounded-xl transition-all ${
                    pathname === '/admin/financeiro/completo'
                      ? 'bg-rose-500/15 text-white font-medium border border-rose-500/30'
                      : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div className="h-8 w-8 rounded-lg bg-rose-500/10 border border-rose-500/20 flex items-center justify-center text-rose-400">
                      <Receipt size={16} />
                    </div>
                    <div>
                      <span className="text-xs font-semibold block leading-tight">
                        Despesas
                      </span>
                      <span className="text-[10px] text-zinc-500">
                        Custos fixos, compras e saldo líquido
                      </span>
                    </div>
                  </div>
                  <ChevronRight size={14} className="text-zinc-600" />
                </Link>
              )}

              {/* Fechamento & Acerto de Comissões (Exige view_global_finance) */}
              {canViewGlobalFinance && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    if (onOpenSettlement) onOpenSettlement();
                  }}
                  className="w-full flex items-center justify-between p-2.5 rounded-xl text-zinc-300 hover:bg-zinc-900 hover:text-white transition-all text-left touch-manipulation"
                >
                  <div className="flex items-center gap-3">
                    <div className="h-8 w-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                      <Wallet size={16} />
                    </div>
                    <div>
                      <span className="text-xs font-semibold block leading-tight text-white">
                        Fechamento & Acerto de Comissões
                      </span>
                      <span className="text-[10px] text-zinc-500">
                        Pagar William e Matheus com recibo no WhatsApp
                      </span>
                    </div>
                  </div>
                  <ChevronRight size={14} className="text-zinc-600" />
                </button>
              )}

              {/* Troca de Serviço / Permutas (Exclusivo do Matheus / Chefe) */}
              {isChefe && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    if (onOpenBarter) onOpenBarter();
                  }}
                  className="w-full flex items-center justify-between p-2.5 rounded-xl text-zinc-300 hover:bg-zinc-900 hover:text-white transition-all text-left touch-manipulation"
                >
                  <div className="flex items-center gap-3">
                    <div className="h-8 w-8 rounded-lg bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
                      <Handshake size={16} />
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold block leading-tight text-white">
                          Troca de Serviço
                        </span>
                        <span className="text-[9px] bg-purple-500/20 text-purple-300 px-1.5 py-0.2 rounded font-bold uppercase">
                          Permuta
                        </span>
                      </div>
                      <span className="text-[10px] text-zinc-500">
                        Parceiros, acordos e isenção exclusiva do Matheus
                      </span>
                    </div>
                  </div>
                  <ChevronRight size={14} className="text-zinc-600" />
                </button>
              )}
            </div>

            {/* Suporte & Ajuda */}
            <div className="space-y-1 pt-2 border-t border-zinc-800/60">
              <p className="px-2 text-[10px] font-bold text-zinc-500 uppercase tracking-wider mb-1">
                Suporte & Sistema
              </p>

              {/* Ajuda p/ Configurar */}
              <button
                type="button"
                onClick={() => setHelpOpen(true)}
                className="w-full flex items-center justify-between p-2.5 rounded-xl text-zinc-300 hover:bg-zinc-900 hover:text-white transition-all text-left touch-manipulation"
              >
                <div className="flex items-center gap-3">
                  <div className="h-8 w-8 rounded-lg bg-zinc-800/80 flex items-center justify-center text-sky-400">
                    <HelpCircle size={16} />
                  </div>
                  <div>
                    <span className="text-xs font-semibold block leading-tight">
                      Ajuda p/ Configurar
                    </span>
                    <span className="text-[10px] text-zinc-500">Guia rápido do Chatbot e PWA</span>
                  </div>
                </div>
                <ChevronRight size={14} className="text-zinc-600" />
              </button>

              {/* Reportar Erro */}
              <button
                type="button"
                onClick={handleReportError}
                className="w-full flex items-center justify-between p-2.5 rounded-xl text-zinc-300 hover:bg-zinc-900 hover:text-white transition-all text-left touch-manipulation"
              >
                <div className="flex items-center gap-3">
                  <div className="h-8 w-8 rounded-lg bg-zinc-800/80 flex items-center justify-center text-amber-400">
                    <AlertTriangle size={16} />
                  </div>
                  <div>
                    <span className="text-xs font-semibold block leading-tight">Reportar Erro</span>
                    <span className="text-[10px] text-zinc-500">Suporte direto via WhatsApp</span>
                  </div>
                </div>
                <ExternalLink size={14} className="text-zinc-600" />
              </button>
            </div>
          </div>

          {/* Rodapé do Menu */}
          <div className="p-3 border-t border-zinc-800/80 bg-zinc-950 space-y-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                signOut();
              }}
              className="w-full flex items-center justify-center gap-2 p-2.5 rounded-xl text-rose-400 bg-rose-500/10 hover:bg-rose-500/15 border border-rose-500/20 text-xs font-semibold transition-all touch-manipulation"
            >
              <LogOut size={15} />
              <span>Sair do painel</span>
            </button>

            <p className="text-[10px] text-zinc-600 text-center font-mono">
              JM Barberclub • PWA v2.8.2
            </p>
          </div>
        </aside>
      </div>

      <HelpConfigModal open={helpOpen} onClose={() => setHelpOpen(false)} />
    </>
  );
}
