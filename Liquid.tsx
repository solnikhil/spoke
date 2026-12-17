import { useEffect, useRef } from 'react';

type LiquidState = 'idle' | 'listening' | 'thinking' | 'starting';

type RGB = readonly [number, number, number];

type Target = {
  l: number;
  t: number;
  s: number;
};

type GLState = {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  buffer: WebGLBuffer;
  loc: {
    res: WebGLUniformLocation | null;
    time: WebGLUniformLocation | null;
    listen: WebGLUniformLocation | null;
    think: WebGLUniformLocation | null;
    start: WebGLUniformLocation | null;
  };
};

const TAU = Math.PI * 2;
const FRAME_MS = 1000 / 30;
const COBALT: RGB = [0.09, 0.33, 0.92];
const AQUA: RGB = [0.22, 0.8, 0.96];
const ICE: RGB = [0.68, 0.93, 1];
const WHITE: RGB = [1, 1, 1];
const CHAMP: RGB = [1, 0.87, 0.66];
const VIOLET: RGB = [0.6, 0.46, 1];
const RIBBON_STOPS: readonly RGB[] = [COBALT, AQUA, ICE, CHAMP, VIOLET, COBALT];

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

const sstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

const mixc = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

const rgba = (c: RGB, a: number): string =>
  `rgba(${Math.round(clamp01(c[0]) * 255)},${Math.round(clamp01(c[1]) * 255)},${Math.round(clamp01(c[2]) * 255)},${clamp01(a).toFixed(3)})`;

const palette = (u: number): RGB => {
  const x = (((u % 1) + 1) % 1) * 5;
  const i = Math.floor(x);
  const f = x - i;
  return mixc(RIBBON_STOPS[i], RIBBON_STOPS[i + 1], f * f * (3 - 2 * f));
};

const targetFor = (state: LiquidState): Target => ({
  l: state === 'listening' ? 1 : 0,
  t: state === 'thinking' ? 1 : 0,
  s: state === 'starting' ? 1 : 0,
});

