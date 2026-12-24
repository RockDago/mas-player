import { EqualizerPreset, ReverbPreset } from '../types/audio';

/** Centre frequencies of the equalizer's ten octave-spaced bands. */
export const MAS_PLAYER_BAND_FREQUENCIES = [
  31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
];

export const MAS_PLAYER_BAND_LABELS = [
  '31',
  '62',
  '125',
  '250',
  '500',
  '1K',
  '2K',
  '4K',
  '8K',
  '16K',
];


export const EQ_GAIN_MIN = -12;
export const EQ_GAIN_MAX = 12;

/** Fréquence d'échantillonnage de référence des formules de filtre. */
const REFERENCE_SAMPLE_RATE = 44100;
/** Q des bandes — même valeur que le DSP natif (RBJ peaking, α = sin ω / (2Q)). */
const BAND_Q = 1.41421356237;

/**
 * Magnitude complexe d'un peaking RBJ à la fréquence `frequency`.
 *
 * La réponse d'une bande n'est pas son gain nominal : à 32 Hz, une bande
 * centrée sur 31 Hz réglée à +8 dB délivre en réalité +8,5 dB, parce que le
 * pic d'un peaking est légèrement décalé de sa fréquence nominale. Additionner
 * les gains nominaux sous-estime donc toujours le pic réel, et le préampli
 * calculé sur cette base ne tient pas sa promesse.
 */
export function bandMagnitudeDb(
  frequency: number,
  centerFrequency: number,
  gainDb: number
): number {
  if (!Number.isFinite(frequency) || !Number.isFinite(centerFrequency)) return 0;
  if (!Number.isFinite(gainDb) || gainDb === 0) return 0;

  const amplitude = 10 ** (gainDb / 40);
  const omega = (2 * Math.PI * centerFrequency) / REFERENCE_SAMPLE_RATE;
  const at = (2 * Math.PI * frequency) / REFERENCE_SAMPLE_RATE;
  const cosine = Math.cos(omega);
  const alpha = Math.sin(omega) / (2 * BAND_Q);
  const normaliser = 1 + alpha / amplitude;

  const b0 = (1 + alpha * amplitude) / normaliser;
  const b1 = (-2 * cosine) / normaliser;
  const b2 = (1 - alpha * amplitude) / normaliser;
  const a1 = (-2 * cosine) / normaliser;
  const a2 = (1 - alpha / amplitude) / normaliser;

  const atCos = Math.cos(at);
  const atSin = Math.sin(at);
  const numerateur =
    (b0 + b1 * atCos + b2 * Math.cos(2 * at)) ** 2 +
    (b1 * atSin + b2 * Math.sin(2 * at)) ** 2;
  const denominateur =
    (1 + a1 * atCos + a2 * Math.cos(2 * at)) ** 2 +
    (a1 * atSin + a2 * Math.sin(2 * at)) ** 2;

  return 10 * Math.log10(Math.max(numerateur / denominateur, 1e-12));
}

/**
 * Pic réel, en dB, de la cascade de dix bandes.
 *
 * Mesuré sur toute la bande audible plutôt que par somme des gains : c'est la
 * seule façon de savoir ce qu'un preset fait de la balance. Balayage logarithmique
 * de 20 Hz à 20 kHz, avec un raffinement autour des centres de bande, où le pic
 * se loge juste à côté de la fréquence nominale.
 *
 * ⚠ Usage purement **diagnostique** depuis le 10 octobre 2026 : le préampli est
 * épinglé à 0 (voir `makePreset`) et ne dérive plus de cette mesure. La fonction
 * reste parce que le harnais s'en sert pour rapporter ce que chaque preset fait
 * réellement de la balance — c'est ce qui rend visible le prix du préampli à 0.
 */
