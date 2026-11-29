import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Animated,
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Dimensions,
  useWindowDimensions,
  ScrollView,
  ActivityIndicator,
  Platform,
  TextInput,
  Modal,
  FlatList,
  Image,
  AppState,
  Alert,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { LinearGradient } from 'expo-linear-gradient';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import {
  Ionicons,
  MaterialCommunityIcons,
  Feather,
} from '@expo/vector-icons';

import { Track, DSPState, EqualizerPreset, Playlist, RECENTLY_PLAYED_PLAYLIST_ID } from './src/types/audio';
import { DEFAULT_PRESETS, describePresetCurve } from './src/constants/presets';
import { formatTime } from './src/services/audioService';
import { playerManager } from './src/services/playerManager';
import {
  storageService,
  AppSettings,
  DEFAULT_APP_SETTINGS,
  LastPlaybackSession,
} from './src/services/storageService';
import { EqualizerView } from './src/components/EqualizerView';
import { OrbVisualizer } from './src/components/OrbVisualizer';
import { ProgressBar } from './src/components/ProgressBar';
import { TrackListModal } from './src/components/TrackListModal';
import { LibraryView } from './src/components/LibraryView';
import { SettingsModal } from './src/components/SettingsModal';
import { SongActionModal } from './src/components/SongActionModal';
import { QueueDrawerModal } from './src/components/QueueDrawerModal';
import { AppLoadingScreen } from './src/components/AppLoadingScreen';
import { AnimeBackground } from './src/components/AnimeBackground';
import { APP_VERSION } from './src/constants/version';
import { getTranslation } from './src/i18n/translations';
import { fetchAlbumArtForTrack } from './src/services/albumArtService';
import { resolveTrackUri, deletePersistedAudioFile } from './src/utils/audioStorage';
import { mergeTracks } from './src/utils/trackMerge';
import { restoreWebAudioBlobs } from './src/services/webAudioStorage';
import { useResponsive } from './src/hooks/useResponsive';
import { requestAndroidStoragePermission, pickAudioFiles } from './src/services/filePickerService';
import { enrichTracksWithDuration } from './src/services/audioDurationService';
import { useAutoFade } from './src/hooks/useAutoFade';
import { useScreenInsets, insetPadding } from './src/theme/insets';

/**
 * Morceau de repli affiché quand la bibliothèque est vide.
 *
 * Sans lui, `tracks[currentTrackIndex] || tracks[0]` vaut `undefined` après la
 * suppression du dernier morceau, et le rendu déréférence `currentTrack.title`.
 * Ce n'est qu'un garde-fou : aucun son ne lui est associé, donc la lecture est
 * inerte tant que la bibliothèque est vide.
 */
const EMPTY_TRACK: Track = {
  id: '__empty__',
  title: 'Aucune piste',
  artist: 'Importez un morceau',
  album: '',
  duration: 0,
  uri: '',
};

// Apply global pure black background and title to document body on Web
if (Platform.OS === 'web' && typeof document !== 'undefined') {
  document.title = 'MAS Player';
  const styleEl = document.createElement('style');
  styleEl.innerHTML = `
    html, body, #root {
      background-color: #000000 !important;
      margin: 0 !important;
      padding: 0 !important;
      width: 100% !important;
      height: 100% !important;
      overflow: hidden !important;
      user-select: none;
    }
  `;
  document.head.appendChild(styleEl);
}

function MainApp() {
  const {
    width: screenWidth,
    height: screenHeight,
    isMobile,
    isTablet,
    isSmallMobile,
    isShortScreen,
    isExtraShort,
    horizontalPadding,
    contentMaxWidth,
    modalMaxWidth,
    scaleFont,
    scaleSize,
  } = useResponsive();
  // Marge réellement mesurée (encoche, barre d'état, barre de navigation).
  // Remplace `StatusBar.currentHeight`, qui est une constante d'appareil et non
  // une mesure — voir src/theme/insets.ts.
  const insets = useScreenInsets();

  const [tracks, setTracks] = useState<Track[]>([]);
  const [currentTrackIndex, setCurrentTrackIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isStartingUp, setIsStartingUp] = useState<boolean>(true);
  const [isAppLoadingVisible, setIsAppLoadingVisible] = useState<boolean>(true);
  const handleAppLoadingFinish = useCallback(() => {
    setIsAppLoadingVisible(false);
  }, []);
  // Zéro et non une durée de démo : sur une bibliothèque vide, une barre de
  // progression affichant 0:10 / 3:29 pour une piste inexistante était un
  // mensonge visible. Ces valeurs ne sont plus écrites qu'à la lecture réelle.
  const [positionMillis, setPositionMillis] = useState<number>(0);
  const [durationMillis, setDurationMillis] = useState<number>(0);
  const [isShuffle, setIsShuffle] = useState<boolean>(false);
  const [repeatMode, setRepeatMode] = useState<'off' | 'all' | 'one'>('all');

  // Persistence & Application settings
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);

  // Synchronisation des références pour callbacks et écouteurs d'événements
  // Verrou de ré-entrance du passage automatique à la piste suivante : le
  // lecteur réémet `didFinish` tant que la nouvelle piste n'est pas chargée.
  const isAdvancingRef = useRef(false);
  const tracksRef = useRef<Track[]>(tracks);
  tracksRef.current = tracks;
  const currentTrackIndexRef = useRef<number>(currentTrackIndex);
  currentTrackIndexRef.current = currentTrackIndex;
  const positionMillisRef = useRef<number>(positionMillis);
  positionMillisRef.current = positionMillis;
  const durationMillisRef = useRef<number>(durationMillis);
  durationMillisRef.current = durationMillis;
  const appSettingsRef = useRef<AppSettings>(appSettings);
  appSettingsRef.current = appSettings;
  const isPlayingRef = useRef<boolean>(isPlaying);
  isPlayingRef.current = isPlaying;
  const isShuffleRef = useRef<boolean>(isShuffle);
  isShuffleRef.current = isShuffle;

  // Main navigation tab: 'player', 'library' or 'equalizer'
  const [currentTab, setCurrentTab] = useState<'player' | 'library' | 'equalizer'>('player');

  // Modals state
  const [isTrackListVisible, setIsTrackListVisible] = useState<boolean>(false);
  const [isSearchVisible, setIsSearchVisible] = useState<boolean>(false);
  const [isPresetsVisible, setIsPresetsVisible] = useState<boolean>(false);
  const [isSettingsVisible, setIsSettingsVisible] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [customPresets, setCustomPresets] = useState<EqualizerPreset[]>([]);

  // Playlists state (commence vide, sans fausses listes par défaut)
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const activePlaylistIdRef = useRef<string | null>(null);
  activePlaylistIdRef.current = activePlaylistId;

  // `null` = racine de la bibliothèque (la liste des catégories). Démarrer sur
  // 'playlists' ouvrait l'application directement dans une sous-liste.
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [activeGroupKey, setActiveGroupKey] = useState<string | null>(null);

  // Queue state (Morceaux programmés pour "Lire plus tard")
  const [queue, setQueue] = useState<Track[]>([]);
  const queueRef = useRef<Track[]>([]);
  queueRef.current = queue;

  // Context Action Menu, Queue Drawer & Sleep Timer states
  const [activeActionTrack, setActiveActionTrack] = useState<Track | null>(null);
  const [activeActionPlaylistId, setActiveActionPlaylistId] = useState<string | null>(null);
  const [isActionModalVisible, setIsActionModalVisible] = useState<boolean>(false);
  const [isQueueDrawerVisible, setIsQueueDrawerVisible] = useState<boolean>(false);
  const [isSleepTimerVisible, setIsSleepTimerVisible] = useState<boolean>(false);
  const [sleepTimerMinutes, setSleepTimerMinutes] = useState<number | null>(null);

  // Equalizer & Tone DSP state (neutre par défaut : 0 dB, sans coloration initiale)
  const [dsp, setDsp] = useState<DSPState>({
    enabled: true,
    presetId: 'flat',
    bass: 0,
    treble: 0,
    preamp: 0,
    stereoExpansion: 0,
    crossfeed: 0,
    tempo: 1.0,
    bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    balance: 0.0,
    volume: 100,
    mono: false,
    tempoEnabled: false,
    // Réverbération éteinte : elle ne s'active que si l'utilisateur la demande.
    roomSize: 40,
    damping: 50,
    reverbMix: 25,
    reverbPreset: 'studio',
    reverbEnabled: false,
    // TONE et LIMIT actifs. Le limiteur reste actif par défaut : il porte la
    // garantie anti-écrêtage, qu'un utilisateur n'a pas à réclamer.
    toneEnabled: true,
    limitEnabled: true,
  });
  const [systemVolume, setSystemVolume] = useState<number | null>(null);

  // Verrou d'hydratation : empêche d'écraser les réglages sauvegardés par des valeurs
  // par défaut à 0 lors du premier rendu React au démarrage
  const isHydratedRef = useRef<boolean>(false);
  const dspRef = useRef<DSPState>(dsp);
  dspRef.current = dsp;
  const repeatModeRef = useRef<'off' | 'all' | 'one'>(repeatMode);
  repeatModeRef.current = repeatMode;
  const playlistsRef = useRef<Playlist[]>(playlists);
  playlistsRef.current = playlists;

  // Bibliothèque vide possible : supprimer le dernier morceau laisse `tracks`
