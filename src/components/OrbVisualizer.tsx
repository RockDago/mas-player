import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { GLView, ExpoWebGLRenderingContext } from 'expo-gl';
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

const UNIFORM_NAMES = [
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
] as const;

const VERTEX_SHADER = `
attribute vec2 p;
void main() {
  gl_Position = vec4(p, 0., 1.);
}
`;

// Shader GLSL exact de Procedural Fire V8 (avec fondu doux sur les bords pour s'intégrer au lecteur)
const FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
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

  const pos = gl.getAttribLocation(program, 'p');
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
function smoothExp(a: number, v: number, dt: number, up = 23, down = 7): number {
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

    let quality = 0.9;
    let frames = 0;
    let report = 0;
    let slow = 0;
    let fast = 0;

    if (Platform.OS === 'web' && canvasRef.current) {
      const canvas = canvasRef.current as HTMLCanvasElement;
      const webGl = canvas.getContext('webgl', {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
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
      if (state.uniforms.res) {
        state.gl.uniform2f(state.uniforms.res, canvas.width, canvas.height);
      }
    };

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

      const state = glStateRef.current;
      if (!state) return;

      const { gl, uniforms: U, isNative } = state;
      if (isNative) {
        const w = gl.drawingBufferWidth;
        const hBuf = gl.drawingBufferHeight;
        if (w <= 0 || hBuf <= 0) return;
        gl.viewport(0, 0, w, hBuf);
        if (U.res) gl.uniform2f(U.res, w, hBuf);
      } else {
        syncWebCanvasSize(state);
      }

      if (U.t) gl.uniform1f(U.t, phase);
      if (U.energy) gl.uniform1f(U.energy, e);
      if (U.bass) gl.uniform1f(U.bass, b);
      if (U.mid) gl.uniform1f(U.mid, m);
      if (U.high) gl.uniform1f(U.high, h);
      if (U.impact) gl.uniform1f(U.impact, blast);
      if (U.shape) gl.uniform1f(U.shape, s);
      if (U.flame) gl.uniform1f(U.flame, f);
      if (U.burst) gl.uniform1f(U.burst, blast);

      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (isNative) {
        (gl as ExpoWebGLRenderingContext).endFrameEXP();
      } else {
        // Auto-ajustement qualité pour garantir 60 FPS constants sur Web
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
  glView: {
    width: '100%',
    height: '100%',
    backgroundColor: 'transparent',
  },
});
