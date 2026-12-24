package expo.modules.audiodsp

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.max
import kotlin.math.min

@UnstableApi
class AudioDSPProcessor : BaseAudioProcessor() {
  private data class Settings(
    val enabled: Boolean,
    val bands: List<Double>,
    val preamp: Double,
    val balance: Double,
    val stereoExpansion: Double,
    val limitEnabled: Boolean,
    val reverbEnabled: Boolean,
    val roomSize: Double,
    val damping: Double,
    val reverbMix: Double,
    val revision: Long
  )

  private data class Coefficients(
    val b0: Double,
    val b1: Double,
    val b2: Double,
    val a1: Double,
    val a2: Double
  )

  private class ChannelState {
    var z1 = 0.0
    var z2 = 0.0
  }

  private class DelayLine(val length: Int) {
    val buffer = DoubleArray(length)
    var index = 0

    fun processComb(input: Double, feedback: Double, damp: Double, store: DoubleArray, storeIndex: Int): Double {
      val output = buffer[index]
      store[storeIndex] = (output * (1.0 - damp)) + (store[storeIndex] * damp)
      buffer[index] = input + (store[storeIndex] * feedback)
      index = (index + 1) % length
      return output
    }

    fun processAllpass(input: Double): Double {
      val bufout = buffer[index]
      val output = -input + bufout
      buffer[index] = input + (bufout * 0.5)
      index = (index + 1) % length
      return output
    }
  }

  companion object {
    private val frequencies = doubleArrayOf(31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0)

    /**
     * Delai moyen des 4 peignes, en secondes (44,1 kHz : 1116, 1188, 1277, 1356).
     *
     * C'est ce delai qui commande la decroissance : `RT60 = -D·ln(1000)/ln(fb)`.
     * Doit entrer dans la conversion knob -> feedback, sinon le RT60 demande
     * n'est pas celui qu'on obtient. Doit rester egal a
     * `MASAudioDSPCombDelaySeconds` (MASAudioDSP.m) : `sync-check.cjs` echoue
     * si les deux plateformes divergent.
     */
    private const val COMB_DELAY_SECONDS = 0.0280

    /**
     * Normalisation appliquee au wet apres la somme des 4 peignes.
     *
     * Quatre peignes en parallele ont un gain de boucle qui diverge quand `fb`
     * approche 1 : sans cette division, le knob Room *ajoutait* du niveau au
     * lieu d'elargir la piece, et la queue ne redescendait jamais. 1/4 ramene
     * ce gain sous 0 dB pour toute la plage du knob. Equivalent a la
     * compensation de gain du Freeverb canonique, absente ici.
     */
    private const val COMB_NORMALIZATION = 0.25

    private val settings = AtomicReference(Settings(false, List(10) { 0.0 }, 0.0, 0.0, 0.0, false, false, 0.0, 0.0, 0.0, 0))

    fun update(
      enabled: Boolean, bands: List<Double>, preamp: Double,
      balance: Double, stereoExpansion: Double, limitEnabled: Boolean,
      reverbEnabled: Boolean, roomSize: Double, damping: Double, reverbMix: Double
    ) {
      val safeBands = List(10) { index ->
        bands.getOrNull(index)?.takeIf { it.isFinite() }?.coerceIn(-12.0, 12.0) ?: 0.0
      }
      val safePreamp = if (preamp.isFinite()) preamp.coerceIn(-6.0, 6.0) else 0.0
      val previous = settings.get()
      settings.set(Settings(
        enabled, safeBands, safePreamp,
        if (balance.isFinite()) balance.coerceIn(-1.0, 1.0) else 0.0,
        if (stereoExpansion.isFinite()) stereoExpansion.coerceIn(-1.0, 1.0) else 0.0,
        limitEnabled,
        reverbEnabled,
        if (roomSize.isFinite()) (roomSize.coerceIn(0.0, 100.0) / 100.0) else 0.0,
        if (damping.isFinite()) (damping.coerceIn(0.0, 100.0) / 100.0) else 0.0,
        if (reverbMix.isFinite()) (reverbMix.coerceIn(0.0, 100.0) / 100.0) else 0.0,
        previous.revision + 1
      ))
    }
  }

  private var sampleRate = 44100
  private var floatPcm = false
  private var channelCount = 0
  private var configuredRevision = -1L
  private var coefficients = emptyArray<Coefficients>()
  private var channelStates = emptyArray<Array<ChannelState>>()

