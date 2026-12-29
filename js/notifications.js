/**
 * Hybrid Local-Only Notification Reminder Engine.
 * - Inside Capacitor Android APK: uses native @capacitor/local-notifications
 *   (exact repeating OS AlarmManager alarms — fires offline even when app is killed!).
 * - Inside regular Web Browser / PWA: uses Web Notification API + Service Worker periodicsync.
 * Zero push servers, zero external APIs.
 */

import { db } from './db.js';
import { formatPaise } from './money.js';

export const REMINDER_META_KEY = 'udhaar_reminders_v1';
const NATIVE_NOTIF_ID = 202701;
const NATIVE_CHANNEL_ID = 'kharcha_udhaar_cash_v1';
let channelReady = false;
let chimeAudio = null;

/**
 * Play the signature metallic coin double-chime sound in-app (PWA / Web / APK UI).
 */
export function playCoinChime() {
  try {
    if (!chimeAudio) {
      chimeAudio = new Audio('./assets/coin_chime.wav');
      chimeAudio.volume = 0.65;
    }
    chimeAudio.currentTime = 0;
    const p = chimeAudio.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    // Ignore autoplay blocks silently
  }
}

/**
 * Ensure dedicated Android notification channel exists with custom coin_chime.wav sound.
 */
export async function ensureNativeChannel() {
  const native = getNativePlugin();
  if (!native || channelReady || typeof native.createChannel !== 'function') return;
  try {
    await native.createChannel({
      id: NATIVE_CHANNEL_ID,
      name: 'Udhaar Cash Reminders',
      description: 'Coin chime alerts for pending Lena hai and Dena hai balances',
      importance: 5,
      visibility: 1,
      sound: 'coin_chime.wav',
      vibration: true,
    });
    channelReady = true;
  } catch {
    // Ignore if unsupported
  }
}

export const DEFAULT_REMINDER_SETTINGS = {
  enabled: false,
  intervalHours: 24, // 6, 24, 72, 168
  lastSentAt: 0,
  promptDismissed: false,
};

export const INTERVAL_OPTIONS = [
  { hours: 6, label: 'Every 6 hours' },
  { hours: 24, label: 'Daily' },
  { hours: 72, label: 'Every 3 days' },
  { hours: 168, label: 'Weekly' },
];

export function isNativeCapacitor() {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.Capacitor) &&
    typeof window.Capacitor.isNativePlatform === 'function' &&
    window.Capacitor.isNativePlatform()
  );
}

function getNativePlugin() {
  if (!isNativeCapacitor()) return null;
  return window.Capacitor?.Plugins?.LocalNotifications || null;
}

