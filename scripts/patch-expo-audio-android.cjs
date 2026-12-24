const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Patch Android & iOS d'expo-audio — contrôles complets (Précédent, Pause/Play, Suivant)
 * dans la notification système et sur l'écran verrouillé pour TOUTES les versions d'Android (8 à 15)
 * et pour iOS (MPRemoteCommandCenter / NowPlaying).
 *
 * Ce patch est le câblage complet de l'événement `onRemoteCommand` :
 * `playerManager.subscribeRemoteCommands` s'y abonne pour piloter la file.
 * Installe aussi le traitement d'égaliseur PCM natif iOS et Android.
 */

console.log('[patch-expo-audio-android] Starting robust patch for transport controls (Android & iOS)...');

const expoAudioAndroidDir = path.resolve(__dirname, '../node_modules/expo-audio/android/src/main/java/expo/modules/audio');
const expoAudioIosDir = path.resolve(__dirname, '../node_modules/expo-audio/ios');

const controlsServicePath = path.join(expoAudioAndroidDir, 'service', 'AudioControlsService.kt');
const sessionCallbackPath = path.join(expoAudioAndroidDir, 'service', 'AudioMediaSessionCallback.kt');
const audioPlayerPath = path.join(expoAudioAndroidDir, 'AudioPlayer.kt');
const iosMediaControllerPath = path.join(expoAudioIosDir, 'MediaController.swift');

if (!fs.existsSync(controlsServicePath) || !fs.existsSync(sessionCallbackPath)) {
  console.warn('[patch-expo-audio-android] expo-audio Android service files not found — notification controls will be left untouched.');
}