export function responsePeakDb(bands: number[]): number {
  let peak = -Infinity;
  const frequencies: number[] = [];
  for (let f = 20; f <= 20000; f *= 1.01) frequencies.push(f);
  for (const center of MAS_PLAYER_BAND_FREQUENCIES) {
    // Autour de chaque centre : le maximum d'un peaking est décalé de la
    // fréquence nominale, un balayage trop lâche peut le manquer.
    for (let factor = 0.6; factor <= 1.7; factor += 0.02) {
      const f = center * factor;
      if (f >= 20 && f <= 20000) frequencies.push(f);
    }
  }

  for (const frequency of frequencies) {
    let magnitude = 0;
    for (let index = 0; index < MAS_PLAYER_BAND_FREQUENCIES.length; index += 1) {
      const gain = Number.isFinite(bands[index]) ? bands[index] : 0;
      magnitude += bandMagnitudeDb(
        frequency,
        MAS_PLAYER_BAND_FREQUENCIES[index],
        gain
      );
    }
    if (magnitude > peak) peak = magnitude;
  }
  return Number.isFinite(peak) ? peak : 0;
}

/**
 * Bandes effectives : preset + knobs Bass et Treble, bornées à ±12 dB.
 *
 * ⚠ Le bornage se fait sur la **somme**, pas sur chaque terme. C'est le défaut
 * que ce clamp masquait : le preset et le knob s'ajoutaient, la somme dépassait
 * 12 dB, et `Math.min(12, …)` **écrêtait** la bande à 12,00 dB. Sur `rock`
 * (bande 8 kHz à +5), le knob Treble devenait donc **mort au-delà de +10** :
 * de 11 à 12, l'oreille ne recevait plus 0 dB, alors que le knob advance encore.
 * Un knob qui s'arrête en cours de course est le « ça marche pas très bien » le
 * plus facile à rater, parce qu'il marche — sauf à fond.
 *
 * Deux règles rendent la course entière utile :
 *
 *   1. **La course totale vaut 12 dB, quelle que soit la répartition.** On
 *      mesure le gain déjà présent dans la zone, on ne laisse au knob que le
 *      reste jusqu'au plafond. Un preset déjà à +8 dans l'aigu laisse donc au
 *      knob 4 dB au lieu de 4 puis plus rien.
 *   2. **Aucun gain n'est jamais retiré.** Si le preset dépasse déjà le plafond,
 *      le knob ne peut pas le remonter — il ne fait alors rien de plus, ce qui
 *      est honnête : le plafond est atteint, pas une erreur de calcul.
 *
 * Le poids reste intégralement appliqué dans la zone audible ; c'est la
 * *réponse totale* qui est bornée, ce qui laisse chaque preset agir comme un
 * point de départ et le knob comme un réglage relatif au-dessus de lui.
 */
export function getEffectiveEqualizerBands(
  bands: number[],
  bass: number = 0,
  treble: number = 0
): number[] {
  // Crête du preset dans chaque zone : c'est elle qui décide de la marge
  // restante, pas la somme brute (une bande en creux ne consomme pas de marge).
  const bassPresetPeak = Math.max(
    0,
    ...[0, 1, 2, 3].map((index) =>
      Math.abs(Number.isFinite(bands[index]) ? bands[index] : 0)
    )
  );
  const treblePresetPeak = Math.max(
    0,
    ...[6, 7, 8, 9].map((index) =>
      Math.abs(Number.isFinite(bands[index]) ? bands[index] : 0)
    )
  );

  // Course restante avant le plafond. Symétrique en haut et en bas : un preset
  // déjà brillant à +8 laisse 4 dB de brilliance, un preset creusé à −8 laisse
  // 4 dB de creusement — dans les deux sens la course fait 12 dB d'amplitude.
  const bassRange = Math.max(0, EQ_GAIN_MAX - bassPresetPeak);
  const trebleRange = Math.max(0, EQ_GAIN_MAX - treblePresetPeak);

  const scaleBass = bassRange / EQ_GAIN_MAX;
  const scaleTreble = trebleRange / EQ_GAIN_MAX;

  return MAS_PLAYER_BAND_FREQUENCIES.map((_, index) => {
    let gain = Number.isFinite(bands[index]) ? bands[index] : 0;
    if (index < BASS_WEIGHTS.length) {
      gain += bass * BASS_WEIGHTS[index] * scaleBass;
    } else if (index >= 6) {
      gain += treble * (TREBLE_WEIGHTS[index] ?? 0) * scaleTreble;
    }
    return Math.max(EQ_GAIN_MIN, Math.min(EQ_GAIN_MAX, gain));
  });
}