// à `[]`, et les deux accès ci-dessous renverraient alors `undefined` — que le
// rendu déréférence (`currentTrack.title`), d'où un crash natif. On garde donc
// un objet de repli plutôt que de laisser fuire `undefined`.
const currentTrack = tracks[currentTrackIndex] || tracks[0] || EMPTY_TRACK;
const hasTrack = tracks.length > 0 && currentTrack.id !== '__empty__' && !!currentTrack.uri;
const hasTrackRef = useRef(hasTrack);
hasTrackRef.current = hasTrack;

  // Estompage des contrôles après inactivité. Borné aux DEUX blocs de commandes
  // (pastilles utilitaires et transport) : étendu à l'écran, ce réglage rendrait
  // la bibliothèque et les modales inutilisables tant qu'il est actif.
  const {
    opacity: fadeOpacity,
    panHandlers: fadePanHandlers,
  } = useAutoFade({
    enabled: appSettings.autoFadeControls,
    minOpacity: appSettings.fadedOpacity,
    isPlaying,
  });

  // Résolution de la playlist active et de la liste de lecture courante
  const activePlaylist = useMemo(() => {
    if (!activePlaylistId) return null;
    return playlists.find((p) => p.id === activePlaylistId) || null;
  }, [activePlaylistId, playlists]);

  const currentPlaybackList = useMemo(() => {
    if (activePlaylist && activePlaylist.trackIds.length > 0) {
      const set = new Set(activePlaylist.trackIds);
      const filtered = tracks.filter((t) => set.has(t.id));
      if (filtered.length > 0) return filtered;
    }
    return tracks;
  }, [activePlaylist, tracks]);

  const currentPlaybackListRef = useRef<Track[]>(currentPlaybackList);
  currentPlaybackListRef.current = currentPlaybackList;

  // Sync volume and playback tempo with audio player
  useEffect(() => {
    playerManager.setVolume(systemVolume !== null ? 100 : (dsp.volume ?? 100));
    playerManager.setPlaybackRate(dsp.tempoEnabled ? (dsp.tempo ?? 1.0) : 1.0);
  }, [dsp.volume, dsp.tempo, dsp.tempoEnabled, systemVolume]);

  // Pousse l'egaliseur vers le moteur natif.
  //
  // Ce bloc n'existait pas. Le `useEffect` ci-dessus poussait le volume et le
  // tempo, et rien d'autre : `onUpdateDSP={setDsp}` ne faisait que muter l'etat
  // React. `playerManager.setEqualizer` n'etait appele depuis nulle part, donc
  // les dix bandes, le preampli, la balance et le limiteur restaient a leur
  // valeur par defaut — les faders bougeaient, le son ne bougeait pas. C'est
  // aussi pourquoi le volume fonctionnait : lui etait cable.
  //
  // Depend de chaque champ et non de `dsp` entier : `dsp` est un objet recree a
  // chaque rendu, donc dependre de l'objet enverrait setDSP a chaque frame
  // audio et pour chaque reglette de l'interface, pas seulement quand l'EQ
  // change reellement.
  useEffect(() => {
    playerManager.setEqualizer(dsp);
  }, [
    dsp.enabled,
    dsp.bands,
    dsp.preamp,
    dsp.bass,
    dsp.treble,
    dsp.balance,
    dsp.stereoExpansion,
    dsp.crossfeed,
    dsp.mono,
    dsp.limitEnabled,
    dsp.reverbEnabled,
    dsp.roomSize,
    dsp.damping,
    dsp.reverbMix,
  ]);

  // Restauration de la dernière session au démarrage (en pause, aucun son automatique)
  useEffect(() => {
    let isMounted = true;

    // Chien de garde de secours absolu au démarrage (1200 ms max).
    // Si une promesse native (permissions, initialisation audio, AsyncStorage)
    // tarde ou se suspend sur un premier lancement à froid, l'écran de chargement
    // est forcé à disparaître pour ne jamais bloquer l'utilisateur devant le logo.
    const startupWatchdogTimer = setTimeout(() => {
      if (isMounted) {
        console.warn('[Startup] Chien de garde déclenché : déblocage forcé de l’écran de chargement.');
        isHydratedRef.current = true;
        setIsStartingUp(false);
        setIsAppLoadingVisible(false);
      }
    }, 1200);

    (async () => {
      // 1. Initialisation audio avec plafond temporel (1200 ms max)
      try {
        await Promise.race([
          playerManager.init(),
          new Promise((resolve) => setTimeout(resolve, 1200)),
        ]);
      } catch (err) {
        console.warn('[Startup] Avertissement init audio:', err);
      }

      // 2. Charger l'ensemble des données sauvegardées avec plafond temporel (1500 ms max)
      let savedData: [
        AppSettings | null,
        DSPState | null,
        any,
        Playlist[] | null,
        Track[] | null,
        Track[] | null,
        LastPlaybackSession | null,
        EqualizerPreset[] | null
      ];
      try {
        savedData = await Promise.race([
          Promise.all([
            storageService.getSettings(),
            storageService.getDSP(),
            storageService.getPlaybackModes(),
            storageService.getPlaylists(),
            storageService.getQueue(),
            storageService.getCustomTracks(),
            storageService.getLastPlayback(),
            storageService.getCustomPresets(),
          ]),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Storage timeout')), 1500)
          ),
        ]);
      } catch (e) {
        console.warn('[Startup] Restauration du stockage accélérée par repli:', e);
        savedData = [null, null, null, null, null, null, null, null];
      }

      const [
        savedSettings,
        savedDsp,
        savedModes,
        savedPlaylists,
        savedQueue,
        savedCustomTracks,
        savedLast,
        savedCustomPresets,
      ] = savedData;

      if (!isMounted) return;

      if (savedSettings) {
        setAppSettings(savedSettings);
        appSettingsRef.current = savedSettings;
        playerManager.updateSettings(savedSettings);
      }
      if (savedDsp) {
        const liveSystemVol = playerManager.getSystemVolume();
        const mergedDsp = liveSystemVol !== null ? { ...savedDsp, volume: liveSystemVol } : savedDsp;
        const bassPreset = (mergedDsp.presetId === 'bass' || mergedDsp.presetId === 'bass-profond')
          ? DEFAULT_PRESETS.find(preset => preset.id === mergedDsp.presetId)
          : undefined;
        const restoredDsp = bassPreset ? { ...mergedDsp, bands: [...bassPreset.bands] } : mergedDsp;
        setDsp(restoredDsp);
        dspRef.current = restoredDsp;
      }
      if (savedCustomPresets && savedCustomPresets.length > 0) {
        setCustomPresets(savedCustomPresets);
      }
      if (savedModes) {
        setIsShuffle(savedModes.isShuffle);
        isShuffleRef.current = savedModes.isShuffle;
        setRepeatMode(savedModes.repeatMode);
        repeatModeRef.current = savedModes.repeatMode;
      }
      // Restauration de la bibliothèque musicale.
      // Elle passe en PREMIER : playlists et file d'attente ne sont restaurées
      // qu'après, pour pouvoir filtrer les identifiants qui ne résolvent plus.
      let currentTrackList: Track[] = savedCustomTracks ?? [];
      if (Platform.OS === 'web' && currentTrackList.length > 0) {
        currentTrackList = await restoreWebAudioBlobs(currentTrackList);
      }
      // Migration : les pistes de démonstration sont retirées du code, mais une
      // installation antérieure les a pu PERSISTER dans la bibliothèque (elles
      // étaient la liste initiale, donc « les morceaux importés » pour le
      // stockage). Sans ce filtre, l'application continuerait de les afficher
      // indéfiniment, puisque rien ne les supprime du stockage — la seule
      // trace qui en reste est l'URI et l'identifiant.
      currentTrackList = currentTrackList
        .filter((t) => !t.id.startsWith('demo-'))
        .map((t) => {
          if (t.folder === 'Musique iPhone') {
            return {
              ...t,
              folder: t.album && t.album !== 'Musique iPhone' ? t.album : 'Dossier Musique',
            };
          }
          return t;
        });
      if (currentTrackList.length > 0) {
        setTracks(currentTrackList);
        tracksRef.current = currentTrackList;
      }

      // Les pistes retirées (démonstration) peuvent encore être référencées par
      // les playlists et la file d'attente persistées. Sans ce filtre, une
      // install mise à jour afficherait « 1 morceau » pour une piste qui
      // n'existe plus, et jouer un élément de la file le ferait disparaître
      // sans rien jouer (`idx === -1`, sans `else`).
      // On ne garde donc que ce qui résout encore dans la bibliothèque.
      const validIds = new Set(currentTrackList.map((t) => t.id));
      let initialPlaylists = savedPlaylists
        ? savedPlaylists.map((pl) => ({
            ...pl,
            trackIds: pl.trackIds.filter((id) => validIds.has(id)),
          }))
        : [];

      // S'assurer que la playlist système "Dernières pistes jouées" est toujours présente
      const hasRecent = initialPlaylists.some((pl) => pl.id === RECENTLY_PLAYED_PLAYLIST_ID);
      const initialRecentIds = savedLast?.trackId && validIds.has(savedLast.trackId)
        ? [savedLast.trackId]
        : [];
      if (!hasRecent) {
        initialPlaylists = [
          {
            id: RECENTLY_PLAYED_PLAYLIST_ID,
            name: 'Dernières pistes jouées',
            description: 'Historique des morceaux récemment écoutés',
            trackIds: initialRecentIds,
            createdAt: Date.now(),
            isSystem: true,
          },
          ...initialPlaylists,
        ];
      } else if (savedLast?.trackId && validIds.has(savedLast.trackId)) {
        initialPlaylists = initialPlaylists.map((pl) => {
          if (pl.id === RECENTLY_PLAYED_PLAYLIST_ID && !pl.trackIds.includes(savedLast.trackId)) {
            return { ...pl, trackIds: [savedLast.trackId, ...pl.trackIds] };
          }
          return pl;
        });
      }

      setPlaylists(initialPlaylists);
      playlistsRef.current = initialPlaylists;
      if (savedQueue && savedQueue.length > 0) {
        const filteredQueue = savedQueue.filter((t) => validIds.has(t.id));
        setQueue(filteredQueue);
        queueRef.current = filteredQueue;
      }

      // Restauration de la dernière musique et de la position d'écoute (uniquement si des pistes existent)
      if (currentTrackList.length > 0) {
        let targetIndex = 0;
        let resumePosMs = 0;

        if (savedLast) {
          if (savedLast.activePlaylistId) {
            setActivePlaylistId(savedLast.activePlaylistId);
            activePlaylistIdRef.current = savedLast.activePlaylistId;
          }
          const foundIdx = currentTrackList.findIndex((t) => t.id === savedLast.trackId);
          if (foundIdx !== -1) {
            targetIndex = foundIdx;
          } else if (savedLast.trackIndex >= 0 && savedLast.trackIndex < currentTrackList.length) {
            targetIndex = savedLast.trackIndex;
          }

          if (savedLast.positionMillis > 0) {
            resumePosMs = savedLast.positionMillis;
          }
        }

        await Promise.race([
          loadTrack(targetIndex, false, resumePosMs, currentTrackList).catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 1000)),
        ]);
      }

      if (isMounted) {
        isHydratedRef.current = true;
        setIsStartingUp(false);
      }

      // Fin du chargement initial : transition fluide vers le lecteur
      setTimeout(() => {
        if (isMounted) {
          setIsAppLoadingVisible(false);
        }
      }, 350);

      // Demande de permission Android différée après la sortie de l'écran de chargement
      // Évite tout conflit de file de dialogue système ou gel de l'activité au premier démarrage.
      if (Platform.OS === 'android') {
        setTimeout(() => {
          if (isMounted) {
            void requestAndroidStoragePermission();
          }
        }, 600);
      }
    })().catch((e) => {
      console.warn('Échec du démarrage, ouverture sur une bibliothèque vide:', e);
      clearTimeout(startupWatchdogTimer);
      if (isMounted) {
        isHydratedRef.current = true;
        setIsStartingUp(false);
        setIsAppLoadingVisible(false);
      }
    });

    return () => {
      isMounted = false;
      clearTimeout(startupWatchdogTimer);
      playerManager.release();
    };
  }, []);

  // Sauvegarde continue de la position d'écoute et de l'état (intégrée par défaut)
  const persistSession = () => {
    const curTrack = tracksRef.current[currentTrackIndexRef.current];
    if (!curTrack) return;

    storageService.saveLastPlayback({
      trackId: curTrack.id,
      trackIndex: currentTrackIndexRef.current,
      positionMillis: positionMillisRef.current,
      durationMillis: durationMillisRef.current,
      updatedAt: Date.now(),
      activePlaylistId: activePlaylistIdRef.current,
    });
  };

  // Sauvegarde périodique (toutes les 5 secondes en premier plan uniquement)
  useEffect(() => {
    const timer = setInterval(() => {
      if (isPlayingRef.current && (Platform.OS === 'web' || AppState.currentState === 'active')) {
        persistSession();
      }
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  // Sauvegarde sur mise en arrière-plan (Native) ou fermeture de page (Web)
  useEffect(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const handleUnload = () => {
        persistSession();
        if (isHydratedRef.current) {
          void storageService.saveDSP(dspRef.current);
          void storageService.savePlaybackModes({
            isShuffle: isShuffleRef.current,
            repeatMode: repeatModeRef.current,
          });
          void storageService.savePlaylists(playlistsRef.current);
          void storageService.saveQueue(queueRef.current);
          void storageService.saveCustomTracks(tracksRef.current);
        }
      };
      window.addEventListener('beforeunload', handleUnload);
      return () => window.removeEventListener('beforeunload', handleUnload);
    } else {
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'background' || state === 'inactive') {
          // Avant toute sauvegarde : la détection de rythme n'a aucun intérêt en
          // screen off, et son flux natif traverserait le pont en continu. Voir
          // `playerManager.setAppActive`.
          playerManager.setAppActive(false);
          persistSession();
          if (isHydratedRef.current) {
            void storageService.saveDSP(dspRef.current);
            void storageService.savePlaybackModes({
              isShuffle: isShuffleRef.current,
              repeatMode: repeatModeRef.current,
            });
            void storageService.savePlaylists(playlistsRef.current);
            void storageService.saveQueue(queueRef.current);
            void storageService.saveCustomTracks(tracksRef.current);
          }
        } else if (state === 'active') {
          playerManager.setAppActive(true);
          playerManager.syncPlaybackState();
          setPositionMillis(positionMillisRef.current);
          if (durationMillisRef.current > 0) {
            setDurationMillis(durationMillisRef.current);
          }
          setIsPlaying(isPlayingRef.current);
        }
      });
      return () => sub.remove();
    }
  }, []);

  // Sauvegarde automatique des réglages DSP dès modification (protégée contre l'écrasement initial)
  useEffect(() => {
    if (!isHydratedRef.current) return;
    storageService.saveDSP(dsp);
  }, [dsp]);

  // Sauvegarde des modes de lecture (shuffle / repeat)
  useEffect(() => {
    if (!isHydratedRef.current) return;
    storageService.savePlaybackModes({ isShuffle, repeatMode });
  }, [isShuffle, repeatMode]);

  // Sauvegarde des playlists personnalisées
  useEffect(() => {
    if (!isHydratedRef.current) return;
    storageService.savePlaylists(playlists);
  }, [playlists]);

  // Sauvegarde de la file d'attente
  useEffect(() => {
    if (!isHydratedRef.current) return;
    storageService.saveQueue(queue);
  }, [queue]);

  // Sauvegarde des morceaux importés.
  useEffect(() => {
    if (!isHydratedRef.current) return;
    storageService.saveCustomTracks(tracks);
  }, [tracks]);

  // Enrichissement automatique en arrière-plan des durées manquantes
  useEffect(() => {
    if (!isHydratedRef.current || isStartingUp || tracks.length === 0) return;

    const tracksMissingDuration = tracks.filter((t) => !t.duration || t.duration <= 0);
    if (tracksMissingDuration.length === 0) return;

    let cancelled = false;

    // Lancer l'enrichissement en arrière-plan sans bloquer l'affichage
    const timer = setTimeout(() => {
      void enrichTracksWithDuration(tracksMissingDuration, (updated) => {
        if (cancelled) return;
        setTracks((prev) => {
          const index = prev.findIndex((t) => t.id === updated.id);
          if (index === -1 || prev[index].duration === updated.duration) return prev;
          const next = [...prev];
          next[index] = { ...next[index], duration: updated.duration };
          return next;
        });
      });
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [tracks.length, isStartingUp]);

  const handleUpdateSettings = async (newSettings: Partial<AppSettings>) => {
    const updated = await storageService.saveSettings(newSettings);
    setAppSettings(updated);
    appSettingsRef.current = updated;
    playerManager.updateSettings(newSettings);
  };

  const handleUpdateTracks = async (updatedTracks: Track[]) => {
    setTracks(updatedTracks);
    tracksRef.current = updatedTracks;
    await storageService.saveCustomTracks(updatedTracks);
  };


  const loadTrack = async (
    index: number,
    shouldPlay: boolean = true,
    initialPositionMs?: number,
    trackList?: Track[]
  ) => {
    try {
      setIsLoading(true);
      isAdvancingRef.current = false;
      const list = trackList || tracksRef.current;
      const targetTrack = list[index];
      if (!targetTrack) {
        setIsLoading(false);
        return;
      }

      setCurrentTrackIndex(index);
      currentTrackIndexRef.current = index;
      setIsPlaying(shouldPlay);

      const initialPos = initialPositionMs ?? 0;
      setPositionMillis(initialPos);
      positionMillisRef.current = initialPos;

      // Mémoriser immédiatement le dernier morceau joué
      storageService.saveLastPlayback({
        trackId: targetTrack.id,
        trackIndex: index,
        positionMillis: initialPos,
        durationMillis: (targetTrack.duration || 0) * 1000,
        updatedAt: Date.now(),
        activePlaylistId: activePlaylistIdRef.current,
      });

      // Mettre à jour l'historique des dernières pistes jouées dans la liste des playlists
      setPlaylists((prev) => {
        const existing = prev.find((p) => p.id === RECENTLY_PLAYED_PLAYLIST_ID);
        const filteredIds = existing
          ? existing.trackIds.filter((id) => id !== targetTrack.id)
          : [];
        const updatedTrackIds = [targetTrack.id, ...filteredIds].slice(0, 100);
        const updatedRecent: Playlist = {
          id: RECENTLY_PLAYED_PLAYLIST_ID,
          name: 'Dernières pistes jouées',
          description: 'Historique des morceaux récemment écoutés',
          trackIds: updatedTrackIds,
          createdAt: existing?.createdAt ?? Date.now(),
          isSystem: true,
        };
        const others = prev.filter((p) => p.id !== RECENTLY_PLAYED_PLAYLIST_ID);
        return [updatedRecent, ...others];
      });

      const targetUri = resolveTrackUri(targetTrack.uri);

      await playerManager.loadTrack(
        targetUri,
        shouldPlay,
        (status) => {
          if (!status) return;
          const curMs = (status.currentTime || 0) * 1000;
          positionMillisRef.current = curMs;

          // Durée dynamique et synchronisée
          const durSeconds = status.duration && status.duration > 0 ? status.duration : 0;
          const durMs = (durSeconds > 0 ? durSeconds : targetTrack.duration || 0) * 1000;
          durationMillisRef.current = durMs;
          isPlayingRef.current = status.isPlaying;

          // En arrière-plan (écran verrouillé / autre app), éviter 4 reconciliations React
          // complètes par seconde qui saturent le thread JS et provoquent la fermeture de l'app.
          const isAppActive = Platform.OS === 'web' || AppState.currentState === 'active';
          if (isAppActive) {
            setPositionMillis(curMs);
            setDurationMillis(durMs);
            setIsPlaying(status.isPlaying);

            // Si le morceau n'avait pas encore sa durée calculée, la sauvegarder immédiatement
            if (durSeconds > 0 && (!targetTrack.duration || targetTrack.duration <= 0)) {
              const intDur = Math.round(durSeconds);
              targetTrack.duration = intDur;
              setTracks((prev) =>
                prev.map((t) => (t.id === targetTrack.id ? { ...t, duration: intDur } : t))
              );
            }
          }

          // Garde de ré-entrance : le lecteur peut émettre `didFinish` à
          // plusieurs reprises tant que la piste suivante n'est pas chargée.
          // Sans ce verrou, chaque émission empile un nouveau `loadTrack` et
          // donc un nouvel écouteur de statut auprès du moteur natif.
          if (status.didFinish && !isAdvancingRef.current) {
            isAdvancingRef.current = true;
            // Libère le verrou une fois la piste suivante montée, sans quoi
            // un simple redémarrage de la lecture ne déclencherait plus la fin.
            if (queueRef.current.length > 0) {
              const nextFromQueue = queueRef.current[0];
              setQueue((prev) => prev.slice(1));
              const idx = tracksRef.current.findIndex((t) => t.id === nextFromQueue.id);
              if (idx !== -1) {
                loadTrack(idx, true, 0);
              } else {
                handleNextTrack();
              }
            } else {
              handleNextTrack();
            }
          }
        },
        initialPositionMs ? initialPositionMs / 1000 : undefined,
        {
          title: targetTrack.title,
          artist: targetTrack.artist,
          album: targetTrack.album,
          artwork: targetTrack.artwork,
        },
        targetTrack.id
      );

      // Mémoriser dès le chargement du morceau
      persistSession();

      // Téléchargement automatique de la pochette en arrière-plan si activé
      if (
        appSettingsRef.current.autoDownloadArt &&
        (!targetTrack.artwork || targetTrack.artwork.trim() === '')
      ) {
        fetchAlbumArtForTrack(
          targetTrack.title,
          targetTrack.artist,
          appSettingsRef.current.highQualityArt !== false
        )
          .then((artUrl) => {
            if (artUrl) {
              targetTrack.artwork = artUrl;
              setTracks((prev) => {
                const updated = prev.map((t) =>
                  t.id === targetTrack.id ? { ...t, artwork: artUrl } : t
                );
                tracksRef.current = updated;
                storageService.saveCustomTracks(updated);
                return updated;
              });
            }
          })
          .catch(() => {});
      }
    } catch (error) {
      console.warn('Erreur chargement audio:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handlePlayPause = async () => {
    if (!hasTrack) return;
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}

    if (isPlayingRef.current) {
      playerManager.pause();
      setIsPlaying(false);
      isPlayingRef.current = false;
      persistSession();
    } else {
      playerManager.play();
      setIsPlaying(true);
      isPlayingRef.current = true;
    }
  };

  const handleNextTrack = async () => {
    if (!hasTrackRef.current && tracksRef.current.length === 0) return;
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}

    const curList =
      currentPlaybackListRef.current.length > 0
        ? currentPlaybackListRef.current
        : tracksRef.current;
    if (curList.length === 0) return;

    const curTrackId = tracksRef.current[currentTrackIndexRef.current]?.id;
    const curIdx = curList.findIndex((t) => t.id === curTrackId);

    let nextIndex = 0;
    if (isShuffleRef.current) {
      nextIndex = Math.floor(Math.random() * curList.length);
    } else {
      nextIndex = curIdx !== -1 ? (curIdx + 1) % curList.length : 0;
    }

    const nextTrack = curList[nextIndex];
    if (nextTrack) {
      const globalIdx = tracksRef.current.findIndex((t) => t.id === nextTrack.id);
      if (globalIdx !== -1) {
        await loadTrack(globalIdx, true, 0);
      }
    }
  };

  const handlePrevTrack = async () => {
    if (!hasTrackRef.current && tracksRef.current.length === 0) return;
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}

    const curList =
      currentPlaybackListRef.current.length > 0
        ? currentPlaybackListRef.current
        : tracksRef.current;
    if (curList.length === 0) return;

    if (positionMillisRef.current > 3000) {
      await playerManager.seekToSeconds(0);
      setPositionMillis(0);
      positionMillisRef.current = 0;
      persistSession();
      return;
    }

    const curTrackId = tracksRef.current[currentTrackIndexRef.current]?.id;
    const curIdx = curList.findIndex((t) => t.id === curTrackId);

    const prevIndex = curIdx !== -1 ? (curIdx - 1 + curList.length) % curList.length : 0;
    const prevTrack = curList[prevIndex];
    if (prevTrack) {
      const globalIdx = tracksRef.current.findIndex((t) => t.id === prevTrack.id);
      if (globalIdx !== -1) {
        await loadTrack(globalIdx, true, 0);
      }
    }
  };

  /**
   * Volume système de l'appareil (Android & iOS).
   * Reste `null` sur web où aucun navigateur n'expose le volume du système.
   */

  useEffect(() => {
    const unsubscribe = playerManager.subscribeSystemVolume((vol) => {
      setSystemVolume(vol);
      if (vol !== null) {
        setDsp((prev) => ({ ...prev, volume: vol }));
      }
    });
    return () => unsubscribe();
  }, []);

  const handleNextTrackRef = useRef(handleNextTrack);
  handleNextTrackRef.current = handleNextTrack;
  const handlePrevTrackRef = useRef(handlePrevTrack);
  handlePrevTrackRef.current = handlePrevTrack;

  // Écoute des commandes de l'écran verrouillé / notification iOS (Morceau suivant, précédent, play/pause)
  useEffect(() => {
    const unsub = playerManager.addRemoteCommandListener((action) => {
      if (action === 'next') {
        handleNextTrackRef.current();
      } else if (action === 'previous') {
        handlePrevTrackRef.current();
      } else if (action === 'play') {
        if (!hasTrackRef.current) return;
        playerManager.play();
        setIsPlaying(true);
        isPlayingRef.current = true;
      } else if (action === 'pause') {
        playerManager.pause();
        setIsPlaying(false);
        isPlayingRef.current = false;
        persistSession();
      }
    });

    return () => {
      unsub();
    };
  }, []);

  const handleFastForward = async () => {
    if (!hasTrack) return;
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}
    const newPos = Math.min(durationMillis, positionMillis + 10000);
    setPositionMillis(newPos);
    positionMillisRef.current = newPos;
    await playerManager.seekToSeconds(newPos / 1000);
    persistSession();
  };

  const handleFastRewind = async () => {
    if (!hasTrack) return;
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}
    const newPos = Math.max(0, positionMillis - 10000);
    setPositionMillis(newPos);
    positionMillisRef.current = newPos;
    await playerManager.seekToSeconds(newPos / 1000);
    persistSession();
  };

  /**
   * Seek final, après un glissement sur la barre de progression.
   *
   * La prévisualisation pendant le glissement est purement visuelle : elle ne
   * touche pas au lecteur. Un seul seek au relâchement évite qu'un
   * `seekTo` par frame ne fasse bondir la lecture sur les plateformes où le
   * seek n'est pas instantané.
   */
  const handleSeekCommit = async (targetPos: number) => {
    if (!hasTrack) return;
    const clamped = Math.max(0, Math.min(durationMillis, targetPos));
    setPositionMillis(clamped);
    positionMillisRef.current = clamped;
    await playerManager.seekToSeconds(clamped / 1000);
    persistSession();
  };

  const handleSelectPreset = (preset: EqualizerPreset) => {
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}
    // `bass` and `treble` are deliberately ABSENT here, and that is the whole
    // point: picking a preset must not touch the knobs. They used to live in
    // the preset (`bass: preset.bass ?? 0`), while all 14 factory presets
    // declare `bass: 0, treble: 0` -- so **selecting any curve zeroed both
    // knobs**, including the one just tuned. The knob moved, the preset
    // changed, and the user's setting vanished with nothing on screen to
    // justify it: the worst kind of bug, because the loss only shows up on the
    // *next* preset change.
    //
    // The two knobs are independent axes: the preset gives the curve, the knobs
    // give the tint on top of it (see `BASS_WEIGHTS`).
    setDsp((prev) => ({
      ...prev,
      presetId: preset.id,
      stereoExpansion: preset.stereoExpansion ?? prev.stereoExpansion,
      preamp: preset.preamp ?? 0,
      bands: [...preset.bands],
    }));
    setIsPresetsVisible(false);
  };

  const handleSaveCustomPreset = async (name: string): Promise<EqualizerPreset> => {
    const finalName = name.trim() || `Préréglage ${customPresets.length + 1}`;
    const newPreset: EqualizerPreset = {
      id: `custom-${Date.now()}`,
      name: finalName,
      description: 'Préréglage utilisateur personnalisé',
      // Neither `bass` nor `treble`: a preset records the curve alone. The
      // knobs are a listening setting, not a property of the curve -- storing
      // them would freeze the knob positions at SAVE time, and the summary line
      // in the list would become a lie as soon as the user moved them after.
      preamp: dsp.preamp,
      bands: [...dsp.bands],
    };
    const updated = [newPreset, ...customPresets];
    setCustomPresets(updated);
    await storageService.saveCustomPresets(updated);
    setDsp((prev) => ({ ...prev, presetId: newPreset.id }));
    return newPreset;
  };

  const handleDeleteCustomPreset = async (presetId: string) => {
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}
    const updated = customPresets.filter((p) => p.id !== presetId);
    setCustomPresets(updated);
    await storageService.saveCustomPresets(updated);
    if (dsp.presetId === presetId) {
      setDsp((prev) => ({ ...prev, presetId: 'custom' }));
    }
  };

  const handleAddTracks = (newTracks: Track[]) => {
    setTracks((prev) => {
      const { tracks: merged, added, repaired, skipped } = mergeTracks(prev, newTracks);

      // Supprimer les copies locales temporaires créées pour des pistes qui sont des doublons réels
      if (skipped.length > 0) {
        skipped.forEach((t) => {
          if (t.uri && t.uri.includes('/tracks/') && !prev.some((p) => p.uri === t.uri)) {
            void deletePersistedAudioFile(t.uri);
          }
        });
      }

      if (added === 0 && repaired === 0) {
        Alert.alert(
          'Morceaux déjà présents',
          newTracks.length === 1
            ? 'Ce morceau est déjà présent et fonctionnel dans votre bibliothèque musicale.'
            : `Tous les ${newTracks.length} morceaux sont déjà dans votre bibliothèque. Aucun doublon n'a été ajouté.`
        );
        return prev;
      }

      if (repaired > 0 || skipped.length > 0) {
        Alert.alert(
          'Importation terminée',
          `${added} nouveau(x) morceau(x) ajouté(s)${repaired > 0 ? `, ${repaired} morceau(x) réparé(s)` : ''}.${skipped.length > 0 ? ` ${skipped.length} doublon(s) ignoré(s).` : ''}`
        );
      }

      return merged;
    });
  };

  /**
   * Rescan de la bibliothèque, et Renvoie le nombre de morceaux RÉELLEMENT ajoutés.
   *
   * Ce bouton affichait « Bibliothèque actualisée avec succès ! » après 800 ms
   * sans avoir rien fait : le callback fourni à la modale n'était qu'un
   * `console.log`. Le compte rendu vient donc du scan lui-même, et une
   * annulation du sélecteur remonte en échec au lieu d'être absorbée.
   *
   * Une limite assumée : `pickAudioFiles` ouvre le sélecteur système — il n'existe
   * aucun chemin non interactif pour relire un dossier en arrière-plan. « Actualiser »
   * est donc un ré-import, pas une réindexation ; c'est aussi ce que voit
   * l'utilisateur, puisque c'est lui qui choisit les fichiers.
   *
   * On ne rapporte que des AJOUTS. Rien ne prouve qu'un fichier a disparu du
   * stockage sans le relire entièrement, et annoncer des suppressions
   * invérifiables serait retomber dans le mensonge que ce handler corrige.
   */
  const handleRescanLibrary = async (): Promise<number> => {
    const res = await pickAudioFiles(tracksRef.current);
    // Sélecteur annulé, ou aucun fichier audio lisible : ni l'un ni l'autre
    // n'est une erreur technique, mais aucun n'est un succès à annoncer.
    if (!res || res.tracks.length === 0) {
      throw new Error(res ? 'Aucun nouveau fichier audio' : 'Sélection annulée');
    }

    // Le dédoublonnage est refait ici, et non délégué à `handleAddTracks` : celui-ci
    // travaille dans un `setTracks` dont le corps n'est pas exécuté avant le
    // rendu suivant, donc le nombre d'ajouts n'y est pas lisible au moment où
    // le rescan doit rendre son verdict.
    const { added } = mergeTracks(tracksRef.current, res.tracks);
    if (added === 0) {
      throw new Error('Tous les morceaux sont déjà présents');
    }

    handleAddTracks(res.tracks);
    return added;
  };

  // Sleep Timer effect
  useEffect(() => {
    if (sleepTimerMinutes === null) return;
    const timer = setTimeout(() => {
      playerManager.pause();
      setIsPlaying(false);
      setSleepTimerMinutes(null);
    }, sleepTimerMinutes * 60 * 1000);
    return () => clearTimeout(timer);
  }, [sleepTimerMinutes]);

  const openTrackAction = (track: Track, playlistId?: string | null) => {
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}
    setActiveActionTrack(track);
    setActiveActionPlaylistId(playlistId || activePlaylistId || null);
    setIsActionModalVisible(true);
  };

  const handlePlayNext = (track: Track) => {
    setQueue((prev) => [track, ...prev]);
  };

  const handleAddToQueue = (track: Track) => {
    setQueue((prev) => [...prev, ...prev.some((t) => t.id === track.id) ? [] : [track]]);
  };

  const handlePlayQueuedTrack = (track: Track, index: number) => {
    setQueue((prev) => prev.filter((_, i) => i !== index));
    const idx = tracks.findIndex((t) => t.id === track.id);
    if (idx !== -1) {
      loadTrack(idx, true);
    }
    // La restauration filtre déjà la file contre la bibliothèque, donc ce cas
    // ne devrait pas survenir. S'il le fait malgré tout, on prévient plutôt que
    // de laisser l'élément disparaître de la file sans qu'aucun son ne parte.
    else {
      Alert.alert('Piste introuvable', `"${track.title}" ne fait plus partie de la bibliothèque.`);
    }
  };

  const handleRemoveFromQueue = (index: number) => {
    setQueue((prev) => prev.filter((_, i) => i !== index));
  };

  const handleClearQueue = () => {
    setQueue([]);
  };

  const handleMoveQueueItem = (fromIdx: number, toIdx: number) => {
    setQueue((prev) => {
      const arr = [...prev];
      const [item] = arr.splice(fromIdx, 1);
      arr.splice(toIdx, 0, item);
      return arr;
    });
  };

  const handleAddToPlaylist = (track: Track, playlistId: string) => {
    setPlaylists((prev) =>
      prev.map((pl) => {
        if (pl.id === playlistId && !pl.trackIds.includes(track.id)) {
          return { ...pl, trackIds: [...pl.trackIds, track.id] };
        }
        return pl;
      })
    );
  };

  const handleCreatePlaylistWithTrack = (track: Track, playlistName: string) => {
    const newPl: Playlist = {
      id: `pl-${Date.now()}`,
      name: playlistName,
      trackIds: [track.id],
      createdAt: Date.now(),
    };
    setPlaylists((prev) => [newPl, ...prev]);
  };

  const handleCreatePlaylist = (playlistName: string) => {
    const newPl: Playlist = {
      id: `pl-${Date.now()}`,
      name: playlistName,
      trackIds: [],
      createdAt: Date.now(),
    };
    setPlaylists((prev) => [newPl, ...prev]);
  };

  const handleDeletePlaylist = (playlistId: string) => {
    if (playlistId === RECENTLY_PLAYED_PLAYLIST_ID) {
      setPlaylists((prev) =>
        prev.map((pl) =>
          pl.id === RECENTLY_PLAYED_PLAYLIST_ID ? { ...pl, trackIds: [] } : pl
        )
      );
      return;
    }
    if (activePlaylistId === playlistId) {
      setActivePlaylistId(null);
    }
    setPlaylists((prev) => prev.filter((pl) => pl.id !== playlistId));
  };

  const handleUpdateTrackTags = (updatedTrack: Track) => {
    setTracks((prev) =>
      prev.map((t) => (t.id === updatedTrack.id ? updatedTrack : t))
    );
  };

  const handleDeleteTrack = (trackToDelete: Track) => {
    // Supprimer le fichier audio physique du stockage de l'application (et IndexedDB sur Web)
    void deletePersistedAudioFile(trackToDelete.uri, trackToDelete.id);
    setTracks((prev) => prev.filter((t) => t.id !== trackToDelete.id));
    setQueue((prev) => prev.filter((t) => t.id !== trackToDelete.id));
    setPlaylists((prev) =>
      prev.map((pl) => ({
        ...pl,
        trackIds: pl.trackIds.filter((id) => id !== trackToDelete.id),
      }))
    );
    if (currentTrack.id === trackToDelete.id) {
      handleNextTrack();
    }
  };

  const handleDeleteFolder = (folderName: string) => {
    const folderTracks = tracks.filter((t) => {
      if (t.folder && t.folder === folderName) return true;
      if (!t.folder && (folderName === 'Musique importée' || t.album === folderName)) return true;
      return false;
    });
    const folderTrackIds = new Set(folderTracks.map((t) => t.id));

    // Supprimer les fichiers physiques du stockage de l'application (et IndexedDB sur Web)
    folderTracks.forEach((t) => {
      void deletePersistedAudioFile(t.uri, t.id);
    });

    setTracks((prev) => prev.filter((t) => !folderTrackIds.has(t.id)));
    setQueue((prev) => prev.filter((t) => !folderTrackIds.has(t.id)));
    setPlaylists((prev) =>
      prev.map((pl) => ({
        ...pl,
        trackIds: pl.trackIds.filter((id) => !folderTrackIds.has(id)),
      }))
    );

    if (folderTrackIds.has(currentTrack.id)) {
      handleNextTrack();
    }
  };

  const handleRenameFolder = (oldFolderName: string, newFolderName: string) => {
    const trimmed = newFolderName.trim();
    if (!trimmed || trimmed === oldFolderName) return;

    setTracks((prev) =>
      prev.map((t) => {
        const match =
          (t.folder && t.folder === oldFolderName) ||
          (!t.folder && (oldFolderName === 'Musique importée' || t.album === oldFolderName));
        if (match) {
          return {
            ...t,
            folder: trimmed,
            album: t.album === oldFolderName ? trimmed : t.album,
          };
        }
        return t;
      })
    );

    setQueue((prev) =>
      prev.map((t) => {
        const match =
          (t.folder && t.folder === oldFolderName) ||
          (!t.folder && (oldFolderName === 'Musique importée' || t.album === oldFolderName));
        if (match) {
          return {
            ...t,
            folder: trimmed,
            album: t.album === oldFolderName ? trimmed : t.album,
          };
        }
        return t;
      })
    );
  };

  const handleRemoveFromPlaylist = (track: Track, playlistId: string) => {
    setPlaylists((prev) =>
      prev.map((pl) => {
        if (pl.id === playlistId) {
          return {
            ...pl,
            trackIds: pl.trackIds.filter((id) => id !== track.id),
          };
        }
        return pl;
      })
    );
  };

  const handleToggleFavorite = (track: Track) => {
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}
    const nextFav = !track.isFavorite;
    setTracks((prev) =>
      prev.map((t) => (t.id === track.id ? { ...t, isFavorite: nextFav } : t))
    );
    if (nextFav) {
      setPlaylists((prev) => {
        const existing = prev.find((pl) => pl.id === 'pl-favorites');
        if (existing) {
          if (!existing.trackIds.includes(track.id)) {
            return prev.map((pl) =>
              pl.id === 'pl-favorites'
                ? { ...pl, trackIds: [...pl.trackIds, track.id] }
                : pl
            );
          }
          return prev;
        } else {
          return [
            {
              id: 'pl-favorites',
              name: 'Coups de Cœur',
              description: 'Mes morceaux préférés',
              trackIds: [track.id],
              createdAt: Date.now(),
            },
            ...prev,
          ];
        }
      });
    } else {
      setPlaylists((prev) =>
        prev.map((pl) =>
          pl.id === 'pl-favorites'
            ? { ...pl, trackIds: pl.trackIds.filter((id) => id !== track.id) }
            : pl
        )
      );
    }
  };

  /**
   * Choix d'un morceau PAR L'UTILISATEUR — un des deux points d'entrée du
   * réglage « vider la file ».
   *
   * Volontairement pas dans `loadTrack` : tout démarrage de lecture y passe, y
   * compris l'enchaînement automatique en fin de morceau, qui décale lui-même
   * la file (`setQueue(prev => prev.slice(1))`). Vider là-bas effacerait la
   * file à chaque morceau terminé, et le morceau suivant n'aurait jamais rien à
   * jouer. Seuls les clics humans vident la file ; la lecture depuis la file
   * elle-même (`handlePlayQueuedTrack`) est exclue pour la même raison — vider
   * au moment d'en consume un élément le ferait disparaître.
   */
  const clearQueueIfRequested = () => {
    if (appSettingsRef.current.clearQueueOnNewPlay) {
      setQueue([]);
    }
  };

  const handleSelectTrack = (track: Track) => {
    const idx = tracks.findIndex((t) => t.id === track.id);
    if (idx !== -1) {
      clearQueueIfRequested();
      loadTrack(idx, true);
    }
  };

  const toggleRepeatMode = () => {
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}
    if (repeatMode === 'off') setRepeatMode('all');
    else if (repeatMode === 'all') setRepeatMode('one');
    else setRepeatMode('off');
  };

  // Filtered tracks for search
  const filteredTracks = tracks.filter(
    (t) =>
      t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      t.artist.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <View style={styles.rootBackground}>
      <StatusBar style="light" />

      {/* Fond d'ambiance dynamique plein écran en arrière-plan absolu (z-index 0) */}
      <AnimeBackground
        backgroundStyle={appSettings.backgroundStyle}
        blurIntensity={appSettings.blurIntensity}
        colorSaturation={appSettings.colorSaturation}
        ambientParticles={appSettings.ambientParticles}
      />

      <SafeAreaView
        style={[
          styles.safeContainer,
          { maxWidth: isMobile ? '100%' : contentMaxWidth },
        ]}
        edges={Platform.OS === 'ios' ? ['top', 'bottom', 'left', 'right'] : ['left', 'right']}
      >
        <View style={styles.appContainer}>
          {/* TAB 1: PLAYER SCREEN */}
          <View style={{ flex: 1, width: '100%', display: currentTab === 'player' ? 'flex' : 'none' }}>
            <ScrollView
              contentContainerStyle={{
                flexGrow: 1,
                justifyContent: 'space-between',
                paddingBottom: isShortScreen ? 2 : 6,
              }}
              showsVerticalScrollIndicator={false}
              bounces={false}
              scrollEnabled={screenHeight < 620}
            >
              {/* Top Bar on Player Screen: Down Chevron (Library) & 3-Dots (Menu) */}
              <View
                style={[
                  styles.topPlayerBar,
                  {
                    paddingHorizontal: horizontalPadding,
                    paddingTop:
                      Platform.OS === 'android'
                        ? insetPadding(insets, 'top', 4)
                        : Platform.OS === 'ios'
                        ? 4
                        : 8,
                  },
                ]}
              >
                <TouchableOpacity
                  onPress={() => setCurrentTab('library')}
                  style={styles.topCircleBtn}
                  activeOpacity={0.75}
                >
                  <Ionicons name="chevron-down" size={20} color="#E5E7EB" />
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={() => (hasTrack ? openTrackAction(currentTrack) : setIsSettingsVisible(true))}
                  style={styles.topCircleBtn}
                  activeOpacity={0.75}
                >
                  <MaterialCommunityIcons name="dots-vertical" size={20} color="#E5E7EB" />
                </TouchableOpacity>
              </View>

              {/* Main Visualizer Area: Procedural Fire V8 */}
              <View
                style={[
                  styles.centerStage,
                  {
                    minHeight: isExtraShort ? 165 : isShortScreen ? 205 : 260,
                  },
                ]}
              >
                <OrbVisualizer
                  track={hasTrack ? currentTrack : null}
                  isActive={hasTrack && isPlaying}
                  hasTrack={hasTrack}
                  spectrumReactive={appSettings.spectrumReactive}
                />
              </View>

              {/* Track Info Card with Left Orange Accent & Action Buttons */}
              <View
                style={[
                  styles.trackInfoCard,
                  {
                    marginHorizontal: horizontalPadding,
                    marginBottom: isShortScreen ? 8 : 12,
                  },
                ]}
              >
                <View style={styles.trackAccentBar} />

                <View style={styles.trackCardMeta}>
                  <Text numberOfLines={1} style={[styles.trackTitleText, { fontSize: scaleFont(16) }]}>
                    {hasTrack ? currentTrack.title : getTranslation(appSettings.language, 'noTrack')}
                  </Text>
                  <Text numberOfLines={1} style={[styles.trackSubtitleText, { fontSize: scaleFont(12.5) }]}>
                    {hasTrack
                      ? `${currentTrack.artist}${currentTrack.album ? ` • ${currentTrack.album}` : ''}`
                      : getTranslation(appSettings.language, 'noTrackSub')}
                  </Text>
                  {hasTrack && (
                    <View style={styles.specsBadge}>
                      <Text style={styles.specsBadgeText}>
                        {[
                          currentTrack.format || 'AUDIO',
                          currentTrack.sampleRate || '44.1 kHz',
                          currentTrack.bitrate || '320 kbps',
                        ].join(' • ')}
                      </Text>
                    </View>
                  )}
                </View>

                <View style={[styles.trackCardActions, !hasTrack && { opacity: 0.35 }]}>
                  <TouchableOpacity
                    style={styles.cardActionCircle}
                    onPress={() => handleToggleFavorite(currentTrack)}
                    disabled={!hasTrack}
                    activeOpacity={0.7}
                  >
                    <Ionicons
                      name={currentTrack.isFavorite ? 'thumbs-up' : 'thumbs-up-outline'}
                      size={16}
                      color={currentTrack.isFavorite ? '#FFFFFF' : '#D1D5DB'}
                    />
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.cardActionCircle}
                    onPress={handleNextTrack}
                    disabled={!hasTrack}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="thumbs-down-outline" size={16} color="#D1D5DB" />
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.cardActionCircle}
                    onPress={() => openTrackAction(currentTrack)}
                    disabled={!hasTrack}
                    activeOpacity={0.7}
                  >
                    <MaterialCommunityIcons name="playlist-plus" size={17} color="#D1D5DB" />
                  </TouchableOpacity>
                </View>
              </View>

              {/* Quick Utility Pill Buttons Row: EQ, Timer/Queue, Repeat, Shuffle */}
              <Animated.View
                {...fadePanHandlers}
                style={[
                  styles.utilityPillsRow,
                  {
                    paddingHorizontal: horizontalPadding,
                    marginBottom: isShortScreen ? 6 : 12,
                  },
                  { opacity: fadeOpacity },
                ]}
              >
                <View style={styles.pillsSubgroup}>
                  <TouchableOpacity
                    onPress={() => setCurrentTab('equalizer')}
                    style={[
                      styles.utilityPill,
                      dsp.enabled && styles.utilityPillActive,
                      isShortScreen && { paddingVertical: 6, paddingHorizontal: 12 },
                    ]}
                    activeOpacity={0.7}
                  >
                    <MaterialCommunityIcons
                      name="equalizer"
                      size={isShortScreen ? 17 : 19}
                      color={dsp.enabled ? '#FFFFFF' : '#9CA3AF'}
                    />
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() => {
                      try {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      } catch {}
                      setIsQueueDrawerVisible(true);
                    }}
                    style={[
                      styles.utilityPill,
                      queue.length > 0 && styles.utilityPillActive,
                      isShortScreen && { paddingVertical: 6, paddingHorizontal: 12 },
                    ]}
                    activeOpacity={0.7}
                  >
                    <Ionicons
                      name="time-outline"
                      size={isShortScreen ? 17 : 19}
                      color={queue.length > 0 ? '#FFFFFF' : '#9CA3AF'}
                    />
                  </TouchableOpacity>
                </View>

                <View style={styles.pillsSubgroup}>
                  <TouchableOpacity
                    onPress={toggleRepeatMode}
                    style={[
                      styles.utilityPill,
                      repeatMode !== 'off' && styles.utilityPillActive,
                      isShortScreen && { paddingVertical: 6, paddingHorizontal: 12 },
                    ]}
                    activeOpacity={0.7}
                  >
                    <MaterialCommunityIcons
                      name={repeatMode === 'one' ? 'repeat-once' : 'repeat'}
                      size={isShortScreen ? 18 : 20}
                      color={repeatMode !== 'off' ? '#FFFFFF' : '#9CA3AF'}
                    />
                  </TouchableOpacity>

                  <TouchableOpacity
                    onPress={() => {
                      try {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      } catch {}
                      setIsShuffle(!isShuffle);
                    }}
                    style={[
                      styles.utilityPill,
                      isShuffle && styles.utilityPillShuffleActive,
                      isShortScreen && { paddingVertical: 6, paddingHorizontal: 12 },
                    ]}
                    activeOpacity={0.7}
                  >
                    <MaterialCommunityIcons
                      name="shuffle-variant"
                      size={isShortScreen ? 18 : 20}
                      color={isShuffle ? '#E2E8F0' : '#9CA3AF'}
                    />
                  </TouchableOpacity>
                </View>
              </Animated.View>

              {/* Transport controls with Dual-Tone Glowing Center Play/Pause Ring */}
              <Animated.View
                style={[
                  styles.transportRow,
                  {
                    marginVertical: isShortScreen ? 4 : 8,
                    gap: isSmallMobile ? 10 : isTablet ? 20 : 14,
                  },
                  { opacity: fadeOpacity },
                ]}
              >
                <TouchableOpacity
                  onPress={handleFastRewind}
                  disabled={!hasTrack}
                  style={[
                    styles.smallTransportBtn,
                    isShortScreen && { width: 34, height: 34, borderRadius: 17 },
                    !hasTrack && { opacity: 0.35 },
                  ]}
                  activeOpacity={0.7}
                >
                  <Ionicons name="play-back" size={isShortScreen ? 13 : 15} color={hasTrack ? '#FFFFFF' : '#64748B'} />
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={handlePrevTrack}
                  disabled={!hasTrack}
                  style={[
                    styles.mediumTransportBtn,
                    isShortScreen && { width: 44, height: 44, borderRadius: 22 },
                    !hasTrack && { opacity: 0.35 },
                  ]}
                  activeOpacity={0.7}
                >
                  <Ionicons name="play-back" size={isShortScreen ? 18 : 22} color={hasTrack ? '#FFFFFF' : '#64748B'} />
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={handlePlayPause}
                  disabled={!hasTrack}
                  style={!hasTrack ? { opacity: 0.35 } : undefined}
                  activeOpacity={0.82}
                >
                  <LinearGradient
                    colors={['rgba(255, 255, 255, 0.95)', 'rgba(255, 255, 255, 0.55)', 'rgba(255, 255, 255, 0.95)']}
                    start={{ x: 0, y: 0.5 }}
                    end={{ x: 1, y: 0.5 }}
                    style={[
                      styles.bigPlayRing,
                      isShortScreen && { width: 66, height: 66, borderRadius: 33 },
                    ]}
                  >
                    <View
                      style={[
                        styles.bigCentralPlayBtn,
                        isShortScreen && { width: 62, height: 62, borderRadius: 31 },
                      ]}
                    >
                      {isLoading ? (
                        <ActivityIndicator color="#FFFFFF" size="small" />
                      ) : (
                        <Ionicons
                          name={isPlaying && hasTrack ? 'pause' : 'play'}
                          size={isShortScreen ? 30 : 36}
                          color={hasTrack ? '#FFFFFF' : '#64748B'}
                          style={{ marginLeft: isPlaying && hasTrack ? 0 : 3 }}
                        />
                      )}
                    </View>
                  </LinearGradient>
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={handleNextTrack}
                  disabled={!hasTrack}
                  style={[
                    styles.mediumTransportBtn,
                    isShortScreen && { width: 44, height: 44, borderRadius: 22 },
                    !hasTrack && { opacity: 0.35 },
                  ]}
                  activeOpacity={0.7}
                >
                  <Ionicons name="play-forward" size={isShortScreen ? 18 : 22} color={hasTrack ? '#FFFFFF' : '#64748B'} />
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={handleFastForward}
                  disabled={!hasTrack}
                  style={[
                    styles.smallTransportBtn,
                    isShortScreen && { width: 34, height: 34, borderRadius: 17 },
                    !hasTrack && { opacity: 0.35 },
                  ]}
                  activeOpacity={0.7}
                >
                  <Ionicons name="play-forward" size={isShortScreen ? 13 : 15} color={hasTrack ? '#FFFFFF' : '#64748B'} />
                </TouchableOpacity>
              </Animated.View>

              {/* Barre de progression scrubbable */}
              <ProgressBar
                positionMillis={hasTrack ? positionMillis : 0}
                durationMillis={hasTrack ? durationMillis : 0}
                onSeekCommit={handleSeekCommit}
                disabled={!hasTrack}
              />

              {/* Time & Tech Specs Row */}
              {appSettings.showTrackDetails !== false && currentTrack.uri !== '' && (
                <View
                  style={[
                    styles.timeSpecsRow,
                    {
                      paddingHorizontal: horizontalPadding,
                      marginTop: isShortScreen ? 4 : 8,
                      marginBottom: isShortScreen ? 4 : 10,
                    },
                  ]}
                >
                  <View style={styles.specsPill}>
                    <Text style={styles.specsPillText}>
                      {currentTrack.sampleRate ? `${currentTrack.sampleRate}` : '44.1 KHZ'}{' '}
                      {currentTrack.bitrate ? `${currentTrack.bitrate}` : '1116 KBPS'}{' '}
                      {currentTrack.format ? currentTrack.format : 'FLAC'}
                    </Text>
                  </View>
                </View>
              )}
            </ScrollView>
          </View>

          {/* TAB 2: LIBRARY SCREEN MATCHING USER SCREENSHOT 1 */}
          <View style={{ flex: 1, display: currentTab === 'library' ? 'flex' : 'none' }}>
            <LibraryView
              tracks={tracks}
              currentTrack={currentTrack}
              isPlaying={isPlaying}
              playlists={playlists}
              activePlaylistId={activePlaylistId}
              activeCategory={activeCategory}
              selectedGroupKey={activeGroupKey}
              isVisible={currentTab === 'library'}
              onPlayPause={() => handlePlayPause()}
              onSelectTrack={(track, playlist, category, groupKey) => {
                if (playlist) {
                  setActivePlaylistId(playlist.id);
                  setActiveCategory('playlists');
                  setActiveGroupKey(null);
                } else if (category) {
                  setActivePlaylistId(null);
                  setActiveCategory(category);
                  setActiveGroupKey(groupKey || null);
                }
                const idx = tracks.findIndex((t) => t.id === track.id);
                if (idx !== -1) {
                  clearQueueIfRequested();
                  loadTrack(idx, true);
                }
              }}
              onNavigateCategory={(category, groupKey, playlist) => {
                setActiveCategory(category);
                setActiveGroupKey(groupKey || null);
                if (playlist) {
                  setActivePlaylistId(playlist.id);
                }
              }}
              onAddTracks={handleAddTracks}
              onBackToPlayer={() => setCurrentTab('player')}
              onTrackAction={openTrackAction}
              onCreatePlaylist={handleCreatePlaylist}
              onDeletePlaylist={handleDeletePlaylist}
              onDeleteFolder={handleDeleteFolder}
              onRenameFolder={handleRenameFolder}
              onOpenQueueDrawer={() => setIsQueueDrawerVisible(true)}
              sort={appSettings.librarySort}
              ignoreShortAudio={appSettings.ignoreShortAudio}
              language={appSettings.language}
            />
          </View>

          {/* TAB 3: EQUALIZER SCREEN MATCHING USER SCREENSHOT */}
          <View style={{ flex: 1, display: currentTab === 'equalizer' ? 'flex' : 'none' }}>
            <EqualizerView
              dsp={dsp}
              systemVolume={systemVolume}
              onUpdateDSP={setDsp}
              onOpenPresets={() => setIsPresetsVisible(true)}
              customPresets={customPresets}
              onSaveCustomPreset={handleSaveCustomPreset}
              onDeleteCustomPreset={handleDeleteCustomPreset}
              language={appSettings.language}
            />

            {/* Mini Player Bar above Dock on Equalizer screen */}
            <TouchableOpacity
              onPress={() => setCurrentTab('player')}
              style={styles.miniPlayerBar}
              activeOpacity={0.85}
            >
              {/* Mini Album Cover / Icon */}
              {currentTrack.artwork ? (
                <Image source={{ uri: currentTrack.artwork }} style={styles.miniCoverImg} />
              ) : (
                <View style={styles.miniCoverBox}>
                  <Ionicons name="musical-notes" size={20} color="#E2E8F0" />
                </View>
              )}

              {/* Track Title and Artist */}
              <View style={styles.miniMetaBox}>
                <Text numberOfLines={1} style={styles.miniTitleText}>
                  {hasTrack ? currentTrack.title : getTranslation(appSettings.language, 'noTrack')}
                </Text>
                <Text numberOfLines={1} style={styles.miniArtistText}>
                  {hasTrack
                    ? `${currentTrack.artist} - ${currentTrack.album}`
                    : getTranslation(appSettings.language, 'noTrackSub')}
                </Text>
              </View>

              {/* Mini Play/Pause button */}
              <TouchableOpacity
                onPress={handlePlayPause}
                disabled={!hasTrack}
                style={[styles.miniPlayBtn, !hasTrack && { opacity: 0.35 }]}
                activeOpacity={0.7}
              >
                <Ionicons
                  name={isPlaying && hasTrack ? 'pause' : 'play'}
                  size={24}
                  color={hasTrack ? '#FFFFFF' : '#64748B'}
                />
              </TouchableOpacity>
            </TouchableOpacity>
          </View>

          {/* Bottom Elevated Navigation Dock: Grid, Equalizer, Search, Menu */}
          <View
            style={[
              styles.bottomDock,
              {
                paddingVertical: isShortScreen ? 8 : 11,
                // La barre de navigation du système occupe le bas de l'écran et
                // le dock se dessinait dessous. La marge système s'ajoute à
                // l'espacement esthétique du dock.
                //
                // Android seulement : le SafeAreaView racine ne réclame que
                // ['left','right'], donc il faut la marge ici. Sur iOS il
                // réclame déjà 'bottom' (ligne 1270) — l'appliquer aussi
                // surélevait le dock d'une seconde barre home.
                marginBottom:
                  Platform.OS === 'android'
                    ? insetPadding(insets, 'bottom', isShortScreen ? 4 : 8)
                    : 0,
              },
            ]}
          >
            {/* 1. Grid (Categories / Library / Back to Player) */}
            <TouchableOpacity
              onPress={() => {
                try {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                } catch {}
                setCurrentTab(currentTab === 'library' ? 'player' : 'library');
              }}
              style={styles.dockIconBtn}
              activeOpacity={0.7}
            >
              <MaterialCommunityIcons
                name="view-grid-outline"
                size={isShortScreen ? 22 : 24}
                color={currentTab === 'player' || currentTab === 'library' ? '#FFFFFF' : 'rgba(255, 255, 255, 0.45)'}
              />
              {(currentTab === 'player' || currentTab === 'library') && <View style={styles.dockActiveBar} />}
            </TouchableOpacity>

            {/* 2. Equalizer Graph Icon */}
            <TouchableOpacity
              onPress={() => {
                try {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                } catch {}
                setCurrentTab(currentTab === 'equalizer' ? 'player' : 'equalizer');
              }}
              style={styles.dockIconBtn}
              activeOpacity={0.7}
            >
              <MaterialCommunityIcons
                name="chart-bar"
                size={isShortScreen ? 22 : 24}
                color={currentTab === 'equalizer' ? '#FFFFFF' : 'rgba(255, 255, 255, 0.45)'}
              />
              {currentTab === 'equalizer' && <View style={styles.dockActiveBar} />}
            </TouchableOpacity>

            {/* 3. Search Icon (Recherche de son) */}
            <TouchableOpacity
              onPress={() => setIsSearchVisible(true)}
              style={styles.dockIconBtn}
              activeOpacity={0.7}
            >
              <Ionicons
                name="search"
                size={isShortScreen ? 22 : 26}
                color="rgba(255, 255, 255, 0.45)"
              />
            </TouchableOpacity>

            {/* 4. Menu / Settings Icon (Matching image 2) */}
            <TouchableOpacity
              onPress={() => {
                try {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                } catch {}
                setIsSettingsVisible(true);
              }}
              style={styles.dockIconBtn}
              activeOpacity={0.7}
            >
              <MaterialCommunityIcons
                name="menu"
                size={isShortScreen ? 26 : 30}
                color="rgba(255, 255, 255, 0.45)"
              />
            </TouchableOpacity>
          </View>
        </View>

        {/* Presets Modal */}
        <Modal
          visible={isPresetsVisible}
          animationType="slide"
          transparent
          onRequestClose={() => setIsPresetsVisible(false)}
        >
          <View
            style={[
              styles.searchModalOverlay,
              {
                // Marge système mesurée : la constante 60 px était devinée et
                // ne tombait juste sur aucun écran. En bas, rien n'était prévu.
                paddingTop: Platform.OS === 'web' ? 40 : insetPadding(insets, 'top', 12),
                paddingBottom: insetPadding(insets, 'bottom', 16),
              },
            ]}
          >
            <View style={styles.searchModalBox}>
              <View style={styles.presetsModalHeader}>
                <Text style={styles.presetsModalTitle}>
                  {getTranslation(appSettings.language, 'eqPreset')} MAS PLAYER
                </Text>
                <TouchableOpacity onPress={() => setIsPresetsVisible(false)}>
                  <Ionicons name="close" size={24} color="#FFFFFF" />
                </TouchableOpacity>
              </View>

              <FlatList
                data={DEFAULT_PRESETS}
                keyExtractor={(item) => item.id}
                ListHeaderComponent={
                  <View style={{ marginBottom: 16 }}>
                    {/* MES PRÉRÉGLAGES SECTION */}
                    <View style={styles.presetSectionHeaderRow}>
                      <Ionicons name="bookmark" size={16} color="#22C55E" />
                      <Text style={styles.presetSectionHeaderTitle}>
                        {getTranslation(appSettings.language, 'eqCustomPresets')} ({customPresets.length})
                      </Text>
                    </View>

                    {customPresets.length === 0 ? (
                      <View style={styles.presetEmptyBox}>
                        <Text style={styles.presetEmptyText}>
                          {getTranslation(appSettings.language, 'eqNoCustomPresets')}
                        </Text>
                      </View>
                    ) : (
                      customPresets.map((item) => {
                        const isSelected = dsp.presetId === item.id;
                        return (
                          <View
                            key={item.id}
                            style={[
                              styles.presetItemRow,
                              isSelected && styles.presetItemRowActive,
                            ]}
                          >
                            <TouchableOpacity
                              style={{ flex: 1 }}
                              onPress={() => handleSelectPreset(item)}
                            >
                              <Text
                                style={[
                                  styles.presetItemName,
                                  isSelected && styles.presetItemNameActive,
                                  { color: '#22C55E' },
                                ]}
                              >
                                {item.name}
                              </Text>
                              <Text style={styles.presetItemDesc}>
                                {/* The knobs are no longer stored in a preset (Oct 10 2026), so this line
                                    rendered "Bass: undefineddB" for every recent save.
                                    It now describes the curve itself, which is the
                                    only thing a preset actually contains. */}
                                {describePresetCurve(item.bands)}
                              </Text>
                            </TouchableOpacity>

                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                              {isSelected && (
                                <Ionicons name="checkmark-circle" size={22} color="#22C55E" />
                              )}
                              <TouchableOpacity
                                onPress={() => handleDeleteCustomPreset(item.id)}
                                style={styles.presetDeleteBtn}
                                activeOpacity={0.7}
                              >
                                <Ionicons name="trash-outline" size={18} color="#EF4444" />
                              </TouchableOpacity>
                            </View>
                          </View>
                        );
                      })
                    )}

                    {/* PRÉRÉGLAGES D'USINE SECTION HEADER */}
                    <View style={[styles.presetSectionHeaderRow, { marginTop: 16 }]}>
                      <MaterialCommunityIcons name="equalizer" size={18} color="#FFFFFF" />
                      <Text style={styles.presetSectionHeaderTitle}>
                        {getTranslation(appSettings.language, 'eqFactoryPresets')}
                      </Text>
                    </View>
                  </View>
                }
                renderItem={({ item }) => {
                  const isSelected = dsp.presetId === item.id;
                  return (
                    <TouchableOpacity
                      style={[
                        styles.presetItemRow,
                        isSelected && styles.presetItemRowActive,
                      ]}
                      onPress={() => handleSelectPreset(item)}
                    >
                      <View style={{ flex: 1 }}>
                        <Text
                          style={[
                            styles.presetItemName,
                            isSelected && styles.presetItemNameActive,
                          ]}
                        >
                          {item.name}
                        </Text>
                        <Text style={styles.presetItemDesc}>
                          {item.description}
                        </Text>
                      </View>
                      {isSelected && (
                        <Ionicons name="checkmark-circle" size={22} color="#FFFFFF" />
                      )}
                    </TouchableOpacity>
                  );
                }}
              />
            </View>
          </View>
        </Modal>

        {/* Search Modal (Recherche de son) */}
        <Modal
          visible={isSearchVisible}
          animationType="fade"
          transparent
          onRequestClose={() => setIsSearchVisible(false)}
        >
          <View
            style={[
              styles.searchModalOverlay,
              {
                // Marge système mesurée : la constante 60 px était devinée et
                // ne tombait juste sur aucun écran. En bas, rien n'était prévu.
                paddingTop: Platform.OS === 'web' ? 40 : insetPadding(insets, 'top', 12),
                paddingBottom: insetPadding(insets, 'bottom', 16),
              },
            ]}
          >
            <View style={styles.searchModalBox}>
              <View style={styles.searchBarRow}>
                <Ionicons name="search" size={22} color="#7D8A99" />
                <TextInput
                  placeholder={getTranslation(appSettings.language, 'searchPlaceholder')}
                  placeholderTextColor="#64748B"
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  style={styles.searchInput}
                  autoFocus
                />
                {searchQuery.length > 0 && (
                  <TouchableOpacity onPress={() => setSearchQuery('')}>
                    <Ionicons name="close-circle" size={20} color="#94A3B8" />
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  onPress={() => setIsSearchVisible(false)}
                  style={styles.searchCancelBtn}
                >
                  <Text style={styles.searchCancelText}>
                    {getTranslation(appSettings.language, 'searchClose')}
                  </Text>
                </TouchableOpacity>
              </View>

              <FlatList
                data={filteredTracks}
                keyExtractor={(item) => item.id}
                style={styles.searchResultsList}
                renderItem={({ item }) => (
                  <TouchableOpacity
                    style={styles.searchResultItem}
                    onPress={() => {
                      handleSelectTrack(item);
                      setIsSearchVisible(false);
                    }}
                  >
                    <Ionicons name="musical-note" size={20} color="#7D8A99" />
                    <View style={{ flex: 1, marginLeft: 12 }}>
                      <Text style={styles.searchResultTitle}>{item.title}</Text>
                      <Text style={styles.searchResultArtist}>
                        {item.artist} • {item.album}
                      </Text>
                    </View>
                    <Text style={styles.searchResultFormat}>
                      {item.format || 'FLAC'}
                    </Text>
                  </TouchableOpacity>
                )}
                ListEmptyComponent={
                  <View style={styles.searchEmptyBox}>
                    <Text style={styles.searchEmptyText}>
                      {getTranslation(appSettings.language, 'searchNoResults', undefined, { query: searchQuery })}
                    </Text>
                  </View>
                }
              />
            </View>
          </View>
        </Modal>

        {/* Library / Track List Modal */}
        <TrackListModal
          visible={isTrackListVisible}
          onClose={() => setIsTrackListVisible(false)}
          tracks={tracks}
          currentTrackId={currentTrack.id}
          onSelectTrack={handleSelectTrack}
          onAddTracks={handleAddTracks}
          onTrackAction={openTrackAction}
          language={appSettings.language}
        />

        {/* Settings Modal */}
        <SettingsModal
          visible={isSettingsVisible}
          onClose={() => setIsSettingsVisible(false)}
          onRescanLibrary={handleRescanLibrary}
          settings={appSettings}
          onUpdateSettings={handleUpdateSettings}
          tracks={tracks}
          onUpdateTracks={handleUpdateTracks}
        />

        {/* Song Context Menu (Éditer tags, Supprimer, Lire ensuite, Lire plus tard, Playlists) */}
        <SongActionModal
          visible={isActionModalVisible}
          track={activeActionTrack}
          playlists={playlists}
          currentPlaylistId={activeActionPlaylistId}
          onClose={() => {
            setIsActionModalVisible(false);
            setActiveActionTrack(null);
            setActiveActionPlaylistId(null);
          }}
          onPlayNext={handlePlayNext}
          onAddToQueue={handleAddToQueue}
          onAddToPlaylist={handleAddToPlaylist}
          onRemoveFromPlaylist={handleRemoveFromPlaylist}
          onCreatePlaylistWithTrack={handleCreatePlaylistWithTrack}
          onUpdateTrackTags={handleUpdateTrackTags}
          onDeleteTrack={handleDeleteTrack}
          onToggleFavorite={handleToggleFavorite}
          language={appSettings.language}
        />

        {/* Left Queue Drawer (Lire plus tard) */}
        <QueueDrawerModal
          visible={isQueueDrawerVisible}
          queue={queue}
          onClose={() => setIsQueueDrawerVisible(false)}
          onPlayQueuedTrack={handlePlayQueuedTrack}
          onRemoveFromQueue={handleRemoveFromQueue}
          onClearQueue={handleClearQueue}
          onMoveQueueItem={handleMoveQueueItem}
          language={appSettings.language}
        />

        {/* Sleep Timer Modal */}
        <Modal
          visible={isSleepTimerVisible}
          animationType="fade"
          transparent
          onRequestClose={() => setIsSleepTimerVisible(false)}
        >
          <View
            style={[
              styles.searchModalOverlay,
              {
                // Marge système mesurée : la constante 60 px était devinée et
                // ne tombait juste sur aucun écran. En bas, rien n'était prévu.
                paddingTop: Platform.OS === 'web' ? 40 : insetPadding(insets, 'top', 12),
                paddingBottom: insetPadding(insets, 'bottom', 16),
              },
            ]}
          >
            <View style={styles.searchModalBox}>
              <View style={styles.presetsModalHeader}>
                <Text style={styles.presetsModalTitle}>
                  {getTranslation(appSettings.language, 'sleepTimerTitle')}
                </Text>
                <TouchableOpacity onPress={() => setIsSleepTimerVisible(false)}>
                  <Ionicons name="close" size={24} color="#FFFFFF" />
                </TouchableOpacity>
              </View>
              <Text style={{ color: '#94A3B8', fontSize: 13, marginBottom: 14 }}>
                {getTranslation(appSettings.language, 'sleepTimerDesc')}
              </Text>
              {[15, 30, 45, 60].map((mins) => (
                <TouchableOpacity
                  key={mins}
                  style={[
                    styles.presetItemRow,
                    sleepTimerMinutes === mins && styles.presetItemRowActive,
                  ]}
                  onPress={() => {
                    setSleepTimerMinutes(mins);
                    setIsSleepTimerVisible(false);
                  }}
                >
                  <Text
                    style={[
                      styles.presetItemName,
                      sleepTimerMinutes === mins && styles.presetItemNameActive,
                    ]}
                  >
                    {mins} {getTranslation(appSettings.language, 'minutes')}
                  </Text>
                  {sleepTimerMinutes === mins && (
                    <Ionicons name="checkmark-circle" size={20} color="#FFFFFF" />
                  )}
                </TouchableOpacity>
              ))}
              {sleepTimerMinutes !== null && (
                <TouchableOpacity
                  style={[styles.presetItemRow, { marginTop: 10 }]}
                  onPress={() => {
                    setSleepTimerMinutes(null);
                    setIsSleepTimerVisible(false);
                  }}
                >
                  <Text style={[styles.presetItemName, { color: '#F87171' }]}>
                    {getTranslation(appSettings.language, 'sleepTimerDisable')}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        </Modal>

      </SafeAreaView>

      {/* Écran officiel de démarrage et chargement avec le logo MAS Player et mot Chargement */}
      {isAppLoadingVisible && (
        <AppLoadingScreen
          visible={isStartingUp}
          statusText={getTranslation(appSettings.language, 'loading')}
          onFinish={handleAppLoadingFinish}
        />
      )}
    </View>
  );
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class RootErrorBoundary extends React.Component<React.PropsWithChildren<{}>, ErrorBoundaryState> {
  constructor(props: React.PropsWithChildren<{}>) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('Fatal App Root Error:', error, errorInfo);
  }

  handleRestart = () => {
    this.setState({ hasError: false, error: null });
  };

  handleResetSession = async () => {
    try {
      await storageService.clearAllSessionData();
    } catch {}
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      return (
        <View style={styles.errorContainer}>
          <Ionicons name="warning-outline" size={48} color="#EF4444" style={{ marginBottom: 16 }} />
          <Text style={styles.errorTitle}>Erreur au démarrage</Text>
          <Text style={styles.errorMessage}>
            {this.state.error?.message || 'Une exception non gérée est survenue lors de l initialisation.'}
          </Text>
          <TouchableOpacity style={styles.errorBtn} onPress={this.handleRestart} activeOpacity={0.7}>
            <Text style={styles.errorBtnText}>Réessayer</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.errorBtn, styles.errorBtnSecondary]}
            onPress={this.handleResetSession}
            activeOpacity={0.7}
          >
            <Text style={[styles.errorBtnText, { color: '#EF4444' }]}>Réinitialiser la session</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <SafeAreaProvider>
      <RootErrorBoundary>
        <MainApp />
      </RootErrorBoundary>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  rootBackground: {
    flex: 1,
    backgroundColor: '#000000',
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  safeContainer: {
    flex: 1,
    backgroundColor: 'transparent',
    width: '100%',
    height: '100%',
    alignSelf: 'center',
    position: 'relative',
    zIndex: 10,
    elevation: 10,
  },
  appContainer: {
    flex: 1,
    backgroundColor: 'transparent',
    justifyContent: 'space-between',
    width: '100%',
    paddingBottom: Platform.OS === 'android' ? 12 : (Platform.OS === 'ios' ? 8 : 4),
    position: 'relative',
    zIndex: 10,
    elevation: 10,
  },
  topPlayerBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: Platform.OS === 'ios' ? 4 : 8,
    paddingBottom: 4,
    zIndex: 20,
    elevation: 20,
  },
  topBrandPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#0F1218',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#1E2530',
  },
  topBrandLogo: {
    width: 22,
    height: 22,
    borderRadius: 6,
  },
  topBrandTitle: {
    color: '#F3F4F6',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  topBrandVersionBadge: {
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.28)',
    marginLeft: 2,
  },
  topBrandVersionText: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  topPlayerIconBtn: {
    padding: 6,
    position: 'relative',
  },
  queueBadge: {
    position: 'absolute',
    top: 2,
    right: 0,
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    minWidth: 16,
    height: 16,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  queueBadgeText: {
    color: '#000000',
    fontSize: 10,
    fontWeight: '700',
  },
  topVisualizerBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#1E1D24',
    paddingHorizontal: 12,
    paddingVertical: 4.5,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#2D2B35',
  },
  topVisualizerBadgeText: {
    color: '#F3F4F6',
    fontSize: 11.5,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  topCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.1)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  trackInfoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(18, 16, 18, 0.86)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  trackAccentBar: {
    width: 3,
    alignSelf: 'stretch',
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
    marginRight: 12,
    shadowColor: '#FFFFFF',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.75,
    shadowRadius: 5,
  },
  trackCardMeta: {
    flex: 1,
    justifyContent: 'center',
    marginRight: 8,
  },
  specsBadge: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255, 255, 255, 0.07)',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginTop: 6,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.06)',
  },
  specsBadgeText: {
    color: 'rgba(255, 255, 255, 0.65)',
    fontSize: 10.5,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  trackCardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  cardActionCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  ratingActionsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 24,
    marginTop: -4,
    marginBottom: 10,
  },
  thumbsPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1E1D24',
    borderRadius: 20,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: '#2D2B35',
  },
  thumbBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  thumbsDivider: {
    width: 1,
    height: 16,
    backgroundColor: '#35333E',
  },
  songMoreBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#1E1D24',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#2D2B35',
  },
  centerStage: {
    flex: 1,
    width: '100%',
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'transparent',
    minHeight: 180,
    position: 'relative',
    overflow: 'hidden',
  },
  moreMenuFloatingBtn: {
    position: 'absolute',
    right: 18,
    bottom: 20,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#16191E',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 10,
  },
  // `sharpWaveContainer`, `zigzagPath` et `zigzagBar` vivaient ici : ils sont
  // passés dans `BeatLogo`, qui anime désormais le motif.
  metaSection: {
    paddingHorizontal: 20,
    marginBottom: 12,
  },
  titlePill: {
    alignSelf: 'flex-start',
    backgroundColor: '#16191E',
    paddingVertical: 5,
    paddingHorizontal: 12,
    borderRadius: 6,
    marginBottom: 6,
  },
  trackTitleText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  trackSubtitleText: {
    color: '#9EABB8',
    fontSize: 13,
    fontWeight: '400',
  },
  activePlaylistPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.35)',
    marginTop: 6,
  },
  activePlaylistPillText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    maxWidth: 240,
  },
  utilityPillsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    marginBottom: 14,
  },
  pillsSubgroup: {
    flexDirection: 'row',
    gap: 8,
  },
  utilityPill: {
    backgroundColor: 'rgba(22, 22, 26, 0.88)',
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
  },
  utilityPillActive: {
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  utilityPillShuffleActive: {
    backgroundColor: 'rgba(56, 98, 130, 0.38)',
    borderColor: 'rgba(120, 175, 220, 0.35)',
  },
  // `waveformContainer`, `waveBarsRow`, `waveBarTouchZone`, `waveBar` et
  // `transportOverlayRow` ont disparu : la barre vit dans `ProgressBar`, et les
  // boutons de transport ne sont plus en superposition (c'est ce qui les rendait
  // impossibles à distinguer de la zone de seek).
  transportRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    marginVertical: 8,
  },
  smallTransportBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#0A0C0F',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#1A1E24',
  },
  mediumTransportBtn: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: '#0A0C0F',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#1A1E24',
  },
  bigPlayRing: {
    width: 74,
    height: 74,
    borderRadius: 37,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 2,
    shadowColor: '#FFFFFF',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 10,
  },
  bigCentralPlayBtn: {
    width: 70,
    height: 70,
    borderRadius: 35,
    backgroundColor: '#0C0B0E',
    justifyContent: 'center',
    alignItems: 'center',
  },
  timeSpecsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    marginTop: 8,
    marginBottom: 10,
  },
  // `timeElapsedText`, `durationPill` et `durationPillText` supprimés : les deux
  // temps sont désormais affichés par `ProgressBar`, sous la barre.
  specsPill: {
    backgroundColor: '#12151A',
    paddingVertical: 3,
    paddingHorizontal: 10,
    borderRadius: 12,
  },
  specsPillText: {
    color: '#8A9AA8',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  miniPlayerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#000000',
    marginHorizontal: 12,
    marginBottom: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  miniCoverBox: {
    width: 38,
    height: 38,
    borderRadius: 6,
    backgroundColor: '#000000',
    justifyContent: 'center',
    alignItems: 'center',
  },
  miniCoverImg: {
    width: 38,
    height: 38,
    borderRadius: 6,
    backgroundColor: '#000000',
  },
  miniMetaBox: {
    flex: 1,
    marginLeft: 12,
  },
  miniTitleText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  miniArtistText: {
    color: 'rgba(255, 255, 255, 0.65)',
    fontSize: 11,
    marginTop: 1,
  },
  miniPlayBtn: {
    padding: 8,
  },
  bottomDock: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    backgroundColor: 'rgba(16, 15, 18, 0.94)',
    marginHorizontal: 14,
    marginBottom: 8,
    paddingVertical: 10,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    zIndex: 20,
    elevation: 20,
  },
  dockIconBtn: {
    padding: 8,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 10,
    position: 'relative',
  },
  dockActiveBar: {
    position: 'absolute',
    bottom: -4,
    width: 22,
    height: 2.5,
    borderRadius: 1.5,
    backgroundColor: '#FFFFFF',
    shadowColor: '#FFFFFF',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.85,
    shadowRadius: 5,
  },
  bulbGlowIcon: {
    textShadowColor: 'rgba(255, 255, 255, 0.45)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 6,
    ...(Platform.OS === 'web'
      ? ({
          filter: 'drop-shadow(0 0 3px rgba(255, 255, 255, 0.5))',
        } as any)
      : {}),
  },
  searchModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.85)',
    justifyContent: 'flex-start',
    // La marge haute était une constante devinée (60 px) : elle ne tombe juste
    // ni sur un statut bar de 24 px ni sur une encoche de 48, et sur un écran
    // plus bas la boîte passe sous l'horloge. Le web n'a pas de barre système —
    // il garde sa valeur propre.
    paddingTop: Platform.OS === 'web' ? 40 : undefined,
    paddingHorizontal: 16,
  },
  searchModalBox: {
    backgroundColor: '#12151B',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#222834',
    maxHeight: '80%',
  },
  searchBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1A1E26',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 14,
    paddingVertical: 4,
  },
  searchCancelBtn: {
    paddingLeft: 8,
  },
  searchCancelText: {
    color: '#8A9AA8',
    fontSize: 13,
    fontWeight: '600',
  },
  searchResultsList: {
    marginTop: 12,
  },
  searchResultItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#1A1E26',
  },
  searchResultTitle: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  searchResultArtist: {
    color: '#8A9AA8',
    fontSize: 12,
  },
  searchResultFormat: {
    color: '#7D8A99',
    fontSize: 11,
    fontWeight: '800',
  },
  searchEmptyBox: {
    paddingVertical: 30,
    alignItems: 'center',
  },
  searchEmptyText: {
    color: '#64748B',
    fontSize: 13,
  },
  presetsModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#222834',
  },
  presetsModalTitle: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  presetItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderRadius: 8,
    marginBottom: 6,
    backgroundColor: '#161922',
  },
  presetItemRowActive: {
    backgroundColor: '#202634',
    borderWidth: 1,
    borderColor: '#4C566A',
  },
  presetItemName: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  presetItemNameActive: {
    color: '#ECEFF4',
  },
  presetItemDesc: {
    color: '#8A9AA8',
    fontSize: 11,
    marginTop: 2,
  },
  presetSectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 8,
    paddingBottom: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#1F242D',
  },
  presetSectionHeaderTitle: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1,
  },
  presetEmptyBox: {
    backgroundColor: '#12151B',
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#1C222D',
    marginBottom: 8,
  },
  presetEmptyText: {
    color: '#64748B',
    fontSize: 12,
    lineHeight: 16,
  },
  presetDeleteBtn: {
    padding: 6,
    borderRadius: 6,
    backgroundColor: '#261418',
  },
  restoredToast: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 56 : 24,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(24, 24, 27, 0.95)',
    borderColor: '#FFFFFF',
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 20,
    zIndex: 9999,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 8,
  },
  restoredToastText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
  errorContainer: {
    flex: 1,
    backgroundColor: '#000000',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  errorTitle: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
    marginBottom: 8,
  },
  errorMessage: {
    color: '#94A3B8',
    fontSize: 13,
    textAlign: 'center',
    marginBottom: 24,
    lineHeight: 18,
  },
  errorBtn: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 12,
    marginBottom: 12,
    width: '80%',
    alignItems: 'center',
  },
  errorBtnSecondary: {
    backgroundColor: 'rgba(239, 68, 68, 0.15)',
    borderWidth: 1,
    borderColor: '#EF4444',
  },
  errorBtnText: {
    color: '#000000',
    fontSize: 14,
    fontWeight: '700',
  },
});
