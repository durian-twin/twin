// Vẽ Gaussian splat dị hướng có trộn alpha (sắp xa→gần), dùng cho bản dựng kind "gsplat".
// File .splat: mỗi đốm 32 byte = tâm 3f, cỡ 3f, màu rgba 4u8, quaternion wxyz 4u8.
import * as THREE from "three";

const TW = 2048; // bề rộng texture dữ liệu: 4 texel / đốm

const VERT = `precision highp float; precision highp int; precision highp sampler2D;
  attribute float splatIndex;
  uniform sampler2D uData; uniform vec2 uViewport; uniform float uScale; uniform int uShow; uniform float uH; uniform int uMode; uniform vec3 uTint[5];
  varying vec4 vC; varying vec2 vP;
  vec3 ramp(float t){ t = clamp(t,0.0,1.0); vec3 a=vec3(0.16,0.30,0.75), b=vec3(0.12,0.70,0.45), c=vec3(0.95,0.80,0.20), d=vec3(0.85,0.30,0.15);
    return t<0.33? mix(a,b,t/0.33) : t<0.66? mix(b,c,(t-0.33)/0.33) : mix(c,d,(t-0.66)/0.34); }
  ivec2 at(int i){ return ivec2(i % ${TW}, i / ${TW}); }
  void main(){
    int i = int(splatIndex + 0.5) * 4;
    vec4 d0 = texelFetch(uData, at(i), 0), d1 = texelFetch(uData, at(i+1), 0), d2 = texelFetch(uData, at(i+2), 0), d3 = texelFetch(uData, at(i+3), 0);
    int layer = int(d0.w + 0.5);
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    if ((uShow & (1 << layer)) == 0) return;
    if (d3.a < 0.02) return;   // đốm gần như trong suốt: bỏ, đỡ tô điểm ảnh (lag)
    vec4 world = modelMatrix * vec4(d0.xyz, 1.0);
    vec4 cam = viewMatrix * world;
    bool persp = projectionMatrix[3][3] < 0.5;
    if (persp && cam.z > -0.05) return;
    vec4 clip = projectionMatrix * cam;
    if (persp && (abs(clip.x) > 1.4 * clip.w || abs(clip.y) > 1.4 * clip.w)) return;
    mat3 S = mat3(d1.x, d1.y, d1.z,  d1.y, d2.x, d2.y,  d1.z, d2.y, d2.z) * (uScale * uScale);
    mat3 M = mat3(viewMatrix * modelMatrix);
    mat3 V = M * S * transpose(M);
    float fx = projectionMatrix[0][0] * uViewport.x * 0.5, fy = projectionMatrix[1][1] * uViewport.y * 0.5;
    vec3 jx, jy;
    if (persp) { float z = cam.z; jx = vec3(-fx / z, 0.0, fx * cam.x / (z*z)); jy = vec3(0.0, -fy / z, fy * cam.y / (z*z)); }
    else { jx = vec3(fx, 0.0, 0.0); jy = vec3(0.0, fy, 0.0); }
    float a = dot(jx, V * jx) + 0.3, d = dot(jy, V * jy) + 0.3, b = dot(jx, V * jy);
    float mid = 0.5 * (a + d), rad = length(vec2(0.5 * (a - d), b));
    float l1 = mid + rad, l2 = max(mid - rad, 0.1);
    vec2 e = abs(b) > 1e-6 ? normalize(vec2(b, l1 - a)) : (a >= d ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
    vec2 major = min(sqrt(2.0 * l1), 256.0) * e, minor = min(sqrt(2.0 * l2), 256.0) * vec2(e.y, -e.x);
    vec2 px = position.x * major + position.y * minor;
    clip.xy += px * 2.0 / uViewport * clip.w;
    gl_Position = clip;
    vP = position.xy;
    vec3 c = d3.rgb; float lum = dot(c, vec3(0.299, 0.587, 0.114));
    if (uMode == 1) c = uTint[layer] * (0.45 + 0.9 * lum);
    else if (uMode == 2) c = ramp(world.y / uH);
    else if (uMode == 3) c = vec3(0.25 + 0.6 * lum);
    else if (uMode == 4) c = uTint[layer];
    vC = vec4(c, d3.a);
  }`;
const FRAG = `precision highp float; varying vec4 vC; varying vec2 vP;
  void main(){ float r2 = dot(vP, vP); if (r2 > 4.0) discard; float a = vC.a * exp(-r2); if (a < 0.006) discard; gl_FragColor = vec4(vC.rgb * a, a); }`;