export function isNotificationSupported() {
  if (getNativePlugin()) return true;
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getPermissionState() {
  if (getNativePlugin()) return nativePermCache;
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission; // 'default' | 'granted' | 'denied'
}

let nativePermCache = 'default';

export async function refreshPermissionState() {
  const native = getNativePlugin();
  if (native && typeof native.checkPermissions === 'function') {
    try {
      const res = await native.checkPermissions();
      nativePermCache = res?.display === 'granted' ? 'granted' : res?.display === 'denied' ? 'denied' : 'default';
      return nativePermCache;
    } catch {
      return nativePermCache;
    }
  }
  return getPermissionState();
}

export async function getReminderSettings() {
  try {
    const saved = await db.getMeta(REMINDER_META_KEY, null);
    if (!saved || typeof saved !== 'object') return { ...DEFAULT_REMINDER_SETTINGS };
    return {
      enabled: Boolean(saved.enabled),
      intervalHours: [6, 24, 72, 168].includes(saved.intervalHours) ? saved.intervalHours : 24,
      lastSentAt: Number.isFinite(saved.lastSentAt) ? saved.lastSentAt : 0,
      promptDismissed: Boolean(saved.promptDismissed),
    };
  } catch {
    return { ...DEFAULT_REMINDER_SETTINGS };
  }
}

export async function saveReminderSettings(partial) {
  const current = await getReminderSettings();
  const next = { ...current, ...partial };
  await db.setMeta(REMINDER_META_KEY, next);
  return next;
}

/**
 * Build exact human-readable reminder message from pending Udhaar balances.
 * Returns null if everything is settled (no pending lena/dena).
 */
export function buildUdhaarReminderPayload(people, udhaar) {
  const bal = new Map();
  for (const p of people) bal.set(p.id, { name: p.name, paise: 0 });
  for (const u of udhaar) {
    const entry = bal.get(u.personId);
    if (!entry) continue;
    entry.paise += u.direction === 'diya' ? u.amountPaise : -u.amountPaise;
  }

  const lenaList = [];
  const denaList = [];
  let totalLena = 0;
  let totalDena = 0;

  for (const item of bal.values()) {
    if (item.paise > 0) {
      lenaList.push(item);
      totalLena += item.paise;
    } else if (item.paise < 0) {
      denaList.push({ name: item.name, paise: Math.abs(item.paise) });
      totalDena += Math.abs(item.paise);
    }
  }

  if (lenaList.length === 0 && denaList.length === 0) return null;

  lenaList.sort((a, b) => b.paise - a.paise);
  denaList.sort((a, b) => b.paise - a.paise);

  const lines = [];
  if (lenaList.length > 0) {
    const top = lenaList[0];
    const extra = lenaList.length > 1 ? ` (+${lenaList.length - 1} aur)` : '';
    lines.push(`Lena hai: ${top.name} se ${formatPaise(top.paise)}${extra}`);
  }
  if (denaList.length > 0) {
    const top = denaList[0];
    const extra = denaList.length > 1 ? ` (+${denaList.length - 1} aur)` : '';
    lines.push(`Dena hai: ${top.name} ko ${formatPaise(top.paise)}${extra}`);
  }

  const totalPending = lenaList.length + denaList.length;
  return {
    title: `Udhaar Reminder (${totalPending} pending)`,
    body: lines.join(' • '),
    tag: 'kharcha-udhaar-reminder',
    url: './?tab=udhaar',
    summary: { totalLena, totalDena, count: totalPending },
  };
}

/**
 * Schedule or cancel repeating native Android OS notification alarm.
 * Works offline even when the app is completely closed or after phone restart.
 */
export async function syncNativeSchedule(people, udhaar) {
  const native = getNativePlugin();
  if (!native) return false;
  await ensureNativeChannel();

  const settings = await getReminderSettings();
  const perm = await refreshPermissionState();

  try {
    await native.cancel({ notifications: [{ id: NATIVE_NOTIF_ID }] });
  } catch {
    // ignore if none pending
  }

  if (!settings.enabled || perm !== 'granted') return false;

  const payload = buildUdhaarReminderPayload(people, udhaar);
  if (!payload) return false;

  const firstFireAt = new Date(Date.now() + settings.intervalHours * 60 * 60 * 1000);
  const every =
    settings.intervalHours <= 6
      ? 'hour'
      : settings.intervalHours <= 24
        ? 'day'
        : settings.intervalHours <= 72
          ? 'day'
          : 'week';

  // For exact 6h/3d intervals, use repeating schedule compatible with Capacitor v7
  const schedule = {
    at: firstFireAt,
    every: settings.intervalHours === 24 ? 'day' : settings.intervalHours === 168 ? 'week' : every,
    count: settings.intervalHours === 6 ? undefined : undefined,
    allowWhileIdle: true,
  };
  if (settings.intervalHours === 6 || settings.intervalHours === 72) {
    // Use exact `every: 'minute'` fallback? No — better: schedule multiple exact upcoming alarms
    const batch = [];
    for (let i = 1; i <= 12; i++) {
      batch.push({
        id: NATIVE_NOTIF_ID + i,
        title: payload.title,
        body: payload.body,
        channelId: NATIVE_CHANNEL_ID,
        sound: 'coin_chime.wav',
        schedule: {
          at: new Date(Date.now() + i * settings.intervalHours * 60 * 60 * 1000),
          allowWhileIdle: true,
        },
        extra: { tab: 'udhaar' },
      });
    }
    try {
      await native.cancel({
        notifications: Array.from({ length: 12 }, (_, idx) => ({ id: NATIVE_NOTIF_ID + idx + 1 })),
      });
    } catch {}
    await native.schedule({ notifications: batch });
    return true;
  }

  await native.schedule({
    notifications: [
      {
        id: NATIVE_NOTIF_ID,
        title: payload.title,
        body: payload.body,
        channelId: NATIVE_CHANNEL_ID,
        sound: 'coin_chime.wav',
        schedule,
        extra: { tab: 'udhaar' },
      },
    ],
  });
  return true;
}

/**
 * Show an immediate notification (native Android or Web PWA).
 */
export async function displayLocalNotification({ title, body, tag = 'kharcha-udhaar', url = './?tab=udhaar' }) {
  const native = getNativePlugin();
  if (native) {
    await ensureNativeChannel();
    const perm = await refreshPermissionState();
    if (perm !== 'granted') return false;
    try {
      await native.schedule({
        notifications: [
          {
            id: Math.floor(Date.now() % 100000) + 50000,
            title,
            body,
            channelId: NATIVE_CHANNEL_ID,
            sound: 'coin_chime.wav',
            schedule: { at: new Date(Date.now() + 800), allowWhileIdle: true },
            extra: { tab: 'udhaar' },
          },
        ],
      });
      return true;
    } catch {
      return false;
    }
  }

  if (getPermissionState() !== 'granted') return false;

  const options = {
    body,
    tag,
    renotify: true,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    data: { url },
  };

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration('./');
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, options);
        playCoinChime();
        return true;
      }
    }
  } catch {
    // Fall back to direct Notification constructor
  }

  try {
    const n = new Notification(title, options);
    n.onclick = () => {
      try {
        window.focus();
      } catch {}
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}

/**
 * Request notification permission and persist enabled state when granted.
 */
export async function requestAndEnableReminders(intervalHours = 24) {
  const native = getNativePlugin();
  if (native) {
    try {
      const res = await native.requestPermissions();
      const granted = res?.display === 'granted';
      nativePermCache = granted ? 'granted' : 'denied';
      if (!granted) {
        await saveReminderSettings({ enabled: false });
        return { ok: false, state: 'denied' };
      }
      await saveReminderSettings({ enabled: true, intervalHours, promptDismissed: true });
      return { ok: true, state: 'granted' };
    } catch {
      return { ok: false, state: 'denied' };
    }
  }

  if (!isNotificationSupported()) return { ok: false, state: 'unsupported' };
  let perm = Notification.permission;
  if (perm === 'default') {
    perm = await Notification.requestPermission();
  }
  if (perm !== 'granted') {
    await saveReminderSettings({ enabled: false });
    return { ok: false, state: perm };
  }
  await saveReminderSettings({ enabled: true, intervalHours, promptDismissed: true });
  await registerPeriodicSync(intervalHours);
  return { ok: true, state: 'granted' };
}

/**
 * Register Android Chrome Periodic Background Sync if supported (progressive enhancement).
 */
export async function registerPeriodicSync(intervalHours = 24) {
  try {
    if (!('serviceWorker' in navigator)) return false;
    const reg = await navigator.serviceWorker.ready;
    if (!('periodicSync' in reg)) return false;
    const minInterval = Math.max(6, intervalHours) * 60 * 60 * 1000;
    await reg.periodicSync.register('udhaar-reminder-sync', { minInterval });
    return true;
  } catch {
    return false;
  }
}

/**
 * Bind native notification tap listener (navigates straight to Udhaar tab).
 */
export function bindNativeNotificationTap(onNavigateTab) {
  const native = getNativePlugin();
  if (!native || typeof native.addListener !== 'function') return;
  try {
    native.addListener('localNotificationActionPerformed', (action) => {
      const tab = action?.notification?.extra?.tab || 'udhaar';
      if (typeof onNavigateTab === 'function') onNavigateTab(tab);
    });
  } catch {
    // ignore
  }
}

/**
 * Check if a reminder is due right now and dispatch it (used for Web PWA).
 */
export async function checkAndSendDueReminder(people, udhaar, { force = false } = {}) {
  if (getNativePlugin()) {
    await syncNativeSchedule(people, udhaar);
    return { sent: false, reason: 'native-scheduled' };
  }

  if (getPermissionState() !== 'granted') return { sent: false, reason: 'no-permission' };
  const settings = await getReminderSettings();
  if (!force && !settings.enabled) return { sent: false, reason: 'disabled' };

  const intervalMs = settings.intervalHours * 60 * 60 * 1000;
  const elapsed = Date.now() - (settings.lastSentAt || 0);
  if (!force && elapsed < intervalMs) return { sent: false, reason: 'not-due' };

  const payload = buildUdhaarReminderPayload(people, udhaar);
  if (!payload) return { sent: false, reason: 'settled' };

  const ok = await displayLocalNotification(payload);
  if (ok) {
    await saveReminderSettings({ lastSentAt: Date.now() });
    return { sent: true, payload };
  }
  return { sent: false, reason: 'failed' };
}
