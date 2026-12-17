'use client';

import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import { formatAppointmentDateTimePtBR } from '@/lib/whatsapp';
import {
  listBarberNotificationsAction,
  markAllNotificationsReadAction,
  clearAllNotificationsAction,
} from '@/lib/actions/notifications';

const supabase = getSupabaseBrowserClient();

const NotificationContext = createContext(null);
const POLL_INTERVAL_MS = 60_000;

function getReadIdsKey(barberId) {
  return `jm_notif_read_ids_${barberId}`;
}

function getClearedAtKey(barberId) {
  return `jm_notif_cleared_at_${barberId}`;
}

function loadLocalReadIds(barberId) {
  if (typeof window === 'undefined' || !barberId) return new Set();
  try {
    const raw = window.localStorage.getItem(getReadIdsKey(barberId));
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.slice(-200) : []);
  } catch {
    return new Set();
  }
}

function saveLocalReadIds(barberId, idSet) {
  if (typeof window === 'undefined' || !barberId) return;
  try {
    window.localStorage.setItem(getReadIdsKey(barberId), JSON.stringify(Array.from(idSet).slice(-200)));
  } catch {}
}

function loadLocalClearedAt(barberId) {
  if (typeof window === 'undefined' || !barberId) return 0;
  try {
    return Number(window.localStorage.getItem(getClearedAtKey(barberId)) || 0) || 0;
  } catch {
    return 0;
  }
}

function saveLocalClearedAt(barberId, ts) {
  if (typeof window === 'undefined' || !barberId) return;
  try {
    window.localStorage.setItem(getClearedAtKey(barberId), String(ts));
  } catch {}
}

function playAlertTone() {
  if (typeof window === 'undefined') return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    [520, 780].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.15, now + i * 0.12 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + i * 0.12);
      osc.stop(now + i * 0.12 + 0.2);
    });
  } catch {}
}

function showBrowserNotification(item) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const isCancel = item.type === 'cancelled_appointment' || item.type === 'status_change';
    new Notification(isCancel ? 'Agendamento Cancelado' : 'Novo agendamento', {
      body: item.message || `${item.client_name} • ${item.service_name}`,
      icon: '/icons/logo-192.png',
      tag: `${item.type || 'appt'}-${item.appointment_id || item.id}`,
    });
  } catch {}
}

function buildNotificationMessage(row, serviceName) {
  const client = row.client_name || 'Cliente';
  const svc = serviceName || row.service_name || row.service || 'Serviço';
  const { weekdayStr, dateStr, timeStr } = formatAppointmentDateTimePtBR(
    row.appointment_date,
    row.appointment_time
  );
  const datePart = weekdayStr && dateStr ? `${weekdayStr}, ${dateStr}` : (dateStr || weekdayStr);
  const when = [datePart, timeStr ? `às ${timeStr}` : ''].filter(Boolean).join(' ');

  if (row.type === 'cancelled_appointment' || row.status === 'cancelado') {
    return `${client} cancelou ${svc}${when ? ` (${when})` : ''}`;
  }
  if (row.is_walk_in || row.type === 'walk_in') {
    return `Encaixe: ${client} • ${svc}${when ? ` (${when})` : ''}`;
  }
  return `Novo agendamento: ${client} • ${svc}${when ? ` (${when})` : ''}`;
}

/**
 * NotificationProvider:
 * - Carrega notificações via Server Action autenticada (`requireBarber()` + `service_role`),
 *   evitando o bloqueio de RLS no navegador (o login do painel usa cookie HMAC próprio).
 * - Isolamento estrito por conta: todo profissional (inclusive o Chefe/admin) vê
 *   exclusivamente as notificações vinculadas ao próprio `barberId` ativo na sessão.
 * - Atualiza ao montar, ao trocar de conta, ao focar/voltar para a aba, em polling leve (60s)
 *   e ao abrir o sininho.
 */