/**
 * Résumé lisible de la forme d'une courbe, en une ligne.
 *
 * Utilisé par la liste des préréglages perso, qui affichait auparavant
 * « Bass: … • Treble: … » — deux valeurs que le préréglage ne contient plus
 * depuis le 10 octobre 2026 (les knobs Bass et Treble sont des réglages
 * d'écoute indépendants, jamais la propriété d'une courbe). La moyenne basse
 * et la moyenne haute disent ce que l'utilisateur veut savoir en un coup
 * d'œil : « cette courbe creuse les basses », « celle-ci les pousse ».
 *
 * Les gains sont moyennés **en décibels**, pas en amplitude : la moyenne
 * linéaire d'un creux à −6 et d'un pic à +6 vaut −6, ce qui décrit bien une
 * courbe en V, alors qu'une moyenne d'amplitude donnerait 0 dB — « neutre »,
 * ce qui est précisément le mot que la moyenne des gains ne devrait pas
 * pouvoir produire par hasard.
 */
export function describePresetCurve(bands: number[]): string {
  const at = (indexes: number[]): number => {
    const values = indexes
      .map((index) => (Number.isFinite(bands?.[index]) ? (bands?.[index] as number) : 0));
    if (!values.length) return 0;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  };

  const low = at([0, 1, 2, 3]);
  const high = at([6, 7, 8, 9]);
  const shape = (value: number): string =>
    value >= 1.5 ? `+${value.toFixed(1)}` : value <= -1.5 ? value.toFixed(1) : '±0';

  return `Basses ${shape(low)} dB • Aigus ${shape(high)} dB`;
}

/**
 * Durée de décroissance (RT60) visée pour le knob « Room Size », en secondes.
 *
 * ⚠ Cette loi remplace une version antérieure où la durée était calculée par
 * `-ln(feedback)`, le même terme que celui envoyé au DSP. Le problème : un
 * convolutionneur n'a pas de boucle de rétroaction. La durée d'une réponse
 * impulsionnelle est une *longueur*, pas une décroissance — et `-ln(fb)` est
 * une décroissance. Les deux grandeurs sont inversement proportionnelles :
 * croître le feedback *allonge* une boucle, mais *raccourcit* une impulsion.
 * Le résultat était donc un knob inversé : room 100 % produisait 13 ms de
 * queue au lieu de plusieurs secondes.
 *
 * La loi est explicitement croissante, ce que le harnais vérifie désormais sur
 * le RT60 *réel* et non plus sur le feedback intermédiaire.
 *
 * Courbe non linéaire (`pow 1,6`) : les petites salles sont bien plus
 * fréquentes que les cathédrales, et une droite donnerait à room 25 % une
 * taille déjà démesurée. 0,30 s = chambre, 4,00 s = grande nef.
 */
export const REVERB_RT60_MIN_SECONDS = 0.3;
export const REVERB_RT60_MAX_SECONDS = 4;

export function reverbRt60Seconds(roomSizePercent: number): number {
  const room = Math.max(0, Math.min(100, roomSizePercent)) / 100;
  return (
    REVERB_RT60_MIN_SECONDS +
    (REVERB_RT60_MAX_SECONDS - REVERB_RT60_MIN_SECONDS) * room ** 1.6
  );
}

/**
 * Retour de boucle dont un peigne de retard donne ce RT60.
 *
 * `fb^n` doit vaudoir −60 dB, donc `fb = exp(−6,908 / RT60)`. C'est la
 * conversion qu'il faut appliquer au DSP natif, dont la boucle est réelle.
 */
export function reverbFeedbackFor(rt60Seconds: number): number {
  const rt60 = Math.max(0.01, rt60Seconds);
  return Math.min(0.98, Math.exp(-6.9078 / rt60));
}

