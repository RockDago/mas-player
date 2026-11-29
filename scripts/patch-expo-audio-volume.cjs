const fs = require('fs');
const path = require('path');

const audioRoot = path.resolve(__dirname, '../node_modules/expo-audio');
const androidModulePath = path.join(audioRoot, 'android/src/main/java/expo/modules/audio/AudioModule.kt');
const iosModulePath = path.join(audioRoot, 'ios/AudioModule.swift');

function patchAndroidVolume() {
  if (!fs.existsSync(androidModulePath)) {
    throw new Error(`[audio-volume] Missing Android AudioModule.kt: ${androidModulePath}`);
  }

  let content = fs.readFileSync(androidModulePath, 'utf8');

  // 1. Imports
  const importAnchor = 'import android.media.AudioManager';
  if (!content.includes(importAnchor)) {
    throw new Error('[audio-volume] Could not find AudioManager import in AudioModule.kt');
  }
  const requiredImports = [
    'import android.content.BroadcastReceiver',
    'import android.content.Intent',
    'import android.database.ContentObserver',
    'import android.os.Handler',
    'import android.os.Looper',
    'import android.provider.Settings',
  ];
  const missingImports = requiredImports.filter((imp) => !content.includes(imp));
  if (missingImports.length > 0) {
    content = content.replace(
      importAnchor,
      `${importAnchor}\n${missingImports.join('\n')}`
    );
  }

  // 2. Fields & helpers on AudioModule
  const classFieldAnchor = '  private var playsInSilentMode = true';
  if (!content.includes(classFieldAnchor)) {
    throw new Error('[audio-volume] Could not find playsInSilentMode field in AudioModule.kt');
  }
  if (!content.includes('private var lastEmittedSystemVolumeStep')) {
    content = content.replace(
      classFieldAnchor,
      `${classFieldAnchor}
  private var lastEmittedSystemVolumeStep: Int = -1
  private var systemVolumeObserver: ContentObserver? = null
  private var systemVolumeReceiver: BroadcastReceiver? = null

  private fun readSystemVolumePercent(): Double {
    if (!::audioManager.isInitialized) return 100.0
    val max = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
    if (max <= 0) return 100.0
    val current = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
    return ((current.toDouble() / max.toDouble()) * 100.0).coerceIn(0.0, 100.0)
  }

  private fun emitSystemVolumeIfChanged() {
    if (!::audioManager.isInitialized) return
    val max = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
    if (max <= 0) return
    val current = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
    if (current == lastEmittedSystemVolumeStep) return
    lastEmittedSystemVolumeStep = current
    val percent = ((current.toDouble() / max.toDouble()) * 100.0).coerceIn(0.0, 100.0)
    try {
      sendEvent("onSystemVolumeChange", mapOf("volume" to percent))
    } catch (_: Throwable) {}
  }`
    );
  }

  // 3. Events declaration
  const nameAnchor = '    Name("ExpoAudio")';
  if (!content.includes(nameAnchor)) {
    throw new Error('[audio-volume] Could not find Name("ExpoAudio") in AudioModule.kt');
  }
  if (!content.includes('Events("onSystemVolumeChange")')) {
    content = content.replace(
      nameAnchor,
      `${nameAnchor}\n\n    Events("onSystemVolumeChange")`
    );
  }

  // 4. OnCreate registration
  const onCreateAnchor = 'context.registerReceiver(ringerModeReceiver, IntentFilter(AudioManager.RINGER_MODE_CHANGED_ACTION))';
  if (!content.includes(onCreateAnchor)) {
    throw new Error('[audio-volume] Could not find OnCreate ringerModeReceiver in AudioModule.kt');
  }
  if (!content.includes('systemVolumeObserver = object : ContentObserver')) {
    content = content.replace(
      onCreateAnchor,
      `${onCreateAnchor}
      lastEmittedSystemVolumeStep = audioManager.getStreamVolume(AudioManager.STREAM_MUSIC)
      val volumeObserver = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) {
          super.onChange(selfChange)
          emitSystemVolumeIfChanged()
        }
      }
      systemVolumeObserver = volumeObserver
      context.contentResolver.registerContentObserver(
        Settings.System.CONTENT_URI,
        true,
        volumeObserver
      )
      val volumeReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
          if (intent?.action == "android.media.VOLUME_CHANGED_ACTION") {
            val streamType = intent.getIntExtra("android.media.EXTRA_VOLUME_STREAM_TYPE", -1)
            if (streamType == -1 || streamType == AudioManager.STREAM_MUSIC) {
              emitSystemVolumeIfChanged()
            }
          }
        }
      }
      systemVolumeReceiver = volumeReceiver
      ContextCompat.registerReceiver(
        context,
        volumeReceiver,
        IntentFilter("android.media.VOLUME_CHANGED_ACTION"),
        ContextCompat.RECEIVER_EXPORTED
      )`
    );
  }

  // 5. OnDestroy cleanup
  const onDestroyAnchor = 'context.unregisterReceiver(ringerModeReceiver)';
  if (!content.includes(onDestroyAnchor)) {
    throw new Error('[audio-volume] Could not find OnDestroy ringerModeReceiver in AudioModule.kt');
  }
  if (!content.includes('systemVolumeObserver?.let')) {
    content = content.replace(
      onDestroyAnchor,
      `${onDestroyAnchor}
      systemVolumeObserver?.let {
        try {
          context.contentResolver.unregisterContentObserver(it)
        } catch (_: Throwable) {}
      }
      systemVolumeObserver = null
      systemVolumeReceiver?.let {
        try {
          context.unregisterReceiver(it)
        } catch (_: Throwable) {}
      }
      systemVolumeReceiver = null`
    );
  }

  // 6. Module functions getSystemVolume / setSystemVolume
  const fnAnchor = '    AsyncFunction("setAudioModeAsync")';
  if (!content.includes(fnAnchor)) {
    throw new Error('[audio-volume] Could not find setAudioModeAsync in AudioModule.kt');
  }
  if (!content.includes('Function("getSystemVolume")')) {
    content = content.replace(
      fnAnchor,
      `    Function("getSystemVolume") { ->
      readSystemVolumePercent()
    }

    Function("setSystemVolume") { volumePercent: Double ->
      if (!::audioManager.isInitialized) return@Function
      val max = audioManager.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
      if (max <= 0) return@Function
      val clamped = volumePercent.coerceIn(0.0, 100.0)
      val targetStep = Math.round((clamped / 100.0) * max).toInt().coerceIn(0, max)
      lastEmittedSystemVolumeStep = targetStep
      audioManager.setStreamVolume(AudioManager.STREAM_MUSIC, targetStep, 0)
    }

${fnAnchor}`
    );
  }

  fs.writeFileSync(androidModulePath, content, 'utf8');
}

