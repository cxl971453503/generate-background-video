import type { AudioMap } from "../shared/visual-spec";

const fftSize = 1024;
const spectrumBandCount = 16;

/** 快速 radix-2 FFT 后折算 16 个对数频段的平均幅度。 */
function calculateSpectrumBands(
  channels: Float32Array[],
  start: number,
  sampleRate: number,
) {
  const real = new Float64Array(fftSize);
  const imaginary = new Float64Array(fftSize);
  const channelCount = Math.max(1, channels.length);
  for (let index = 0; index < fftSize; index += 1) {
    let sample = 0;
    for (const channel of channels) sample += channel[start + index] ?? 0;
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (fftSize - 1));
    real[index] = (sample / channelCount) * hann;
  }
  for (let index = 1, reversed = 0; index < fftSize; index += 1) {
    let bit = fftSize >> 1;
    for (; reversed & bit; bit >>= 1) reversed ^= bit;
    reversed ^= bit;
    if (index < reversed) {
      [real[index], real[reversed]] = [real[reversed]!, real[index]!];
      [imaginary[index], imaginary[reversed]] = [
        imaginary[reversed]!,
        imaginary[index]!,
      ];
    }
  }
  for (let size = 2; size <= fftSize; size *= 2) {
    const halfSize = size / 2;
    const phaseStep = (-2 * Math.PI) / size;
    for (let block = 0; block < fftSize; block += size) {
      for (let offset = 0; offset < halfSize; offset += 1) {
        const angle = phaseStep * offset;
        const cosine = Math.cos(angle);
        const sine = Math.sin(angle);
        const evenIndex = block + offset;
        const oddIndex = evenIndex + halfSize;
        const oddReal = real[oddIndex]! * cosine - imaginary[oddIndex]! * sine;
        const oddImaginary =
          real[oddIndex]! * sine + imaginary[oddIndex]! * cosine;
        real[oddIndex] = real[evenIndex]! - oddReal;
        imaginary[oddIndex] = imaginary[evenIndex]! - oddImaginary;
        real[evenIndex] = real[evenIndex]! + oddReal;
        imaginary[evenIndex] = imaginary[evenIndex]! + oddImaginary;
      }
    }
  }
  const nyquist = sampleRate / 2;
  const minFrequency = 35;
  const maxFrequency = Math.min(16_000, nyquist);
  const bands: number[] = [];
  for (let band = 0; band < spectrumBandCount; band += 1) {
    const low =
      minFrequency *
      (maxFrequency / minFrequency) ** (band / spectrumBandCount);
    const high =
      minFrequency *
      (maxFrequency / minFrequency) ** ((band + 1) / spectrumBandCount);
    const firstBin = Math.max(1, Math.floor((low * fftSize) / sampleRate));
    const lastBin = Math.min(
      fftSize / 2,
      Math.max(firstBin, Math.ceil((high * fftSize) / sampleRate)),
    );
    let power = 0;
    let count = 0;
    for (let bin = firstBin; bin <= lastBin; bin += 1) {
      power += real[bin]! ** 2 + imaginary[bin]! ** 2;
      count += 1;
    }
    bands.push(Math.sqrt(power / Math.max(1, count)));
  }
  return bands;
}