const VERT_SRC = `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uListen;
uniform float uThink;
uniform float uStart;

mat2 rot(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float map(vec3 p) {
  float t = uTime;
  vec3 q = p;
  float tw = 0.22 + 0.5 * uThink + 0.14 * sin(t * 0.19);
  q.xz = rot(q.y * tw + t * (0.08 + 0.14 * uThink)) * q.xz;
  q.xy = rot(q.z * 0.25 * sin(t * 0.13 + 0.7)) * q.xy;
  q += 0.075 * sin(q.yzx * 2.6 + vec3(0.0, 1.9, 3.7) + t * vec3(0.37, 0.31, 0.29));
  q += 0.035 * sin(q.zxy * 5.1 + vec3(1.3, 0.2, 2.4) - t * vec3(0.5, 0.44, 0.4));
  float rip = sin(q.y * 9.5 - t * 4.4 + q.x * 3.0 + sin(q.z * 4.0 + t * 1.3) * 1.4);
  q += normalize(q + vec3(0.0001)) * (0.026 * uListen * rip);
  q /= 1.0 + 0.08 * uStart + 0.012 * sin(t * 0.8);
  float tight = uThink;
  float spread = 1.0 - 0.2 * tight + 0.06 * uStart;
  float k = 0.22 - 0.05 * tight;
  vec3 c0 = vec3(-0.08, 0.06, 0.0);
  float d = (length((q - c0) / vec3(0.8 - 0.04 * tight, 0.88, 0.78)) - 1.0) * 0.78;
  vec3 c1 = vec3(0.44, -0.22, 0.08) * spread + 0.13 * vec3(sin(t * 0.41), cos(t * 0.33), sin(t * 0.29));
  vec3 c2 = vec3(-0.52, -0.14, 0.12) * spread + 0.12 * vec3(cos(t * 0.35 + 1.1), sin(t * 0.39 + 0.5), cos(t * 0.31));
  vec3 c3 = vec3(0.28, 0.52, -0.02) * spread + 0.11 * vec3(sin(t * 0.37 + 2.2), cos(t * 0.43), sin(t * 0.27 + 0.8));
  vec3 c4 = vec3(0.04, -0.62, 0.02) * spread + 0.1 * vec3(cos(t * 0.45 + 0.4), sin(t * 0.31 + 1.7), cos(t * 0.39));
  vec3 c5 = vec3(-0.36, 0.56, -0.08) * spread + 0.09 * vec3(sin(t * 0.33 + 0.9), cos(t * 0.47 + 2.4), sin(t * 0.35));
  vec3 c6 = vec3(-0.68, 0.2, 0.0) * spread + 0.09 * vec3(cos(t * 0.29 + 2.6), sin(t * 0.37 + 1.2), cos(t * 0.41));
  float r1 = 0.47 - 0.05 * tight + 0.03 * sin(t * 0.61) + 0.05 * uListen * sin(t * 2.9);
  float r2 = 0.42 - 0.05 * tight + 0.03 * cos(t * 0.53 + 1.0) + 0.05 * uListen * sin(t * 3.2 + 0.7);
  float r3 = 0.36 - 0.04 * tight + 0.025 * sin(t * 0.57 + 2.0);
  float r4 = 0.34 - 0.04 * tight + 0.025 * cos(t * 0.49 + 0.4);
  float r5 = 0.32 - 0.04 * tight + 0.025 * sin(t * 0.65 + 1.4);
  float r6 = 0.3 - 0.03 * tight + 0.025 * cos(t * 0.59 + 2.2);
  d = smin(d, length(q - c1) - r1, k);
  d = smin(d, length(q - c2) - r2, k);
  d = smin(d, length(q - c3) - r3, k);
  d = smin(d, length(q - c4) - r4, k);
  d = smin(d, length(q - c5) - r5, k);
  d = smin(d, length(q - c6) - r6, k);
  return d * 0.9;
}

vec3 nrm(vec3 p) {
  vec2 e = vec2(0.0028, 0.0);
  return normalize(vec3(
    map(p + e.xyy) - map(p - e.xyy),
    map(p + e.yxy) - map(p - e.yxy),
    map(p + e.yyx) - map(p - e.yyx)
  ));
}

vec3 inner(vec3 p, float t) {
  float lit = clamp(0.5 + 0.5 * (-p.x * 0.5 + p.y * 0.75 - p.z * 0.25), 0.0, 1.0);
  p.xz = rot(p.y * 0.9 + t * 0.14) * p.xz;
  p.xy = rot(p.z * 0.6 - t * 0.1) * p.xy;
  vec3 w = p + 0.42 * sin(p.yzx * 2.0 + vec3(0.0, 2.1, 4.2) + t * vec3(0.33, 0.27, 0.3));
  w += 0.15 * sin(w.zxy * 4.3 + vec3(1.1, 0.4, 2.3) - t * vec3(0.45, 0.38, 0.41));
  float f1 = sin(w.x * 3.0 + 1.6 * sin(w.y * 2.6 + t * 0.5) + w.z * 2.0 + t * 0.26);
  float f2 = sin(w.y * 3.8 - 1.4 * sin(w.z * 2.9 - t * 0.41) + w.x * 2.3 - t * 0.2 + 1.6);
  float f3 = sin((w.x - w.y + w.z) * 5.4 + 2.2 * sin(w.y * 2.2 - t * 0.3));
  float f4 = sin((w.x + w.y) * 8.2 + 1.7 * sin(w.z * 2.8 + t * 0.4));
  float r1 = pow(1.0 - abs(f1), 4.0);
  float r2 = pow(1.0 - abs(f2), 5.0);
  float r3 = pow(1.0 - abs(f3), 8.0);
  float r4 = pow(1.0 - abs(f4), 13.0);
  float f5 = sin((w.x * 0.7 - w.z * 1.3 + w.y * 0.4) * 11.0 + 2.4 * sin(w.y * 3.3 + t * 0.37));
  float r5 = pow(1.0 - abs(f5), 14.0);
  float band = smoothstep(-0.5, 0.8, f1 + 0.45 * f2);
  vec3 col = mix(vec3(0.004, 0.012, 0.16), vec3(0.02, 0.06, 0.55), band);
  col = mix(col, vec3(0.015, 0.24, 0.95), smoothstep(0.05, 0.95, f2 * 0.5 + 0.5));
  col += vec3(0.06, 0.7, 0.96) * r2 * (0.2 + 0.55 * lit) * 0.95;
  col += vec3(0.1, 0.5, 0.95) * r1 * (0.25 + 0.4 * lit) * 0.7;
  col += vec3(0.62, 0.94, 1.0) * r3 * (0.45 + 0.95 * lit);
  col += vec3(0.85, 0.97, 1.0) * r4 * (0.25 + 0.55 * lit);
  col += vec3(0.8, 0.96, 1.0) * r5 * (0.3 + 0.8 * lit) * 0.8;
  col += vec3(1.0, 0.78, 0.52) * pow(r1 * r2, 1.3) * 0.6;
  col += vec3(0.5, 0.36, 1.0) * pow(r2 * r3, 1.2) * 0.55;
  col *= 0.42 + 0.85 * lit;
  return col;
}

vec3 env(vec3 d, float t) {
  vec3 col = mix(vec3(0.008, 0.035, 0.25), vec3(0.035, 0.2, 0.68), smoothstep(-0.8, 0.4, d.y));
  col = mix(col, vec3(0.32, 0.74, 1.0), smoothstep(0.45, 1.0, d.y));
  float s1 = max(dot(d, normalize(vec3(-0.52, 0.7, 0.5))), 0.0);
  col += vec3(1.0, 0.99, 0.97) * (smoothstep(0.955, 0.985, s1) * 1.5 + pow(s1, 24.0) * 0.2);
  float s2 = max(dot(d, normalize(vec3(0.78, 0.42, 0.46))), 0.0);
  col += vec3(0.8, 0.96, 1.0) * pow(s2, 38.0) * 2.0;
  float sw = max(dot(d, normalize(vec3(0.16, 0.86, 0.48))), 0.0);
  col += vec3(0.88, 0.97, 1.0) * smoothstep(0.95, 0.98, sw) * 1.1;
  float s3 = max(dot(d, normalize(vec3(-0.4, -0.55, 0.73))), 0.0);
  col += vec3(0.98, 0.8, 0.58) * pow(s3, 9.0) * 0.36;
  float s4 = max(dot(d, normalize(vec3(0.64, -0.4, 0.66))), 0.0);
  col += vec3(0.54, 0.4, 1.0) * pow(s4, 6.0) * 0.34;
  return col;
}

float march(vec3 ro, vec3 rd, float t0) {
  float t = t0;
  for (int i = 0; i < 64; i++) {
    float d = map(ro + rd * t);
    if (d < 0.0013) return t;
    t += d * 0.92;
    if (t > 7.5) break;
  }
  return -1.0;
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / min(uRes.x, uRes.y);
  vec3 ro = vec3(0.0, 0.0, 4.35);
  vec3 rd = normalize(vec3(uv.x, uv.y, -1.62));
  float t = uTime;
  float b = dot(ro, rd);
  float c = dot(ro, ro) - 1.26 * 1.26;
  float disc = b * b - c;
  float hit = -1.0;
  if (disc > 0.0) {
    hit = march(ro, rd, max(0.0, -b - sqrt(disc)));
  }
  if (hit > 0.0) {
    vec3 p = ro + rd * hit;
    vec3 N = nrm(p);
    vec3 V = -rd;
    float ndv = clamp(dot(N, V), 0.0, 1.0);
    float F = 0.04 + 0.96 * pow(1.0 - ndv, 4.4);
    vec3 dirR = refract(rd, N, 1.0 / 1.24);
    vec3 dirG = refract(rd, N, 1.0 / 1.36);
    vec3 dirB = refract(rd, N, 1.0 / 1.5);
    float s = 0.05;
    float thick = 0.8;
    for (int i = 0; i < 16; i++) {
      vec3 pe = p + dirG * s;
      float dd = map(pe);
      thick = s;
      if (dd > 0.014) break;
      s += 0.078;
    }
    vec3 iR = inner(p + dirR * thick * 0.6, t) * 0.68 + inner(p + dirR * thick * 0.24, t) * 0.5;
    vec3 iG = inner(p + dirG * thick * 0.6, t) * 0.68 + inner(p + dirG * thick * 0.24, t) * 0.5;
    vec3 iB = inner(p + dirB * thick * 0.6, t) * 0.68 + inner(p + dirB * thick * 0.24, t) * 0.5;
    vec3 trans = exp(-thick * vec3(3.6, 1.18, 0.2));
    vec3 refr = vec3(iR.r * trans.r, iG.g * trans.g, iB.b * trans.b);
    float back = smoothstep(-0.25, 0.85, dot(N, normalize(vec3(0.35, -0.6, 0.55))));
    float thin = exp(-thick * 4.2);
    refr += vec3(0.06, 0.5, 0.92) * thin * (0.14 + 0.5 * back + 0.25 * uListen + 0.2 * uStart);
    refr *= 0.62 + 0.38 * smoothstep(0.02, 0.42, ndv);
    refr *= 0.6 + 0.4 * smoothstep(-0.6, 0.7, dot(N, normalize(vec3(-0.55, 0.55, 0.45))));
    vec3 R = reflect(rd, N);
    vec3 refl = env(R, t);
    float film = 0.5 + 0.5 * sin(6.2831 * (ndv * 2.4 + 0.18 * sin(t * 0.3) + N.y * 0.42 + N.x * 0.2));
    vec3 irid = mix(vec3(1.0, 0.82, 0.62), vec3(0.58, 0.44, 1.0), film);
    irid = mix(irid, vec3(0.35, 0.92, 1.0), smoothstep(0.35, 0.95, ndv) * 0.6);
    float rim = pow(1.0 - ndv, 2.4);
    vec3 col = refr * (1.0 - 0.5 * F) + refl * F * 1.15;
    col += irid * rim * (0.26 + 0.3 * uThink + 0.25 * uStart);
    float keyRim = pow(1.0 - ndv, 5.0) * smoothstep(-0.1, 0.9, dot(N, normalize(vec3(-0.55, 0.65, 0.45))));
    col += vec3(1.0, 0.98, 0.95) * keyRim * (0.55 + 0.3 * uStart);
    vec3 L = normalize(vec3(-0.5, 0.72, 0.5));
    vec3 H = normalize(L + V);
    float ndh = max(dot(N, H), 0.0);
    float spec = pow(ndh, 90.0) * 0.45 + pow(ndh, 420.0) * 3.4;
    col += vec3(1.0, 0.99, 0.97) * spec;
    vec3 H2 = normalize(normalize(vec3(0.72, 0.28, 0.62)) + V);
    col += vec3(0.85, 0.97, 1.0) * pow(max(dot(N, H2), 0.0), 280.0) * 1.8;
    float box = smoothstep(0.93, 0.985, max(dot(R, normalize(vec3(-0.48, 0.78, 0.55))), 0.0));
    col += vec3(1.0) * box * 1.05;
    float bounce = pow(max(dot(N, normalize(vec3(0.3, -0.82, 0.48))), 0.0), 2.6);
    col += vec3(0.08, 0.68, 0.95) * bounce * (0.16 + 0.2 * uListen);
    col += vec3(0.6, 0.85, 1.0) * uStart * pow(max(dot(N, normalize(vec3(-0.4, 0.6, 0.7))), 0.0), 6.0) * 0.28;
    col = 1.0 - exp(-col * 1.22);
    col = pow(col, vec3(0.4545));
    float dth = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
    col += (dth - 0.5) / 255.0;
    gl_FragColor = vec4(col, 1.0);
  } else {
    vec2 suv = uv - vec2(0.012, -0.418);
    suv = mat2(0.996, -0.085, 0.085, 0.996) * suv;
    float sd = length(suv / vec2(0.325, 0.078));
    float soft = smoothstep(1.0, 0.08, sd);
    float core = smoothstep(0.7, 0.0, sd);
    float a = soft * soft * 0.2 + core * core * 0.15;
    vec3 shc = mix(vec3(0.1, 0.27, 0.72), vec3(0.03, 0.1, 0.42), core);
    vec2 cuv = uv - vec2(0.05, -0.454);
    float cd = clamp(1.0 - length(cuv / vec2(0.16, 0.014)), 0.0, 1.0);
    shc = mix(shc, vec3(0.22, 0.78, 0.98), cd * 0.72);
    a = min(1.0, a + cd * cd * 0.2);
    gl_FragColor = vec4(shc * a, a);
  }
}
`;

