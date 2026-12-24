import { BeatAnalyzer, type BeatFrame } from './beatAnalyzer';

/**
 * Point de passage unique entre la détection de rythme et l'interface.
 *
 * Le signal est lu ~60 fois/s. Le faire transiter par `setState` de React
 * déclencherait 60 reconciliations/s du composant qui le consomme — donc de
 * `App`, qui porte l'essentiel de l'état de l'application. D'où le choix
 * d'un objet *mutable* : `read()` est un accès mémoire, et seul le composant
 * qui anime le logo l'appelle.
 *
 * Les rares changements d'état (source, lecture) passent par `subscribe`, qui
 * est volontairement surgeon : il ne sert qu'à basculer entre le pulse et la
 * respiration au repos.
 */

export type BeatSource = 'none' | 'native' | 'web';

const EMPTY_FRAME: BeatFrame = {
  pulse: 0,
  energy: 0,
  bpm: null,
  beatCount: 0,
};

export interface AudioSpectrumData {
  bass: number;       // Énergie des basses & kicks (0..1)
  vocal: number;      // Énergie de la voix & instruments médiums (0..1)
  treble: number;     // Énergie des aigus & percussions (0..1)
  bins: Float32Array; // 64 bacs spectraux équilibrés (0..1)
}

class BeatStore {
  private analyzer = new BeatAnalyzer();
  private frame: BeatFrame = EMPTY_FRAME;

  /**
   * Horodatage (ms) de la dernière arrivée d'échantillons, 0 si jamais.
   *
   * `isAudioSamplingSupported` vaut `true` en dur sur iOS ET Android, alors que
   * l'installation du tap peut échouer silencieusement (item sans piste audio).
   * Ce compteur est donc le SEUL contrôle fiable : le chien de garde de
   * `playerManager` s'en sert pour basculer en repli.
   */
  lastPushAtMs = 0;

  source: BeatSource = 'none';
  isPlaying = false;

  private listeners = new Set<() => void>();

