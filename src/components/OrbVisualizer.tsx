import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';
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
  ultra: 1.55,
} as const;

const VERTEX_SHADER = `
attribute vec2 p;
void main() {
  gl_Position = vec4(p, 0., 1.);
}
`;

// Shader GLSL exact de Procedural Fire V8 (avec fondu doux sur les bords pour s'intégrer au lecteur)
const FRAGMENT_SHADER = `
precision highp float;
uniform vec2 res;
uniform float t, energy, bass, mid, high, impact, shape, flame, burst;
#define PI 3.14159265359

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(
    mix(hash(i), hash(i + vec2(1., 0.)), f.x),
    mix(hash(i + vec2(0., 1.)), hash(i + 1.), f.x),
    f.y
  );
}

float fb(vec2 p) {
  float n = noise(p) * .57;
  p = mat2(1.6, 1.2, -1.2, 1.6) * p;
  n += noise(p) * .28;
  p = mat2(1.6, 1.2, -1.2, 1.6) * p;
  return n + noise(p) * .15;
}

vec3 palette(float a) {
  float white = smoothstep(.05, .8, cos(a));
  return mix(vec3(1., .22, .008), vec3(1., .82, .77), white);
}

float radius(float a) {
  return .275 + energy * .016 + shape * (
    .038 * sin(a * 5. + t * .95) +
    .019 * sin(a * 7. - t * 1.4) +
    .012 * sin(a * 3. + t * .7)
  );
}

vec3 ring(vec2 p) {
  float r = length(p), a = atan(p.y, p.x), d = r - radius(a);
  vec3 col = palette(a);
  float hot = .25 + .75 * pow(.5 + .5 * sin(a * 4. + .8), 5.);
  float line = exp(-abs(d) * 1200.);
  float glow = exp(-abs(d) * 155.);
  vec3 c = col * (line * (.6 + hot * 1.9) + glow * (.07 + hot * .45));
  c += vec3(1., .93, .8) * line * hot * .65;

  if (d > -.006 && d < .38 && flame > .008) {
    vec2 u = vec2(cos(a), sin(a));
    float lobes = pow(.5 + .5 * sin(a * 5. + .5 * sin(a * 3.) + t * .7), 2.);
    float len = (.04 + .20 * lobes + .10 * burst) * flame + .13 * burst;
    float z = max(0., d) / max(.001, len);
    if (z < 1.3) {
      vec2 q = u * 5.5 + vec2(z * 2.0, -t * .42);
      float n = fb(q);
      float bend = fb(u * 3.3 + vec2(z * 1.8, t * .26));
      float ribbon = sin(a * 15. + z * 7. + bend * 8. - t * 1.5);
      float folds = pow(max(0., 1. - abs(ribbon)), 7.);
      float fine = pow(max(0., 1. - abs(sin(a * 27. - z * 10. + n * 9. + t * 1.1))), 13.);
      float envelope = pow(max(0., 1. - z), 1.4) * smoothstep(-.007, .012, d);
      float body = smoothstep(.27, .76, n) * envelope;
      float fil = (folds * .85 + fine * .35) * body;
      float heat = (body * .48 + fil * 2.3) * flame;
      c += col * heat * 1.8 + vec3(1., .75, .39) * pow(fil, 2.) * 2.;
      c += col * exp(-abs(d) * 17.) * body * .23;

      float ray = pow(max(0., sin(a * 67. + sin(a * 13.) * 4.)), 40.);
      c += col * ray * burst * exp(-z * 2.5) * smoothstep(.0, .04, d) * .85;
    }
  }
  return c;
}

void main() {
  vec2 p = (gl_FragCoord.xy - res * .5) / res.y;
  p.y += .035;
  float r = length(p);
  float a = atan(p.y, p.x);
  float rad = radius(a);
  float outsideOrb = smoothstep(rad - .006, rad + .012, r);

  vec3 c = vec3(0.0);
  float cloud = fb(p * 5. + vec2(8.1, 2.4));
  float detail = fb(p * 15. + vec2(4.7, 1.));
  float haze = smoothstep(.38, .77, cloud * .75 + detail * .25);
  float outer = smoothstep(.25, .43, r) * outsideOrb;
  float ambient = exp(-abs(r - .46) * 3.);
  c += vec3(.19, .037, .009) * haze * outer * ambient * (.65 + energy * 1.3);

  float smoke = smoothstep(.40, .76, fb(vec2(p.x * 5., p.y * 13.) + 3.)) * exp(-pow((p.y + .35) * 9., 2.));
  c += vec3(.095, .068, .055) * smoke * (.8 + flame * .7) * outsideOrb;
  c += ring(p);

  float floorY = -.385;
  if (p.y < floorY) {
    float depth = floorY - p.y;
    vec2 v = vec2(
      p.x * (1. + depth * .65) + (.008 + .032 * depth) * sin(depth * 320. + sin(p.x * 21.) * 4.),
      floorY + depth * 3.3
    );
    vec3 reflection = ring(v);
    float ripple = .2 + .8 * pow(.5 + .5 * sin(depth * 470. + noise(vec2(p.x * 18., depth * 38.)) * 6.), 4.);
    c += reflection * ripple * exp(-depth * 7.) * .60;
    c += vec3(.09, .025, .009) * noise(vec2(p.x * 12., depth * 180.)) * exp(-depth * 9.) * .18;
  }

  vec2 grid = p * 105.;
  vec2 cell = floor(grid);
  vec2 f = fract(grid) - vec2(hash(cell), hash(cell + 7.));
  float spark = exp(-dot(f, f) * 120.) * step(.975, hash(cell + 19.)) * outer;
  c += vec3(1., .23, .025) * spark * (.24 + burst * 2.);

  float vign = exp(-max(0., r - .35) * 1.8);
  c *= vign;
  c = 1. - exp(-c * 1.45);
  vec3 outCol = pow(c, vec3(.87));

  // Fondu doux aux bords + centre 100% transparent à l'intérieur du cercle
  vec2 uv = gl_FragCoord.xy / res;
  float edgeFade = smoothstep(0.0, 0.12, uv.x) * smoothstep(1.0, 0.88, uv.x) *
                   smoothstep(0.0, 0.12, uv.y) * smoothstep(1.0, 0.88, uv.y);
  float luma = max(outCol.r, max(outCol.g, outCol.b));
  float alpha = clamp(luma * 2.2, 0.0, 1.0) * edgeFade;

  gl_FragColor = vec4(outCol * edgeFade, alpha);
}
`;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
function smoothExp(a: number, v: number, dt: number, up = 23, down = 7): number {
  return a + (v - a) * (1 - Math.exp(-dt * (v > a ? up : down)));
}