const compileShader = (gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null => {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
};

const initGL = (canvas: HTMLCanvasElement): GLState | null => {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    }) as WebGLRenderingContext | null;
  } catch {
    gl = null;
  }
  if (!gl) return null;
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  const buffer = gl.createBuffer();
  if (!buffer) {
    gl.deleteProgram(program);
    return null;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, 'aPos');
  if (aPos < 0) {
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    return null;
  }
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  return {
    gl,
    program,
    buffer,
    loc: {
      res: gl.getUniformLocation(program, 'uRes'),
      time: gl.getUniformLocation(program, 'uTime'),
      listen: gl.getUniformLocation(program, 'uListen'),
      think: gl.getUniformLocation(program, 'uThink'),
      start: gl.getUniformLocation(program, 'uStart'),
    },
  };
};

type FbBall = {
  x: number;
  y: number;
  r: number;
};

type FbFrame = {
  t: number;
  l: number;
  th: number;
  k: number;
  balls: FbBall[];
};

const fbFrame = (t: number, l: number, th: number, st: number): FbFrame => {
  const spread = 1 - 0.2 * th + 0.06 * st;
  return {
    t,
    l,
    th,
    k: 0.22 - 0.05 * th,
    balls: [
      {
        x: 0.44 * spread + 0.13 * Math.sin(t * 0.41),
        y: -0.22 * spread + 0.13 * Math.cos(t * 0.33),
        r: 0.47 - 0.05 * th + 0.03 * Math.sin(t * 0.61),
      },
      {
        x: -0.52 * spread + 0.12 * Math.cos(t * 0.35 + 1.1),
        y: -0.14 * spread + 0.12 * Math.sin(t * 0.39 + 0.5),
        r: 0.42 - 0.05 * th + 0.03 * Math.cos(t * 0.53 + 1),
      },
      {
        x: 0.28 * spread + 0.11 * Math.sin(t * 0.37 + 2.2),
        y: 0.52 * spread + 0.11 * Math.cos(t * 0.43),
        r: 0.36 - 0.04 * th + 0.025 * Math.sin(t * 0.57 + 2),
      },
      {
        x: 0.04 * spread + 0.1 * Math.cos(t * 0.45 + 0.4),
        y: -0.62 * spread + 0.1 * Math.sin(t * 0.31 + 1.7),
        r: 0.34 - 0.04 * th + 0.025 * Math.cos(t * 0.49 + 0.4),
      },
      {
        x: -0.36 * spread + 0.09 * Math.sin(t * 0.33 + 0.9),
        y: 0.56 * spread + 0.09 * Math.cos(t * 0.47 + 2.4),
        r: 0.32 - 0.04 * th + 0.025 * Math.sin(t * 0.65 + 1.4),
      },
      {
        x: -0.68 * spread + 0.09 * Math.cos(t * 0.29 + 2.6),
        y: 0.2 * spread + 0.09 * Math.sin(t * 0.37 + 1.2),
        r: 0.3 - 0.03 * th + 0.025 * Math.cos(t * 0.59 + 2.2),
      },
    ],
  };
};

