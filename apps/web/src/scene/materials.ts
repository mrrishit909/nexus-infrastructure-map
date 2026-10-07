// Shaders: a dark Earth (city lights over a dim day map) and facility points whose shape carries the type and colour the state.
import * as THREE from "three";

export const POINT_KIND = { landing_station: 0, data_center: 1, substation: 2, power_plant: 3, port: 4 } as const;
export const STATE = { up: 0, backup: 1, down: 2 } as const;

export function darkEarthMaterial(day: THREE.Texture, night: THREE.Texture) {
  return new THREE.ShaderMaterial({
    uniforms: { uDay: { value: day }, uNight: { value: night }, uDim: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vUv; varying vec3 vN; void main() { vUv = uv; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uDay; uniform sampler2D uNight; uniform float uDim; varying vec2 vUv; varying vec3 vN;
      void main() {
        vec3 d = texture2D(uDay, vUv).rgb * 0.16;
        vec3 n = texture2D(uNight, vUv).rgb * vec3(1.0, 0.82, 0.55) * 0.55;
        gl_FragColor = vec4((d + n) * (1.0 - 0.5 * uDim), 1.0);
      }`,
  });
}

export function rimMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.BackSide, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `varying vec3 vN; varying vec3 vV; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `varying vec3 vN; varying vec3 vV; void main() { float r = pow(1.0 - abs(dot(vN, vV)), 3.0); gl_FragColor = vec4(vec3(0.25, 0.45, 0.9) * r, r * 0.6); }`,
  });
}

/** Facility points: landing station = disc, data centre = square, substation = diamond, power plant = triangle, port = ring. */
export function facilityMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uScale: { value: 1 }, uColors: { value: [new THREE.Color("#7fd3ff"), new THREE.Color("#ffb454"), new THREE.Color("#ff6b5a")] }, uFocus: { value: -1 } },
    vertexShader: /* glsl */ `
      attribute float kind; attribute float st; attribute float shown; attribute float pid;
      uniform float uScale; uniform float uFocus;
      varying float vKind; varying float vSt; varying float vShown; varying float vFocus;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        // hide points on the far side of the globe (the globe's depth would hide them too, but points have no depth write)
        vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
        float facing = dot(normalize(wp), normalize(cameraPosition - wp));
        vShown = shown * smoothstep(-0.05, 0.08, facing);
        vKind = kind; vSt = st; vFocus = abs(pid - uFocus) < 0.5 ? 1.0 : 0.0;
        float size = kind < 0.5 ? 7.0 : kind < 1.5 ? 6.0 : kind < 2.5 ? 6.0 : kind < 3.5 ? 7.0 : 7.0;
        gl_PointSize = (size + 5.0 * vFocus) * uScale * clamp(2.2 / -mv.z, 0.7, 2.2);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColors[3];
      varying float vKind; varying float vSt; varying float vShown; varying float vFocus;
      void main() {
        if (vShown < 0.01) discard;
        vec2 c = gl_PointCoord - 0.5;
        int k = int(vKind + 0.5);
        float inside;
        if (k == 0) inside = step(length(c), 0.42);
        else if (k == 1) inside = step(max(abs(c.x), abs(c.y)), 0.36);
        else if (k == 2) inside = step(abs(c.x) + abs(c.y), 0.45);
        else if (k == 3) inside = step(abs(c.x), (c.y + 0.42) * 0.62) * step(c.y, 0.34); // triangle, apex up (point y runs down)
        else inside = step(length(c), 0.44) * step(0.26, length(c));
        if (inside < 0.5) discard;
        vec3 col = uColors[int(vSt + 0.5)];
        if (vFocus > 0.5 && length(c) > 0.38) col = vec3(1.0);
        gl_FragColor = vec4(col, vShown * 0.95);
      }`,
  });
}
