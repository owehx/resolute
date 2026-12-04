/**
 * The aide's orb. A dense icosphere whose surface is driven by the live voice:
 *
 *   low band  (60–250 Hz)   big, slow lobes that swell the whole body
 *   mid band  (250 Hz–2 kHz) ripples travelling across the skin
 *   high band (2–6 kHz)     sharp ridged-noise spikes that grow out of the surface
 *   onsets                  a burst that throws the spikes outward, then settles
 *
 * Normals are rebuilt in the vertex shader, so light follows every spike. The skin has
 * a fresnel rim, an emissive core that brightens with loudness, hotter spike tips and a
 * faint iridescence. A halo of particles orbits the orb and sparks on every onset.
 * Everything is read per frame from the voice client — no React renders in the loop.
 */
import { Canvas, useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import type { RealtimeVoice, VoiceState } from './realtime'

// Ashima Arts / Stefan Gustavson 3D simplex noise (MIT).
const NOISE = /* glsl */ `
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
`

const SHAPE = /* glsl */ `
uniform float uTime; uniform float uBase; uniform float uLow; uniform float uMid; uniform float uHigh;
uniform float uBurst; uniform float uSpike; uniform float uSwirl;
${NOISE}
vec3 swirl(vec3 d, float a){ float c = cos(a), s = sin(a); return vec3(c*d.x - s*d.z, d.y, s*d.x + c*d.z); }
// Returns (total displacement, spike part).
vec2 shape(vec3 d){
  float t = uTime;
  // Thinking: the field twists slowly around the vertical axis.
  vec3 q = swirl(d, uSwirl * (d.y * 2.2 + t * 0.6));
  float calm  = snoise(q * 1.15 + vec3(t*0.21, t*0.17, t*0.19)) * uBase;
  float lobes = snoise(q * 0.85 + vec3(-t*0.13, t*0.09, t*0.11)) * (uLow * 0.24);
  float ripple = snoise(q * 3.4 + vec3(t*0.9, -t*0.7, t*0.6)) * (uMid * 0.075);
  // Ridged noise: 1-|n| peaks along thin ridges; a high power turns ridges into needles.
  float r1 = pow(1.0 - abs(snoise(q * 4.6 + vec3(t*0.33, t*0.29, -t*0.31))), 6.0);
  float r2 = pow(1.0 - abs(snoise(q * 9.5 - vec3(t*0.55))), 9.0);
  float spikes = (r1 + 0.55 * r2) * (uHigh * 0.5 + uBurst * 0.5 + uMid * 0.28) * uSpike;
  return vec2(calm + lobes + ripple + spikes, spikes);
}
`

const VERT = /* glsl */ `
${SHAPE}
varying vec3 vNormal; varying vec3 vView; varying float vDisp; varying float vSpike; varying vec3 vDir;
vec3 surf(vec3 d){ return d * (1.0 + shape(d).x); }
void main(){
  vec3 d = normalize(position);
  vec3 t1 = normalize(cross(d, abs(d.y) < 0.99 ? vec3(0.0,1.0,0.0) : vec3(1.0,0.0,0.0)));
  vec3 t2 = cross(d, t1);
  vec2 sh = shape(d);
  vec3 p = d * (1.0 + sh.x);
  float e = 0.006;
  vec3 n = normalize(cross(surf(normalize(d + t1*e)) - p, surf(normalize(d + t2*e)) - p));
  if (dot(n, d) < 0.0) n = -n;
  vDisp = sh.x; vSpike = sh.y; vDir = d;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vNormal = normalize(normalMatrix * n);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`

const FRAG = /* glsl */ `
uniform vec3 uA; uniform vec3 uB; uniform vec3 uRim; uniform vec3 uHot;
uniform float uTime; uniform float uRms; uniform float uIrid; uniform float uBurst;
varying vec3 vNormal; varying vec3 vView; varying float vDisp; varying float vSpike; varying vec3 vDir;
void main(){
  vec3 n = normalize(vNormal);
  vec3 v = normalize(vView);
  float facing = max(dot(n, v), 0.0);
  float fres = pow(1.0 - facing, 2.6);
  // Body: deep in the troughs, bright on the crests.
  vec3 base = mix(uA, uB, smoothstep(-0.10, 0.20, vDisp));
  vec3 L1 = normalize(vec3(0.4, 0.8, 0.55));
  vec3 L2 = normalize(vec3(-0.7, -0.2, 0.5));
  float key = max(dot(n, L1), 0.0);
  float fill = max(dot(n, L2), 0.0);
  vec3 col = base * (0.30 + 0.62 * key + 0.16 * fill);
  // Inner light: the core shines through where the skin faces the camera.
  col += uB * pow(facing, 3.0) * (0.10 + uRms * 0.75);
  // Thin-film iridescence on the grazing angles.
  vec3 irid = 0.5 + 0.5 * cos(6.2831 * (vec3(0.0, 0.33, 0.67) + fres * 0.85 + vDisp * 2.2 + uTime * 0.03));
  col += irid * fres * uIrid;
  // Rim light, hotter while loud.
  col += uRim * fres * (0.85 + uRms * 1.6);
  // Spike tips run hot.
  float tip = smoothstep(0.02, 0.22, vSpike);
  col = mix(col, uHot * (1.15 + uBurst * 0.6), tip * 0.85);
  col += uHot * tip * tip * (0.35 + uRms * 0.8);
  // Specular glint.
  col += vec3(1.0) * pow(max(dot(reflect(-v, n), L1), 0.0), 36.0) * 0.45;
  gl_FragColor = vec4(col, 1.0);
}
`

/* ── The spark halo ─────────────────────────────────────────────────────── */

const HALO_VERT = /* glsl */ `
uniform float uTime; uniform float uBurst; uniform float uRms; uniform float uPx;
attribute vec4 aSeed;
varying float vAlpha;
void main(){
  // Each particle orbits on its own tilted ring; onsets throw it outward.
  float a = aSeed.x * 6.2831 + uTime * (0.08 + aSeed.y * 0.22) * (aSeed.z > 0.5 ? 1.0 : -1.0);
  float tilt = (aSeed.w - 0.5) * 1.6;
  vec3 p = vec3(cos(a), sin(a) * sin(tilt), sin(a) * cos(tilt));
  float r = 1.32 + aSeed.y * 0.42 + uRms * 0.12 + uBurst * (0.18 + aSeed.w * 0.55);
  vec4 mv = modelViewMatrix * vec4(p * r, 1.0);
  gl_Position = projectionMatrix * mv;
  float spark = uBurst * step(0.55, aSeed.z);
  gl_PointSize = uPx * (1.0 + aSeed.y * 1.6 + spark * 3.0) * (3.4 / -mv.z);
  vAlpha = (0.18 + aSeed.w * 0.35 + uRms * 0.4 + spark * 0.9) * smoothstep(-1.2, 0.6, p.z * cos(tilt));
}
`
const HALO_FRAG = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
void main(){
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  float g = smoothstep(0.5, 0.0, d);
  gl_FragColor = vec4(uColor * (0.7 + g), g * g * vAlpha);
}
`

type Palette = {
  a: string // troughs
  b: string // crests / core
  rim: string
  hot: string // spike tips
  base: number // calm displacement
  speed: number // flow speed
  irid: number
  spike: number // how much the voice may spike the skin (0..1)
  swirl: number
}

const PALETTE: Record<VoiceState, Palette> = {
  idle: { a: '#5f6a82', b: '#e3e8f3', rim: '#9fb0d0', hot: '#ffffff', base: 0.035, speed: 0.35, irid: 0.16, spike: 0, swirl: 0 },
  disabled: { a: '#545966', b: '#a6aab5', rim: '#7d8494', hot: '#c9ccd4', base: 0.02, speed: 0.2, irid: 0.05, spike: 0, swirl: 0 },
  connecting: { a: '#4d67b0', b: '#dbe6ff', rim: '#8fb3ff', hot: '#ffffff', base: 0.06, speed: 0.9, irid: 0.28, spike: 0, swirl: 0.25 },
  listening: { a: '#2f5fd0', b: '#eef5ff', rim: '#7fb2ff', hot: '#dff0ff', base: 0.045, speed: 0.5, irid: 0.3, spike: 0.38, swirl: 0 },
  thinking: { a: '#4a35b8', b: '#d9ceff', rim: '#a78bfa', hot: '#efe7ff', base: 0.09, speed: 1.3, irid: 0.6, spike: 0, swirl: 1 },
  speaking: { a: '#3b3f8f', b: '#fff6ea', rim: '#8f9bff', hot: '#ffe6bf', base: 0.04, speed: 0.7, irid: 0.36, spike: 1, swirl: 0 },
  error: { a: '#5e272b', b: '#c98a8c', rim: '#e5484d', hot: '#f3b3b5', base: 0.025, speed: 0.25, irid: 0.06, spike: 0, swirl: 0 },
}

/** One envelope per uniform so state changes glide instead of popping. */
const ease = (cur: number, target: number, rate: number, dt: number) => cur + (target - cur) * (1 - Math.exp(-dt * rate))

function Blob({ voice, reduced }: { voice: RealtimeVoice; reduced: boolean }) {
  const mesh = useRef<THREE.Mesh>(null)
  const glow = useRef<THREE.Sprite>(null)
  const geo = useMemo(() => {
    const g = new THREE.IcosahedronGeometry(1, 72)
    g.deleteAttribute('normal')
    g.deleteAttribute('uv')
    return mergeVertices(g) // ~52k shared vertices instead of ~311k
  }, [])
  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uBase: { value: 0.04 },
      uLow: { value: 0 },
      uMid: { value: 0 },
      uHigh: { value: 0 },
      uBurst: { value: 0 },
      uRms: { value: 0 },
      uSpike: { value: 0 },
      uSwirl: { value: 0 },
      uIrid: { value: 0.3 },
      uA: { value: new THREE.Color(PALETTE.idle.a) },
      uB: { value: new THREE.Color(PALETTE.idle.b) },
      uRim: { value: new THREE.Color(PALETTE.idle.rim) },
      uHot: { value: new THREE.Color(PALETTE.idle.hot) },
    }),
    [],
  )
  const halo = useMemo(() => {
    const N = 720
    const seeds = new Float32Array(N * 4)
    for (let i = 0; i < N * 4; i++) seeds[i] = Math.random()
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3))
    g.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4))
    const m = new THREE.ShaderMaterial({
      vertexShader: HALO_VERT,
      fragmentShader: HALO_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uBurst: { value: 0 },
        uRms: { value: 0 },
        uPx: { value: 2.2 * Math.min(2, window.devicePixelRatio || 1) },
        uColor: { value: new THREE.Color('#9fb7ff') },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    return { g, m }
  }, [])
  const glowTex = useMemo(() => {
    const c = document.createElement('canvas')
    c.width = c.height = 128
    const g = c.getContext('2d')!
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64)
    grad.addColorStop(0, 'rgba(255,255,255,0.6)')
    grad.addColorStop(0.3, 'rgba(255,255,255,0.2)')
    grad.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = grad
    g.fillRect(0, 0, 128, 128)
    return new THREE.CanvasTexture(c)
  }, [])
  const tmp = useMemo(() => new THREE.Color(), [])
  const clock = useRef(0)
  const kick = useRef(0)

  useFrame((_, rawDt) => {
    const dt = Math.min(0.05, rawDt)
    const p = PALETTE[voice.state] ?? PALETTE.idle
    const b = voice.bands
    // Reduced motion: a gentle swell with the voice, no spikes, no flow.
    const spikeGate = reduced ? 0 : p.spike
    const u = uniforms
    clock.current += dt * (reduced ? 0.08 : p.speed + b.rms * 0.9 + b.burst * 0.6)
    u.uTime.value = clock.current
    u.uBase.value = ease(u.uBase.value, reduced ? 0.02 : p.base, 3, dt)
    u.uLow.value = ease(u.uLow.value, reduced ? 0 : b.low, 9, dt)
    u.uMid.value = ease(u.uMid.value, reduced ? 0 : b.mid, 14, dt)
    u.uHigh.value = ease(u.uHigh.value, b.high, 22, dt)
    u.uRms.value = ease(u.uRms.value, b.rms, 16, dt)
    // A burst kicks in instantly and settles on its own.
    kick.current = Math.max(kick.current * Math.exp(-dt * 3.2), b.burst)
    u.uBurst.value = reduced ? 0 : kick.current
    u.uSpike.value = ease(u.uSpike.value, spikeGate, 5, dt)
    u.uSwirl.value = ease(u.uSwirl.value, reduced ? 0 : p.swirl, 2, dt)
    u.uIrid.value = ease(u.uIrid.value, p.irid, 3, dt)
    // An official on the line tints the orb with their color (except thinking and error).
    const tint = voice.persona?.color
    const tinted = !!tint && ['listening', 'speaking', 'connecting'].includes(voice.state)
    const k = 1 - Math.exp(-dt * 4)
    u.uA.value.lerp(tmp.set(tinted ? tint! : p.a), k)
    u.uB.value.lerp(tmp.set(p.b), k)
    u.uRim.value.lerp(tmp.set(tinted ? tint! : p.rim), k)
    u.uHot.value.lerp(tmp.set(p.hot), k)
    if (mesh.current) {
      mesh.current.rotation.y += dt * (reduced ? 0.02 : 0.14)
      mesh.current.rotation.x = Math.sin(clock.current * 0.1) * 0.12
      mesh.current.scale.setScalar(1 + b.rms * (reduced ? 0.06 : 0.05) + b.low * 0.03)
    }
    if (glow.current) {
      glow.current.scale.setScalar(3.3 + b.rms * 1.3 + kick.current * 0.6)
      const sm = glow.current.material as THREE.SpriteMaterial
      sm.color.copy(u.uRim.value)
      sm.opacity = 0.3 + b.rms * 0.55
    }
    const hu = halo.m.uniforms
    hu.uTime.value = clock.current
    hu.uBurst.value = reduced ? 0 : kick.current
    hu.uRms.value = u.uRms.value
    ;(hu.uColor.value as THREE.Color).lerp(tmp.set(tinted ? tint! : p.rim), k)
  })

  return (
    <>
      <sprite ref={glow} position={[0, 0, -1.2]}>
        <spriteMaterial map={glowTex} transparent depthWrite={false} blending={THREE.AdditiveBlending} />
      </sprite>
      {!reduced && <points geometry={halo.g} material={halo.m} frustumCulled={false} />}
      <mesh ref={mesh} geometry={geo}>
        <shaderMaterial vertexShader={VERT} fragmentShader={FRAG} uniforms={uniforms} />
      </mesh>
    </>
  )
}

export function Orb3D({ voice, className, reduced = false }: { voice: RealtimeVoice; className?: string; reduced?: boolean }) {
  return (
    <div className={className}>
      <Canvas
        camera={{ position: [0, 0, 3.9], fov: 38 }}
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
        style={{ width: '100%', height: '100%' }}
      >
        <Blob voice={voice} reduced={reduced} />
      </Canvas>
    </div>
  )
}

/** A CSS orb for places a WebGL canvas would be overkill (the launcher). */
export function OrbDot({ state, color, className }: { state: VoiceState; color?: string; className?: string }) {
  const p = PALETTE[state] ?? PALETTE.idle
  const rim = color ?? (state === 'idle' ? '#86a8ff' : p.rim)
  return (
    <span
      className={className}
      style={{
        background:
          state === 'disabled'
            ? '#6b7080'
            : `radial-gradient(circle at 36% 30%, #ffffff 0%, ${rim} 40%, ${color ?? '#4b62d6'} 76%, #141a3e 100%)`,
        boxShadow: state === 'disabled' ? 'none' : `0 0 14px 2px ${rim}88`,
      }}
    />
  )
}
