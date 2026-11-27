const peakCache = new Map<string, { peaks: number[]; duration: number }>();

export async function loadAudioWaveformPeaks(
  audioUrl: string,
  peakCount = 130
): Promise<{ peaks: number[]; duration: number }> {
  const cached = peakCache.get(audioUrl);
  if (cached) return cached;

  const resp = await fetch(audioUrl);
  if (!resp.ok) {
    throw new Error(`Failed to fetch audio (${resp.status})`);
  }
  const arrayBuffer = await resp.arrayBuffer();
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    const channelData = decoded.getChannelData(0);
    const step = Math.max(1, Math.floor(channelData.length / peakCount));
    const peaks: number[] = [];

    for (let i = 0; i < peakCount; i++) {
      const start = i * step;
      const end = Math.min(channelData.length, start + step);
      let max = 0;
      for (let j = start; j < end; j++) {
        const abs = Math.abs(channelData[j]);
        if (abs > max) max = abs;
      }
      peaks.push(Number(Math.max(0.06, Math.min(1, max)).toFixed(3)));
    }

    const result = { peaks, duration: decoded.duration };
    peakCache.set(audioUrl, result);
    return result;
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

export function formatMmSs(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatPreciseTime(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}
