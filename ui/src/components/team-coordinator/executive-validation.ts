export function validExecutivePhone(value: string) {
  const digits = value.replace(/\D/g, '').replace(/^00/, '');
  return /^[+]?\d[\d ()-]*$/.test(value.trim()) && digits.length >= 8 && digits.length <= 15;
}

export function parseSchedule(cadence: string, digest: string, quietStartHour: number, quietEndHour: number) {
  const entries = cadence.split(',').map(s => s.trim());
  const times = digest.split(',').map(s => s.trim());
  const hoursValid = [quietStartHour, quietEndHour].every(n => Number.isInteger(n) && n >= 0 && n <= 23);
  if (
    !hoursValid
    || entries.length > 5
    || !entries.every(s => /^\d+$/.test(s) && Number(s) >= 5 && Number(s) <= 10080)
    || times.length > 6
    || !times.every(t => /^([01]?\d|2[0-3]):[0-5]\d$/.test(t))
  ) {
    return null;
  }
  return { nudgeIntervalsMinutes: entries.map(Number), digestTimes: times, quietStartHour, quietEndHour };
}

/** Empty means "use the server clock"; anything else must be an IANA zone the browser can format. */
export function validTimeZone(value: string) {
  const zone = value.trim();
  if (!zone) return true;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}
