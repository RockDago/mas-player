import React, { useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Animated,
  ActivityIndicator,
  Image,
  Platform,
} from 'react-native';
import { AnimeBackground } from './AnimeBackground';
import { useResponsive } from '../hooks/useResponsive';

interface AppLoadingScreenProps {
  visible: boolean;
  statusText?: string;
  onFinish?: () => void;
}

/**
 * Écran de chargement et démarrage officiel MAS Player.
 * Affiche le logo de l'application avec un halo néon pulsant,
 * le titre de l'application, l'indicateur de chargement et le mot "Chargement...".
 */
export const AppLoadingScreen: React.FC<AppLoadingScreenProps> = ({
  visible,
  statusText = 'Chargement...',
  onFinish,
}) => {
  const { width, isTablet, isDesktop, scaleFont } = useResponsive();
  const logoSize = isDesktop
    ? 160
    : isTablet
    ? 150
    : Math.min(136, Math.round(width * 0.34));
  const [isDismissed, setIsDismissed] = React.useState(false);
  const fadeAnim = useRef(new Animated.Value(1)).current;
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const hasFinishedRef = useRef(false);

  const safeFinish = () => {
    if (!hasFinishedRef.current) {
      hasFinishedRef.current = true;
      setIsDismissed(true);
      onFinishRef.current?.();
    }
  };

  // Chien de garde de secours absolu : ne jamais laisser l'utilisateur bloqué plus de 1.2s
  useEffect(() => {
    const safetyTimer = setTimeout(() => {
      safeFinish();
    }, 1200);
    return () => clearTimeout(safetyTimer);
  }, []);

  // Animation de pulsation du logo
  useEffect(() => {
    const pulseLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.04,
          duration: 1200,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 0.98,
          duration: 1200,
          useNativeDriver: true,
        }),
      ])
    );
    pulseLoop.start();

    return () => {
      pulseLoop.stop();
    };
  }, [pulseAnim]);

  // Fondu de sortie quand le chargement est terminé
  useEffect(() => {
    if (!visible) {
      const fallbackTimer = setTimeout(() => {
        safeFinish();
      }, 450);

      Animated.timing(fadeAnim, {
        toValue: 0,
        duration: 380,
        useNativeDriver: true,
      }).start(() => {
        clearTimeout(fallbackTimer);
        safeFinish();
      });

      return () => clearTimeout(fallbackTimer);
    } else {
      fadeAnim.setValue(1);
    }
  }, [visible]);

  if (isDismissed || hasFinishedRef.current) {
    return null;
  }

  return (
    <Animated.View
      style={[
        styles.container,
        {
          opacity: fadeAnim,
        },
      ]}
      pointerEvents={visible ? 'auto' : 'none'}
    >
      {/* Arrière-plan noir absolu */}
      <AnimeBackground
        backgroundStyle="oled"
        style={{ zIndex: 0 }}
      />

      <View style={styles.content}>
        {/* Blason animé */}
        <Animated.View
          style={[
            styles.logoWrapper,
            {
              width: logoSize,
              height: logoSize,
              borderRadius: logoSize / 2,
              transform: [{ scale: pulseAnim }],
            },
          ]}
        >
          <Image
            source={require('../../assets/mas_logo_circle.png')}
            style={styles.logoImage}
            resizeMode="cover"
          />
        </Animated.View>

        {/* Titre animé */}
        <View style={styles.titleContainer}>
          <Text style={[styles.appTitle, { fontSize: scaleFont(24) }]}>MAS PLAYER</Text>
        </View>

        {/* Section Chargement : Spinner monochrome + Statut */}
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color="#FFFFFF" style={styles.spinner} />
          <Text style={styles.loadingText}>{statusText}</Text>
        </View>

      </View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: '100%',
    height: '100%',
    backgroundColor: '#000000',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 99999,
    elevation: 99999,
  },
  content: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    zIndex: 10,
    elevation: 10,
  },
  logoWrapper: {
    overflow: 'hidden',
    backgroundColor: '#000000',
    borderWidth: 1.5,
    borderColor: 'rgba(255, 255, 255, 0.25)',
  },
  logoImage: {
    width: '100%',
    height: '100%',
  },
  titleContainer: {
    alignItems: 'center',
    marginTop: 22,
  },
  appTitle: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: 3,
    textShadowColor: 'rgba(255, 255, 255, 0.4)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 10,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 28,
    gap: 10,
    backgroundColor: 'rgba(10, 10, 12, 0.85)',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.22)',
  },
  spinner: {
    marginRight: 4,
  },
  loadingText: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  subtext: {
    color: '#94A3B8',
    fontSize: 11.5,
    marginTop: 14,
    textAlign: 'center',
    letterSpacing: 0.5,
    opacity: 0.85,
  },
});

export default AppLoadingScreen;