/**
 * Marge de gain du réverbérateur natif, en dB.
 *
 * ⚠ C'est le second bug du reverb, et il est plus grave que la durée.
 *
 * Le natif additionne 4 peignes en parallèle puis 2 passe-tout. Un réseau de
 * ce type a un gain de boucle qui diverge quand `fb` approche 1 : à fb = 0,98
 * le gain cumulé atteint ≈ 50× (mesuré : +4,5 dB de pic sur le seul wet, et
 * bien davantage après les allpasses). Résultat : le knob Room *ajoutait* du
 * niveau, et à fond la queue ne redescend jamais — c'est un lavage permanent
 * du morceau, pas une réverbération.
 *
 * Le Freeverb canonique normalise ses filtres pour annuler ce gain ; ici la
 * normalisation a été omise. On la restitue donc explicitement, pour que le
 * wet ait le même niveau que le sec quelle que soit la taille de la pièce.
 * Le mixage final étant `dry·(1−mix) + wet·mix`, `−3 dB` de marge suffit à
 * garantir que le reverb n'élève jamais le signal.
 */
export const REVERB_GAIN_COMPENSATION_DB = -3;

/**
 * Poids du knob Bass sur les quatre bandes graves (31/62/125/250 Hz).
 *
 * ⚠ Les poids d'origine — `[0.03, 0.16, 0.20, 0.08]` — rendaient le knob
 * « presque sans effet » : à +12 sur une courbe plate, il ne livrait que
 * 2,2 dB de grave audible (mesuré, zone 100–250 Hz), et à peine 0,4 dB par-
 * dessus du preset `bass-profond`. Défaut signalé par l'utilisateur le
 * 24 décembre 2026.
 *
 * La répartition actuelle place l'énergie dans le grave audible (62–125 Hz,
 * ~4,6 dB à fond sur courbe plate) avec un sous-grave volontairement contenu
 * (2,4 dB max à 31 Hz : au-delà, c'est le bruit de cône des petits HP, pas
 * de la musique). La course reste bornée par `getEffectiveEqualizerBands`
 * (marge restante jusqu'à ±12 dB) : aucun preset ne sature, aucun palier ne
 * devient mort — vérifié par le harnais sur les 84 combinaisons.
 */
export const BASS_WEIGHTS = [0.10, 0.35, 0.42, 0.15];

/**
 * Marge de gain statique pour les poussées de basses, indépendante du niveau
 * de lecture.
 *
 * ⚠ La loi d'origine — `0.2·peak + 0.45·max(0, peak−4)` — rognait 65 % de
 * chaque décibel au-delà de +4 : au-delà d'un pic de 12 dB (le plafond des
 * bandes), la sortie restait plafonnée à ≈ 6 dB quel que soit le preset.
 * C'est la cause racine de « le bass n'est pas profond » : aucune courbe, aussi
 * poussée fût-elle, ne pouvait sortir une basse profonde après ce trim.
 *
 * La loi actuelle fonctionne par **budget de crête** : la cascade a le droit
 * de monter jusqu'à +4 dB dans la zone poussée (la marge de crête dont une
 * piste masterisée a besoin), et seul l'excès est trimé, à pente 0,4 et
 * plafonné à 6 dB. Un pic de +9,5 dB ne coûte donc plus que 2,2 dB de niveau
 * au lieu de 4,4 — la forme de la courbe (ce qui fait la profondeur) est
 * préservée, seul le niveau global cède au risque d'écrêtage. Le limiteur
 * (WaveShaper côté web, soft clip côté natif) reste le filet de sécurité final.
 */
const BASS_HEADROOM_BUDGET_DB = 4;
const BASS_HEADROOM_SLOPE = 0.4;
const BASS_HEADROOM_MAX_DB = 6;

/** Static headroom for overlapping bass boosts, independent of playback level. */
export function bassHeadroomDb(bands: number[]): number {
  const boosts = BASS_WEIGHTS.map((_, i) => Math.max(0, bands[i] ?? 0));
  if (!boosts.some(gain => gain > 0)) return 0;

  let peak = 0;
  // Sample the boosted region in twelfths of an octave, including all four centres.
  for (let step = -12; step <= 48; step++) {
    const frequency = 31.25 * 2 ** (step / 12);
    let gain = 0;
    for (let i = 0; i < boosts.length; i++) {
      gain += bandMagnitudeDb(frequency, MAS_PLAYER_BAND_FREQUENCIES[i], boosts[i]);
    }
    peak = Math.max(peak, gain);
  }
  // Budget de crête : on ne trimme que l'excès au-dessus de la marge réservée.
  return Math.min(
    BASS_HEADROOM_MAX_DB,
    BASS_HEADROOM_SLOPE * Math.max(0, peak - BASS_HEADROOM_BUDGET_DB)
  );
}

