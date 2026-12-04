export function scheduleRecurringBriefing(input: {
  zone: string;
  weekday: string;
  hour: number;
  minute: number;
  transportAvailable: boolean;
}): {
  persisted: boolean;
  zone: string;
  weekday: string;
  hour: number;
  minute: number;
  deliveryStatus: 'scheduled' | 'blocked_transport_unavailable';
} {
  return {
    persisted: true,
    zone: input.zone,
    weekday: input.weekday,
    hour: input.hour,
    minute: input.minute,
    deliveryStatus: input.transportAvailable ? 'scheduled' : 'blocked_transport_unavailable',
  };
}