/** 从本机解码后的音频缓冲区提取可复现的能量、起音和节拍骨架。 */
/** Track sustained runs of attacks with a plausible, locally consistent pulse. */
function trackBeats(
  onsets: number[],
  strengths: number[],
): Pick<AudioMap, "beat_status" | "bpm" | "bpm_confidence" | "beats"> {
  let runStart = 0;
  let runEnd = 0;
  let bestStart = 0;
  let bestEnd = 0;
  let previousInterval = 0;
  for (let index = 1; index < onsets.length; index++) {
    const interval = onsets[index]! - onsets[index - 1]!;
    if (interval < 0.2499 || interval > 1.5001) {
      runStart = runEnd = index;
      previousInterval = 0;
      continue;
    }
    if (previousInterval && Math.abs(interval / previousInterval - 1) > 0.22)
      runStart = index - 1;
    runEnd = index;
    previousInterval = interval;
    if (runEnd - runStart > bestEnd - bestStart) {
      bestStart = runStart;
      bestEnd = runEnd;
    }
  }

  const intervals = bestEnd - bestStart;
  if (
    intervals < 5 ||
    (intervals < 8 && intervals < (onsets.length - 1) * 0.55)
  )
    return {
      beat_status: "unknown",
      bpm: null,
      bpm_confidence: null,
      beats: [],
    };

  const observed = onsets.slice(bestStart, bestEnd + 1);
  const first = observed[0]!;
  const interval =
    (observed[observed.length - 1]! - first) / (observed.length - 1);
  const grid = observed.map((_, index) =>
    Number((first + index * interval).toFixed(4)),
  );
  const tolerance = Math.min(0.035, interval * 0.07);
  const maxError = grid.reduce(
    (error, time, index) => Math.max(error, Math.abs(time - observed[index]!)),
    0,
  );
  const pairedAttacks = Math.floor(strengths.length / 2);
  let strongerEven = 0;
  let strongerOdd = 0;
  for (let index = 0; index < pairedAttacks * 2; index += 2) {
    if (strengths[index]! > strengths[index + 1]! * 1.5) strongerEven++;
    if (strengths[index + 1]! > strengths[index]! * 1.5) strongerOdd++;
  }
  const ambiguousHalfTempo =
    Math.max(strongerEven, strongerOdd) >= pairedAttacks * 0.75;
  if (
    observed.length === onsets.length &&
    maxError <= tolerance &&
    !ambiguousHalfTempo
  ) {
    return {
      beat_status: "regular",
      bpm: Number((60 / interval).toFixed(2)),
      bpm_confidence: Number((0.9 - (0.25 * maxError) / tolerance).toFixed(3)),
      beats: grid,
    };
  }
  return {
    beat_status: "tracked",
    bpm: null,
    bpm_confidence: null,
    beats: observed,
  };
}

type AudioSamples = Pick<
  AudioBuffer,
  "sampleRate" | "length" | "numberOfChannels" | "duration" | "getChannelData"
>;