export function makeGSplat(buf, labels, onStale) {
  const n = Math.floor(buf.byteLength / 32), f = new Float32Array(buf), u = new Uint8Array(buf);
  const rows = Math.ceil((n * 4) / TW), data = new Float32Array(TW * rows * 4), pos = new Float32Array(n * 3);
  const counts = [0, 0, 0, 0, 0], q = new THREE.Quaternion(), R = new THREE.Matrix4();
  const box = new THREE.Box3(), p = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const x = f[i * 8], y = f[i * 8 + 1], z = f[i * 8 + 2], s = [f[i * 8 + 3], f[i * 8 + 4], f[i * 8 + 5]];
    const layer = labels ? Math.min(4, labels[i]) : 0; counts[layer]++;
    q.set((u[i * 32 + 29] - 128) / 128, (u[i * 32 + 30] - 128) / 128, (u[i * 32 + 31] - 128) / 128, (u[i * 32 + 28] - 128) / 128).normalize();
    const m = R.makeRotationFromQuaternion(q).elements; // cột-ưu-tiên
    let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
    for (let k = 0; k < 3; k++) {
      const w = s[k] * s[k], ax = m[k * 4], ay = m[k * 4 + 1], az = m[k * 4 + 2];
      xx += w * ax * ax; xy += w * ax * ay; xz += w * ax * az; yy += w * ay * ay; yz += w * ay * az; zz += w * az * az;
    }
    data.set([x, y, z, layer, xx, xy, xz, 0, yy, yz, zz, 0, u[i * 32 + 24] / 255, u[i * 32 + 25] / 255, u[i * 32 + 26] / 255, u[i * 32 + 27] / 255], i * 16);
    pos.set([x, y, z], i * 3); box.expandByPoint(p.set(x, y, z));
  }
  const tex = new THREE.DataTexture(data, TW, rows, THREE.RGBAFormat, THREE.FloatType);
  tex.needsUpdate = true;
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-2, -2, 0, 2, -2, 0, 2, 2, 0, -2, 2, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const order = new Float32Array(n); for (let i = 0; i < n; i++) order[i] = i;
  const attr = new THREE.InstancedBufferAttribute(order, 1); attr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("splatIndex", attr); geo.instanceCount = n;
  geo.boundingBox = box; geo.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
  const mat = new THREE.ShaderMaterial({
    uniforms: { uData: { value: tex }, uViewport: { value: new THREE.Vector2(800, 600) }, uScale: { value: 1 }, uShow: { value: 31 },
      uH: { value: 4 }, uMode: { value: 0 }, uTint: { value: [0, 1, 2, 3, 4].map(() => new THREE.Color()) } },
    vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, depthTest: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; mesh.renderOrder = 2; mesh.raycast = () => {};
  // sắp xếp xa→gần (đếm phân phối 16 bit) mỗi khi camera đổi hướng nhìn
  const depth = new Float32Array(n), key = new Uint16Array(n), hist = new Uint32Array(65536), last = new Float32Array(4).fill(NaN);
  const MV = new THREE.Matrix4();
  // Đang xoay/bay: sắp lại tối đa ~15 lần/giây (sắp 300k đốm trên luồng chính tốn vài ms mỗi lần, làm giật khi kéo);
  // lượt bị bỏ qua hẹn onStale() để khung tĩnh cuối cùng vẫn được sắp đúng.
  let lastSort = 0, staleTimer = 0;
  // gọi TRƯỚC renderer.render (để thứ tự mới được nạp lên GPU ngay trong khung này); w, h = pixel thật của khung nhìn
  mesh.userData.prepare = (camera, w, h) => {
    mat.uniforms.uViewport.value.set(w, h);
    camera.updateMatrixWorld(); mesh.updateWorldMatrix(true, false);
    MV.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
    const e = MV.elements, now = [e[2], e[6], e[10], e[14]];
    if (now.every((v, k) => Math.abs(v - last[k]) < (k === 3 ? 0.03 : 0.015))) return;
    const t = performance.now();
    const big = now.some((v, k) => Math.abs(v - last[k]) > (k === 3 ? 0.5 : 0.25)) || Number.isNaN(last[0]);
    if (!big && t - lastSort < 66) {
      if (onStale && !staleTimer) staleTimer = setTimeout(() => { staleTimer = 0; onStale(); }, 80);
      return;
    }
    lastSort = t;
    last.set(now);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < n; i++) { const d = now[0] * pos[i * 3] + now[1] * pos[i * 3 + 1] + now[2] * pos[i * 3 + 2] + now[3]; depth[i] = d; if (d < lo) lo = d; if (d > hi) hi = d; }
    const k = 65535 / Math.max(hi - lo, 1e-6); hist.fill(0);
    for (let i = 0; i < n; i++) { key[i] = (depth[i] - lo) * k; hist[key[i]]++; }
    for (let i = 1; i < 65536; i++) hist[i] += hist[i - 1];
    for (let i = n - 1; i >= 0; i--) order[--hist[key[i]]] = i; // z âm nhất (xa nhất) vẽ trước
    attr.needsUpdate = true;
  };
  return { mesh, counts, n };
}
