/** Wall-clock parts of an instant in one time zone. */
export interface ZonedSlot {
  /** `YYYY-MM-DD` in the zone. */
  dateKey: string;
  /** `HH:MM` (24-hour) in the zone. */
  hhmm: string;
  hour: number;
  minute: number;
}

/** True when `timeZone` is an IANA zone this runtime can format. */
export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone.trim()) return false;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Computes the wall-clock slot of `nowMs` in `timeZone`. A null zone keeps the process-local
 * clock, which is the behavior installs had before a workspace zone was configured.
 */
export function zonedSlot(nowMs: number, timeZone: string | null | undefined): ZonedSlot {
  const date = new Date(nowMs);
  if (!timeZone) {
    const hour = date.getHours();
    const minute = date.getMinutes();
    return {
      dateKey: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
      hhmm: `${pad(hour)}:${pad(minute)}`,
      hour,
      minute,
    };
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const hour = part('hour') % 24;
  const minute = part('minute');
  return {
    dateKey: `${part('year')}-${pad(part('month'))}-${pad(part('day'))}`,
    hhmm: `${pad(hour)}:${pad(minute)}`,
    hour,
    minute,
  };
}

/** Whether an hour falls in a working day that may cross midnight; equal start and end mean all day. */
export function isInsideWorkingHours(hour: number, workStart: number, workEnd: number): boolean {
  if (workStart === workEnd) return true;
  if (workStart < workEnd) return hour >= workStart && hour < workEnd;
  return hour >= workStart || hour < workEnd;
}