  private var combsL = Array(4) { DelayLine(1) }
  private var combsR = Array(4) { DelayLine(1) }
  private var allpassesL = Array(2) { DelayLine(1) }
  private var allpassesR = Array(2) { DelayLine(1) }
  private var preDelayL = DelayLine(1)
  private var preDelayR = DelayLine(1)
  private var dampStateL = DoubleArray(4)
  private var dampStateR = DoubleArray(4)
  private var wasReverbEnabled = false

  // Filtre passe-haut 1er ordre sur le canal Side (basses centrees mono facon Atmos)
  private var sideHpLastX = 0.0
  private var sideHpLastY = 0.0
  private var sideHpCoeff = 0.98

  // Filtre passe-haut 1er ordre a l'entree de la reverb (evite le grave boueux)
  private var revHpLastXL = 0.0
  private var revHpLastYL = 0.0
  private var revHpLastXR = 0.0
  private var revHpLastYR = 0.0
  private var revHpCoeff = 0.97

  override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
    if (inputAudioFormat.encoding != C.ENCODING_PCM_FLOAT &&
      inputAudioFormat.encoding != C.ENCODING_PCM_16BIT
    ) {
      throw AudioProcessor.UnhandledAudioFormatException(inputAudioFormat)
    }
    sampleRate = inputAudioFormat.sampleRate
    channelCount = inputAudioFormat.channelCount
    floatPcm = inputAudioFormat.encoding == C.ENCODING_PCM_FLOAT
    channelStates = emptyArray()
    dampStateL.fill(0.0)
    dampStateR.fill(0.0)

    fun delay(samplesAt44100: Int) =
      DelayLine(max(1, (samplesAt44100 * (sampleRate / 44100.0)).roundToInt()))
    combsL = arrayOf(delay(1116), delay(1188), delay(1277), delay(1356))
    combsR = arrayOf(delay(1139), delay(1211), delay(1300), delay(1379))
    allpassesL = arrayOf(delay(225), delay(341))
    allpassesR = arrayOf(delay(248), delay(364))
    val preDelaySamples = max(1, (sampleRate * 0.012).roundToInt())
    preDelayL = DelayLine(preDelaySamples)
    preDelayR = DelayLine(preDelaySamples)

    val safeRate = max(8000.0, sampleRate.toDouble())
    sideHpCoeff = exp(-2.0 * PI * 150.0 / safeRate)
    revHpCoeff = exp(-2.0 * PI * 180.0 / safeRate)
    sideHpLastX = 0.0; sideHpLastY = 0.0
    revHpLastXL = 0.0; revHpLastYL = 0.0
    revHpLastXR = 0.0; revHpLastYR = 0.0
    wasReverbEnabled = false