const fbSDF = (qx: number, qy: number, fr: FbFrame): number => {
  let x = qx;
  let y = qy;
  if (fr.l > 0.001) {
    const rr = Math.sqrt(x * x + y * y) + 0.0001;
    const rip = 0.03 * fr.l * Math.sin(y * 9.5 - fr.t * 4.4 + x * 3 + Math.sin(y * 4 + fr.t * 1.3) * 1.4);
    x += (x / rr) * rip;
    y += (y / rr) * rip;
  }
  let d = (Math.sqrt(((x + 0.08) / (0.8 - 0.04 * fr.th)) ** 2 + ((y - 0.06) / 0.88) ** 2) - 1) * 0.78;
  const k = fr.k;
  for (let i = 0; i < 6; i++) {
    const ball = fr.balls[i];
    const dd = Math.sqrt((x - ball.x) ** 2 + (y - ball.y) ** 2) - ball.r;
    const h = clamp01(0.5 + 0.5 * (dd - d) / k);
    d = dd + (d - dd) * h - k * h * (1 - h);
  }
  return d * 0.37;
};

const paintFallback = (img: ImageData, n: number, t: number, l: number, th: number, st: number): void => {
  const data = img.data;
  const inv = 1 / n;
  const frame = fbFrame(t, l, th, st);
  for (let y = 0; y < n; y++) {
    const py = 0.5 - (y + 0.5) * inv;
    for (let x = 0; x < n; x++) {
      const px = (x + 0.5) * inv - 0.5;
      const idx = (y * n + x) * 4;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      if (px * px + py * py < 0.445 * 0.445) {
        const qx = px / 0.37;
        const qy = py / 0.37;
        const d = fbSDF(qx, qy, frame);
        if (d < 0.005) {
          const e = 0.04;
          const dx = fbSDF(qx + e, qy, frame) - d;
          const dy = fbSDF(qx, qy + e, frame) - d;
          const gl = Math.sqrt(dx * dx + dy * dy) + 0.00001;
          const gx = dx / gl;
          const gy = dy / gl;
          const depth = clamp01(-d / 0.13);
          const edge = 1 - depth;
          const h = Math.pow(edge, 0.62) * 0.96;
          const nx = gx * h;
          const ny = gy * h;
          const nz = Math.sqrt(Math.max(0, 1 - h * h)) + 0.03;
          const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
          const ux = nx / nl;
          const uy = ny / nl;
          const uz = nz / nl;
          const a0 = t * (0.14 + 0.14 * th) + depth * 0.7 + qy * 0.45;
          const ca = Math.cos(a0);
          const sa = Math.sin(a0);
          const rx = qx * ca - qy * sa;
          const ry = qx * sa + qy * ca;
          const u = rx * 2.1 + 0.5 * Math.sin(ry * 2.7 + t * 0.4 + qx * 0.5);
          const v = ry * 2.1 - 0.45 * Math.cos(rx * 2.3 - t * 0.33 + qy * 0.5);
          const f1 = Math.sin(u * 3.2 + 1.4 * Math.sin(v * 2.6 + t * 0.55) + t * 0.3);
          const f2 = Math.sin(v * 3.6 - 1.2 * Math.sin(u * 2.9 - t * 0.43) + t * 0.2 + 1.7);
          const w1 = clamp01(0.5 + 0.5 * f1);
          const r1 = Math.pow(1 - Math.abs(f1), 5);
          const r2 = Math.pow(1 - Math.abs(f2), 7);
          const dk = 0.5 + 0.5 * edge;
          let cr = (0.01 + 0.025 * w1) * dk + r1 * 0.12 + r2 * 0.025;
          let cg = (0.028 + 0.18 * w1) * dk + r1 * 0.44 + r2 * 0.28;
          let cb = (0.25 + 0.55 * w1) * dk + r1 * 0.78 + r2 * 0.55;
          const vmod = 0.62 + 0.38 * Math.sin(u * 1.9 - v * 2.3 + t * 0.25);
          const vein = (Math.pow(r1 * r2, 1.3) * 1.7 + Math.pow(1 - Math.abs(f1), 15) * 0.5) * vmod;
          cr += vein * 0.72;
          cg += vein * 0.92;
          cb += vein * 1.0;
          const ang = Math.atan2(py, px);
          const eglow =
            Math.pow(edge, 2.2) *
            (0.3 + 0.7 * clamp01(0.5 + 0.5 * Math.sin(ang + t * 0.3 + 1.2))) *
            (0.4 + 0.6 * dk);
          cr += eglow * 0.06;
          cg += eglow * 0.36;
          cb += eglow * 0.7;
          const l1x = -0.48;
          const l1y = 0.72;
          const l1z = 0.5;
          const l1l = Math.sqrt(l1x * l1x + l1y * l1y + l1z * l1z);
          const kx = l1x / l1l;
          const ky = l1y / l1l;
          const kz = l1z / l1l;
          let hx = kx;
          let hy = ky;
          let hz = kz + 1;
          const hl = Math.sqrt(hx * hx + hy * hy + hz * hz);
          hx /= hl;
          hy /= hl;
          hz /= hl;
          const ndh = Math.max(0, ux * hx + uy * hy + uz * hz);
          const spec = Math.pow(ndh, 130) * 2.2;
          const rx3 = 2 * uz * ux;
          const ry3 = 2 * uz * uy;
          const rz3 = 2 * uz * uz - 1;
          const s1 = Math.max(0, rx3 * kx + ry3 * ky + rz3 * kz);
          const box = sstep(0.9, 0.985, s1);
          const s2 = Math.max(0, rx3 * 0.864 + ry3 * 0.181 + rz3 * 0.469);
          const strip = Math.pow(s2, 24) * 0.95;
          const fres = 0.04 + 0.76 * Math.pow(1 - uz, 3.6);
          const ey = ry3 * 0.5 + 0.5;
          const er = 0.07 + 0.16 * ey + box * 1.15 + strip * 0.34;
          const eg = 0.2 + 0.5 * ey + box * 1.15 + strip * 0.8;
          const eb = 0.6 + 0.36 * ey + box * 1.15 + strip * 1.0;
          const film = 0.5 + 0.5 * Math.sin(TAU * (uz * 2.4 + 0.18 * Math.sin(t * 0.3) + uy * 0.42 + ux * 0.2));
          const irm = 1 - film;
          const iw = Math.pow(1 - uz, 2.6) * (0.22 + 0.3 * th + 0.24 * st);
          const krim = Math.pow(1 - uz, 4) * clamp01(ux * -0.55 + uy * 0.65 + 0.45);
          const arim = Math.pow(1 - uz, 3) * clamp01(ux * 0.35 + uy * -0.6 + 0.5);
          let fr = cr * (1 - 0.55 * fres) + er * fres * 1.1 + spec + (0.62 + 0.38 * irm) * iw + krim * 0.5;
          let fg = cg * (1 - 0.55 * fres) + eg * fres * 1.1 + spec * 0.99 + (0.46 + 0.36 * irm) * iw + krim * 0.55 + arim * 0.3;
          let fb = cb * (1 - 0.55 * fres) + eb * fres * 1.1 + spec * 0.97 + (1.0 - 0.38 * irm) * iw + krim * 0.6 + arim * 0.5;
          fr = Math.pow(1 - Math.exp(-fr * 1.15), 0.4545);
          fg = Math.pow(1 - Math.exp(-fg * 1.15), 0.4545);
          fb = Math.pow(1 - Math.exp(-fb * 1.15), 0.4545);
          r = fr;
          g = fg;
          b = fb;
          a = clamp01((0.005 - d) / 0.0095);
        }
      }
      if (a === 0) {
        const sdx = (px - 0.012) * 0.996 - (py + 0.418) * 0.085;
        const sdy = (px - 0.012) * 0.085 + (py + 0.418) * 0.996;
        const sd = Math.sqrt((sdx / 0.325) ** 2 + (sdy / 0.078) ** 2);
        const soft = clamp01(1 - sd);
        const core = clamp01(1 - sd / 0.7);
        a = soft * soft * 0.2 + core * core * 0.15;
        const ccl = clamp01(1 - Math.sqrt(((px - 0.05) / 0.16) ** 2 + ((py + 0.454) / 0.014) ** 2));
        const ck = ccl * 0.72;
        r = 0.1 + (0.22 - 0.1) * ck;
        g = 0.27 + (0.78 - 0.27) * ck;
        b = 0.72 + (0.98 - 0.72) * ck;
        a = Math.min(1, a + ccl * ccl * 0.2);
      }
      data[idx] = Math.round(clamp01(r) * 255);
      data[idx + 1] = Math.round(clamp01(g) * 255);
      data[idx + 2] = Math.round(clamp01(b) * 255);
      data[idx + 3] = Math.round(clamp01(a) * 255);
    }
  }
};

