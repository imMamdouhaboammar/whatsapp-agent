/**
 * WhatsApp empirical rhythm: reading and typing delays that match how people text.
 * Real humans take 0.6s to 2.8s to read an incoming turn before typing.
 */

/**
 * Calculates human reading latency (Cognitive ingestion delay).
 * A real WhatsApp user takes 0.6s to 2.8s to digest an incoming message
 * before their hands start typing.
 */
export function calculateCognitiveReadingDelay(messageText: string, burstCount = 1): number {
  const trimmed = messageText.trim();
  const length = trimmed.length;

  let baseDelay = 700;
  if (length <= 25) {
    baseDelay = 600 + Math.floor(Math.random() * 300); // 600 - 900ms
  } else if (length <= 100) {
    baseDelay = 900 + Math.floor(length * 8) + Math.floor(Math.random() * 400); // 1100 - 2100ms
  } else {
    baseDelay = 1600 + Math.floor(Math.min(length * 5, 800)) + Math.floor(Math.random() * 400); // 2000 - 2800ms
  }

  // If user sent multiple rapid bursts, add small cognitive scanning buffer
  if (burstCount > 1) {
    baseDelay += Math.min((burstCount - 1) * 250, 600);
  }

  return Math.min(Math.max(baseDelay, 600), 3000);
}

/**
 * Calculates typing simulation delay for a single bubble.
 * Realistic texting speed is ~30-50ms per character, clamped within realistic boundaries.
 */
export function calculateBubbleTypingDelay(bubbleText: string): number {
  const chars = bubbleText.trim().length;
  const words = bubbleText.trim().split(/\s+/).length;

  const charBased = chars * 45;
  const wordBased = words * 120;
  const calculated = Math.max(charBased, wordBased);

  return Math.min(Math.max(calculated, 650), 3200);
}