// ── 1. Patch AudioControlsService.kt ─────────────────────────────────────────
const newControlsServiceContent = `package expo.modules.audio.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.media.AudioManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import androidx.annotation.OptIn
import androidx.core.app.NotificationCompat
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.MediaStyleNotificationHelper
import androidx.media3.session.SessionCommand
import expo.modules.audio.AudioLockScreenOptions
import expo.modules.audio.AudioPlayer
import expo.modules.audio.LockScreenPlayable
import expo.modules.audio.Metadata
import expo.modules.audio.getPlaybackServiceErrorMessage
import expo.modules.kotlin.AppContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.lang.ref.WeakReference
import java.net.URL

@OptIn(UnstableApi::class)
class AudioControlsService : MediaSessionService() {
  private lateinit var audioManager: AudioManager
  private val binder = AudioPlaybackServiceBinder(this)
  private var mediaSession: MediaSession? = null
  private var sessionMetadataPlayer: MetadataInjectingPlayer? = null
  private var currentMetadata: Metadata? = null
  private var currentPlayer: AudioPlayer? = null
  private var currentOptions: AudioLockScreenOptions? = null
  private val scope = CoroutineScope(Dispatchers.IO)
  private var currentArtworkUrl: URL? = null
  private var currentArtwork: Bitmap? = null
  private var artworkLoadJob: Job? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private val notificationId: Int = NOTIFICATION_ID

  private var weakContext: WeakReference<AppContext>? = null
  var appContext: AppContext?
    get() = weakContext?.get()
    set(value) {
      weakContext = value?.let { WeakReference(it) }
    }

  var playsInSilentMode: Boolean = true
  var playbackListener: Player.Listener? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    ensureForegroundNotification()

    val currentPlayerRef = currentPlayer?.ref
    val context = appContext
    if (currentPlayerRef == null || context == null) {
      return START_STICKY
    }

    context.mainQueue.launch {
      when (intent?.action) {
        ACTION_PLAY -> {
          if (shouldPlayInSilentMode()) {
            currentPlayerRef.play()
            currentPlayer?.notifyRemoteCommand("play")
          }
        }
        ACTION_PAUSE -> {
          currentPlayerRef.pause()
          currentPlayer?.notifyRemoteCommand("pause")
        }
        ACTION_TOGGLE -> {
          if (currentPlayerRef.isPlaying) {
            currentPlayerRef.pause()
            currentPlayer?.notifyRemoteCommand("pause")
          } else if (shouldPlayInSilentMode()) {
            currentPlayerRef.play()
            currentPlayer?.notifyRemoteCommand("play")
          }
        }
        ACTION_SEEK_FORWARD -> currentPlayerRef.seekTo(currentPlayerRef.currentPosition + SEEK_INTERVAL_MS)
        ACTION_SEEK_BACKWARD -> currentPlayerRef.seekTo(currentPlayerRef.currentPosition - SEEK_INTERVAL_MS)
        ACTION_NEXT -> currentPlayer?.notifyRemoteCommand("next")
        ACTION_PREVIOUS -> currentPlayer?.notifyRemoteCommand("previous")
      }
    }

    postOrStartForegroundNotification(startInForeground = currentPlayerRef.isPlaying)
    return START_STICKY
  }

  private fun ensureForegroundNotification() {
    val notification = buildNotification() ?: buildPlaceholderNotification()
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        startForeground(
          notificationId,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        )
      } else {
        startForeground(notificationId, notification)
      }
    } catch (e: Exception) {
      appContext?.jsLogger?.error(
        getPlaybackServiceErrorMessage("Failed to promote the expo-audio playback service to foreground"),
        e
      )
    }
  }

  private fun buildPlaceholderNotification(): Notification =
    NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(androidx.media3.session.R.drawable.media3_icon_circular_play)
      .setContentTitle("‎")
      .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setSilent(true)
      .setShowWhen(false)
      .build()

  override fun onCreate() {
    super.onCreate()
    activeService = this
    audioManager = getSystemService(AUDIO_SERVICE) as AudioManager
    val powerManager = getSystemService(Context.POWER_SERVICE) as? PowerManager
    wakeLock = powerManager?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MASPlayer:AudioPlaybackWakeLock")?.apply {
      setReferenceCounted(false)
    }
    createNotificationChannelIfNeeded()
  }

  fun AudioPlayer.notifyRemoteCommand(action: String, source: String? = null) {
    try {
      val payload = if (source != null) {
        mapOf("action" to action, "source" to source)
      } else {
        mapOf("action" to action)
      }
      emit("onRemoteCommand", payload)
    } catch (e: Exception) {
      appContext?.jsLogger?.error(
        getPlaybackServiceErrorMessage("Failed to forward remote command to JS"),
        e
      )
    }
  }

  fun notifyCurrentPlayerRemoteCommand(action: String, source: String? = null) {
    currentPlayer?.notifyRemoteCommand(action, source)
  }

  private fun shouldPlayInSilentMode(): Boolean {
    return playsInSilentMode || audioManager.ringerMode == AudioManager.RINGER_MODE_NORMAL
  }

  private fun createNotificationChannelIfNeeded() {
    val notificationManager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val existingChannel = notificationManager.getNotificationChannel(CHANNEL_ID)
      if (existingChannel == null) {
        val channel = NotificationChannel(
          CHANNEL_ID,
          "Audio Playback",
          NotificationManager.IMPORTANCE_LOW
        ).apply {
          description = "MAS Player Playback Controls"
          setShowBadge(false)
          lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        notificationManager.createNotificationChannel(channel)
      } else {
        existingChannel.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      }
    }
  }

  private fun buildContentIntent(): PendingIntent? {
    val appIntent = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    return PendingIntent.getActivity(
      this,
      0,
      appIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  private fun buildActionPendingIntent(action: String): PendingIntent {
    val intent = Intent(this, AudioControlsService::class.java).setAction(action)
    return PendingIntent.getService(
      this,
      action.hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  private fun buildNotification(): Notification? {
    val session = mediaSession ?: return null

    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(androidx.media3.session.R.drawable.media3_icon_circular_play)
      .setContentTitle(currentMetadata?.title?.takeIf { it.isNotBlank() } ?: "MAS Player")
      .setContentText(
        currentMetadata?.artist?.takeIf { it.isNotBlank() }
          ?: currentMetadata?.albumTitle?.takeIf { it.isNotBlank() }
          ?: "MAS Player"
      )
      .setSubText(currentMetadata?.albumTitle?.takeIf { it.isNotBlank() })
      .setLargeIcon(currentArtwork)
      .setContentIntent(buildContentIntent())
      .setAutoCancel(false)
      .setOngoing(session.player.isPlaying)
      .setShowWhen(false)
      .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setPriority(NotificationCompat.PRIORITY_MAX)

    val style = MediaStyleNotificationHelper.MediaStyle(session)
    val compactViewIndices = mutableListOf<Int>()
    var currentIndex = 0

    builder.addAction(
      NotificationCompat.Action(
        androidx.media3.session.R.drawable.media3_icon_skip_previous,
        "Previous",
        buildActionPendingIntent(ACTION_PREVIOUS)
      )
    )
    compactViewIndices.add(currentIndex)
    currentIndex++

    builder.addAction(
      NotificationCompat.Action(
        if (session.player.isPlaying) {
          androidx.media3.session.R.drawable.media3_icon_pause
        } else {
          androidx.media3.session.R.drawable.media3_icon_play
        },
        if (session.player.isPlaying) "Pause" else "Play",
        buildActionPendingIntent(if (session.player.isPlaying) ACTION_PAUSE else ACTION_PLAY)
      )
    )
    compactViewIndices.add(currentIndex)
    currentIndex++

    builder.addAction(
      NotificationCompat.Action(
        androidx.media3.session.R.drawable.media3_icon_skip_next,
        "Next",
        buildActionPendingIntent(ACTION_NEXT)
      )
    )
    compactViewIndices.add(currentIndex)
    currentIndex++

    style.setShowActionsInCompactView(*compactViewIndices.toIntArray())

    builder.setStyle(style)
    return builder.build()
  }

  private fun updateSessionCustomLayout(isPlaying: Boolean) {
    val session = mediaSession ?: return
    val mediaButtons = mutableListOf<CommandButton>()

    mediaButtons.add(
      CommandButton.Builder(CommandButton.ICON_SKIP_PREVIOUS)
        .setDisplayName("Previous")
        .setEnabled(true)
        .setSessionCommand(SessionCommand(ACTION_PREVIOUS, Bundle.EMPTY))
        .setSlots(CommandButton.SLOT_BACK)
        .build()
    )

    mediaButtons.add(
      CommandButton.Builder(if (isPlaying) CommandButton.ICON_PAUSE else CommandButton.ICON_PLAY)
        .setDisplayName(if (isPlaying) "Pause" else "Play")
        .setEnabled(true)
        .setPlayerCommand(Player.COMMAND_PLAY_PAUSE)
        .setSlots(CommandButton.SLOT_CENTRAL)
        .build()
    )

    mediaButtons.add(
      CommandButton.Builder(CommandButton.ICON_SKIP_NEXT)
        .setDisplayName("Next")
        .setEnabled(true)
        .setSessionCommand(SessionCommand(ACTION_NEXT, Bundle.EMPTY))
        .setSlots(CommandButton.SLOT_FORWARD)
        .build()
    )

    session.setCustomLayout(mediaButtons)
    session.setMediaButtonPreferences(mediaButtons)
  }

  private fun postOrStartForegroundNotification(startInForeground: Boolean) {
    if (startInForeground) {
      postOrStartForegroundNotificationNow(startInForeground = true)
      return
    }
    appContext?.let {
      it.mainQueue.launch {
        postOrStartForegroundNotificationNow(startInForeground = false)
      }
    } ?: postOrStartForegroundNotificationNow(startInForeground = false)
  }

  private fun updateWakeLock(isPlaying: Boolean) {
    try {
      if (isPlaying) {
        if (wakeLock?.isHeld != true) {
          wakeLock?.acquire(24 * 60 * 60 * 1000L)
        }
      } else {
        if (wakeLock?.isHeld == true) {
          wakeLock?.release()
        }
      }
    } catch (_: Exception) {}
  }

  private fun postOrStartForegroundNotificationNow(startInForeground: Boolean) {
    val notificationManager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
    val notification = buildNotification() ?: buildPlaceholderNotification()
    val isPlaying = mediaSession?.player?.isPlaying == true
    val hasPlayer = currentPlayer != null
    val shouldStartForeground = startInForeground || isPlaying || hasPlayer

    updateWakeLock(isPlaying)

    if (shouldStartForeground) {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          startForeground(
            notificationId,
            notification,
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
          )
        } else {
          startForeground(notificationId, notification)
        }
      } catch (e: Exception) {
        appContext?.jsLogger?.error(
          getPlaybackServiceErrorMessage("Failed to start the expo-audio foreground service for lock screen controls"),
          e
        )
        try {
          notificationManager.notify(notificationId, notification)
        } catch (_: Exception) {}
      }
    } else {
      notificationManager.notify(notificationId, notification)
    }
  }

  override fun onUpdateNotification(session: MediaSession, startInForegroundRequired: Boolean) {
    postOrStartForegroundNotification(startInForegroundRequired || session.player.isPlaying)
  }

  private fun resolveSessionPlayer(player: AudioPlayer, options: AudioLockScreenOptions?): Player {
    val isLive = options?.isLiveStream ?: player.isLive
    if (!isLive) {
      return player.ref
    }

    return object : ForwardingPlayer(player.ref) {
      override fun getAvailableCommands(): Player.Commands {
        return super.getAvailableCommands().buildUpon()
          .remove(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
          .build()
      }
    }
  }

  private fun setActivePlayerInternal(
    player: AudioPlayer?,
    metadata: Metadata? = null,
    options: AudioLockScreenOptions? = null
  ) {
    appContext?.mainQueue?.launch {
      val playbackListener = playbackListener ?: return@launch
      currentPlayer?.ref?.removeListener(playbackListener)
    }

    playbackListener = null
    currentPlayer?.isActiveForLockScreen = false
    // Do not hide notification here to keep foreground service alive

    currentPlayer = player
    currentMetadata = metadata
    currentOptions = options

    metadata?.artworkUrl?.let {
      loadArtworkFromUrl(it) { bitmap ->
        currentArtwork = bitmap
        postOrStartForegroundNotification(startInForeground = false)
      }
    }
    player?.isActiveForLockScreen = true

    if (player != null) {
      mediaSession?.release()
      sessionMetadataPlayer = null

      appContext?.mainQueue?.launch {
        val context = appContext?.reactContext ?: return@launch
        val sessionPlayer = MetadataInjectingPlayer(resolveSessionPlayer(player, options)).apply {
          updateMetadata(metadata)
        }
        val session = MediaSession.Builder(context, sessionPlayer)
          .setCallback(AudioMediaSessionCallback())
          .build()

        player.mediaSession.release()
        player.mediaSession = session

        addSession(session)
        mediaSession = session
        sessionMetadataPlayer = sessionPlayer

        updateSessionCustomLayout(player.ref.isPlaying)

        postOrStartForegroundNotification(startInForeground = true)

        addPlayerListener(player)

        postOrStartForegroundNotification(startInForeground = false)
      }
    } else {
      clearSessionInternal()
    }
  }

  private fun updateMetadataInternal(player: AudioPlayer, metadata: Metadata?) {
    if (player != currentPlayer || metadata == currentMetadata) {
      return
    }
    currentMetadata = metadata
    sessionMetadataPlayer?.updateMetadata(metadata)
    currentMetadata?.artworkUrl?.let {
      loadArtworkFromUrl(it) { bitmap ->
        currentArtwork = bitmap
        postOrStartForegroundNotification(startInForeground = false)
      }
    } ?: postOrStartForegroundNotification(startInForeground = false)
  }

  private fun clearSessionInternal() {
    val previousPlayer = currentPlayer
    previousPlayer?.isActiveForLockScreen = false
    removePlayerListener()
    currentPlayer = null
    currentMetadata = null
    mediaSession?.release()
    mediaSession = null
    sessionMetadataPlayer = null
    previousPlayer?.assignBasicMediaSession()
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? {
    return mediaSession
  }

  override fun onBind(intent: Intent?): IBinder {
    super.onBind(intent)
    return binder
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    val isPlaying = mediaSession?.player?.isPlaying == true
    if (!isPlaying) {
      stopSelf()
    }
  }

  fun setPlayableMetadata(playable: LockScreenPlayable, metadata: Metadata?) {
    val player = playable as? AudioPlayer ?: return
    updateMetadataInternal(player, metadata)
  }

  fun setPlayableOptions(
    playable: LockScreenPlayable,
    metadata: Metadata?,
    options: AudioLockScreenOptions?
  ) {
    val player = playable as? AudioPlayer ?: return
    setPlayerOptions(player, metadata, options)
  }

  fun unregisterPlayable() {
    clearSessionInternal()
  }

  fun setPlayerMetadata(player: AudioPlayer, metadata: Metadata?) {
    updateMetadataInternal(player, metadata)
  }

  fun setPlayerOptions(
    player: AudioPlayer,
    metadata: Metadata?,
    options: AudioLockScreenOptions?
  ) {
    if (player == currentPlayer) {
      currentMetadata = metadata
      currentOptions = options

      mediaSession?.release()
      sessionMetadataPlayer = null
      appContext?.mainQueue?.launch {
        val context = appContext?.reactContext ?: return@launch
        val sessionPlayer = MetadataInjectingPlayer(resolveSessionPlayer(player, options)).apply {
          updateMetadata(metadata)
        }
        val session = MediaSession.Builder(context, sessionPlayer)
          .setCallback(AudioMediaSessionCallback())
          .build()

        player.mediaSession.release()
        player.mediaSession = session

        addSession(session)
        mediaSession = session
        sessionMetadataPlayer = sessionPlayer

        updateSessionCustomLayout(player.ref.isPlaying)
        postOrStartForegroundNotification(startInForeground = false)
      }

      metadata?.artworkUrl?.let {
        loadArtworkFromUrl(it) { bitmap ->
          currentArtwork = bitmap
          postOrStartForegroundNotification(startInForeground = false)
        }
      }
    } else {
      setActivePlayerInternal(player, metadata, options)
    }
  }

  fun unregisterPlayer() {
    clearSessionInternal()
  }

  private fun loadArtworkFromUrl(url: URL, callback: (Bitmap?) -> Unit) {
    if (url != currentArtworkUrl) {
      currentArtworkUrl = url
      artworkLoadJob?.cancel()

      artworkLoadJob = scope.launch {
        try {
          val inputStream = url.openConnection().getInputStream()
          val bitmap = BitmapFactory.decodeStream(inputStream)

          if (isActive) {
            callback(bitmap)
          }
        } catch (e: Exception) {
          if (isActive) {
            callback(null)
          }
        }
      }
    }
  }

  private fun hideNotification() {
    val notificationManager: NotificationManager =
      getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    notificationManager.cancel(notificationId)
  }

  override fun onDestroy() {
    super.onDestroy()
    if (activeService == this) {
      activeService = null
    }
    if (wakeLock?.isHeld == true) {
      try { wakeLock?.release() } catch (_: Exception) {}
    }
    wakeLock = null

    artworkLoadJob?.cancel()
    artworkLoadJob = null
    scope.cancel()
    mediaSession?.release()
    mediaSession = null
    sessionMetadataPlayer = null
    currentPlayer = null
    currentMetadata = null
    currentOptions = null
    currentArtwork = null
    currentArtworkUrl = null
    removePlayerListener()
  }

  private fun addPlayerListener(player: AudioPlayer) {
    val listener = object : Player.Listener {
      override fun onIsPlayingChanged(isPlaying: Boolean) {
        updateSessionCustomLayout(isPlaying)
        postOrStartForegroundNotification(startInForeground = isPlaying)
      }

      override fun onPlaybackStateChanged(playbackState: Int) {
        postOrStartForegroundNotification(startInForeground = player.ref.isPlaying)
      }
    }
    playbackListener = listener
    player.ref.addListener(listener)
  }

  private fun removePlayerListener() {
    appContext?.mainQueue?.launch {
      val listener = playbackListener ?: return@launch
      currentPlayer?.ref?.removeListener(listener)
      playbackListener = null
    }
  }

  companion object {
    @Volatile
    var activeService: AudioControlsService? = null

    const val NOTIFICATION_ID = 4040
    private const val CHANNEL_ID = "expo_audio_channel"
    private const val ACTION_PLAY = "expo.modules.audio.action.PLAY"
    private const val ACTION_PAUSE = "expo.modules.audio.action.PAUSE"
    private const val ACTION_TOGGLE = "expo.modules.audio.action.TOGGLE"

    const val ACTION_SEEK_FORWARD = "expo.modules.audio.action.SEEK_FORWARD"
    const val ACTION_SEEK_BACKWARD = "expo.modules.audio.action.SEEK_BACKWARD"
    const val ACTION_NEXT = "expo.modules.audio.action.NEXT"
    const val ACTION_PREVIOUS = "expo.modules.audio.action.PREVIOUS"

    const val SEEK_INTERVAL_MS = 10000L
  }
}
`;

