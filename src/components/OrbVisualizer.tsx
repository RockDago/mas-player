import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { GLView, ExpoWebGLRenderingContext } from 'expo-gl';
import Svg, { Defs, LinearGradient as SvgLinearGradient, Stop, Text as SvgText } from 'react-native-svg';
import { beatStore } from '../services/beatStore';
import { Track } from '../types/audio';

export interface OrbVisualizerProps {
  track?: Track | null;
  isActive?: boolean;
  hasTrack?: boolean;
  spectrumReactive?: 'low' | 'normal' | 'ultra';
  height?: number;
}

const REACTIVITY_GAIN = {
  low: 0.65,
  normal: 1.0,
  ultra: 1.5,
} as const;

const NUM_BARS = 64;
const BIN_PACK_COUNT = 16; // 16 vec4 = 64 spectral bars (GLES 2.0 safe)

const UNIFORM_NAMES = [
  'uRes',
  'uTime',
  'uEnergy',
  'uBass',
  'uMid',
  'uHigh',
  'uPulse',
  'uDrift',
  'uBins',
] as const;

const VERTEX_SHADER = `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Clean Monochrome Radial Pill Visualizer (uniform rounded bars, crisp ring, clear gap)
const FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 uRes;
uniform float uTime;
uniform float uEnergy;
uniform float uBass;
uniform float uMid;
uniform float uHigh;
uniform float uPulse;
uniform float uDrift;
uniform vec4 uBins[16];

#define PI 3.14159265359
#define TAU 6.28318530718
#define BARS 60.0

float readBin(int idx) {
  int i = idx < 0 ? 0 : (idx > 63 ? 63 : idx);
  int vIdx = i / 4;
  int cIdx = i - vIdx * 4;
  vec4 v = vec4(0.0);
  for (int k = 0; k < 16; k++) {
    if (k == vIdx) v = uBins[k];
  }
  if (cIdx == 0) return v.x;
  if (cIdx == 1) return v.y;
  if (cIdx == 2) return v.z;
  return v.w;
}

float sampleBinMirrored(float normAngle) {
  float sym = abs(normAngle * 2.0 - 1.0);
  float fIdx = sym * 63.0;
  int i0 = int(floor(fIdx));
  int i1 = i0 + 1;
  if (i1 > 63) i1 = 63;
  float frac = fract(fIdx);
  return mix(readBin(i0), readBin(i1), frac);
}

void main() {
  vec2 minRes = vec2(min(uRes.x, uRes.y));
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / minRes;
  float r = length(p);
  float px = 1.0 / minRes.x;
  float angle = atan(p.y, p.x);

  // Subtle slow angular drift while playing (0 rad at bottom)
  float normA = fract((angle + PI * 0.5 - uDrift) / TAU);

  // Balanced proportions: crisp inner ring, clear dark gap, well-contained outer reach
  float baseRadius = 0.180 + uBass * 0.012 + uPulse * 0.006;
  float barInnerR = baseRadius + 0.030;
  float minBarLen = 0.022;
  float maxBarLen = 0.195;

  // Strictly monochrome (uncolored) pure white / neutral silver / soft gray palette
  vec3 colWhite  = vec3(1.00, 1.00, 1.00);
  vec3 colSilver = vec3(0.84, 0.84, 0.84);
  vec3 colMuted  = vec3(0.58, 0.58, 0.58);

  vec3 col = vec3(0.0);
  float alpha = 0.0;

  // 1. 60 uniform rounded capsule (pill) radial bars with clean 50/50 spacing
  float sector = normA * BARS;
  float binIndex = floor(sector);
  float binCenterNorm = (binIndex + 0.5) / BARS;
  float barAngle = binCenterNorm * TAU - PI * 0.5 + uDrift;

  float binVal = sampleBinMirrored(binCenterNorm);
  float shapedBin = pow(clamp(binVal * 1.40, 0.0, 1.0), 0.88);
  float barLen = minBarLen + shapedBin * maxBarLen;

  // Exact point-to-segment SDF for uniform-width pills with semicircular rounded caps
  vec2 dir = vec2(cos(barAngle), sin(barAngle));
  vec2 segA = dir * barInnerR;
  vec2 segB = dir * (barInnerR + barLen);
  vec2 pa = p - segA;
  vec2 ba = segB - segA;
  float proj = clamp(dot(pa, ba) / max(0.00001, dot(ba, ba)), 0.0, 1.0);
  float segDist = length(pa - ba * proj);

  float halfWidth = 0.0054;
  float capsuleMask = 1.0 - smoothstep(halfWidth - px * 0.9, halfWidth + px * 0.9, segDist);

  // Subtle tight halo right around each pill (keeps gaps clean and dark, no foggy bloom)
  float barHalo = exp(-max(0.0, segDist - halfWidth) * 145.0) * (0.09 + 0.16 * shapedBin);
  col += colWhite * barHalo;
  alpha = max(alpha, barHalo * 0.65);

  if (capsuleMask > 0.001) {
    // Clean neutral luminance gradient along bar length (muted root -> bright tip)
    vec3 barCol = mix(colMuted, colSilver, smoothstep(0.0, 0.55, proj));
    barCol = mix(barCol, colWhite, smoothstep(0.45, 1.0, proj));
    float lum = 0.72 + 0.28 * shapedBin + 0.10 * uPulse;
    col = mix(col, clamp(barCol * lum, 0.0, 1.0), capsuleMask);
    alpha = max(alpha, capsuleMask * (0.78 + 0.22 * shapedBin));
  }

  // 2. Clean dark central disc behind the MAS wordmark
  float discMask = 1.0 - smoothstep(baseRadius - px * 1.1, baseRadius + px * 1.1, r);
  if (discMask > 0.001) {
    float innerShade = 1.0 - smoothstep(0.0, baseRadius, r);
    vec3 discCol = vec3(0.025, 0.025, 0.027) + vec3(0.015, 0.015, 0.016) * innerShade;
    col = mix(col, discCol, discMask);
    alpha = max(alpha, discMask * 0.94);
  }

  // 3. Crisp thin glowing inner circle ring (tight halo, sharp core)
  float ringDist = abs(r - baseRadius);
  float ringCore = 1.0 - smoothstep(0.0018 - px * 0.5, 0.0028 + px * 0.8, ringDist);
  float ringHalo = exp(-ringDist * 62.0) * (0.24 + uEnergy * 0.16 + uPulse * 0.14);
  col += colWhite * ringHalo;
  alpha = max(alpha, ringHalo * 0.75);
  vec3 ringCol = mix(colSilver, colWhite, 0.65 + 0.35 * clamp(uEnergy + uPulse, 0.0, 1.0));
  col = mix(col, ringCol, ringCore);
  alpha = max(alpha, ringCore * 0.96);

  // Smooth circular edge fade so nothing ever clips rectangularly
  float uvFade = 1.0 - smoothstep(0.45, 0.495, r);
  col *= uvFade;
  alpha *= uvFade;

  alpha = clamp(alpha, 0.0, 1.0);
  col = clamp(col, 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

interface GLState {
  gl: WebGLRenderingContext | ExpoWebGLRenderingContext;
  program: WebGLProgram;
  buffer: WebGLBuffer;
  uniforms: Record<string, WebGLUniformLocation | null>;
  isNative: boolean;
}

function initGLProgram(
  gl: WebGLRenderingContext | ExpoWebGLRenderingContext,
  isNative: boolean
): GLState | null {
  const compile = (type: number, src: string) => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('WebGL shader compile error:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };

  const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER);
  const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
  if (!vs || !fs) return null;

  const program = gl.createProgram();
  if (!program) return null;

  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('WebGL program link error:', gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }

  gl.useProgram(program);
  const buffer = gl.createBuffer();
  if (!buffer) {
    gl.deleteProgram(program);
    return null;
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 3, -1, -1, 3]),
    gl.STATIC_DRAW
  );

  const pos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);

  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0);

  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  for (const name of UNIFORM_NAMES) {
    uniforms[name] = gl.getUniformLocation(program, name);
  }

  return { gl, program, buffer, uniforms, isNative };
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
function smoothExp(a: number, v: number, dt: number, up = 24, down = 7): number {
  return a + (v - a) * (1 - Math.exp(-dt * (v > a ? up : down)));
}

export const OrbVisualizer: React.FC<OrbVisualizerProps> = ({
  isActive = false,
  hasTrack = false,
  spectrumReactive = 'normal',
  height: propHeight,
}) => {
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [layoutWidth, setLayoutWidth] = useState<number>(windowWidth || 360);

  const canvasRef = useRef<any>(null);
  const wordmarkRef = useRef<any>(null);
  const glStateRef = useRef<GLState | null>(null);

  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const hasTrackRef = useRef(hasTrack);
  hasTrackRef.current = hasTrack;
  const reactiveRef = useRef(spectrumReactive);
  reactiveRef.current = spectrumReactive;

  const containerHeight = useMemo(() => {
    if (propHeight && propHeight > 0) return propHeight;
    const maxH = Math.round(windowHeight * 0.36);
    return Math.min(340, Math.max(220, maxH));
  }, [propHeight, windowHeight]);

  const width = layoutWidth > 0 ? layoutWidth : windowWidth || 360;
  const height = containerHeight;

  const widthRef = useRef(width);
  widthRef.current = width;
  const heightRef = useRef(height);
  heightRef.current = height;

  const handleNativeContextCreate = useCallback((gl: ExpoWebGLRenderingContext) => {
    const initialized = initGLProgram(gl, true);
    if (!initialized) return;
    glStateRef.current = initialized;
  }, []);

  useEffect(() => {
    let animId: number | null = null;
    let cancelled = false;

    let quality = 1.0;
    let frames = 0;
    let report = 0;
    let slow = 0;
    let fast = 0;

    if (Platform.OS === 'web' && canvasRef.current) {
      const canvas = canvasRef.current as HTMLCanvasElement;
      const webGl = canvas.getContext('webgl', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: true,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
      });
      if (webGl) {
        glStateRef.current = initGLProgram(webGl, false);
      }
    }

    const syncWebCanvasSize = (state: GLState) => {
      if (!canvasRef.current) return;
      const canvas = canvasRef.current as HTMLCanvasElement;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.round(widthRef.current * dpr * quality));
      const targetH = Math.max(1, Math.round(heightRef.current * dpr * quality));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      state.gl.viewport(0, 0, canvas.width, canvas.height);
      if (state.uniforms.uRes) {
        state.gl.uniform2f(state.uniforms.uRes, canvas.width, canvas.height);
      }
    };

    // Pre-allocated typed buffers (zero GC pressure at 60fps)
    const smoothBins = new Float32Array(NUM_BARS);
    const coupledBins = new Float32Array(NUM_BARS);
    const packedBins = new Float32Array(BIN_PACK_COUNT * 4);

    let energy = 0;
    let bass = 0;
    let mid = 0;
    let high = 0;
    let pulse = 0;
    let drift = 0;
    let phase = 0;
    let lastMs = 0;
    let lastBeatCount = -1;
    let localPulse = 0;

    const stopLoop = () => {
      if (animId !== null) {
        cancelAnimationFrame(animId);
        animId = null;
      }
    };

    const startLoop = () => {
      if (cancelled || animId !== null) return;
      if (Platform.OS !== 'web' && AppState.currentState !== 'active') return;
      lastMs = performance.now();
      report = lastMs;
      animId = requestAnimationFrame(tick);
    };

    const tick = (ms: number) => {
      if (cancelled) return;
      animId = requestAnimationFrame(tick);

      const dt = lastMs ? Math.min(0.05, Math.max(0.001, (ms - lastMs) / 1000)) : 0.016;
      lastMs = ms;

      const playing = isActiveRef.current && hasTrackRef.current;
      const gain = REACTIVITY_GAIN[reactiveRef.current] ?? 1.0;

      const beat = beatStore.read();
      const spec = beatStore.getSpectrumData();
      const hasLiveSignal = playing && Date.now() - beatStore.lastPushAtMs < 350;

      let targetB = 0;
      let targetM = 0;
      let targetH = 0;
      let targetE = 0;

      if (hasLiveSignal) {
        targetB = clamp01(spec.bass * gain);
        targetM = clamp01(spec.vocal * gain);
        targetH = clamp01(spec.treble * gain);
        targetE = clamp01(beat.energy * gain * 0.45 + targetB * 0.35 + targetM * 0.22 + targetH * 0.08);

        if (lastBeatCount !== -1 && beat.beatCount > lastBeatCount) {
          localPulse = Math.max(localPulse, clamp01(targetE * 0.72 + targetB * 0.58));
        }
        lastBeatCount = beat.beatCount;

        localPulse = Math.max(
          localPulse * Math.exp(-dt * 4.5),
          beat.pulse * clamp01(targetB * 0.75 + targetE * 0.45),
          clamp01((targetB - bass - 0.07) * 2.4)
        );
      } else {
        localPulse *= Math.exp(-dt * 5.0);
        lastBeatCount = beat.beatCount;
      }

      energy = smoothExp(energy, targetE, dt, 22, 6);
      bass = smoothExp(bass, targetB, dt, 32, 7.2);
      mid = smoothExp(mid, targetM, dt, 24, 9);
      high = smoothExp(high, targetH, dt, 36, 13);
      pulse = smoothExp(pulse, clamp01(localPulse), dt, 42, 8.5);
      phase += dt * (0.45 + energy * 1.15);

      // Imperceptibly slow angular drift while playing (approx 2.6°/sec)
      if (hasLiveSignal) {
        drift = (drift + dt * (0.032 + energy * 0.045)) % (Math.PI * 2);
      }

      // Per-frequency ballistics: heavy bass, fluid vocals, crisp fast treble
      const rawBins = spec.bins;
      for (let i = 0; i < NUM_BARS; i++) {
        let targetVal: number;
        if (hasLiveSignal) {
          targetVal = clamp01(rawBins[i] * gain);
        } else {
          // Gentle ambient breathing wave at rest
          const wave =
            0.030 +
            0.022 * Math.sin(phase * 1.05 + i * 0.24) +
            0.010 * Math.cos(phase * 0.65 - i * 0.41);
          targetVal = Math.max(0.010, wave);
        }

        let upSpeed: number;
        let downSpeed: number;
        if (!hasLiveSignal) {
          upSpeed = 4;
          downSpeed = 3;
        } else if (i < 14) {
          // Sub-bass & kick: instant hit, weighty decay
          upSpeed = 38;
          downSpeed = 7.2;
        } else if (i < 42) {
          // Vocals & mids: fluid and expressive
          upSpeed = 26;
          downSpeed = 10.5;
        } else {
          // Treble & hi-hats: crisp and snappy
          upSpeed = 36;
          downSpeed = 14.5;
        }

        smoothBins[i] = smoothExp(smoothBins[i], targetVal, dt, upSpeed, downSpeed);
      }

      // Smooth spatial coupling across neighbors for fluid clustered waves
      for (let i = 0; i < NUM_BARS; i++) {
        const p2 = smoothBins[Math.max(0, i - 2)];
        const p1 = smoothBins[Math.max(0, i - 1)];
        const curr = smoothBins[i];
        const n1 = smoothBins[Math.min(NUM_BARS - 1, i + 1)];
        const n2 = smoothBins[Math.min(NUM_BARS - 1, i + 2)];
        coupledBins[i] = curr * 0.52 + (p1 + n1) * 0.18 + (p2 + n2) * 0.06;
        packedBins[i] = coupledBins[i];
      }

      // Subtle breathing scale on central wordmark (zero React re-renders)
      if (wordmarkRef.current) {
        const scale = 1 + bass * 0.055 + pulse * 0.035;
        const opacity = 0.88 + Math.min(0.12, energy * 0.16);
        if (Platform.OS === 'web') {
          const el = wordmarkRef.current as HTMLElement;
          if (el.style) {
            el.style.transform = `scale(${scale.toFixed(4)})`;
            el.style.opacity = opacity.toFixed(3);
          }
        } else if (typeof wordmarkRef.current.setNativeProps === 'function') {
          wordmarkRef.current.setNativeProps({
            style: {
              transform: [{ scale }],
              opacity,
            },
          });
        }
      }

      const state = glStateRef.current;
      if (!state) return;

      const { gl, uniforms: U, isNative } = state;
      if (isNative) {
        const w = gl.drawingBufferWidth;
        const hBuf = gl.drawingBufferHeight;
        if (w <= 0 || hBuf <= 0) return;
        gl.viewport(0, 0, w, hBuf);
        if (U.uRes) gl.uniform2f(U.uRes, w, hBuf);
      } else {
        syncWebCanvasSize(state);
      }

      if (U.uTime) gl.uniform1f(U.uTime, phase);
      if (U.uEnergy) gl.uniform1f(U.uEnergy, energy);
      if (U.uBass) gl.uniform1f(U.uBass, bass);
      if (U.uMid) gl.uniform1f(U.uMid, mid);
      if (U.uHigh) gl.uniform1f(U.uHigh, high);
      if (U.uPulse) gl.uniform1f(U.uPulse, pulse);
      if (U.uDrift) gl.uniform1f(U.uDrift, drift);
      if (U.uBins) gl.uniform4fv(U.uBins, packedBins);

      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (isNative) {
        (gl as ExpoWebGLRenderingContext).endFrameEXP();
      } else {
        frames++;
        if (ms - report >= 1000) {
          const fps = (frames * 1000) / (ms - report);
          frames = 0;
          report = ms;
          slow = fps < 52 ? slow + 1 : 0;
          fast = fps > 58 ? fast + 1 : 0;
          if (slow >= 2 && quality > 0.6) {
            quality = Math.max(0.6, quality * 0.85);
            slow = 0;
          } else if (fast >= 6 && quality < 1.0) {
            quality = Math.min(1.0, quality + 0.05);
            fast = 0;
          }
        }
      }
    };

    startLoop();

    const appStateSub =
      Platform.OS !== 'web'
        ? AppState.addEventListener('change', (state) => {
            if (state === 'active') {
              startLoop();
            } else {
              stopLoop();
            }
          })
        : null;

    return () => {
      cancelled = true;
      stopLoop();
      appStateSub?.remove();
      const state = glStateRef.current;
      if (state) {
        state.gl.deleteBuffer(state.buffer);
        state.gl.deleteProgram(state.program);
        glStateRef.current = null;
      }
    };
  }, []);

  const minDim = Math.min(width, height);

  return (
    <View
      style={[styles.container, { height }]}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (w > 0 && Math.abs(w - layoutWidth) > 2) {
          setLayoutWidth(w);
        }
      }}
    >
      {Platform.OS === 'web' ? (
        <canvas
          ref={canvasRef}
          style={
            {
              width: '100%',
              height: '100%',
              display: 'block',
              pointerEvents: 'none',
              backgroundColor: 'transparent',
            } as any
          }
        />
      ) : (
        <GLView
          style={styles.glView}
          msaaSamples={0}
          onContextCreate={handleNativeContextCreate}
        />
      )}
      <View
        ref={wordmarkRef}
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, styles.wordmark]}
      >
        <Svg
          width={minDim * 0.25}
          height={minDim * 0.12}
          viewBox="0 0 120 44"
          accessible={false}
        >
          <Defs>
            <SvgLinearGradient id="masGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <Stop offset="0%" stopColor="#FFFFFF" />
              <Stop offset="60%" stopColor="#E5E5E5" />
              <Stop offset="100%" stopColor="#B8B8B8" />
            </SvgLinearGradient>
          </Defs>
          <SvgText
            x="60"
            y="32"
            textAnchor="middle"
            fill="url(#masGrad)"
            fontSize="34"
            fontWeight="800"
            letterSpacing="4.5"
          >
            MAS
          </SvgText>
        </Svg>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  wordmark: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  container: {
    width: '100%',
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: 'transparent',
  },
  glView: {
    width: '100%',
    height: '100%',
    backgroundColor: 'transparent',
  },
});