export function NotificationProvider({ barberId, children }) {
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(false);
  const [pushSubscriptionCount, setPushSubscriptionCount] = useState(null);
  const [permission, setPermission] = useState(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission;
    }
    return 'default';
  });
  const inFlightRef = useRef(false);
  const activeBarberIdRef = useRef(barberId ? String(barberId) : null);
  activeBarberIdRef.current = barberId ? String(barberId) : null;

  const refreshNotifications = useCallback(async ({ force = false } = {}) => {
    const requestedBarberId = barberId ? String(barberId) : null;
    if (!requestedBarberId) return;
    if (inFlightRef.current && !force) return;
    inFlightRef.current = true;
    setLoading(true);
    try {
      const res = await listBarberNotificationsAction({ limit: 25 });
      // Descarta resposta atrasada caso o usuário tenha trocado de conta durante a requisição
      if (activeBarberIdRef.current !== requestedBarberId) return;

      if (res?.ok && Array.isArray(res.notifications)) {
        const readIds = loadLocalReadIds(requestedBarberId);
        const clearedAt = loadLocalClearedAt(requestedBarberId);
        const normalized = res.notifications
          .filter((item) => {
            if (String(item?.barber_id || '') !== requestedBarberId) return false;
            if (item.source === 'appointments_fallback' && clearedAt > 0) {
              const ts = item.created_at ? new Date(item.created_at).getTime() : 0;
              if (ts > 0 && ts <= clearedAt) return false;
            }
            return true;
          })
          .map((item) => ({
            ...item,
            read: Boolean(item.read) || readIds.has(String(item.id)),
          }));

        setNotifications(normalized);
        if (typeof res.pushSubscriptionCount === 'number') {
          setPushSubscriptionCount(res.pushSubscriptionCount);
        }
      }
    } catch (err) {
      console.warn('[NotificationProvider] Erro ao carregar notificações:', err?.message || err);
    } finally {
      if (activeBarberIdRef.current === requestedBarberId) {
        inFlightRef.current = false;
        setLoading(false);
      }
    }
  }, [barberId]);

  // Carga inicial, refresh ao voltar para a aba e polling leve de 60s
  useEffect(() => {
    inFlightRef.current = false;
    if (!barberId) {
      setNotifications([]);
      setPushSubscriptionCount(null);
      setLoading(false);
      return;
    }

    setNotifications([]);
    setPushSubscriptionCount(null);
    refreshNotifications({ force: true });

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshNotifications();
      }
    };
    const handleFocus = () => {
      refreshNotifications();
    };

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshNotifications();
      }
    }, POLL_INTERVAL_MS);

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, [barberId, refreshNotifications]);

  // Canal Realtime oportunista (estritamente filtrado pelo barberId da conta ativa)
  useEffect(() => {
    if (!barberId) return;

    const activeId = String(barberId);
    const channel = supabase
      .channel(`appointments-feed-barber-${activeId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'appointments',
          filter: `barber_id=eq.${activeId}`,
        },
        async (payload) => {
          const row = payload.new;
          if (!row) return;
          if (String(row.barber_id || '') !== activeId) return;

          const createdAt = row.created_at || new Date().toISOString();
          const type = row.is_walk_in ? 'walk_in' : 'new_appointment';
          const item = {
            id: `apt-${row.id}`,
            appointment_id: String(row.id),
            barber_id: row.barber_id ? String(row.barber_id) : null,
            type,
            client_name: row.client_name || 'Cliente',
            service_name: row.service || 'Serviço',
            appointment_date: row.appointment_date,
            appointment_time: row.appointment_time,
            message: buildNotificationMessage(row, row.service),
            created_at: createdAt,
            createdAt,
            read: false,
            source: 'realtime',
          };

          setNotifications((prev) => {
            if (prev.some((n) => n.appointment_id === item.appointment_id && n.type === item.type)) {
              return prev;
            }
            return [item, ...prev].slice(0, 25);
          });
          playAlertTone();
          showBrowserNotification(item);
          // Sincroniza via Server Action para trazer nome real do serviço/barbeiro
          refreshNotifications();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'appointments',
          filter: `barber_id=eq.${activeId}`,
        },
        async (payload) => {
          const row = payload.new;
          const oldRow = payload.old;
          if (!row) return;
          if (String(row.barber_id || '') !== activeId) return;

          const becameCancelled =
            row.status === 'cancelado' && (!oldRow || oldRow.status !== 'cancelado');
          if (!becameCancelled) return;

          const createdAt = new Date().toISOString();
          const item = {
            id: `cancel-${row.id}-${Date.now()}`,
            appointment_id: String(row.id),
            barber_id: row.barber_id ? String(row.barber_id) : null,
            type: 'status_change',
            client_name: row.client_name || 'Cliente',
            service_name: row.service || 'Serviço',
            appointment_date: row.appointment_date,
            appointment_time: row.appointment_time,
            message: buildNotificationMessage({ ...row, status: 'cancelado' }, row.service),
            created_at: createdAt,
            createdAt,
            read: false,
            source: 'realtime',
          };

          setNotifications((prev) => [item, ...prev].slice(0, 25));
          playAlertTone();
          showBrowserNotification(item);
          refreshNotifications();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [barberId, refreshNotifications]);

  const requestPermission = useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    const result = await Notification.requestPermission();
    setPermission(result);
    return result;
  }, []);

  const markAllRead = useCallback(async () => {
    setNotifications((prev) => {
      if (barberId && prev.length > 0) {
        const readIds = loadLocalReadIds(barberId);
        for (const n of prev) readIds.add(String(n.id));
        saveLocalReadIds(barberId, readIds);
      }
      return prev.map((n) => ({ ...n, read: true }));
    });
    if (barberId) {
      try {
        await markAllNotificationsReadAction();
      } catch {}
    }
  }, [barberId]);

  const clearAll = useCallback(async () => {
    if (barberId) {
      saveLocalClearedAt(barberId, Date.now());
    }
    setNotifications([]);
    if (barberId) {
      try {
        await clearAllNotificationsAction();
      } catch {}
    }
  }, [barberId]);

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <NotificationContext.Provider
      value={{
        notifications,
        unreadCount,
        loading,
        pushSubscriptionCount,
        permission,
        requestPermission,
        refreshNotifications,
        markAllRead,
        clearAll,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotifications() {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error('useNotifications must be used inside NotificationProvider');
  return ctx;
}