// Repli natif iOS/Android utilisant la même équation radius(a) de V8
const NATIVE_POINTS = 120;
function buildNativePath(px: Float32Array, py: Float32Array, count: number): string {
  let d = `M ${px[0].toFixed(1)} ${py[0].toFixed(1)} `;
  for (let i = 1; i < count; i++) {
    d += `L ${px[i].toFixed(1)} ${py[i].toFixed(1)} `;
  }
  return d + 'Z';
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
  const nativeGlowRef = useRef<any>(null);
  const nativeRingRef = useRef<any>(null);
  const nativeReflectRef = useRef<any>(null);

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

  useEffect(() => {
    let animId: number | null = null;
    let cancelled = false;

    let gl: WebGLRenderingContext | null = null;
    let program: WebGLProgram | null = null;
    let buffer: WebGLBuffer | null = null;
    const U: Record<string, WebGLUniformLocation | null> = {};
    let quality = 0.9;
    let frames = 0;
    let report = 0;
    let slow = 0;
    let fast = 0;

    if (Platform.OS === 'web' && canvasRef.current) {
      const canvas = canvasRef.current as HTMLCanvasElement;
      gl = canvas.getContext('webgl', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: 'high-performance',
      });

      if (gl) {
        const compile = (type: number, src: string) => {
          const s = gl!.createShader(type);
          if (!s) return null;
          gl!.shaderSource(s, src);
          gl!.compileShader(s);
          if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS)) {
            console.warn('WebGL shader compile error:', gl!.getShaderInfoLog(s));
            return null;
          }
          return s;
        };

        const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER);
        const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
        if (vs && fs) {
          program = gl.createProgram();
          if (program) {
            gl.attachShader(program, vs);
            gl.attachShader(program, fs);
            gl.linkProgram(program);
            if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
              gl.useProgram(program);
              buffer = gl.createBuffer();
              gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
              gl.bufferData(
                gl.ARRAY_BUFFER,
                new Float32Array([-1, -1, 3, -1, -1, 3]),
                gl.STATIC_DRAW
              );
              const pos = gl.getAttribLocation(program, 'p');
              gl.enableVertexAttribArray(pos);
              gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);

              for (const name of [
                'res',
                't',
                'energy',
                'bass',
                'mid',
                'high',
                'impact',
                'shape',
                'flame',
                'burst',
              ]) {
                U[name] = gl.getUniformLocation(program, name);
              }
            }
          }
        }
      }
    }

    const syncCanvasSize = () => {
      if (!gl || !canvasRef.current) return;
      const canvas = canvasRef.current as HTMLCanvasElement;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.round(width * dpr * quality));
      const targetH = Math.max(1, Math.round(height * dpr * quality));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      if (U.res) gl.uniform2f(U.res, canvas.width, canvas.height);
    };

    if (gl) {
      syncCanvasSize();
    }

    // États de lissage exacts de Procedural Fire V8
    let e = 0;
    let s = 0;
    let f = 0;
    let b = 0;
    let m = 0;
    let h = 0;
    let blast = 0;
    let phase = 0;
    let lastMs = 0;
    let lastBeatCount = -1;
    let localBeat = 0;

    // Tampons pour le repli natif
    const npx = new Float32Array(NATIVE_POINTS);
    const npy = new Float32Array(NATIVE_POINTS);
    const nrx = new Float32Array(NATIVE_POINTS);
    const nry = new Float32Array(NATIVE_POINTS);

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

      let B = 0;
      let M = 0;
      let H = 0;
      let E = 0;
      let S = 0;
      let F = 0;
      let P = 0;

      if (playing) {
        B = clamp01(spec.bass * gain);
        M = clamp01(spec.vocal * gain);
        H = clamp01(spec.treble * gain);
        E = clamp01((beat.energy * 0.75 + B * 0.35) * gain);

        if (lastBeatCount !== -1 && beat.beatCount > lastBeatCount) {
          localBeat = clamp01(E * 0.65 + B * 0.55);
        }
        lastBeatCount = beat.beatCount;

        localBeat = Math.max(localBeat * Math.exp(-dt * 5), beat.pulse * 0.9);
        P = clamp01(localBeat);
        S = clamp01(E * 1.5);
        F = clamp01((B * 0.75 + E * 0.45 - 0.14) * 1.35);
      } else {
        localBeat = 0;
        lastBeatCount = beat.beatCount;
      }

      e = smoothExp(e, E, dt);
      s = smoothExp(s, S, dt, 19, 7);
      f = smoothExp(f, F, dt, 24, 8);
      b = smoothExp(b, B, dt);
      m = smoothExp(m, M, dt);
      h = smoothExp(h, H, dt);
      blast = smoothExp(blast, P, dt, 45, 12);

      if (e < 0.002 && E === 0) {
        e = s = f = blast = 0;
      }

      phase += dt * (0.25 + e * 1.6);

      if (Platform.OS === 'web' && gl && program) {
        syncCanvasSize();
        if (U.t) gl.uniform1f(U.t, phase);
        if (U.energy) gl.uniform1f(U.energy, e);
        if (U.bass) gl.uniform1f(U.bass, b);
        if (U.mid) gl.uniform1f(U.mid, m);
        if (U.high) gl.uniform1f(U.high, h);
        if (U.impact) gl.uniform1f(U.impact, blast);
        if (U.shape) gl.uniform1f(U.shape, s);
        if (U.flame) gl.uniform1f(U.flame, f);
        if (U.burst) gl.uniform1f(U.burst, blast);

        gl.drawArrays(gl.TRIANGLES, 0, 3);

        // Auto-ajustement qualité pour garantir 60 FPS constants
        frames++;
        if (ms - report >= 1000) {
          const fps = (frames * 1000) / (ms - report);
          frames = 0;
          report = ms;
          slow = fps < 55 ? slow + 1 : 0;
          fast = fps > 58 ? fast + 1 : 0;
          if (slow >= 2 && quality > 0.5) {
            quality = Math.max(0.5, quality * 0.85);
            slow = 0;
          } else if (fast >= 6 && quality < 1.0) {
            quality = Math.min(1.0, quality + 0.05);
            fast = 0;
          }
        }
      } else {
        // Repli natif iOS/Android 60 FPS avec l'équation exacte radius(a) de V8
        const cx = width * 0.5;
        const cy = height * 0.43;
        const scale = height;

        for (let i = 0; i < NATIVE_POINTS; i++) {
          const a = (i / NATIVE_POINTS) * Math.PI * 2 - Math.PI / 2;
          const rNorm =
            0.275 +
            e * 0.016 +
            s *
              (0.038 * Math.sin(a * 5 + phase * 0.95) +
                0.019 * Math.sin(a * 7 - phase * 1.4) +
                0.012 * Math.sin(a * 3 + phase * 0.7));
          const r = rNorm * scale;
          const x = cx + Math.cos(a) * r;
          const y = cy + Math.sin(a) * r;
          npx[i] = x;
          npy[i] = y;

          const dy = y - cy;
          nrx[i] = x + Math.sin(dy * 0.12 + phase * 2.4) * (1.5 + e * 4);
          nry[i] = cy + scale * 0.385 - dy * 0.3;
        }

        const orbD = buildNativePath(npx, npy, NATIVE_POINTS);
        const refD = buildNativePath(nrx, nry, NATIVE_POINTS);

        if (nativeGlowRef.current?.setNativeProps) {
          nativeGlowRef.current.setNativeProps({
            d: orbD,
            strokeWidth: (6 + e * 6 + f * 4).toFixed(1),
            strokeOpacity: (0.28 + e * 0.45).toFixed(2),
          });
        }
        if (nativeRingRef.current?.setNativeProps) {
          nativeRingRef.current.setNativeProps({
            d: orbD,
            strokeWidth: (2.0 + e * 1.6).toFixed(1),
          });
        }
        if (nativeReflectRef.current?.setNativeProps) {
          nativeReflectRef.current.setNativeProps({
            d: refD,
            strokeOpacity: (0.18 + e * 0.35).toFixed(2),
          });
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
      if (gl) {
        if (buffer) gl.deleteBuffer(buffer);
        if (program) gl.deleteProgram(program);
      }
    };
  }, [width, height]);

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
        <Svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          style={StyleSheet.absoluteFill}
        >
          <Defs>
            <LinearGradient id="v8Palette" x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0%" stopColor="#FF3802" stopOpacity="1" />
              <Stop offset="50%" stopColor="#FF9B47" stopOpacity="1" />
              <Stop offset="100%" stopColor="#FFD1C4" stopOpacity="1" />
            </LinearGradient>
          </Defs>
          <Path
            ref={nativeReflectRef}
            d="M 0 0"
            fill="none"
            stroke="url(#v8Palette)"
            strokeWidth={3}
            strokeOpacity={0.2}
          />
          <Path
            ref={nativeGlowRef}
            d="M 0 0"
            fill="none"
            stroke="url(#v8Palette)"
            strokeWidth={7}
            strokeOpacity={0.35}
          />
          <Path
            ref={nativeRingRef}
            d="M 0 0"
            fill="none"
            stroke="url(#v8Palette)"
            strokeWidth={2.2}
          />
        </Svg>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    width: '100%',
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: 'transparent',
  },
});