type Ribbon = {
  a: number;
  b: number;
  phi: number;
  psi: number;
  phase: number;
  hue: number;
  wob: number;
  width: number;
  dir: number;
};

type RPoint = {
  x: number;
  y: number;
  z: number;
};

const RIBBONS: readonly Ribbon[] = [
  { a: 0.405, b: 0.33, phi: 1.04, psi: -0.18, phase: 0.4, hue: 0.04, wob: 0.05, width: 0.0042, dir: 1 },
  { a: 0.36, b: 0.29, phi: 0.8, psi: 0.66, phase: 2.5, hue: 0.42, wob: 0.07, width: 0.0034, dir: -1 },
];

const ribbonPoint = (s: number, rb: Ribbon, t: number, l: number, th: number, st: number): RPoint => {
  const theta = s * TAU + rb.phase + rb.dir * (t * (0.13 + 0.1 * th + 0.06 * l) + 0.34 * th + 0.1 * st);
  const rad =
    1 +
    rb.wob * Math.sin(2 * theta + t * 0.31 + rb.phase) +
    (0.03 + 0.07 * l) * Math.sin(3 * theta - t * 1.7 + rb.phase) * (0.3 + l + 0.3 * st) -
    0.055 * th;
  const ax = rb.a * (1 + 0.07 * st + 0.02 * l) * rad;
  const az = rb.b * (1 + 0.06 * st + 0.08 * l) * rad;
  const x = ax * Math.cos(theta);
  const z = az * Math.sin(theta);
  const y =
    0.026 * Math.sin(theta * 1.5 + rb.phase + t * 0.27) +
    0.04 * Math.sin(t * 0.21 + rb.phase) +
    0.012 * th * Math.sin(theta * 2 - t * 0.9);
  const cf = Math.cos(rb.phi);
  const sf = Math.sin(rb.phi);
  const y1 = y * cf - z * sf;
  const z1 = y * sf + z * cf;
  const cp = Math.cos(rb.psi);
  const sp = Math.sin(rb.psi);
  const x2 = x * cp - y1 * sp;
  const y2 = x * sp + y1 * cp;
  const persp = 1 / (1 - z1 * 0.22);
  return { x: x2 * persp, y: y2 * persp, z: z1 };
};

const drawRibbons = (
  ctx: CanvasRenderingContext2D,
  t: number,
  l: number,
  th: number,
  st: number,
): void => {
  const segs = 84;
  for (let ri = 0; ri < RIBBONS.length; ri++) {
    const rb = RIBBONS[ri];
    let prev = ribbonPoint(0, rb, t, l, th, st);
    for (let i = 1; i <= segs; i++) {
      const s = i / segs;
      const cur = ribbonPoint(s, rb, t, l, th, st);
      const mx = (prev.x + cur.x) * 0.5;
      const my = (prev.y + cur.y) * 0.5;
      const mz = (prev.z + cur.z) * 0.5;
      const front = sstep(-0.03, 0.07, mz);
      const occ = mz <= 0.025 ? sstep(0.33, 0.405, Math.hypot(mx, my)) : 1;
      const shim = 0.68 + 0.32 * Math.sin(s * TAU * 3 + t * 0.8 + rb.phase) ** 2;
      const taper = 0.55 + 0.45 * Math.sin(s * TAU * 2 + rb.phase + t * 0.2) ** 2;
      const alpha = (0.3 + 0.62 * front) * occ * shim * (0.8 + 0.2 * st + 0.08 * th);
      if (alpha > 0.015) {
        const col = palette(s + rb.hue + t * 0.018 + l * 0.08);
        ctx.lineCap = 'round';
        ctx.strokeStyle = rgba(col, alpha * 0.13);
        ctx.lineWidth = rb.width * taper * (3.4 + 2.2 * front);
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(cur.x, cur.y);
        ctx.stroke();
        ctx.strokeStyle = rgba(mixc(col, WHITE, 0.3 * front), alpha * 0.9);
        ctx.lineWidth = rb.width * taper * (0.35 + 0.95 * front);
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(cur.x, cur.y);
        ctx.stroke();
        if (front > 0.5) {
          ctx.strokeStyle = rgba(WHITE, alpha * front * 0.8);
          ctx.lineWidth = rb.width * taper * 0.38;
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(cur.x, cur.y);
          ctx.stroke();
        }
      }
      prev = cur;
    }
  }
};