if (fs.existsSync(controlsServicePath)) {
  fs.writeFileSync(controlsServicePath, newControlsServiceContent, 'utf8');
  console.log('[patch-expo-audio-android] AudioControlsService.kt updated successfully.');
}

// ── 1bis. Patch AudioPlayer.kt (Wake Mode) ──────────────────────────────────
if (fs.existsSync(audioPlayerPath)) {
  let playerContent = fs.readFileSync(audioPlayerPath, 'utf8');
  if (!playerContent.includes('setWakeMode(C.WAKE_MODE_LOCAL)')) {
    playerContent = playerContent.replace(
      /(\.setAudioAttributes\([^\)]+\))/,
      `$1\n    .setWakeMode(C.WAKE_MODE_LOCAL)`
    );
    fs.writeFileSync(audioPlayerPath, playerContent, 'utf8');
    console.log('[patch-expo-audio-android] AudioPlayer.kt wake mode configured successfully.');
  }
}

// ── 2. Patch AudioMediaSessionCallback.kt ─────────────────────────────────────
const newSessionCallbackContent = `package expo.modules.audio.service

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import androidx.media3.common.Player
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

@OptIn(UnstableApi::class)
class AudioMediaSessionCallback : MediaSession.Callback {
  private val headsetClickHandler = Handler(Looper.getMainLooper())
  private var headsetClickCount = 0
  private var headsetClickRunnable: Runnable? = null

  companion object {
    private const val MULTI_CLICK_WINDOW_MS = 400L
  }

  private fun cancelPendingHeadsetClicks() {
    headsetClickRunnable?.let { headsetClickHandler.removeCallbacks(it) }
    headsetClickRunnable = null
    headsetClickCount = 0
  }

  private fun togglePlayPauseFromHeadset(session: MediaSession) {
    if (session.player.isPlaying) {
      session.player.pause()
      try {
        AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("pause", "headset")
      } catch (_: Exception) {}
    } else {
      session.player.play()
      try {
        AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("play", "headset")
      } catch (_: Exception) {}
    }
  }

  override fun onMediaButtonEvent(
    session: MediaSession,
    controllerInfo: MediaSession.ControllerInfo,
    intent: Intent
  ): Boolean {
    if (intent.action != Intent.ACTION_MEDIA_BUTTON) {
      return super.onMediaButtonEvent(session, controllerInfo, intent)
    }

    val keyEvent: KeyEvent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT, KeyEvent::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(Intent.EXTRA_KEY_EVENT)
    }
    if (keyEvent == null) {
      return super.onMediaButtonEvent(session, controllerInfo, intent)
    }

    val keyCode = keyEvent.keyCode
    val isHandledKey = keyCode == KeyEvent.KEYCODE_HEADSETHOOK ||
      keyCode == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE ||
      keyCode == KeyEvent.KEYCODE_MEDIA_PLAY ||
      keyCode == KeyEvent.KEYCODE_MEDIA_PAUSE ||
      keyCode == KeyEvent.KEYCODE_MEDIA_STOP ||
      keyCode == KeyEvent.KEYCODE_MEDIA_NEXT ||
      keyCode == KeyEvent.KEYCODE_MEDIA_PREVIOUS

    if (!isHandledKey) {
      return super.onMediaButtonEvent(session, controllerInfo, intent)
    }

    if (keyEvent.action != KeyEvent.ACTION_DOWN || keyEvent.repeatCount > 0) {
      return true
    }

    when (keyCode) {
      KeyEvent.KEYCODE_MEDIA_NEXT -> {
        cancelPendingHeadsetClicks()
        try {
          AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("next", "headset")
        } catch (_: Exception) {}
        return true
      }
      KeyEvent.KEYCODE_MEDIA_PREVIOUS -> {
        cancelPendingHeadsetClicks()
        try {
          AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("previous", "headset")
        } catch (_: Exception) {}
        return true
      }
      KeyEvent.KEYCODE_MEDIA_PLAY -> {
        cancelPendingHeadsetClicks()
        session.player.play()
        try {
          AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("play", "headset")
        } catch (_: Exception) {}
        return true
      }
      KeyEvent.KEYCODE_MEDIA_PAUSE,
      KeyEvent.KEYCODE_MEDIA_STOP -> {
        cancelPendingHeadsetClicks()
        session.player.pause()
        try {
          AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("pause", "headset")
        } catch (_: Exception) {}
        return true
      }
      KeyEvent.KEYCODE_HEADSETHOOK,
      KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
        headsetClickRunnable?.let { headsetClickHandler.removeCallbacks(it) }
        headsetClickCount += 1

        if (headsetClickCount >= 3) {
          headsetClickCount = 0
          headsetClickRunnable = null
          try {
            AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("previous", "headset")
          } catch (_: Exception) {}
          return true
        }

        val runnable = Runnable {
          val clicks = headsetClickCount
          headsetClickCount = 0
          headsetClickRunnable = null
          when (clicks) {
            1 -> togglePlayPauseFromHeadset(session)
            2 -> {
              try {
                AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("next", "headset")
              } catch (_: Exception) {}
            }
            else -> {
              try {
                AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("previous", "headset")
              } catch (_: Exception) {}
            }
          }
        }
        headsetClickRunnable = runnable
        headsetClickHandler.postDelayed(runnable, MULTI_CLICK_WINDOW_MS)
        return true
      }
    }

    return super.onMediaButtonEvent(session, controllerInfo, intent)
  }
  override fun onConnect(
    session: MediaSession,
    controller: MediaSession.ControllerInfo
  ): MediaSession.ConnectionResult {
    try {
      return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
        .setAvailablePlayerCommands(
          MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS.buildUpon()
            .add(Player.COMMAND_PLAY_PAUSE)
            .add(Player.COMMAND_SEEK_TO_NEXT)
            .add(Player.COMMAND_SEEK_TO_PREVIOUS)
            .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
            .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
            .add(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
            .add(Player.COMMAND_SEEK_FORWARD)
            .add(Player.COMMAND_SEEK_BACK)
            .build()
        )
        .setAvailableSessionCommands(
          MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS.buildUpon()
            .add(SessionCommand(AudioControlsService.ACTION_SEEK_BACKWARD, Bundle.EMPTY))
            .add(SessionCommand(AudioControlsService.ACTION_SEEK_FORWARD, Bundle.EMPTY))
            .add(SessionCommand(AudioControlsService.ACTION_PREVIOUS, Bundle.EMPTY))
            .add(SessionCommand(AudioControlsService.ACTION_NEXT, Bundle.EMPTY))
            .build()
        )
        .build()
    } catch (e: Exception) {
      return MediaSession.ConnectionResult.reject()
    }
  }

  override fun onCustomCommand(
    session: MediaSession,
    controller: MediaSession.ControllerInfo,
    command: SessionCommand,
    args: Bundle
  ): ListenableFuture<SessionResult> {
    when (command.customAction) {
      AudioControlsService.ACTION_SEEK_FORWARD -> {
        session.player.seekTo(session.player.currentPosition + AudioControlsService.SEEK_INTERVAL_MS)
        return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
      }
      AudioControlsService.ACTION_SEEK_BACKWARD -> {
        session.player.seekTo(session.player.currentPosition - AudioControlsService.SEEK_INTERVAL_MS)
        return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
      }
      AudioControlsService.ACTION_PREVIOUS -> {
        try {
          AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("previous")
        } catch (_: Exception) {}
        return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
      }
      AudioControlsService.ACTION_NEXT -> {
        try {
          AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("next")
        } catch (_: Exception) {}
        return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
      }
    }
    return super.onCustomCommand(session, controller, command, args)
  }

  override fun onPlayerCommandRequest(
    session: MediaSession,
    controller: MediaSession.ControllerInfo,
    playerCommand: Int
  ): Int {
    when (playerCommand) {
      Player.COMMAND_SEEK_TO_NEXT,
      Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> {
        try {
          AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("next")
        } catch (_: Exception) {}
        return MediaSession.ConnectionResult.RESULT_SUCCESS
      }
      Player.COMMAND_SEEK_TO_PREVIOUS,
      Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> {
        try {
          AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("previous")
        } catch (_: Exception) {}
        return MediaSession.ConnectionResult.RESULT_SUCCESS
      }
      Player.COMMAND_PLAY_PAUSE -> {
        if (session.player.isPlaying) {
          session.player.pause()
          try {
            AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("pause")
          } catch (_: Exception) {}
        } else {
          session.player.play()
          try {
            AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("play")
          } catch (_: Exception) {}
        }
        return MediaSession.ConnectionResult.RESULT_SUCCESS
      }
    }
    return super.onPlayerCommandRequest(session, controller, playerCommand)
  }
}
`;