function patchIosVolume() {
  if (!fs.existsSync(iosModulePath)) {
    throw new Error(`[audio-volume] Missing iOS AudioModule.swift: ${iosModulePath}`);
  }

  let content = fs.readFileSync(iosModulePath, 'utf8');

  // 1. Imports
  const importAnchor = 'import ExpoModulesCore';
  if (!content.includes(importAnchor)) {
    throw new Error('[audio-volume] Could not find ExpoModulesCore import in AudioModule.swift');
  }
  if (!content.includes('import MediaPlayer')) {
    content = content.replace(
      importAnchor,
      `${importAnchor}\nimport AVFoundation\nimport MediaPlayer\n#if os(iOS)\nimport UIKit\n#endif`
    );
  }

  // 2. Properties on AudioModule
  const propAnchor = '  private var lastConfiguredMode: AudioMode?';
  if (!content.includes(propAnchor)) {
    throw new Error('[audio-volume] Could not find lastConfiguredMode in AudioModule.swift');
  }
  if (!content.includes('private var volumeObservation: NSKeyValueObservation?')) {
    content = content.replace(
      propAnchor,
      `${propAnchor}
  #if os(iOS)
  private var volumeObservation: NSKeyValueObservation?
  private lazy var systemVolumeView: MPVolumeView = {
    let view = MPVolumeView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
    view.showsVolumeSlider = true
    view.alpha = 0.0001
    view.isUserInteractionEnabled = false
    view.clipsToBounds = true
    return view
  }()
  #endif`
    );
  } else {
    content = content.replace(
      /private lazy var systemVolumeView: MPVolumeView = \{[\s\S]*?\}\(\)/,
      `private lazy var systemVolumeView: MPVolumeView = {
    let view = MPVolumeView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
    view.showsVolumeSlider = true
    view.alpha = 0.0001
    view.isUserInteractionEnabled = false
    view.clipsToBounds = true
    return view
  }()`
    );
  }

  // 3. Events declaration
  const nameAnchor = '    Name("ExpoAudio")';
  if (!content.includes(nameAnchor)) {
    throw new Error('[audio-volume] Could not find Name("ExpoAudio") in AudioModule.swift');
  }
  if (!content.includes('Events("onSystemVolumeChange")')) {
    content = content.replace(
      nameAnchor,
      `${nameAnchor}\n\n    Events("onSystemVolumeChange")`
    );
  }

  // 4. OnCreate KVO observation
  const onCreateAnchor = '      setupInterruptionHandling()';
  if (!content.includes(onCreateAnchor)) {
    throw new Error('[audio-volume] Could not find setupInterruptionHandling() in AudioModule.swift');
  }
  if (!content.includes('session.observe(\\.outputVolume')) {
    content = content.replace(
      onCreateAnchor,
      `${onCreateAnchor}
      #if os(iOS)
      let session = AVAudioSession.sharedInstance()
      self.volumeObservation = session.observe(\\.outputVolume, options: [.new]) { [weak self] session, _ in
        let percent = min(100.0, max(0.0, Double(session.outputVolume) * 100.0))
        DispatchQueue.main.async {
          self?.sendEvent("onSystemVolumeChange", ["volume": percent])
        }
      }
      #endif`
    );
  }

  // 5. OnDestroy cleanup
  const onDestroyAnchor = '      NotificationCenter.default.removeObserver(self)';
  if (!content.includes(onDestroyAnchor)) {
    throw new Error('[audio-volume] Could not find OnDestroy NotificationCenter cleanup in AudioModule.swift');
  }
  if (!content.includes('volumeObservation?.invalidate()')) {
    content = content.replace(
      onDestroyAnchor,
      `${onDestroyAnchor}
      #if os(iOS)
      volumeObservation?.invalidate()
      volumeObservation = nil
      #endif`
    );
  }

  // 6. Module functions getSystemVolume / setSystemVolume
  const fnAnchor = '    AsyncFunction("setAudioModeAsync")';
  if (!content.includes(fnAnchor)) {
    throw new Error('[audio-volume] Could not find setAudioModeAsync in AudioModule.swift');
  }
  const iosSetSystemVolumeBlock = `    Function("setSystemVolume") { (volumePercent: Double) in
      #if os(iOS)
      let clamped = Float(max(0.0, min(100.0, volumePercent)) / 100.0)
      DispatchQueue.main.async {
        let wasAttached = self.systemVolumeView.superview != nil
        if !wasAttached {
          let activeScene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first(where: { $0.activationState == .foregroundActive })
            ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
          if let window = activeScene?.windows.first(where: { $0.isKeyWindow }) ?? activeScene?.windows.first {
            window.addSubview(self.systemVolumeView)
            self.systemVolumeView.layoutIfNeeded()
          }
        }
        let applyValue = {
          if let slider = self.systemVolumeView.subviews.first(where: { $0 is UISlider }) as? UISlider {
            slider.setValue(clamped, animated: false)
            slider.sendActions(for: .valueChanged)
          }
        }
        if wasAttached {
          applyValue()
        } else {
          DispatchQueue.main.async {
            applyValue()
          }
        }
      }
      #endif
    }`;

  if (!content.includes('Function("getSystemVolume")')) {
    content = content.replace(
      fnAnchor,
      `    Function("getSystemVolume") { () -> Double in
      #if os(iOS)
      return min(100.0, max(0.0, Double(AVAudioSession.sharedInstance().outputVolume) * 100.0))
      #else
      return 100.0
      #endif
    }

${iosSetSystemVolumeBlock}

${fnAnchor}`
    );
  } else {
    content = content.replace(
      /    Function\("setSystemVolume"\) \{ \(volumePercent: Double\) in[\s\S]*?\n    \}/,
      iosSetSystemVolumeBlock
    );
  }

  fs.writeFileSync(iosModulePath, content, 'utf8');
}

patchAndroidVolume();
patchIosVolume();
console.log('[audio-volume] Native Android and iOS system volume sync installed.');