const drawRipples = (ctx: CanvasRenderingContext2D, t: number, w: number): void => {
  if (w < 0.01) return;
  for (let i = 0; i < 5; i++) {
    const ph = (((t * 0.24 + i / 5) % 1) + 1) % 1;
    const rr = 0.27 + ph * 0.225;
    const a = Math.pow(Math.sin(Math.PI * ph), 1.15) * w;
    ctx.save();
    ctx.translate(0.004 * Math.sin(i * 2.1), 0.01);
    ctx.rotate(-0.13);
    ctx.beginPath();
    ctx.ellipse(0, 0, rr, rr * 0.72, 0, 0, TAU);
    ctx.strokeStyle = rgba(mixc(COBALT, AQUA, 0.4 + 0.45 * ph), a * 0.15);
    ctx.lineWidth = 0.02;
    ctx.stroke();
    ctx.strokeStyle = rgba(mixc(AQUA, COBALT, 0.35 * ph), a * 0.6);
    ctx.lineWidth = 0.0042;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(0, 0, rr, rr * 0.72, 0, -2.55, -1.25);
    ctx.strokeStyle = rgba(WHITE, a * 0.72);
    ctx.lineWidth = 0.003;
    ctx.stroke();
    ctx.restore();
  }
};

const drawThinking = (ctx: CanvasRenderingContext2D, t: number, w: number): void => {
  if (w < 0.01) return;
  for (let k = 0; k < 3; k++) {
    const start = k * 2.094 + t * 0.5;
    ctx.beginPath();
    for (let j = 0; j <= 26; j++) {
      const u = j / 26;
      const rr = 0.48 - 0.115 * u;
      const ang = start + u * 1.9;
      const x = rr * Math.cos(ang);
      const y = rr * Math.sin(ang) * 0.9 + 0.01;
      if (j === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = rgba(mixc(AQUA, CHAMP, k / 2), w * 0.24);
    ctx.lineWidth = 0.0032;
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  const count = 22;
  for (let i = 0; i < count; i++) {
    const seed = i * 2.399963;
    const ph = (((t * 0.16 + i / count) % 1) + 1) % 1;
    const rr = 0.45 - 0.245 * Math.pow(ph, 0.85) + 0.012 * Math.sin(seed * 3 + t * 0.7);
    const ang = seed + t * (0.42 + 0.25 * w) + ph * 2.9;
    const x = rr * Math.cos(ang);
    const y = rr * Math.sin(ang) * 0.9 + 0.01;
    const z = Math.sin(ang + 0.9);
    if (z < 0 && Math.hypot(x, y) < 0.355) continue;
    const a = Math.pow(Math.sin(Math.PI * ph), 0.8) * w * (0.35 + 0.65 * clamp01(z + 0.25));
    if (a < 0.012) continue;
    const col = i % 3 === 0 ? CHAMP : i % 3 === 1 ? AQUA : VIOLET;
    const rr2 = rr + 0.04;
    const ang2 = ang - 0.24;
    const x2 = rr2 * Math.cos(ang2);
    const y2 = rr2 * Math.sin(ang2) * 0.9 + 0.01;
    const g = ctx.createLinearGradient(x2, y2, x, y);
    g.addColorStop(0, rgba(col, 0));
    g.addColorStop(1, rgba(mixc(col, WHITE, 0.45), a * 0.85));
    ctx.strokeStyle = g;
    ctx.lineWidth = 0.0032 + 0.0018 * (i % 3 === 0 ? 1 : 0);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x, y);
    ctx.stroke();
    const rad = 0.004 + 0.0035 * (0.5 + 0.5 * Math.sin(seed + t * 1.3));
    const hg = ctx.createRadialGradient(x, y, 0, x, y, rad * 3.2);
    hg.addColorStop(0, rgba(WHITE, a));
    hg.addColorStop(0.32, rgba(col, a * 0.72));
    hg.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = hg;
    ctx.beginPath();
    ctx.arc(x, y, rad * 3.2, 0, TAU);
    ctx.fill();
  }
};

const drawStar = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  a: number,
  rot: number,
  col: RGB,
): void => {
  if (a < 0.01) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 1.25);
  halo.addColorStop(0, rgba(mixc(col, WHITE, 0.5), a * 0.55));
  halo.addColorStop(0.35, rgba(col, a * 0.28));
  halo.addColorStop(1, rgba(col, 0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.25, 0, TAU);
  ctx.fill();
  const star = (rr: number, c: RGB, al: number): void => {
    ctx.fillStyle = rgba(c, al);
    ctx.beginPath();
    ctx.moveTo(0, -rr);
    ctx.quadraticCurveTo(rr * 0.1, -rr * 0.1, rr, 0);
    ctx.quadraticCurveTo(rr * 0.1, rr * 0.1, 0, rr);
    ctx.quadraticCurveTo(-rr * 0.1, rr * 0.1, -rr, 0);
    ctx.quadraticCurveTo(-rr * 0.1, -rr * 0.1, 0, -rr);
    ctx.fill();
  };
  star(r, mixc(col, WHITE, 0.22), a * 0.9);
  star(r * 0.6, WHITE, a);
  ctx.restore();
};

const drawStarting = (ctx: CanvasRenderingContext2D, t: number, w: number): void => {
  if (w < 0.01) return;
  for (let i = 0; i < 3; i++) {
    const ph = (((t * 0.5 + i / 3) % 1) + 1) % 1;
    const rr = 0.255 + ph * 0.235;
    const a = Math.pow(1 - ph, 1.25) * sstep(0, 0.1, ph) * w;
    ctx.save();
    ctx.translate(0, 0.01);
    ctx.rotate(-0.12);
    ctx.beginPath();
    ctx.ellipse(0, 0, rr, rr * 0.88, 0, 0, TAU);
    ctx.strokeStyle = rgba(mixc(AQUA, CHAMP, 0.35 + 0.28 * i), a * 0.68);
    ctx.lineWidth = 0.0056;
    ctx.stroke();
    ctx.strokeStyle = rgba(WHITE, a * 0.62);
    ctx.lineWidth = 0.0022;
    ctx.stroke();
    ctx.restore();
  }
  for (let i = 0; i < 15; i++) {
    const ang = -2.85 + (i / 14) * 2.72 + 0.05 * Math.sin(t * 0.7 + i);
    const ph = (((t * 0.35 + i * 0.13) % 1) + 1) % 1;
    const r0 = 0.358 + 0.034 * ph + 0.012 * Math.sin(i * 1.7);
    const len = 0.055 + 0.05 * (0.5 + 0.5 * Math.sin(i * 2.3 + t * 2.1));
    const x0 = Math.cos(ang) * r0;
    const y0 = Math.sin(ang) * r0 * 0.93;
    const x1 = Math.cos(ang) * (r0 + len);
    const y1 = Math.sin(ang) * (r0 + len) * 0.93;
    const a = (0.35 + 0.65 * Math.sin(Math.PI * ph)) * w;
    const col = i % 4 === 0 ? CHAMP : i % 2 === 0 ? ICE : AQUA;
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, rgba(col, 0));
    g.addColorStop(0.4, rgba(mixc(col, WHITE, 0.35), a));
    g.addColorStop(1, rgba(col, 0));
    ctx.strokeStyle = g;
    ctx.lineWidth = 0.0045;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  for (let i = 0; i < 18; i++) {
    const ph = (((t * 0.28 + i / 18) % 1) + 1) % 1;
    const x = -0.36 + (i / 17) * 0.72 + 0.03 * Math.sin(i * 1.7 + t * 0.6);
    const y = -0.35 + ph * 0.66;
    const a = Math.sin(Math.PI * ph) * w * 0.9;
    if (a < 0.012) continue;
    const col = i % 3 === 0 ? CHAMP : i % 3 === 1 ? AQUA : VIOLET;
    const rr = 0.005 + 0.0045 * Math.sin(i * 2.1 + ph * 3.1) ** 2;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rr * 3.2);
    g.addColorStop(0, rgba(WHITE, a));
    g.addColorStop(0.35, rgba(col, a * 0.72));
    g.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, rr * 3.2, 0, TAU);
    ctx.fill();
  }
  drawStar(ctx, -0.16, 0.185, 0.085 * (0.82 + 0.18 * Math.sin(t * 2.6)), w, 0.22, ICE);
  drawStar(ctx, 0.195, 0.03, 0.036 * (0.8 + 0.2 * Math.sin(t * 1.9 + 1.2)), w * 0.9, -0.18, CHAMP);
};