    configuredRevision = -1L
    return inputAudioFormat
  }

  override fun queueInput(inputBuffer: ByteBuffer) {
    val currentSettings = settings.get()
    
    val hasEqProcessing = currentSettings.enabled && (currentSettings.preamp != 0.0 || currentSettings.bands.any { it != 0.0 })
    val hasProcessing = hasEqProcessing || 
                        currentSettings.balance != 0.0 || 
                        currentSettings.stereoExpansion != 0.0 || 
                        currentSettings.limitEnabled || 
                        currentSettings.reverbEnabled

    if (!hasProcessing) {
      val position = inputBuffer.position()
      val limit = inputBuffer.limit()
      val outputBuffer = replaceOutputBuffer(limit - position)
      outputBuffer.put(inputBuffer)
      outputBuffer.flip()
      return
    }

    if (configuredRevision != currentSettings.revision) {
      updateCoefficients(currentSettings.bands)
      if (channelStates.size != channelCount) {
        channelStates = Array(channelCount) { Array(10) { ChannelState() } }
      }
      configuredRevision = currentSettings.revision
    }

    val eqActive = currentSettings.enabled
    val linearPreamp = if (eqActive) 10.0.pow(currentSettings.preamp / 20.0) else 1.0
    val balL = if (currentSettings.balance < 0) 1.0 else (1.0 - currentSettings.balance)
    val balR = if (currentSettings.balance > 0) 1.0 else (1.0 + currentSettings.balance)
    val stereo = currentSettings.stereoExpansion
    val limit = currentSettings.limitEnabled
    val reverb = currentSettings.reverbEnabled
    if (reverb && !wasReverbEnabled) {
      for (c in 0 until 4) {
        combsL[c].buffer.fill(0.0); combsL[c].index = 0
        combsR[c].buffer.fill(0.0); combsR[c].index = 0
      }
      for (a in 0 until 2) {
        allpassesL[a].buffer.fill(0.0); allpassesL[a].index = 0
        allpassesR[a].buffer.fill(0.0); allpassesR[a].index = 0
      }
      preDelayL.buffer.fill(0.0); preDelayL.index = 0
      preDelayR.buffer.fill(0.0); preDelayR.index = 0
      dampStateL.fill(0.0)
      dampStateR.fill(0.0)
      revHpLastXL = 0.0; revHpLastYL = 0.0
      revHpLastXR = 0.0; revHpLastYR = 0.0
    }
    wasReverbEnabled = reverb
    // Loi de duree : le knob pilote un RT60 de 0,30 s a 4,00 s (cf.
    // `reverbRt60Seconds` dans src/constants/presets.ts, la meme loi que celle
    // affichee dans l'interface et appliquee par le moteur web).
    //
    // La version anterieure derivait le feedback directement du knob
    // (`roomSize * 0.28 + 0.7`), sans borner le RT60 obtenu : a fond la queue
    // mesurait 9,6 s.
    //
    // ⚠ Le RT60 d'un peigne n'est PAS `exp(-6,908/RT60)` : cela suppose une
    // boucle d'une seconde. Or un peigne de ce reseau mesure ~28 ms (1116 a
    // 1356 echantillons a 44,1 kHz), donc la boucle qui commande la decroissance
    // fait ~36 tours en 1 s. Sans le delai, room 100 % donnait fb = 0,963 et
    // un RT60 reel de 0,14 s au lieu de 4 s — le reverb etait inexistant.
    // D'ou COMB_DELAY_SECONDS dans la conversion : `fb = exp(-ln(1000)·D/RT60)`.
    val rt60 = 0.3 + (4.0 - 0.3) * currentSettings.roomSize.pow(1.6)
    val roomSize = min(0.98, exp(-ln(1000.0) * COMB_DELAY_SECONDS / max(0.01, rt60)))
    val damp = currentSettings.damping * 0.4
    val mix = currentSettings.reverbMix * 0.5

    val position = inputBuffer.position()
    val limitBuffer = inputBuffer.limit()
    val sampleBytes = if (floatPcm) 4 else 2
    val frameBytes = channelCount * sampleBytes
    val frameCount = (limitBuffer - position) / frameBytes

    val outputBuffer = replaceOutputBuffer(limitBuffer - position)
    outputBuffer.order(ByteOrder.nativeOrder())

    var offset = position
    for (i in 0 until frameCount) {
      var l = readSample(inputBuffer, offset) * linearPreamp
      var r = if (channelCount > 1) readSample(inputBuffer, offset + sampleBytes) * linearPreamp else l

      if (eqActive) {
        l = filterSample(0, l, currentSettings.bands)
        r = if (channelCount > 1) filterSample(1, r, currentSettings.bands) else l
      }

      if (stereo != 0.0 && channelCount > 1) {
        val m = (l + r) * 0.5
        val sRaw = (l - r) * 0.5
        // Preservation mono du grave (facon Dolby Atmos) : seul le haut du
        // spectre (> 150 Hz) est elargi afin de garder le kick/sub propre et centre.
        val s = if (stereo > 0.0) {
          val sHigh = sideHpCoeff * (sideHpLastY + sRaw - sideHpLastX)
          sideHpLastX = sRaw
          sideHpLastY = sHigh
          val sLow = sRaw - sHigh
          sLow + sHigh * (1.0 + stereo)
        } else {
          sRaw * (1.0 + stereo)
        }
        l = m + s
        r = m - s
      }

      if (channelCount > 1) {
        l *= balL
        r *= balR
      }

      if (reverb && channelCount > 1) {
        // Passe-haut ~180 Hz avant la reverb pour eviter un grave boueux
        val hpL = revHpCoeff * (revHpLastYL + l - revHpLastXL)
        revHpLastXL = l; revHpLastYL = hpL
        val hpR = revHpCoeff * (revHpLastYR + r - revHpLastXR)
        revHpLastXR = r; revHpLastYR = hpR

        // Pre-delai de 12 ms (parite web) : preserve la nettete des transitoires
        val pdL = preDelayL.buffer[preDelayL.index]
        preDelayL.buffer[preDelayL.index] = hpL
        preDelayL.index = (preDelayL.index + 1) % preDelayL.length
        val pdR = preDelayR.buffer[preDelayR.index]
        preDelayR.buffer[preDelayR.index] = hpR
        preDelayR.index = (preDelayR.index + 1) % preDelayR.length

        var outL = 0.0
        var outR = 0.0
        for (c in 0 until 4) {
          outL += combsL[c].processComb(pdL, roomSize, damp, dampStateL, c)
          outR += combsR[c].processComb(pdR, roomSize, damp, dampStateR, c)
        }
        // Normalisation du wet : voir COMB_NORMALIZATION. Elle borne le gain du
        // reseau de peignes, que la somme des 4 laissait diverger quand le
        // feedback montait.
        outL *= COMB_NORMALIZATION
        outR *= COMB_NORMALIZATION
        for (a in 0 until 2) {
          outL = allpassesL[a].processAllpass(outL)
          outR = allpassesR[a].processAllpass(outR)
        }
        l = (l * (1.0 - mix)) + (outL * mix)
        r = (r * (1.0 - mix)) + (outR * mix)
      }

      if (limit) {
        l = softLimit(l)
        r = softLimit(r)
      } else {
        l = if (l > 1.0) 1.0 else if (l < -1.0) -1.0 else l
        r = if (r > 1.0) 1.0 else if (r < -1.0) -1.0 else r
      }

      writeSample(outputBuffer, l)
      if (channelCount > 1) writeSample(outputBuffer, r)
      // Spatial processing acts on the front pair. Preserve each surround sample bit-for-bit.
      for (channel in 2 until channelCount) {
        val index = offset + channel * sampleBytes
        if (floatPcm) outputBuffer.putInt(inputBuffer.getInt(index))
        else outputBuffer.putShort(inputBuffer.getShort(index))
      }
      offset += frameBytes
    }

    inputBuffer.position(limitBuffer)
    outputBuffer.flip()
  }

  private fun readSample(buffer: ByteBuffer, offset: Int): Double =
    if (floatPcm) buffer.getFloat(offset).toDouble() else buffer.getShort(offset) / 32768.0

  private fun writeSample(buffer: ByteBuffer, value: Double) {
    if (floatPcm) buffer.putFloat(value.toFloat())
    else buffer.putShort((value * 32768.0).roundToInt().coerceIn(-32768, 32767).toShort())
  }

  private fun softLimit(sample: Double): Double {
    val threshold = 0.85
    val absX = kotlin.math.abs(sample)
    if (absX <= threshold) return sample
    val excess = absX - threshold
    val margin = 1.0 - threshold
    val compressed = threshold + margin * kotlin.math.tanh(excess / margin)
    return if (sample < 0.0) -compressed else compressed
  }

  private fun updateCoefficients(gains: List<Double>) {
    val rate = max(8000.0, sampleRate.toDouble())
    coefficients = Array(10) { index ->
      val frequency = min(frequencies[index], rate * 0.49)
      val gain = gains[index]
      val amplitude = 10.0.pow(gain / 40.0)
      val omega = 2.0 * PI * frequency / rate
      val alpha = sin(omega) / (2.0 * 1.41421356237)
      val cosine = cos(omega)
      val a0 = 1.0 + alpha / amplitude

      Coefficients(
        (1.0 + alpha * amplitude) / a0,
        (-2.0 * cosine) / a0,
        (1.0 - alpha * amplitude) / a0,
        (-2.0 * cosine) / a0,
        (1.0 - alpha / amplitude) / a0
      )
    }
  }

  private fun filterSample(channel: Int, sample: Double, gains: List<Double>): Double {
    var output = sample
    val states = channelStates[channel]
    for (i in 0 until 10) {
      val s = states[i]
      if (gains[i] == 0.0) {
        s.z1 = 0.0
        s.z2 = 0.0
        continue
      }
      val c = coefficients[i]
      val out = (c.b0 * output) + s.z1
      s.z1 = (c.b1 * output) - (c.a1 * out) + s.z2
      s.z2 = (c.b2 * output) - (c.a2 * out)
      output = out
    }
    return output
  }
}