if (fs.existsSync(sessionCallbackPath)) {
  fs.writeFileSync(sessionCallbackPath, newSessionCallbackContent, 'utf8');
  console.log('[patch-expo-audio-android] AudioMediaSessionCallback.kt updated successfully.');
}

// ── 2bis. Patch MetadataInjectingPlayer.kt (Next/Previous commands & SystemUI) ─
const metadataInjectingPlayerPath = path.join(expoAudioAndroidDir, 'service', 'MetadataInjectingPlayer.kt');
if (fs.existsSync(metadataInjectingPlayerPath)) {
  let metadataPlayer = fs.readFileSync(metadataInjectingPlayerPath, 'utf8');
  if (!metadataPlayer.includes('override fun getAvailableCommands(): Player.Commands')) {
    metadataPlayer = metadataPlayer.replace(
      '  override fun getMediaMetadata(): MediaMetadata {',
      `  override fun getAvailableCommands(): Player.Commands {
    return super.getAvailableCommands().buildUpon()
      .add(Player.COMMAND_SEEK_TO_NEXT)
      .add(Player.COMMAND_SEEK_TO_PREVIOUS)
      .add(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
      .add(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
      .build()
  }

  override fun seekToNext() {
    try {
      AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("next")
    } catch (_: Exception) {}
  }

  override fun seekToNextMediaItem() {
    seekToNext()
  }

  override fun seekToPrevious() {
    try {
      AudioControlsService.activeService?.notifyCurrentPlayerRemoteCommand("previous")
    } catch (_: Exception) {}
  }

  override fun seekToPreviousMediaItem() {
    seekToPrevious()
  }

  override fun getMediaMetadata(): MediaMetadata {`
    );
    fs.writeFileSync(metadataInjectingPlayerPath, metadataPlayer, 'utf8');
    console.log('[patch-expo-audio-android] MetadataInjectingPlayer.kt updated successfully.');
  }
}