const drawGlints = (ctx: CanvasRenderingContext2D, t: number, w: number): void => {
  if (w < 0.01) return;
  const glints: readonly { x: number; y: number; r: number; ph: number; sp: number; rot: number; c: RGB }[] = [
    { x: -0.17, y: 0.16, r: 0.022, ph: 0.2, sp: 0.6, rot: 0.3, c: ICE },
    { x: 0.19, y: 0.08, r: 0.015, ph: 1.7, sp: 0.47, rot: -0.2, c: CHAMP },
    { x: 0.08, y: -0.19, r: 0.018, ph: 3.1, sp: 0.55, rot: 0.5, c: AQUA },
    { x: -0.27, y: -0.07, r: 0.013, ph: 4.4, sp: 0.72, rot: -0.4, c: CHAMP },
    { x: 0.28, y: 0.22, r: 0.012, ph: 5.2, sp: 0.52, rot: 0.15, c: ICE },
  ];
  for (let i = 0; i < glints.length; i++) {
    const g = glints[i];
    const tw = 0.5 + 0.5 * Math.sin(t * g.sp + g.ph);
    const a = Math.pow(tw, 2.2) * w;
    if (a < 0.02) continue;
    const dx = 0.012 * Math.sin(t * 0.23 + g.ph);
    const dy = 0.01 * Math.cos(t * 0.19 + g.ph * 1.3);
    drawStar(ctx, g.x + dx, g.y + dy, g.r * (0.75 + 0.35 * tw), a, g.rot + 0.15 * Math.sin(t * 0.2 + g.ph), g.c);
  }
};

const drawOverlay = (
  ctx: CanvasRenderingContext2D,
  res: number,
  t: number,
  cur: Target,
): void => {
  ctx.setTransform(res, 0, 0, res, res * 0.5, res * 0.5);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.clearRect(-0.5, -0.5, 1, 1);
  const idleW = clamp01(1 - cur.l - cur.t - cur.s);
  drawRipples(ctx, t, cur.l);
  drawThinking(ctx, t, cur.t);
  drawRibbons(ctx, t, cur.l, cur.t, cur.s);
  drawStarting(ctx, t, cur.s);
  drawGlints(ctx, t, idleW);
};