export function analyzeAudioBuffer(audio: AudioSamples): AudioMap {
  const sampleRate = audio.sampleRate;
  const hopSeconds = 0.1;
  const hopSamples = Math.max(1, Math.round(sampleRate * hopSeconds));
  const bins = Math.ceil(audio.length / hopSamples);
  const channels = Array.from(
    { length: audio.numberOfChannels },
    (_, channel) => audio.getChannelData(channel),
  );
  const rawEnergy = Array.from({ length: bins }, (_, bin) => {
    const start = bin * hopSamples;
    const end = Math.min(audio.length, start + hopSamples);
    let sum = 0;
    let count = 0;
    const stride = Math.max(1, Math.floor((end - start) / 2048));
    for (const channel of channels)
      for (let index = start; index < end; index += stride) {
        const sample = channel[index] ?? 0;
        sum += sample * sample;
        count += 1;
      }
    return count ? Math.sqrt(sum / count) : 0;
  });
  const sortedEnergy = [...rawEnergy].sort((left, right) => left - right);
  const scale =
    sortedEnergy[
      Math.min(sortedEnergy.length - 1, Math.floor(sortedEnergy.length * 0.95))
    ] || 1;
  const energy = rawEnergy.map((value) => Math.min(1, value / scale));
  const spectrumHopBins = Math.max(
    1,
    Math.round(0.25 / hopSeconds),
    Math.ceil(bins / 10_000),
  );
  const rawSpectrum = Array.from(
    { length: Math.ceil(bins / spectrumHopBins) },
    (_, sampleIndex) => {
      const bin = Math.min(bins - 1, sampleIndex * spectrumHopBins);
      return {
        time: Number((bin * hopSeconds).toFixed(2)),
        bands: calculateSpectrumBands(channels, bin * hopSamples, sampleRate),
      };
    },
  );
  const spectrumScales = Array.from(
    { length: spectrumBandCount },
    (_, band) => {
      const values = rawSpectrum
        .map((sample) => sample.bands[band] ?? 0)
        .sort((left, right) => left - right);
      return (
        values[Math.min(values.length - 1, Math.floor(values.length * 0.95))] ||
        1
      );
    },
  );
  const spectrumCurve = rawSpectrum.map((sample) => ({
    time: sample.time,
    bands: sample.bands.map((value, band) =>
      Number(Math.min(1, value / spectrumScales[band]!).toFixed(4)),
    ),
  }));
  const onsetHopSamples = Math.max(1, Math.round(sampleRate * 0.01));
  const onsetHopSeconds = onsetHopSamples / sampleRate;
  const attackStride = Math.max(1, Math.floor(onsetHopSamples / 128));
  let previousLevel = 0;
  const flux = Array.from(
    { length: Math.ceil(audio.length / onsetHopSamples) },
    (_, index) => {
      const start = index * onsetHopSamples;
      const end = Math.min(audio.length, start + onsetHopSamples);
      let sum = 0;
      let count = 0;
      for (const channel of channels)
        for (let sample = start; sample < end; sample += attackStride) {
          sum += channel[sample]! ** 2;
          count++;
        }
      const level = count ? Math.sqrt(sum / count) : 0;
      const rise = Math.max(0, level - previousLevel);
      previousLevel = level;
      return rise;
    },
  );
  const fluxMean =
    flux.reduce((sum, value) => sum + value, 0) / Math.max(1, flux.length);
  const fluxVariance =
    flux.reduce((sum, value) => sum + (value - fluxMean) ** 2, 0) /
    Math.max(1, flux.length);
  const onsetThreshold = Math.max(
    0.003,
    fluxMean + Math.sqrt(fluxVariance) * 1.25,
  );
  const onsetBins: number[] = [];
  for (let index = 0; index < flux.length; index += 1) {
    if (
      flux[index]! >= onsetThreshold &&
      flux[index]! > (flux[index - 1] ?? 0) &&
      flux[index]! >= (flux[index + 1] ?? 0) &&
      (!onsetBins.length ||
        (index - onsetBins[onsetBins.length - 1]!) * onsetHopSeconds >= 0.12)
    )
      onsetBins.push(index);
  }
  const onsets = onsetBins.map((index) => index * onsetHopSeconds);
  const rhythm = trackBeats(
    onsets,
    onsetBins.map((index) => flux[index]!),
  );
  const durationSeconds = audio.duration;
  const curveStep = Math.max(
    1,
    Math.round(0.5 / hopSeconds),
    Math.ceil(bins / 10_000),
  );
  const energyCurve = energy
    .filter((_, index) => index % curveStep === 0)
    .map((value, index) => ({
      time: Number((index * curveStep * hopSeconds).toFixed(2)),
      energy: Number(value.toFixed(4)),
    }));
  const firstThird = energy.slice(
    0,
    Math.max(1, Math.floor(energy.length / 3)),
  );
  const lastThird = energy.slice(Math.floor((energy.length * 2) / 3));
  const average = (values: number[]) =>
    values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  const energyDelta = average(lastThird) - average(firstThird);
  const energyArc =
    sortedEnergy[sortedEnergy.length - 1]! < 0.003
      ? "unknown"
      : energyDelta > 0.2
        ? "low_build_high_release_low"
        : energyDelta < -0.2
          ? "high_drop_low"
          : "steady_mid";
  const section = {
    id: "sec_1",
    label: "full",
    start_seconds: 0,
    end_seconds: durationSeconds,
    start_bar: null,
    end_bar: null,
    energy_mean: Number(average(energy).toFixed(4)),
    energy_peak: Number(Math.max(...energy.slice(0, 20_000)).toFixed(4)),
    spectral_flux_mean: Number(fluxMean.toFixed(4)),
  };
  const loopSeconds =
    rhythm.bpm === null
      ? 8
      : Math.max(2, Number(((16 * 60) / rhythm.bpm).toFixed(2)));
  return {
    source: "audio",
    duration_seconds: durationSeconds,
    ...rhythm,
    downbeats: [],
    sections: [section],
    energy_curve: energyCurve,
    spectrum_curve: spectrumCurve,
    onsets,
    summary_for_llm: {
      bpm: rhythm.bpm,
      duration_seconds: durationSeconds,
      section_labels: ["full"],
      energy_arc: energyArc,
      recommended_loop_seconds: loopSeconds,
    },
  };
}