// ── 3. Patch iOS MediaController.swift ────────────────────────────────────────
if (fs.existsSync(iosMediaControllerPath)) {
  let mediaController = fs.readFileSync(iosMediaControllerPath, 'utf8');

  // 3a. Support des pochettes locales (file://) dans loadArtworkFromURL
  if (!mediaController.includes('url.isFileURL')) {
    mediaController = mediaController.replace(
      /(private func loadArtworkFromURL\(url: URL, completion: @escaping \(MPMediaItemArtwork\?\) -> Void\) \{)/,
      `$1\n    if url.isFileURL {\n      DispatchQueue.global(qos: .userInitiated).async {\n        if let data = try? Data(contentsOf: url), let image = UIImage(data: data) {\n          let artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }\n          self.performOnMain { completion(artwork) }\n        } else {\n          self.performOnMain { completion(nil) }\n        }\n      }\n      return\n    }\n`
    );
  }

  // 3b. Ajout de la propagation des événements onRemoteCommand vers JS (expo-audio 58 activePlayable)
  if (mediaController.includes('activePlayable') && !mediaController.includes('(playable as? AudioPlayer)?.emit(event: "onRemoteCommand"')) {
    mediaController = mediaController.replace(
      /(let playTarget = remoteCommandCenter\.playCommand\.addTarget \{[\s\S]*?return \.success\s*\})/,
      (match) => match.replace(
        'return .success',
        '(playable as? AudioPlayer)?.emit(event: "onRemoteCommand", payload: ["action": "play"])\n      return .success'
      )
    );
    mediaController = mediaController.replace(
      /(let pauseTarget = remoteCommandCenter\.pauseCommand\.addTarget \{[\s\S]*?return \.success\s*\})/,
      (match) => match.replace(
        'return .success',
        '(playable as? AudioPlayer)?.emit(event: "onRemoteCommand", payload: ["action": "pause"])\n      return .success'
      )
    );
    mediaController = mediaController.replace(
      /(let togglePlayPauseTarget = remoteCommandCenter\.togglePlayPauseCommand\.addTarget \{[\s\S]*?return \.success\s*\})/,
      (match) => match
        .replace('playable.pause()', 'playable.pause()\n        (playable as? AudioPlayer)?.emit(event: "onRemoteCommand", payload: ["action": "pause"])')
        .replace(/(playable\.play\([^\r\n]+\))/, '$1\n        (playable as? AudioPlayer)?.emit(event: "onRemoteCommand", payload: ["action": "play"])')
    );
  }

  // 3c. S'assurer que disableRemoteCommands et enableRemoteCommands utilisent removeTarget(nil) et activent les commandes
  if (mediaController.includes('removeTarget(self)')) {
    mediaController = mediaController.replace(/removeTarget\(self\)/g, 'removeTarget(nil)');
  }

  if (!mediaController.includes('remoteCommandCenter.nextTrackCommand.isEnabled = true\n    remoteCommandCenter.previousTrackCommand.isEnabled = true\n    remoteCommandCenter.changePlaybackPositionCommand')) {
    mediaController = mediaController.replace(
      /(remoteCommandCenter\.togglePlayPauseCommand\.isEnabled = true\n)/,
      `$1    remoteCommandCenter.nextTrackCommand.isEnabled = true\n    remoteCommandCenter.previousTrackCommand.isEnabled = true\n`
    );
  }

  // 3d. Ajout de clearActivePlayer pour éviter qu'un ancien lecteur ne vide NowPlaying
  if (!mediaController.includes('clearActivePlayer(for player: AudioPlayer)')) {
    mediaController = mediaController.replace(
      /(func setActivePlayer\(_ player: AudioPlayer\?, options: LockScreenOptions\? = nil\) \{[\s\S]*?\n  \})/,
      `$1\n\n  func clearActivePlayer(for player: AudioPlayer) {\n    performOnMain {\n      if self.activePlayer?.id == player.id {\n        self.setActivePlayerOnMain(nil)\n      }\n    }\n  }`
    );
  }

  // 3e. Synchronisation précise de la minuterie / barre de progression iOS (seek + playbackRate + fallbacks titre)
  if (!mediaController.includes('preferredTimescale: 1000')) {
    mediaController = mediaController.replace(
      `      let seekTime = CMTime(seconds: event.positionTime, preferredTimescale: 1)\n      player.ref.seek(to: seekTime)`,
      `      let seekTime = CMTime(seconds: event.positionTime, preferredTimescale: 1000)\n      player.ref.seek(to: seekTime, toleranceBefore: .zero, toleranceAfter: .zero) { _ in\n        MediaController.shared.updateNowPlayingInfo(for: player)\n      }`
    );
  }
  if (!mediaController.includes('player.ref.seek(to: seekTime, toleranceBefore: .zero, toleranceAfter: .zero) { _ in\n        MediaController.shared.updateNowPlayingInfo(for: player)\n      }\n\n      return .success')) {
    mediaController = mediaController.replace(
      /player\.ref\.seek\(to: seekTime, toleranceBefore: \.zero, toleranceAfter: \.zero\)\n\n(\s*return \.success)/g,
      `player.ref.seek(to: seekTime, toleranceBefore: .zero, toleranceAfter: .zero) { _ in\n        MediaController.shared.updateNowPlayingInfo(for: player)\n      }\n\n$1`
    );
  }
  if (!mediaController.includes('player.duration.isFinite && player.duration > 0')) {
    mediaController = mediaController.replace(
      `      info[MPMediaItemPropertyPlaybackDuration] = player.duration\n      info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = player.currentTime\n    }\n    info[MPNowPlayingInfoPropertyPlaybackRate] = player.isPlaying ? player.ref.rate : 0.0`,
      `      if player.duration.isFinite && player.duration > 0 {\n        info[MPMediaItemPropertyPlaybackDuration] = player.duration\n      }\n      let elapsed = (player.currentTime.isFinite && player.currentTime >= 0) ? player.currentTime : 0.0\n      info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed\n    }\n    let activeRate = player.ref.rate > 0 ? player.ref.rate : Float(player.currentRate > 0 ? player.currentRate : 1.0)\n    info[MPNowPlayingInfoPropertyPlaybackRate] = player.isPlaying ? activeRate : 0.0`
    );
  }
  if (!mediaController.includes('title.isEmpty ? "MAS Player" : title')) {
    mediaController = mediaController.replace(
      `    if let title = metadata.title {\n      info[MPMediaItemPropertyTitle] = title\n    }\n    if let artist = metadata.artist {\n      info[MPMediaItemPropertyArtist] = artist\n    }`,
      `    if let title = metadata.title {\n      info[MPMediaItemPropertyTitle] = title.isEmpty ? "MAS Player" : title\n    } else {\n      info[MPMediaItemPropertyTitle] = "MAS Player"\n    }\n    if let artist = metadata.artist, !artist.isEmpty {\n      info[MPMediaItemPropertyArtist] = artist\n    } else if let album = metadata.albumTitle, !album.isEmpty {\n      info[MPMediaItemPropertyArtist] = album\n    } else {\n      info[MPMediaItemPropertyArtist] = "MAS Player"\n    }`
    );
  }

  fs.writeFileSync(iosMediaControllerPath, mediaController, 'utf8');
  console.log('[patch-expo-audio-android] iOS MediaController.swift updated successfully.');
}

// ── 4. Patch iOS AudioPlayer.swift (Background audio & NowPlaying CPU fix) ─────
const iosAudioPlayerPath = path.join(expoAudioIosDir, 'AudioPlayer.swift');
if (fs.existsSync(iosAudioPlayerPath)) {
  let audioPlayer = fs.readFileSync(iosAudioPlayerPath, 'utf8');

  // 4a. Remplacer setActivePlayer(nil) par clearActivePlayer(for: self)
  audioPlayer = audioPlayer.replace(
    /MediaController\.shared\.setActivePlayer\(nil\)/g,
    'MediaController.shared.clearActivePlayer(for: self)'
  );

  // 4b. Supprimer l'inondation XPC de NowPlaying à chaque tick du timeObserver (tous les 150ms)
  audioPlayer = audioPlayer.replace(
    /(\n\s*self\.emit\(event: AudioConstants\.playbackStatus, payload: arguments\)\n\n\s*)if isActiveForLockScreen \{\s*MediaController\.shared\.updateNowPlayingInfo\(for: self\)\s*\}/,
    '$1// NowPlaying update on periodic tick removed to prevent iOS background watchdog kill'
  );

  // 4c. Mettre à jour NowPlaying lors du pause()
  if (!audioPlayer.includes('func pause() {\n    ref.pause()\n    if isActiveForLockScreen')) {
    audioPlayer = audioPlayer.replace(
      /func pause\(\) \{\s*ref\.pause\(\)\s*\}/,
      `func pause() {\n    ref.pause()\n    if isActiveForLockScreen {\n      MediaController.shared.updateNowPlayingInfo(for: self)\n    }\n  }`
    );
  }

  // 4d. Mettre à jour NowPlaying lors de seekTo()
  if (!audioPlayer.includes('MediaController.shared.updateNowPlayingInfo(for: self)\n        }\n        continuation.resume()')) {
    audioPlayer = audioPlayer.replace(
      /("currentTime": self\.currentTime\s*\]\)\s*\n)(\s*\}\s*\n\s*continuation\.resume\(\))/,
      `$1          if self.isActiveForLockScreen {\n            MediaController.shared.updateNowPlayingInfo(for: self)\n          }\n$2`
    );
  }

  // 4e. Mettre à jour NowPlaying quand le statut devient readyToPlay
  if (!audioPlayer.includes('"isLoaded": true\n          ])\n          if self.isActiveForLockScreen')) {
    audioPlayer = audioPlayer.replace(
      /("isLoaded": true\s*\]\)\s*\n)(\s*if self\.isLooping \{)/,
      `$1          if self.isActiveForLockScreen {\n            MediaController.shared.updateNowPlayingInfo(for: self)\n          }\n$2`
    );
  }

  // 4e-bis. Mettre à jour NowPlaying sur transition réelle de timeControlStatus (playing/paused)
  if (!audioPlayer.includes('ref.publisher(for: \\.timeControlStatus)')) {
    audioPlayer = audioPlayer.replace(
      '  private func setupPublisher() {',
      `  private func setupPublisher() {
    ref.publisher(for: \\.timeControlStatus)
      .sink { [weak self] _ in
        guard let self else { return }
        if self.isActiveForLockScreen {
          MediaController.shared.updateNowPlayingInfo(for: self)
        }
      }
      .store(in: &cancellables)`
    );
  }

    // 4f. Throttling des événements périodiques de progression en arrière-plan (évite le Watchdog kill CPU iOS)
  if (!audioPlayer.includes('lastBackgroundStatusEmitTime')) {
    audioPlayer = audioPlayer.replace(
      'var keepAudioSessionActive = false',
      'var keepAudioSessionActive = false\n  private var lastBackgroundStatusEmitTime: TimeInterval = 0'
    );
    audioPlayer = audioPlayer.replace(
      /timeToken = ref\.addPeriodicTimeObserver\(forInterval: interval, queue: nil\) \{ \[weak self\] time in\s*guard let self else \{\s*return\s*\}\s*self\.updateStatus\(with: \[\s*"currentTime": time\.seconds\s*\]\)\s*\}/,
      `timeToken = ref.addPeriodicTimeObserver(forInterval: interval, queue: nil) { [weak self] time in
      guard let self else { return }
      #if os(iOS)
      if UIApplication.shared.applicationState != .active {
        let now = Date().timeIntervalSince1970
        if now - self.lastBackgroundStatusEmitTime < 1.0 {
          return
        }
        self.lastBackgroundStatusEmitTime = now
      }
      #endif
      self.updateStatus(with: [
        "currentTime": time.seconds
      ])
    }`
    );
  }

  // 4g. Détachement immédiat de sampleBufferCallback lors de la désactivation de l'échantillonnage
  if (!audioPlayer.includes('audioProcessor?.sampleBufferCallback = nil\n    }\n    updateAudioTap()')) {
    audioPlayer = audioPlayer.replace(
      'samplingEnabled = enabled\n    updateAudioTap()',
      'samplingEnabled = enabled\n    if !enabled {\n      audioProcessor?.sampleBufferCallback = nil\n    }\n    updateAudioTap()'
    );
  }

  // 4h. Support des boutons Next / Previous sur l'écran verrouillé iOS (LockScreenPlayable)
  if (!audioPlayer.includes('var supportsNextTrack: Bool')) {
    audioPlayer = audioPlayer.replace(
      /func setActiveForLockScreen\(_ active: Bool = true, metadata: Metadata\? = nil, options: LockScreenOptions\?\) \{/,
      `var supportsNextTrack: Bool {\n    true\n  }\n\n  var supportsPreviousTrack: Bool {\n    true\n  }\n\n  func nextTrack() {\n    self.emit(event: "onRemoteCommand", payload: ["action": "next"])\n  }\n\n  func previousTrack() {\n    self.emit(event: "onRemoteCommand", payload: ["action": "previous"])\n  }\n\n  func setActiveForLockScreen(_ active: Bool = true, metadata: Metadata? = nil, options: LockScreenOptions?) {`
    );
  }

  fs.writeFileSync(iosAudioPlayerPath, audioPlayer, 'utf8');
  console.log('[patch-expo-audio-android] iOS AudioPlayer.swift updated successfully.');
}