export default function Liquid({ state }: { state: LiquidState }) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const glRef = useRef<HTMLCanvasElement | null>(null);
  const fbRef = useRef<HTMLCanvasElement | null>(null);
  const fxRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<LiquidState>(state);
  const notifyRef = useRef<((next: LiquidState) => void) | null>(null);

  useEffect(() => {
    stateRef.current = state;
    notifyRef.current?.(state);
  }, [state]);

  useEffect(() => {
    const root = rootRef.current;
    const glCanvas = glRef.current;
    const fbCanvas = fbRef.current;
    const fxCanvas = fxRef.current;
    if (!root || !glCanvas || !fbCanvas || !fxCanvas) return;
    const fbCtx = fbCanvas.getContext('2d');
    const fx = fxCanvas.getContext('2d');
    const small = document.createElement('canvas');
    const smallCtx = small.getContext('2d');
    if (!fbCtx || !fx || !smallCtx) return;

    let disposed = false;
    let raf = 0;
    let lastNow = 0;
    let lastDraw = 0;
    let simT = 2.35;
    let glRes = 0;
    let fbRes = 0;
    let fxRes = 0;
    let glScale = 1;
    let slowSum = 0;
    let slowFrames = 0;
    let mode: 'gl' | '2d' = 'gl';
    let gs: GLState | null = initGL(glCanvas);
    let fbImg: ImageData | null = null;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const r0 = root.getBoundingClientRect();
    let inView = r0.width > 0 && r0.height > 0 && r0.bottom > 0 && r0.right > 0 && r0.top < vh && r0.left < vw;
    let docHidden = document.hidden;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let reduced = mq.matches;
    const cur: Target = { ...targetFor(stateRef.current) };

    const setStage = (next: 'gl' | '2d'): void => {
      mode = next;
      glCanvas.style.display = next === 'gl' ? 'block' : 'none';
      fbCanvas.style.display = next === 'gl' ? 'none' : 'block';
    };
    setStage(gs ? 'gl' : '2d');

    const releaseGL = (): void => {
      if (!gs) return;
      const g = gs.gl;
      if (!g.isContextLost()) {
        g.deleteBuffer(gs.buffer);
        g.deleteProgram(gs.program);
      }
      gs = null;
    };

    const resize = (): void => {
      const rect = root.getBoundingClientRect();
      const size = Math.max(1, Math.min(rect.width, rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const g = Math.max(160, Math.min(520, Math.round(size * dpr * 1.42 * glScale)));
      if (glCanvas.width !== g) {
        glCanvas.width = g;
        glCanvas.height = g;
      }
      glRes = g;
      const f = Math.max(96, Math.min(240, Math.round(size * Math.min(dpr, 1.5) * 0.82)));
      if (fbCanvas.width !== f) {
        fbCanvas.width = f;
        fbCanvas.height = f;
        fbImg = null;
      }
      fbRes = f;
      small.width = f;
      small.height = f;
      fbImg = null;
      const x = Math.max(160, Math.min(600, Math.round(size * dpr * 1.3)));
      if (fxCanvas.width !== x) {
        fxCanvas.width = x;
        fxCanvas.height = x;
      }
      fxRes = x;
    };

    const snap = (st: LiquidState): void => {
      const tg = targetFor(st);
      cur.l = tg.l;
      cur.t = tg.t;
      cur.s = tg.s;
    };

    const advance = (dt: number): void => {
      const tg = targetFor(stateRef.current);
      const k = 1 - Math.exp(-dt * 4.6);
      cur.l += (tg.l - cur.l) * k;
      cur.t += (tg.t - cur.t) * k;
      cur.s += (tg.s - cur.s) * k;
      simT += dt * (0.62 + 0.2 * cur.l + 0.46 * cur.t + 0.8 * cur.s);
    };

    const renderGL = (): void => {
      if (!gs) return;
      const { gl, program, loc } = gs;
      gl.viewport(0, 0, glRes, glRes);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program);
      gl.uniform2f(loc.res, glRes, glRes);
      gl.uniform1f(loc.time, simT);
      gl.uniform1f(loc.listen, cur.l);
      gl.uniform1f(loc.think, cur.t);
      gl.uniform1f(loc.start, cur.s);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const renderFallback = (): void => {
      if (!fbImg || fbImg.width !== fbRes) fbImg = fbCtx.createImageData(fbRes, fbRes);
      paintFallback(fbImg, fbRes, simT, cur.l, cur.t, cur.s);
      smallCtx.putImageData(fbImg, 0, 0);
      fbCtx.setTransform(1, 0, 0, 1, 0, 0);
      fbCtx.clearRect(0, 0, fbRes, fbRes);
      fbCtx.imageSmoothingEnabled = true;
      fbCtx.imageSmoothingQuality = 'high';
      fbCtx.drawImage(small, 0, 0, fbRes, fbRes);
    };

    const draw = (): void => {
      if (disposed) return;
      if (mode === 'gl' && gs && !gs.gl.isContextLost()) {
        renderGL();
      } else {
        if (mode === 'gl') {
          releaseGL();
          setStage('2d');
        }
        renderFallback();
      }
      drawOverlay(fx, fxRes, simT, cur);
    };

    const active = (): boolean => !disposed && inView && !docHidden;
    const stopRaf = (): void => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };
    const loop = (now: number): void => {
      raf = 0;
      if (!active() || reduced) return;
      const dt = lastNow ? Math.min(0.06, Math.max(0, (now - lastNow) / 1000)) : 0;
      lastNow = now;
      if (mode === 'gl' && dt > 0) {
        slowSum += dt;
        slowFrames++;
        if (slowFrames >= 6) {
          const avg = slowSum / slowFrames;
          slowSum = 0;
          slowFrames = 0;
          if (avg > 0.048) {
            if (glScale > 0.75) {
              glScale = 0.72;
              resize();
              lastDraw = 0;
            } else {
              releaseGL();
              setStage('2d');
              slowSum = 0;
              slowFrames = 0;
              lastDraw = 0;
            }
          }
        }
      }
      advance(dt);
      if (lastDraw === 0 || now - lastDraw >= FRAME_MS - 2.2) {
        lastDraw = now;
        draw();
      }
      raf = requestAnimationFrame(loop);
    };
    const kick = (): void => {
      if (raf || !active() || reduced) return;
      raf = requestAnimationFrame(loop);
    };
    const refresh = (): void => {
      if (!active()) return;
      if (reduced) {
        snap(stateRef.current);
        draw();
        return;
      }
      if (!raf) lastNow = 0;
      lastDraw = 0;
      kick();
    };

    const ro = new ResizeObserver(() => {
      resize();
      if (!active()) return;
      if (reduced) {
        draw();
      } else {
        lastDraw = 0;
        kick();
      }
    });
    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const was = inView;
        inView = entry.isIntersecting && entry.intersectionRatio > 0;
        if (!inView) {
          stopRaf();
          lastNow = 0;
          return;
        }
        if (!was) {
          lastNow = 0;
          lastDraw = 0;
          if (reduced) draw();
          else kick();
        }
      },
      { threshold: 0.01 },
    );
    const onVis = (): void => {
      docHidden = document.hidden;
      if (docHidden) {
        stopRaf();
        lastNow = 0;
        return;
      }
      lastNow = 0;
      lastDraw = 0;
      if (reduced) {
        if (active()) draw();
      } else {
        kick();
      }
    };
    const onMq = (): void => {
      reduced = mq.matches;
      if (reduced) {
        stopRaf();
        snap(stateRef.current);
        if (active()) draw();
      } else {
        lastNow = 0;
        lastDraw = 0;
        kick();
      }
    };
    const onLost = (ev: Event): void => {
      ev.preventDefault();
      releaseGL();
      setStage('2d');
      slowSum = 0;
      slowFrames = 0;
      if (!active()) return;
      if (reduced) draw();
      else {
        lastDraw = 0;
        kick();
      }
    };
    const onRestored = (): void => {
      const next = initGL(glCanvas);
      if (next) {
        gs = next;
        setStage('gl');
      }
      if (!active()) return;
      if (reduced) draw();
      else {
        lastDraw = 0;
        kick();
      }
    };
    const notify = (next: LiquidState): void => {
      stateRef.current = next;
      if (reduced) {
        snap(next);
        if (active()) draw();
        return;
      }
      refresh();
    };
    notifyRef.current = notify;

    resize();
    if (active()) draw();
    ro.observe(root);
    io.observe(root);
    document.addEventListener('visibilitychange', onVis);
    mq.addEventListener('change', onMq);
    glCanvas.addEventListener('webglcontextlost', onLost);
    glCanvas.addEventListener('webglcontextrestored', onRestored);
    if (!reduced) kick();

    return () => {
      disposed = true;
      stopRaf();
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      mq.removeEventListener('change', onMq);
      glCanvas.removeEventListener('webglcontextlost', onLost);
      glCanvas.removeEventListener('webglcontextrestored', onRestored);
      if (notifyRef.current === notify) notifyRef.current = null;
      releaseGL();
    };
  }, []);

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        userSelect: 'none',
        background: 'transparent',
        contain: 'layout paint style',
      }}
    >
      <canvas
        ref={glRef}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }}
      />
      <canvas
        ref={fbRef}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'none' }}
      />
      <canvas
        ref={fxRef}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }}
      />
    </div>
  );
}



