export function isSendWindowValid(minutes: number, quiet: boolean, timeZone: string): boolean {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return false;
  if (!quiet) return true;
  if (!timeZone.trim()) return false;
  try {
    Intl.DateTimeFormat('en', { timeZone: timeZone.trim() });
    return true;
  } catch {
    return false;
  }
}

export function isHttpsMediaUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function canEditRecipient(campaignStatus: string, recipientStatus: string): boolean {
  return ['draft', 'paused'].includes(campaignStatus) && ['draft', 'approved', 'skipped'].includes(recipientStatus);
}