  /** S'abonne aux changements de `source`/`isPlaying`. Ne déclenche PAS à 60 Hz. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private notify() {
    this.listeners.forEach((listener) => listener());
  }

  /** Bacs spectraux fréquentiels FFT réels (64 bandes logarithmiques, 0..1). */
  private peakTracker = 0.25;
  private fftSize = 256;
  private fftRe = new Float32Array(256);
  private fftIm = new Float32Array(256);
  private fftWindow = (() => {
    const N = 256;
    const w = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
    }
    return w;
  })();
  private fftBitRev = (() => {
    const N = 256;
    const rev = new Uint16Array(N);
    const bits = 8; // log2(256)
    for (let i = 0; i < N; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < bits; b++) {
        r = (r << 1) | (x & 1);
        x >>= 1;
      }
      rev[i] = r;
    }
    return rev;
  })();
  private spectrumData: AudioSpectrumData = {
    bass: 0,
    vocal: 0,
    treble: 0,
    bins: new Float32Array(64),
  };

  /** FFT Cooley-Tukey radix-2 en place (sur les tableaux pré-alloués). */
  private runFFT(): void {
    const N = this.fftSize;
    const re = this.fftRe;
    const im = this.fftIm;
    const rev = this.fftBitRev;

    // Permutation bit-reversal
    for (let i = 0; i < N; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }

    // Étapes papillon
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1;
      const angleStep = (-2 * Math.PI) / size;
      const wStepR = Math.cos(angleStep);
      const wStepI = Math.sin(angleStep);

      for (let start = 0; start < N; start += size) {
        let wR = 1;
        let wI = 0;
        for (let k = 0; k < half; k++) {
          const i1 = start + k;
          const i2 = i1 + half;
          const tR = wR * re[i2] - wI * im[i2];
          const tI = wR * im[i2] + wI * re[i2];
          re[i2] = re[i1] - tR;
          im[i2] = im[i1] - tI;
          re[i1] += tR;
          im[i1] += tI;

          const nextR = wR * wStepR - wI * wStepI;
          wI = wR * wStepI + wI * wStepR;
          wR = nextR;
        }
      }
    }
  }

  private updateRawBins(frames: ArrayLike<number>): void {
    const len = frames.length;
    if (len === 0) return;

    // Détection automatique de l'échelle d'entrée (Float32 [-1, 1] ou octets bruts Android [0, 255] / [-128, 127])
    let maxAbs = 0;
    const testCount = Math.min(64, len);
    for (let i = 0; i < testCount; i++) {
      const a = Math.abs(frames[i]);
      if (a > maxAbs) maxAbs = a;
    }
    const scale = maxAbs > 1.8 ? 1 / 128 : 1.0;

    // Fenêtrage de Hann sur les 256 échantillons les plus récents (avec sous-échantillonnage si buffer large)
    const N = this.fftSize;
    const re = this.fftRe;
    const im = this.fftIm;
    const win = this.fftWindow;

    // Moyenne pour supprimer l'offset DC (fréquent sur Android Visualizer)
    let mean = 0;
    const stride = len > N ? len / N : 1;
    const sampleCount = Math.min(len, N);
    for (let i = 0; i < sampleCount; i++) {
      const srcIdx = Math.min(len - 1, Math.floor(i * stride));
      mean += frames[srcIdx] * scale;
    }
    mean /= Math.max(1, sampleCount);

    for (let i = 0; i < N; i++) {
      if (i < sampleCount) {
        const srcIdx = Math.min(len - 1, Math.floor(i * stride));
        re[i] = (frames[srcIdx] * scale - mean) * win[i];
      } else {
        re[i] = 0;
      }
      im[i] = 0;
    }

    this.runFFT();

    // Magnitudes des 128 bacs de fréquence utiles (1..127, on ignore DC bin 0)
    const halfN = N >> 1;
    const mags = re; // réutilise re pour stocker les magnitudes normalisées
    let frameMax = 0.001;
    for (let k = 1; k < halfN; k++) {
      const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]) / (N * 0.25);
      // Compensation perceptuelle légère (+3 dB/octave) pour équilibrer voix et aigus vs basses
      const compensated = m * Math.pow(k / 4, 0.32);
      mags[k] = compensated;
      if (compensated > frameMax) frameMax = compensated;
    }

    // Contrôle automatique de gain (AGC) doux — laisse respirer la dynamique entre pics et silences
    this.peakTracker = Math.max(0.14, this.peakTracker * 0.992 + frameMax * 0.008);
    const normFactor = 1 / Math.max(0.18, this.peakTracker * 1.18);

    // Mapping logarithmique sur 64 bandes (basses bien détaillées, médiums vocaux et aigus séparés)
    const binCount = 64;
    const minBin = 1;
    const maxBin = halfN - 1;
    let bassSum = 0;
    let bassCount = 0;
    let vocalSum = 0;
    let vocalCount = 0;
    let trebleSum = 0;
    let trebleCount = 0;

    for (let b = 0; b < binCount; b++) {
      const t0 = b / binCount;
      const t1 = (b + 1) / binCount;
      const f0 = minBin * Math.pow(maxBin / minBin, t0);
      const f1 = minBin * Math.pow(maxBin / minBin, t1);
      const k0 = Math.max(minBin, Math.floor(f0));
      const k1 = Math.min(maxBin, Math.max(k0, Math.floor(f1)));

      let val = 0;
      if (k0 === k1) {
        // Interpolation linéaire entre bacs adjacents pour les basses fréquences
        const frac = f0 - k0;
        const kNext = Math.min(maxBin, k0 + 1);
        val = mags[k0] * (1 - frac) + mags[kNext] * frac;
      } else {
        let peak = 0;
        for (let k = k0; k <= k1; k++) {
          if (mags[k] > peak) peak = mags[k];
        }
        val = peak;
      }

      // Compression douce en courbe puissance pour une vraie plage dynamique (0..1)
      let norm = Math.max(0, val * normFactor);
      norm = Math.max(0, norm - 0.06) / 0.94; // léger seuil de bruit
      const curved = Math.min(1.0, Math.pow(norm, 0.78));

      // Attaque rapide, retombée fluide
      const prev = this.spectrumData.bins[b];
      this.spectrumData.bins[b] = curved > prev
        ? prev * 0.25 + curved * 0.75
        : prev * 0.58 + curved * 0.42;

      if (b < 14) {
        bassSum += this.spectrumData.bins[b];
        bassCount++;
      } else if (b < 42) {
        vocalSum += this.spectrumData.bins[b];
        vocalCount++;
      } else {
        trebleSum += this.spectrumData.bins[b];
        trebleCount++;
      }
    }

    const rawBass = bassCount ? bassSum / bassCount : 0;
    const rawVocal = vocalCount ? vocalSum / vocalCount : 0;
    const rawTreble = trebleCount ? trebleSum / trebleCount : 0;

    this.spectrumData.bass = this.spectrumData.bass * 0.28 + Math.min(1.0, rawBass * 1.15) * 0.72;
    this.spectrumData.vocal = this.spectrumData.vocal * 0.30 + Math.min(1.0, rawVocal * 1.20) * 0.70;
    this.spectrumData.treble = this.spectrumData.treble * 0.30 + Math.min(1.0, rawTreble * 1.15) * 0.70;
  }

  /** PCM Float32 (iOS). Seul le premier canal est lu — voir `BeatAnalyzer`. */
  pushNative(frames: ArrayLike<number>): void {
    this.analyzer.pushPcm(frames);
    this.updateRawBins(frames);
    this.lastPushAtMs = Date.now();
  }

  /** Octets non signés [-1, 1] (Android `Visualizer`, mode WAVEFORM). */
  pushNativeCoarse(frames: ArrayLike<number>): void {
    this.analyzer.pushCoarseWaveform(frames);
    this.updateRawBins(frames);
    this.lastPushAtMs = Date.now();
  }

  /** Time-domain Float32 depuis l'`AnalyserNode` de `WebAudioEngine`. */
  pushWeb(frames: Float32Array): void {
    this.analyzer.pushPcm(frames);
    this.updateRawBins(frames);
    this.lastPushAtMs = Date.now();
  }

  /** Données spectrales complètes en direct (basses, voix, aigus, bacs). */
  getSpectrumData(): AudioSpectrumData {
    return this.spectrumData;
  }

  /** Bacs d'amplitude en direct pour affichage spectral en temps réel. */
  getRawBins(): Float32Array {
    return this.spectrumData.bins;
  }

  /** Dernier état analysé. Appelé ~60 fois/s : doit rester bon marché. */
  read(): BeatFrame {
    this.frame = this.analyzer.read();
    return this.frame;
  }

  setPlaying(isPlaying: boolean) {
    if (this.isPlaying === isPlaying) return;
    this.isPlaying = isPlaying;
    this.notify();
  }

  setSource(source: BeatSource) {
    if (this.source === source) return;
    this.source = source;
    this.notify();
  }

  /**
   * Remet l'analyseur à zéro entre deux pistes.
   *
   * Sans cela, la décroissance de l'enveloppe de la piste précédente et le
   * bruit du premier tampon silencieux produiraient de faux onsets sur l'intro
   * de la nouvelle. Arme aussi le chien de garde (`lastPushAtMs = 0`).
   */
  reset() {
    this.analyzer.reset();
    this.spectrumData.bins.fill(0);
    this.spectrumData.bass = 0;
    this.spectrumData.vocal = 0;
    this.spectrumData.treble = 0;
    this.peakTracker = 0.25;
    this.frame = EMPTY_FRAME;
    this.lastPushAtMs = 0;
  }
}

export const beatStore = new BeatStore();