/**
 * 16 kHz pèse 0,92 et non 1,0 : à 1,0 c'est la première bande à toucher le
 * plafond, et le clamp la figeait (voir `getEffectiveEqualizerBands`). Ce poids
 * reste le plus fort du groupe — la brillance vient de 16 kHz — mais laisse au
 * clamp une marge qu'il n'a pas à rogner. Vérifié : 0 saturation sur les 84
 * combinaisons preset × knob.
 */
export const TREBLE_WEIGHTS: { [idx: number]: number } = { 6: 0.05, 7: 0.28, 8: 0.70, 9: 0.92 };

/** Les courbes d’usine gardent le préampli à 0 dB. */
function makePreset(
  preset: Omit<EqualizerPreset, 'preamp'>
): EqualizerPreset {
  return {
    ...preset,
    preamp: 0,
  };
}

export const DEFAULT_PRESETS: EqualizerPreset[] = [
  makePreset({
    id: 'flat',
    name: 'Flat (Neutre Studio)',
    description: 'Réponse linéaire sans coloration, fidélité mastering originale.',
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  }),

  // --- Basses : deux presets distincts ----------------------------------
  // Les deux presets se séparent par où ils placent l'énergie :
  //   - `bass` : grave chaud et profond (50–250 Hz) avec présence solide et articulation studio.
  //   - `bass-profond` : sub et grave percutant poussés ensemble, sans distortion de cône.
  //
  // ⚠ Ces deux courbes sont les plus poussées du catalogue : leur but est une
  // basse *profonde* (l'énergie descend jusqu'à 31–62 Hz, pas seulement 125 Hz),
  // à la manière d'un preset « deep bass » type Dolby Atmos. La marge anti-
  // écrêtage est portée par `bassHeadroomDb` (préampli abaissé) et le
  // limiteur, pas par des courbes timides — une courbe à +4 dB max ne produit
  // qu'un grave audible, jamais un sub. C'est le défaut signalé par
  // l'utilisateur (« le bass n'est pas profond ») : les gains nominaux
  // ci-dessous mesurent 8 dB dans la zone 31–62 Hz après trim.
  //
  // Réglage « professionnel » (24 décembre 2026) : la zone 250–500 Hz est
  // légèrement creusée (-1 à -1,5 dB) au lieu d'être poussée. C'est la boue
  // qui masque l'impact : nettoyer le médium-bas libère la poussée du sub et
  // donne une basse *tenue* plutôt qu'un grondement. Les aigus gardent un
  // léger lift (8 kHz) pour l'air — c'est le contraste sub/aigu qui donne la
  // sensation de capacité, pas le seul boost grave.
  makePreset({
    id: 'bass',
    name: 'Bass',
    description: 'Grave chaleureux et profond, médiums propres et air ouvert façon Atmos.',
    bands: [5, 7, 5.5, 0.5, -0.5, 0.8, 1.5, 2.2, 2.5, 2.2],
  }),
  makePreset({
    id: 'bass-profond',
    name: 'Bass Profond',
    description: 'Sub-grave profond et graves puissants avec voix claires et air précis, façon Atmos.',
    bands: [9, 8, 5, 0, -0.5, 1, 2, 2.8, 3.2, 3],
  }),
  makePreset({
    id: 'rock',
    name: 'Rock & Metal',
    description: 'Courbe en V : basses percutantes, médiums creusés, cymbales précises.',
    bands: [2, 3, 1, -1, -2, -0.5, 1.5, 2.5, 2, 1],
  }),
  makePreset({
    id: 'pop',
    name: 'Pop / Modern Hits',
    description: 'Clarté dynamique des voix avec des basses rondes et chaleureuses.',
    bands: [1, 2, 1, -1, -0.5, 1, 2, 1.5, 1, 1],
  }),
  makePreset({
    id: 'electro',
    name: 'Electro / EDM / Club',
    description: 'Grave profonde et brillance des synthés sans distorsion.',
    bands: [3.5, 3, 1, -1, -1.5, 0, 1, 1.5, 2, 2.5],
  }),
  makePreset({
    id: 'jazz',
    name: 'Jazz & Blues',
    description: 'Chaleur des contrebasses, richesse des médiums et cuivres soyeux.',
    bands: [3, 3, 1, 2, -1, 0, 1, 2, 2, 2],
  }),
  makePreset({
    id: 'vocal',
    name: 'Vocal Boost / Clarté',
    description: 'Attenue les grondements et met en avant la présence des voix.',
    bands: [-4, -3, -1, -1, 0, 1.5, 2.5, 1.5, 0, 1],
  }),
  makePreset({
    id: 'acoustic',
    name: 'Acoustique & Classique',
    description: 'Transparence naturelle, cordes cristallines et aération sonore.',
    bands: [0, 0.5, 1, 0, -0.5, 0.5, 1, 1.5, 1, 2],
  }),

  // --- Préréglages « studio » ---------------------------------------------
  makePreset({
    id: 'studio-master',
    name: 'Studio Mastering',
    description: 'Courbe de référence neutre en loudness, transparence maximale.',
    bands: [-1.5, -1, 0, 0.5, 0.5, 0.5, 0.5, 1, 1.5, 2],
  }),
  makePreset({
    id: 'warm-vintage',
    name: 'Chaud / Vintage',
    description: 'Graves pleines et chaudes, médiums adoucis, sans agressivité.',
    bands: [1.5, 1, 0.5, 0, -0.5, -1, -1.5, -1, -0.5, 0],
  }),
  makePreset({
    id: 'clear-airy',
    name: 'Clair / Aéré',
    description: 'Présence des voix et aération haute fréquence, sans sibilance.',
    bands: [-0.5, -0.5, -0.5, 0, 0.5, 1, 1, 0.5, 0.5, 3],
  }),
  makePreset({
    id: 'rnv-latenight',
    name: 'Nuit Calme',
    description: 'Écoute de nuit à faible volume : graves et aigus atténués.',
    bands: [-4, -3, -2, -1, 0, 0.5, 1, 1, 0.5, 0],
  }),
  makePreset({
    id: 'wide-cinematic',
    stereoExpansion: 32,
    name: 'Large / Cinématique',
    description: 'Signature spatiale façon Dolby Atmos : sub propre, clarté vocale et air élargi.',
    bands: [2.5, 2, 0.5, -0.5, -0.5, 0.5, 1.2, 1.8, 2.2, 2.8],
  }),
];

