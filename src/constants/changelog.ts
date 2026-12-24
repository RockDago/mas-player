export interface ChangelogSubItem {
  prefix?: string;
  boldTitle?: string;
  underlined?: boolean;
  text: string;
}

export interface ChangelogItem {
  prefix?: string;
  isCheck?: boolean;
  boldTitle?: string;
  underlinedTitle?: boolean;
  text: string;
  subItems?: ChangelogSubItem[];
}

export interface ChangelogSection {
  header: string;
  items: ChangelogItem[];
}

export interface ChangelogRelease {
  buildRange: string;
  version: string;
  date?: string;
  sections: ChangelogSection[];
}

export const CHANGELOG_DATA: Record<'fr' | 'en', ChangelogRelease[]> = {
  fr: [
    {
      buildRange: 'Builds 1051-1060',
      version: '1.3.0',
      date: 'Décembre 2026',
      sections: [
        {
          header: 'Visualiseur WebGL & Spectre Temps Réel :',
          items: [
            {
              isCheck: true,
              text: 'Migration du visualiseur OrbVisualizer de SVG vers WebGL via expo-gl avec wordmark MAS MUSIC et ajustements visuels',
            },
            {
              boldTitle: 'Analyse Spectrale FFT 64 Bandes :',
              text: 'nouvelle FFT 256 points avec fenêtrage de Hann, compensation perceptuelle (+3 dB/octave), AGC doux et lissage attaque/retombée pour une dynamique fidèle',
            },
            {
              boldTitle: 'Interface Lecteur & Paramètres :',
              text: 'barre supérieure épurée sur l’écran lecteur, rangée d’utilitaires simplifiée et accès direct au Journal des modifications depuis les Paramètres',
            },
          ],
        },
        {
          header: 'Moteur DSP Atmos & Presets Égaliseur :',
          items: [
            {
              isCheck: true,
              text: 'Préservation mono des basses (< 150 Hz) sur l’élargisseur stéréo Mid-Side (Android/iOS) façon Dolby Atmos pour garder le sub propre et centré',
            },
            {
              boldTitle: 'Reverb Studio Améliorée :',
              text: 'filtre passe-haut à ~180 Hz, pré-délai de 12 ms et normalisation énergétique explicite (parité natif Android/iOS et Web Audio)',
            },
            {
              boldTitle: 'Presets Recalibrés :',
              text: 'refonte des courbes Bass, Bass Profond et Large / Cinématique (basses profondes, médium-bas nettoyé et air élargi)',
            },
          ],
        },
        {
          header: 'Stabilité Native & Compilation :',
          items: [
            {
              boldTitle: 'Android SDK 37 & ProGuard :',
              text: 'ciblage de la plateforme Android SDK 37 et ajout des règles ProGuard pour expo.modules.gl',
            },
            {
              boldTitle: 'Correctifs iOS & expo-audio :',
              text: 'correction des data races liées aux pointeurs dans expo-modules-jsi et amélioration du patch Android expo-audio',
            },
          ],
        },
      ],
    },
    {
      buildRange: 'Builds 1041-1050',
      version: '1.2.0',
      date: 'Novembre 2026',
      sections: [
        {
          header: 'Nouvelle Interface & Visualiseur Orb :',
          items: [
            {
              isCheck: true,
              text: 'Nouveau visualiseur Orb réactif à l’audio (shader WebGL sur web avec repli natif fluide) remplaçant les anciens visualiseurs',
            },
            {
              boldTitle: 'Affichage Adaptatif :',
              text: 'nouveau système responsive (mobile, tablette et desktop) avec refonte de l’écran lecteur, de la bibliothèque et de la barre de progression',
            },
            {
              boldTitle: 'Socle Technique :',
              text: 'mise à jour vers Expo SDK 58, React Native 0.88 et React 19.3 avec amélioration des moteurs DSP natifs (Android/iOS) et Web Audio',
            },
          ],
        },
        {
          header: 'Moteur Audio, Volume & Commandes :',
          items: [
            {
              isCheck: true,
              text: 'Fondu enchaîné (Crossfade) dual-player pour des transitions fluides et sans coupure entre les morceaux',
            },
            {
              boldTitle: 'Synchronisation Volume Matériel :',
              text: 'lecture et pilotage bidirectionnel du volume système Android et iOS directement depuis le bouton rotatif de l’égaliseur',
            },
            {
              boldTitle: 'Commandes Casque & Écran Verrouillé :',
              text: 'gestion multi-clic des boutons casque (lecture/pause, suivant, précédent) et restauration complète des notifications et contrôles iOS/Android',
            },
            {
              boldTitle: 'Lecture en Arrière-Plan Stabilisée :',
              text: 'protection Doze Mode Android (WakeLock et Foreground Service persistant) et optimisation CPU iOS en arrière-plan pour éviter les coupures',
            },
            {
              boldTitle: 'Durée Réelle des Morceaux :',
              text: 'extraction binaire automatique et affichage de la durée exacte de tous les titres importés dans la bibliothèque',
            },
          ],
        },
      ],
    },
    {
      buildRange: 'Builds 1033-1040',
      version: '1.1.0',
      date: 'Octobre 2026',
      sections: [
        {
          header: 'Améliorations de l’Expérience Visuelle et Stabilité :',
          items: [
            {
              isCheck: true,
              text: 'Arrière-plan noir absolu OLED pur (#000000) sur toutes les pages pour un confort visuel optimal',
            },
            {
              isCheck: true,
              text: 'Démarrage instantané et sécurisé sur les builds natifs iOS (.ipa) et Android (.apk)',
            },
            {
              boldTitle: 'Moteur de Rendu :',
              text: 'contraste équilibré et lisibilité accrue sur tous les écrans AMOLED et LCD',
            },
          ],
        },
      ],
    },
    {
      buildRange: 'Builds 1026-1032',
      version: '1.0.0',
      date: 'Octobre 2026',
      sections: [
        {
          header: 'Mise à jour majeure du Moteur Audio :',
          items: [
            {
              isCheck: true,
              text: 'la fonctionnalité n°1 plébiscitée : Pipeline Audio 64-bit Float Ultra HD',
            },
            {
              boldTitle: 'Pilote USB Exclusif & Sortie Hi-Res :',
              text: 'accès direct au DAC USB connecté en contournant le mixeur Android/système, supportant PCM 44.1-192kHz, FLAC, WAV, ALAC, et contrôle matériel du volume',
            },
            {
              boldTitle: 'Modes Bit Perfect',
              underlinedTitle: true,
              text: ' - conçu pour DACs nomades, amplis audiophiles et écoute haute fidélité :',
              subItems: [
                {
                  boldTitle: 'Follow Track :',
                  underlined: true,
                  text: 'reconfigure dynamiquement la fréquence d’échantillonnage selon la piste source',
                },
                {
                  boldTitle: 'Perfect Bit Perfect :',
                  underlined: true,
                  text: 'désactive le DSP, les gains et le fondu pour envoyer l’audio décodé pur directement au DAC',
                },
                {
                  boldTitle: 'Pipeline 64-bit :',
                  underlined: true,
                  text: 'étend le traitement interne au format Float64 pour un rendu sans perte de bits, sans distorsion ni saturation numérique',
                },
                {
                  boldTitle: 'Égaliseur 10 & 31 Bandes :',
                  underlined: true,
                  text: 'égalisation paramétrique & graphique avec bandes ISO, facteur Q adaptatif et pré-amplification ±15 dB',
                },
                {
                  boldTitle: 'Reverb Studio Pro :',
                  underlined: true,
                  text: 'simulation acoustique paramétrable (taille de salle, damping, pré-délai, diffusion et mix Wet/Dry)',
                },
                {
                  boldTitle: 'Élargisseur Stéréo & Spatialisation :',
                  underlined: true,
                  text: 'contrôle continu du champ stéréo de 0% à 200% et spatialisation 3D binaurale',
                },
              ],
            },
          ],
        },
        {
          header: 'Visualiseur NeonWave & Spectre Temps Réel :',
          items: [
            {
              isCheck: true,
              text: 'Oscilloscope néon réactif fluide à 60 FPS synchronisé sur l’onde sonore',
            },
            {
              boldTitle: 'Analyse Spectrale FFT :',
              text: 'pulsation dynamique réactive au spectre de basses et sous-basses',
            },
            {
              boldTitle: 'Thèmes Visuels Élégants :',
              text: 'Noir Absolu OLED, Bleu Cyber, Violet Néon et Carbone Sombre',
            },
          ],
        },
        {
          header: 'Mémorisation & Confort de Lecture :',
          items: [
            {
              boldTitle: 'Reprise Intelligente de Session :',
              text: 'reprise instantanée à la seconde près, avec sauvegarde automatique du morceau et du preset d’égalisation',
            },
            {
              boldTitle: 'Fondu Enchaîné (Crossfade) :',
              text: 'transition fluide sans coupure entre les titres avec gestion des silences',
            },
            {
              boldTitle: 'Normalisation ReplayGain RG2 :',
              text: 'égalisation automatique du niveau sonore par piste ou par album sans compression',
            },
            {
              boldTitle: 'Détection des Métadonnées :',
              text: 'extraction instantanée des tags ID3v2 et affichage des pochettes HD avec effet de flou dynamique',
            },
          ],
        },
      ],
    },
    {
      buildRange: 'Builds 1018-1025',
      version: '0.9.8',
      date: 'Septembre 2026',
      sections: [
        {
          header: 'Améliorations du Moteur & Codecs :',
          items: [
            {
              boldTitle: 'Décodage Lossless Multi-formats :',
              text: 'support optimisé FLAC, ALAC, WAV, AAC, MP3, OGG et Opus',
            },
            {
              boldTitle: 'Direct Volume Control (DVC 32-bit) :',
              text: 'étage de volume numérique ultra-précis éliminant le bruit de quantification',
            },
            {
              boldTitle: 'Minuterie de Veille Intelligente :',
              text: 'extinction automatique avec fondu sonore progressif en fin de lecture',
            },
            {
              boldTitle: 'Compatibilité Système :',
              text: 'optimisation bord-à-bord Android 15 et gestion des interruptions d’appels',
            },
          ],
        },
      ],
    },
    {
      buildRange: 'Builds 1000-1017',
      version: '0.9.0',
      date: 'Août 2026',
      sections: [
        {
          header: 'Lancement initial de MAS Player :',
          items: [
            {
              boldTitle: 'Architecture Audio Basse Latence :',
              text: 'moteur réactif avec scrubbing audio instantané et contrôle gestuel',
            },
            {
              boldTitle: 'Gestionnaire de Bibliothèque :',
              text: 'analyse rapide des dossiers locaux et gestionnaire de listes de lecture',
            },
          ],
        },
      ],
    },
  ],
  en: [
    {
      buildRange: 'Builds 1051-1060',
      version: '1.3.0',
      date: 'December 2026',
      sections: [
        {
          header: 'WebGL Visualizer & Real-Time Spectrum:',
          items: [
            {
              isCheck: true,
              text: 'Migrated OrbVisualizer from SVG to WebGL via expo-gl with the MAS MUSIC wordmark and refined visual tuning',
            },
            {
              boldTitle: '64-Band FFT Spectrum Analysis:',
              text: 'new 256-point FFT with Hann windowing, perceptual tilt (+3 dB/octave), gentle AGC, and smooth attack/release ballistics for true dynamic range',
            },
            {
              boldTitle: 'Player & Settings UI:',
              text: 'streamlined player top bar and utility row, plus a dedicated Changelog entry directly inside Settings',
            },
          ],
        },
        {
          header: 'Atmos-Style DSP Engine & EQ Presets:',
          items: [
            {
              isCheck: true,
              text: 'Mono bass preservation (< 150 Hz) on the Mid-Side stereo expander (Android/iOS) so sub-bass stays tight and centered',
            },
            {
              boldTitle: 'Enhanced Studio Reverb:',
              text: '~180 Hz high-pass filter, 12 ms pre-delay, and explicit energy normalization for native Android/iOS and Web Audio parity',
            },
            {
              boldTitle: 'Recalibrated Presets:',
              text: 'retuned Bass, Bass Profond, and Wide / Cinematic presets with deeper sub-bass, cleaner low-mids, and wider air',
            },
          ],
        },
        {
          header: 'Native Stability & Build Pipeline:',
          items: [
            {
              boldTitle: 'Android SDK 37 & ProGuard:',
              text: 'targeted Android SDK platform 37 and added ProGuard keep rules for expo.modules.gl',
            },
            {
              boldTitle: 'iOS & expo-audio Fixes:',
              text: 'prevented data races from unsafe pointer captures in expo-modules-jsi and improved the Android expo-audio patch script',
            },
          ],
        },
      ],
    },
    {
      buildRange: 'Builds 1041-1050',
      version: '1.2.0',
      date: 'November 2026',
      sections: [
        {
          header: 'New Interface & Orb Visualizer:',
          items: [
            {
              isCheck: true,
              text: 'New audio-reactive Orb visualizer (WebGL shader on web with smooth native fallback) replacing legacy visualizers',
            },
            {
              boldTitle: 'Responsive Layout:',
              text: 'adaptive layout support across mobile, tablet, and desktop with refreshed player, library, and progress bar UI',
            },
            {
              boldTitle: 'Core Stack Upgrade:',
              text: 'upgraded to Expo SDK 58, React Native 0.88, and React 19.3 with native DSP (Android/iOS) and Web Audio engine improvements',
            },
          ],
        },
        {
          header: 'Audio Engine, Volume & Controls:',
          items: [
            {
              isCheck: true,
              text: 'Dual-player crossfade for seamless, gap-free transitions between tracks',
            },
            {
              boldTitle: 'Hardware Volume Sync:',
              text: 'bidirectional Android and iOS system volume sync controlled directly from the equalizer rotary knob',
            },
            {
              boldTitle: 'Headset & Lock-Screen Controls:',
              text: 'multi-click headset button handling (play/pause, next, previous) and restored iOS/Android lock-screen media controls',
            },
            {
              boldTitle: 'Background Playback Stability:',
              text: 'Android Doze Mode protection (WakeLock and persistent Foreground Service) and iOS background CPU throttling to prevent playback drops',
            },
            {
              boldTitle: 'Accurate Track Durations:',
              text: 'automatic binary duration extraction and display for all imported tracks in the library',
            },
          ],
        },
      ],
    },
    {
      buildRange: 'Builds 1033-1040',
      version: '1.1.0',
      date: 'October 2026',
      sections: [
        {
          header: 'Visual Experience & Stability Improvements:',
          items: [
            {
              isCheck: true,
              text: 'Pure OLED absolute black background (#000000) across all screens for optimal visual comfort',
            },
            {
              isCheck: true,
              text: 'Instant, reliable startup on iOS (.ipa) and Android (.apk) production builds',
            },
            {
              boldTitle: 'Display Engine:',
              text: 'balanced contrast and enhanced readability across AMOLED and LCD screens',
            },
          ],
        },
      ],
    },
    {
      buildRange: 'Builds 1026-1032',
      version: '1.0.0',
      date: 'October 2026',
      sections: [
        {
          header: 'major Audio Engine update:',
          items: [
            {
              isCheck: true,
              text: 'the top voted feature from the MAS Player Features list: 64-bit Float DSP pipeline',
            },
            {
              boldTitle: 'USB Exclusive Driver: ',
              text: 'direct access to the attached USB DAC bypassing Android audio, supporting PCM 44.1-192kHz, FLAC, WAV, ALAC, and hardware volume control',
            },
            {
              boldTitle: 'Bit Perfect Modes',
              underlinedTitle: true,
              text: ' - intended for DAPs/USB DACs; supported for Hi-Res, USB Exclusive, and low-latency audio:',
              subItems: [
                {
                  boldTitle: 'Follow Track:',
                  underlined: true,
                  text: 'dynamically reconfigures to match the track’s native sample rate and bit depth',
                },
                {
                  boldTitle: 'Perfect Bit Perfect:',
                  underlined: true,
                  text: 'disables DSP, gains, and crossfade to send decoded audio directly to the output',
                },
                {
                  boldTitle: '64-bit Pipeline:',
                  underlined: true,
                  text: 'extends internal format to Float64 for bit-lossless processing, zero saturation and high precision DSP accuracy',
                },
                {
                  boldTitle: '10 & 31-Band Parametric EQ:',
                  underlined: true,
                  text: 'ISO frequency bands with adaptive Q factor and ±15dB precision preamp gain',
                },
                {
                  boldTitle: 'Pro Studio Reverb:',
                  underlined: true,
                  text: 'acoustic room simulation with room size, damping, pre-delay, diffusion and Wet/Dry mix',
                },
                {
                  boldTitle: 'Stereo Width & 3D Spatializer:',
                  underlined: true,
                  text: 'continuous 0% to 200% stereo image control with binaural spatialization',
                },
              ],
            },
          ],
        },
        {
          header: 'NeonWave Real-Time Visualizer:',
          items: [
            {
              isCheck: true,
              text: '60 FPS ultra-smooth neon oscilloscope reacting to sound waveforms',
            },
            {
              boldTitle: 'FFT Spectrum Analysis:',
              text: 'high-precision dynamic frequency pulse synchronized with bass & sub-bass',
            },
            {
              boldTitle: 'Premium Visual Themes:',
              text: 'Pure Black OLED, Cyber Blue, Neon Violet, and Dark Carbon',
            },
          ],
        },
        {
          header: 'Session Memory & Playback Engine:',
          items: [
            {
              boldTitle: 'Smart Resume Memory:',
              text: 'automatically recalls exact second, track, and active DSP preset across app restarts',
            },
            {
              boldTitle: 'Seamless Crossfade:',
              text: 'millisecond-accurate gapless transition between songs',
            },
            {
              boldTitle: 'ReplayGain RG2:',
              text: 'automatic track and album loudness leveling without digital compression',
            },
            {
              boldTitle: 'Fast Metadata Extraction:',
              text: 'instant local ID3v2 tags and HD album artwork extraction with dynamic blur background',
            },
          ],
        },
      ],
    },
    {
      buildRange: 'Builds 1018-1025',
      version: '0.9.8',
      date: 'September 2026',
      sections: [
        {
          header: 'Audio Engine & Codec Updates:',
          items: [
            {
              boldTitle: 'Lossless Codec Engine:',
              text: 'optimized FLAC, ALAC, WAV, AAC, MP3, OGG, and Opus decoding',
            },
            {
              boldTitle: 'Direct Volume Control (DVC 32-bit):',
              text: 'ultra-precise digital volume stage eliminating quantization noise',
            },
            {
              boldTitle: 'Smart Sleep Timer:',
              text: 'auto power-off with progressive audio fade-out',
            },
            {
              boldTitle: 'System Compatibility:',
              text: 'Android 15 edge-to-edge support and graceful call interruption handling',
            },
          ],
        },
      ],
    },
    {
      buildRange: 'Builds 1000-1017',
      version: '0.9.0',
      date: 'August 2026',
      sections: [
        {
          header: 'Initial MAS Player Release:',
          items: [
            {
              boldTitle: 'Low-Latency Audio Architecture:',
              text: 'reactive sound engine with instant track scrubbing and gesture controls',
            },
            {
              boldTitle: 'Music Library Manager:',
              text: 'high-speed local folder scanning and playlist management',
            },
          ],
        },
      ],
    },
  ],
};