// ── 5. Patch iOS AudioModule.swift (Audio Session & LockScreen cleanup) ─────────
const iosAudioModulePath = path.join(expoAudioIosDir, 'AudioModule.swift');
if (fs.existsSync(iosAudioModulePath)) {
  let audioModule = fs.readFileSync(iosAudioModulePath, 'utf8');

  // 5a. clearLockScreenControls doit cibler le lecteur spécifique
  audioModule = audioModule.replace(
    /MediaController\.shared\.setActivePlayer\(nil\)/g,
    'MediaController.shared.clearActivePlayer(for: player)'
  );

  // 5b. Activer AVAudioSession lorsque playsInSilentMode est actif
  if (!audioModule.includes('if mode.playsInSilentMode {\n      try? session.setActive(true)\n    }')) {
    audioModule = audioModule.replace(
      /(try session\.setCategory\(category, options: sessionOptions\)\s*\n\s*\})/,
      `$1\n    if mode.playsInSilentMode {\n      try? session.setActive(true)\n    }`
    );
  }

  // 5c. Empêcher deactivateSession() si shouldPlayInBackground est actif
  if (!audioModule.includes('guard !shouldPlayInBackground else { return }')) {
    audioModule = audioModule.replace(
      /private func deactivateSession\(\) \{\s*Task \{/,
      `private func deactivateSession() {\n    guard !shouldPlayInBackground else { return }\n    Task {`
    );
  }

    // 5d. Reprise automatique sans exiger options.contains(.shouldResume) pour éviter la suspension après micro-interruption
  if (!audioModule.includes('// Auto resume uninterrupted on iOS interruption end\n      resumeInterruptedPlayers()')) {
    audioModule = audioModule.replace(
      /if options\.contains\(\.shouldResume\) \{\s*resumeInterruptedPlayers\(\)\s*\}/,
      `// Auto resume uninterrupted on iOS interruption end\n      resumeInterruptedPlayers()`
    );
  }

  fs.writeFileSync(iosAudioModulePath, audioModule, 'utf8');
  console.log('[patch-expo-audio-android] iOS AudioModule.swift updated successfully.');
}

require('./patch-expo-audio-equalizer.cjs');
require('./patch-expo-audio-volume.cjs');