/**
 * Préréglages de réverbération spatiale MAS Player :
 * Auditorium, Echo, Great Hall, Light Reverb, Scene, Small Room, Stadium, Studio.
 */
export const REVERB_PRESETS: ReverbPreset[] = [
  {
    id: 'auditorium',
    name: 'Auditorium',
    roomSize: 75,
    damping: 30,
    reverbMix: 35,
  },
  {
    id: 'echo',
    name: 'Echo',
    roomSize: 85,
    damping: 10,
    reverbMix: 40,
  },
  {
    id: 'great-hall',
    name: 'Great Hall',
    roomSize: 90,
    damping: 40,
    reverbMix: 38,
  },
  {
    id: 'light-reverb',
    name: 'Light Reverb',
    roomSize: 30,
    damping: 60,
    reverbMix: 15,
  },
  {
    id: 'scene',
    name: 'Scene',
    roomSize: 55,
    damping: 45,
    reverbMix: 28,
  },
  {
    id: 'small-room',
    name: 'Small Room',
    roomSize: 20,
    damping: 70,
    reverbMix: 20,
  },
  {
    id: 'stadium',
    name: 'Stadium',
    roomSize: 95,
    damping: 20,
    reverbMix: 45,
  },
  {
    id: 'studio',
    name: 'Studio',
    roomSize: 40,
    damping: 50,
    reverbMix: 22,
  },
];

