import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { PLYLoader } from "three/addons/loaders/PLYLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { makeGSplat } from "./gsplat.js";

/* ================================================================== tiện ích */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const file = (p) => (p ? "file/" + p.split("/").map(encodeURIComponent).join("/") : "");
const num = (v, d = 2) => (v == null || Number.isNaN(+v) ? "—" : Number(v).toFixed(d).replace(".", ","));
const fmtK = (n) => (n == null ? "—" : n >= 1e6 ? num(n / 1e6, 2) + "M" : n >= 1e4 ? Math.round(n / 1e3) + "k" : n >= 1e3 ? num(n / 1e3, 1) + "k" : String(n));
const api = (u, o) => fetch(u, o).then((r) => (r.ok ? r.json() : r.json().then((j) => Promise.reject(new Error(j.error || r.status)))));
const getJSON = (p) => fetch(file(p)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const store = {
  get(k, d) { try { const v = localStorage.getItem("twin." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("twin." + k, JSON.stringify(v)); } catch { /* bỏ qua */ } },
};
const stem = (n) => String(n || "").replace(/\.[^.]+$/, "");
// Bản công khai (trang tĩnh; static_shim.js đặt cờ): chỉ hiện KHOẢNG ước lượng số quả ở thanh bên phải (người dùng 23/12)
const PUB = !!window.TWIN_PUBLIC;
const srgb2lin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

const LAYERS = [
  { k: "leaf", name: "Lá", color: "#5fae4e" },
  { k: "wood", name: "Thân / cành", color: "#b07f4f" },
  { k: "fruit", name: "Quả 3D", color: "#e6c34a" },
  { k: "ground", name: "Mặt đất", color: "#847f72" },
  { k: "fill", name: "Phần lấp AI", color: "#b77ff0" },
];
const LK = LAYERS.map((l) => l.k);
// Chế độ "Kết quả cuối" (chỉ là cách hiển thị, không đổi dữ liệu): khung Mặt nạ bỏ lá/đất/phần lấp, tô phẳng thân-cành và quả chồng lên nhau.
const MASK = { leaf: "#5fae4e", wood: "#d9bf94", fruit: "#8cf25a", ground: "#847f72", fill: "#b77ff0" };
const maskColor = (k) => MASK[k] || "#cccccc";
const MASK_LAYERS = { leaf: false, ground: false, fill: false, wood: true, fruit: false };   // quả trong khung Mặt nạ vẽ bằng hình quả riêng (buildMaskFruits), không dùng điểm nhãn "quả" (lẫn điểm lá)
const CAP3 = { 3: "1 · Ảnh quay", 0: "2 · Dựng lại từ ảnh", 4: "3 · Mặt nạ: thân/cành + quả" };
const HELPERS = [
  { k: "markers", name: "Nhãn số quả" }, { k: "grid", name: "Lưới tỉ lệ (0,25 m)" }, { k: "canopy", name: "Vòng tán (đo)" },
  { k: "axis", name: "Trục thân + thước cao" }, { k: "campath", name: "Đường đi camera" }, { k: "frustum", name: "Camera của khung hiện tại" },
];
const VIEW_TYPES = { persp: "Phối cảnh", top: "Trên", front: "Trước (phía quay)", right: "Bên phải", cam: "Camera quay", mask: "Mặt nạ (bỏ lá, chồng lớp)" };
const SHADES = ["real", "layer", "height", "solid", "result"];
const qs = new URLSearchParams(location.search);

const S = {
  trees: [], tree: null, twin: null, frames: null, layersMeta: null, variant: null,
  layers: Object.fromEntries(LK.map((k) => [k, true])),
  helpers: { markers: true, grid: true, canopy: true, axis: true, campath: false, frustum: true },
  shade: SHADES.includes(qs.get("shade")) ? qs.get("shade") : "real",
  sel: new Set(), active: null, olSel: null, tool: "select",
  layout: qs.get("layout") || store.get("layout", "3"), maxView: null, hover: null,
  frame: 0, mix: qs.has("mix") ? +qs.get("mix") / 100 : 0, playing: false,
  onlyConf: false, hiddenFruits: new Set(), measures: [], mPending: null,
  ptab: qs.get("ptab") || "tree", btab: qs.get("btab") || "timeline", olOpen: store.get("olOpen", { variants: true, layers: true, fruits: true, helpers: false }),
  grpClosed: store.get("grpClosed", {}), psize: 9, log: [], box: null,
};

function log(msg, cls = "") {
  const t = new Date().toLocaleTimeString("vi-VN", { hour12: false });
  S.log.push(`<span class="dim">${t}</span>  <span class="${cls}">${esc(msg)}</span>`);
  if (S.log.length > 400) S.log.shift();
  if (S.btab === "log") renderLog();
}
function renderLog() { const b = $("#logBox"); b.innerHTML = S.log.join("\n"); b.closest(".dock-b").scrollTop = 1e9; }

/* ================================================================== three.js: cảnh chung */
const canvas = $("#gl");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.autoClear = false;
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xe8f0ff, 0x3a3428, 1.6));
const dirLight = new THREE.DirectionalLight(0xffffff, 1.4); dirLight.position.set(3, 8, 4); scene.add(dirLight);
scene.add(new THREE.AmbientLight(0xffffff, 0.35));
const G = {};
for (const k of ["variant", "fruits", "maskFruits", "grid", "canopy", "axis", "campath", "frustum", "measure"]) { G[k] = new THREE.Group(); scene.add(G[k]); }
G.maskFruits.visible = false;
const raycaster = new THREE.Raycaster(); raycaster.params.Points.threshold = 0.02;
const UH = { value: 4 };
let dirty = true; const redraw = () => { dirty = true; };

const photoScene = new THREE.Scene(); const photoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const photoMat = new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, opacity: 0 });
photoScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), photoMat));
const photoCache = new Map();

function disposeTree(o) {
  o.traverse?.((x) => {
    x.geometry?.dispose?.();
    if (x.material) [].concat(x.material).forEach((m) => { if (!m.userData?.shared) { m.map?.dispose?.(); m.dispose?.(); } });
  });
}
function clearGroup(g) { for (const o of [...g.children]) { g.remove(o); disposeTree(o); } }

/* ---- sprite chữ / nhãn ---- */
function textSprite(text, color = "#8b919a", h = 0.1, fixed = false) {
  const c = document.createElement("canvas"); const g = c.getContext("2d");
  g.font = "500 36px ui-monospace,Consolas,monospace"; const w = Math.ceil(g.measureText(text).width) + 14;
  c.width = w; c.height = 50; g.font = "500 36px ui-monospace,Consolas,monospace";
  g.fillStyle = "rgba(20,22,25,.72)"; g.fillRect(0, 4, w, 42); g.fillStyle = color; g.textBaseline = "middle"; g.fillText(text, 7, 26);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: !fixed }));
  sp.scale.set(h * w / 50, h, 1); sp.renderOrder = 12; sp.center.set(0, 0.5); return sp;
}
function markerSprite(label, ring, state) { // state: 0 thường, 1 đã chọn, 2 đang hoạt động
  const c = document.createElement("canvas"); c.width = c.height = 128; const g = c.getContext("2d");
  g.beginPath(); g.arc(64, 64, 48, 0, Math.PI * 2); g.fillStyle = state ? "rgba(255,159,58,.95)" : "rgba(18,20,23,.85)"; g.fill();
  g.lineWidth = state === 2 ? 12 : 8; g.strokeStyle = state ? "#fff" : ring; g.stroke();
  g.fillStyle = state ? "#1b1d20" : "#fff"; g.font = "bold 50px ui-monospace,Consolas,monospace"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(label, 64, 68);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
  sp.scale.setScalar(state === 2 ? 0.062 : state ? 0.052 : 0.04); sp.renderOrder = 14; return sp;
}

/* ================================================================== vật liệu & chế độ tô */
const RAMP = `vec3 hramp(float t){ t = clamp(t, 0.0, 1.0); return t < 0.5 ? mix(vec3(0.10,0.22,0.85), vec3(0.08,0.62,0.30), t*2.0) : mix(vec3(0.08,0.62,0.30), vec3(0.95,0.55,0.06), t*2.0-1.0); }\n`;
function patchTint(m) {
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace("#include <color_fragment>",
      "#if defined( USE_COLOR_ALPHA ) || defined( USE_COLOR )\n float lum = dot(vColor.rgb, vec3(0.299,0.587,0.114)); diffuseColor.rgb *= 0.45 + 1.5*sqrt(lum);\n#endif");
  };
  m.customProgramCacheKey = () => "tint";
}
function patchHeight(m) {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uH = UH;
    sh.vertexShader = "varying float vWY;\n" + sh.vertexShader.replace("#include <project_vertex>", "#include <project_vertex>\n vWY = (modelMatrix * vec4(transformed, 1.0)).y;");
    sh.fragmentShader = "varying float vWY; uniform float uH;\n" + RAMP + sh.fragmentShader.replace("#include <color_fragment>", "diffuseColor.rgb = hramp(vWY / uH);");
  };
  m.customProgramCacheKey = () => "height";
}
const layerColor = (k) => (LAYERS.find((l) => l.k === k) || LAYERS[0]).color;
const matCache = new Map();
function shadeMaterial(o) {
  const ud = o.userData; const mode = S.shade;
  const tintOf = mode === "result" ? maskColor : layerColor;
  if (ud.kind === "gsplat") { const u = ud.mat0.uniforms; u.uMode.value = SHADES.indexOf(mode); LK.forEach((k, i) => u.uTint.value[i].set(tintOf(k)).convertLinearToSRGB()); u.uH.value = UH.value; return ud.mat0; }
  if (ud.kind === "splat") {
    const u = ud.mat0.uniforms; u.uMode.value = SHADES.indexOf(mode); u.uTint.value.set(tintOf(ud.layer)); return ud.mat0;
  }
  if (mode === "real") return ud.mat0;
  const m0 = ud.mat0; const map = m0.map || null;
  const key = `${ud.kind}|${mode}|${mode === "layer" || mode === "result" ? ud.layer : ""}|${ud.hasColor}|${map ? map.uuid : ""}`;
  let m = matCache.get(key);
  if (m) return m;
  const pts = ud.kind === "points";
  if (mode === "result") {   // mặt nạ phẳng: quả to và đậm hơn thân/cành để nổi lên khi chồng lớp
    const k = ud.layer === "fruit" ? 1.8 : 1;
    m = pts ? new THREE.PointsMaterial({ color: maskColor(ud.layer), size: (S.psize / 1000) * k })
      : new THREE.MeshStandardMaterial({ color: maskColor(ud.layer), roughness: 0.85, metalness: 0, flatShading: true, side: THREE.DoubleSide, alphaMap: m0.alphaMap || null, alphaTest: m0.alphaTest || 0 });
    m.userData.sizeK = k;
  } else if (mode === "solid") {
    m = pts ? new THREE.PointsMaterial({ color: 0xaeb2b8, size: S.psize / 1000 })
      : new THREE.MeshStandardMaterial({ color: 0xb8bbc0, roughness: 0.9, metalness: 0, flatShading: true, side: THREE.DoubleSide, map: null, alphaMap: m0.alphaMap || null, alphaTest: m0.alphaTest || 0 });
  } else {
    const p = { color: mode === "layer" ? layerColor(ud.layer) : 0xffffff, vertexColors: ud.hasColor };
    m = pts ? new THREE.PointsMaterial({ ...p, size: S.psize / 1000 })
      : new THREE.MeshBasicMaterial({ ...p, side: THREE.DoubleSide, map: mode === "layer" ? map : null, alphaTest: m0.alphaTest || 0, transparent: !!m0.transparent });
    if (mode === "layer" && ud.hasColor) patchTint(m);
    if (mode === "height") patchHeight(m);
  }
  m.userData.shared = true; matCache.set(key, m); return m;
}
function setShadeMaterials() { for (const o of variantCache.values()) o.traverse((x) => { if (x.userData.layer) x.material = shadeMaterial(x); }); }
function applyShade() {
  setShadeMaterials();
  $$("#shadeSeg button").forEach((b) => b.classList.toggle("on", b.dataset.shade === S.shade));
  redraw();
}
function setPointSize(v) {
  S.psize = v;
  const sz = v / 1000;
  for (const o of variantCache.values()) o.traverse((x) => { if (x.userData.kind === "points") x.userData.mat0.size = sz; if (x.userData.kind === "splat") x.userData.mat0.uniforms.uScale.value = v / 10; if (x.userData.kind === "gsplat") x.userData.mat0.uniforms.uScale.value = v / 9; });
  for (const m of matCache.values()) if (m.isPointsMaterial) m.size = sz * (m.userData.sizeK || 1);
  redraw();
}
function splatMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uScale: { value: S.psize / 10 }, uViewH: { value: 800 }, uMode: { value: 0 }, uTint: { value: new THREE.Color() }, uH: UH },
    vertexShader: `attribute vec4 rgba; attribute float radius; varying vec4 vC; varying float vWY; uniform float uScale; uniform float uViewH;
      void main(){ vC = rgba; vWY = (modelMatrix * vec4(position,1.0)).y; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv;
        float dz = projectionMatrix[3][3] < 0.5 ? -mv.z : 1.0;
        gl_PointSize = clamp(radius * uScale * projectionMatrix[1][1] * uViewH / dz, 1.0, 64.0); }`,
    fragmentShader: `varying vec4 vC; varying float vWY; uniform int uMode; uniform vec3 uTint; uniform float uH;\n${RAMP}
      void main(){ vec2 d = gl_PointCoord*2.0-1.0; float r2 = dot(d,d); if (r2 > 1.0) discard;
        float a = vC.a * exp(-3.0*r2); if (a < 0.22) discard;
        vec3 c = vC.rgb;
        if (uMode == 1) c = uTint * (0.45 + 1.5*sqrt(dot(vC.rgb, vec3(0.299,0.587,0.114))));
        else if (uMode == 2) c = hramp(vWY / uH);
        else if (uMode == 3) c = vec3(0.45);
        else if (uMode == 4) c = uTint;
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

/* ================================================================== khung nhìn (viewport) */
const views = [];
function frontDir() {
  const c = S.twin?.cameras; if (!c?.length) return new THREE.Vector3(0, 0, 1);
  let x = 0, z = 0; c.forEach((p) => { x += p[0]; z += p[2]; });
  const d = new THREE.Vector3(x, 0, z); return d.length() < 1e-3 ? new THREE.Vector3(0, 0, 1) : d.normalize();
}
const rightDir = () => new THREE.Vector3().crossVectors(frontDir().negate(), new THREE.Vector3(0, 1, 0)).normalize();
const treeH = () => S.twin?.tree?.height_m || 4;
const treeR = () => S.twin?.tree?.canopy_radius_m || 1.5;

function makeView(slot, type) {
  const el = document.createElement("div"); el.className = "vp"; el.dataset.slot = slot;
  el.innerHTML = `<div class="vbody"></div><div class="vh"><select title="Loại khung nhìn">${Object.entries(VIEW_TYPES).map(([k, n]) => `<option value="${k}">${n}</option>`).join("")}</select>
    <button class="ib" data-max title="Phóng to / thu lại (Ctrl+Space)">⤢</button></div><div class="vlabel"></div><div class="vcap" hidden></div><div class="vleg" hidden></div><canvas class="gizmo" width="168" height="168" title="Bấm trục để xoay nhìn theo trục"></canvas><div class="camnote" hidden>Chưa có tư thế camera cho cây này</div>`;
  $("#vps").append(el);
  const v = { slot, el, body: $(".vbody", el), sel: $("select", el), label: $(".vlabel", el), giz: $(".gizmo", el), cap: $(".vcap", el), leg: $(".vleg", el), note: $(".camnote", el), type: null, camera: null, controls: null, ext: 3, rect: null };
  v.sel.onchange = () => setViewType(v, v.sel.value);
  $("[data-max]", el).onclick = () => toggleMax(v);
  el.addEventListener("pointerenter", () => { S.hover = v; el.classList.add("hover"); });
  el.addEventListener("pointerleave", () => el.classList.remove("hover"));
  v.giz.addEventListener("click", (e) => gizmoClick(v, e));
  bindViewEvents(v);
  views.push(v); setViewType(v, type);
  return v;
}
function orbit(v, rotate) {
  const c = new OrbitControls(v.camera, v.body);
  c.enableDamping = true; c.dampingFactor = 0.12; c.screenSpacePanning = true;
  if (!rotate) { c.enableRotate = false; c.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }; }
  c.addEventListener("change", redraw);
  c.enabled = S.tool !== "box";
  return c;
}
function setViewType(v, t) {
  v.controls?.dispose(); v.controls = null; v.type = t; v.sel.value = t;
  v.el.classList.toggle("cam", t === "cam"); v.el.classList.toggle("mask", t === "mask"); v.giz.hidden = t !== "persp";
  v.leg.innerHTML = t === "mask" ? `<i style="background:${MASK.wood}"></i>thân / cành<i style="background:${MASK.fruit}"></i>quả` : "";
  v.leg.hidden = t !== "mask";
  if (t === "persp" || t === "mask") {
    v.camera = new THREE.PerspectiveCamera(50, 1, 0.02, 300); v.camera.position.set(4, 3, 4);
    v.controls = orbit(v, true); if (S.twin) fitPersp(v, false);
  } else if (t === "cam") {
    v.camera = new THREE.PerspectiveCamera(50, 1, 0.03, 300);
  } else {
    v.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 300);
    if (t === "top") v.camera.up.copy(frontDir().negate());
    v.controls = orbit(v, false); placeOrtho(v);
  }
  redraw();
}
function placeOrtho(v) {
  const H = treeH(), R = treeR(); const c = v.camera; c.zoom = 1;
  let pos, tgt;
  if (v.type === "top") { c.up.copy(frontDir().negate()); tgt = new THREE.Vector3(0, 0, 0); pos = new THREE.Vector3(0, 40, 0); v.ext = Math.max(2.2, R * 1.7); }
  else { const d = v.type === "front" ? frontDir() : rightDir(); tgt = new THREE.Vector3(0, H * 0.48, 0); pos = d.multiplyScalar(40).add(tgt); v.ext = Math.max(2, H * 0.58); }
  c.position.copy(pos); v.controls?.target.copy(tgt); c.lookAt(tgt); c.updateProjectionMatrix(); v.controls?.update(); redraw();
}
function fitPersp(v, animate = true) {
  const H = treeH(), r = Math.max(2, treeR() * 1.6); const d = frontDir();
  const tgt = new THREE.Vector3(0, H * 0.45, 0), pos = new THREE.Vector3(d.x * r * 2.1, H * 0.78, d.z * r * 2.1);
  if (animate) flyTo(v, tgt, pos); else { v.camera.position.copy(pos); v.controls.target.copy(tgt); v.controls.update(); }
}
const layoutSlots = () => (S.layout === "4" ? [0, 1, 2, 3] : S.layout === "3" ? [3, 0, 4] : S.layout === "2" ? [0, 3] : [0]);
function activeViews() {
  const L = layoutSlots();
  const act = L.map((i) => views[i]);
  return S.maxView && act.includes(S.maxView) ? [S.maxView] : act;
}
function applyLayout() {
  const act = activeViews();
  const L = layoutSlots();
  if (S.layout === "3" && !S.l3) { S.l3 = { mix: S.mix }; S.mix = 1; $("#mix").value = 100; }   // khung 1 hiện thẳng ảnh quay
  else if (S.layout !== "3" && S.l3) { S.mix = S.l3.mix; $("#mix").value = Math.round(S.mix * 100); S.l3 = null; }
  views.forEach((v) => { const on = S.layout === "3" && CAP3[v.slot]; v.cap.textContent = on ? CAP3[v.slot] : ""; v.cap.hidden = !on; });
  views.forEach((v) => { v.el.style.display = L.includes(v.slot) ? "" : "none"; v.el.style.order = L.indexOf(v.slot); v.el.classList.toggle("maxed", S.maxView === v); });
  $("#vps").className = `vps l${S.layout}${S.maxView && act.length === 1 && S.layout !== "1" ? " max" : ""}`;
  $$("#layoutSeg button").forEach((b) => b.classList.toggle("on", b.dataset.layout === S.layout));
  store.set("layout", S.layout); redraw();
}
function toggleMax(v) { S.maxView = S.maxView === v ? null : v; applyLayout(); }
function mainView() {
  const act = activeViews();
  if (S.hover && act.includes(S.hover) && (S.hover.type === "persp" || S.hover.type === "mask")) return S.hover;
  return act.find((v) => v.type === "persp") || null;
}

/* ---- bay camera ---- */
let fly = null;
function flyTo(v, target, pos, ms = 650) {
  if (!v?.controls) return;
  fly = { v, t0: performance.now(), ms, ft: v.controls.target.clone(), fp: v.camera.position.clone(), tt: target.clone(), tp: pos.clone() };
}

/* ---- tư thế camera quay ---- */
function framePose(i) {
  const f = S.frames?.frames?.[i]; if (!f) return null;
  const m3 = new THREE.Matrix3().fromArray(f.rot); const m4 = new THREE.Matrix4().setFromMatrix3(m3);
  const q = new THREE.Quaternion().setFromRotationMatrix(m4);
  const pos = new THREE.Vector3(...f.pos); const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  return { f, q, pos, fwd, fov: f.fov_y };
}

/* ---- trục định hướng (gizmo) ---- */
const AX = [
  { d: new THREE.Vector3(1, 0, 0), c: "#e5534b", n: "X" }, { d: new THREE.Vector3(0, 1, 0), c: "#6cc04a", n: "Y" }, { d: new THREE.Vector3(0, 0, 1), c: "#4f8ff7", n: "Z" },
];
function drawGizmo(v) {
  const g = v.giz.getContext("2d"); const W = 168; g.clearRect(0, 0, W, W);
  g.beginPath(); g.arc(84, 84, 76, 0, Math.PI * 2); g.fillStyle = "rgba(255,255,255,.04)"; g.fill();
  const qi = v.camera.quaternion.clone().invert(); const items = [];
  for (const a of AX) for (const s of [1, -1]) { const p = a.d.clone().multiplyScalar(s).applyQuaternion(qi); items.push({ a, s, x: 84 + p.x * 56, y: 84 - p.y * 56, z: p.z }); }
  items.sort((p, q) => p.z - q.z);
  v.gizItems = items;
  for (const it of items) {
    if (it.s > 0) { g.strokeStyle = it.a.c; g.lineWidth = 4; g.beginPath(); g.moveTo(84, 84); g.lineTo(it.x, it.y); g.stroke(); }
    g.beginPath(); g.arc(it.x, it.y, it.s > 0 ? 15 : 11, 0, Math.PI * 2);
    g.fillStyle = it.s > 0 ? it.a.c : "rgba(30,32,36,.9)"; g.fill(); if (it.s < 0) { g.lineWidth = 3; g.strokeStyle = it.a.c; g.stroke(); }
    if (it.s > 0) { g.fillStyle = "#111"; g.font = "bold 18px ui-monospace,monospace"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(it.a.n, it.x, it.y + 1); }
  }
}
function gizmoClick(v, e) {
  const r = v.giz.getBoundingClientRect(); const x = (e.clientX - r.left) * 168 / r.width, y = (e.clientY - r.top) * 168 / r.height;
  const it = [...(v.gizItems || [])].reverse().find((p) => Math.hypot(p.x - x, p.y - y) < 16); if (!it) return;
  snapView(v, it.a.d.clone().multiplyScalar(it.s));
}
function snapView(v, dir) {
  if (!v?.controls) return;
  const t = v.controls.target.clone(); const dist = v.camera.position.distanceTo(t);
  const d = dir.clone().normalize(); if (Math.abs(d.y) > 0.999) d.add(new THREE.Vector3(0, 0, 0.002).add(frontDir().multiplyScalar(0.002))).normalize();
  flyTo(v, t, t.clone().add(d.multiplyScalar(dist)));
}

/* ================================================================== vòng vẽ */
let fpsN = 0, fpsT = performance.now(), lastPlay = 0;
// Độ phân giải động (đỡ lag): đang xoay/bay thì vẽ ở 1 điểm ảnh/px CSS, dừng 0,25 s thì vẽ lại nét (tối đa 2).
const PR_HI = Math.min(devicePixelRatio || 1, 2), PR_LO = Math.min(PR_HI, 1); let lastMove = -1e9;
function setPR(pr) { if (renderer.getPixelRatio() !== pr) { renderer.setPixelRatio(pr); cssSize.w = 0; dirty = true; } }
const cssSize = { w: 0, h: 0 };
new ResizeObserver(() => redraw()).observe($("#viewports"));
function tick(now) {
  requestAnimationFrame(tick);
  let ch = false;
  if (fly) {
    const k = Math.min(1, (now - fly.t0) / fly.ms); const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    fly.v.controls.target.lerpVectors(fly.ft, fly.tt, e); fly.v.camera.position.lerpVectors(fly.fp, fly.tp, e); if (k >= 1) fly = null; ch = true;
  }
  for (const v of activeViews()) if (v.controls?.update()) ch = true;
  if (S.layout === "3" && syncLinked()) ch = true;
  if (S.playing && now - lastPlay > 125) { lastPlay = now; setFrame((S.frame + 1) % (S.frames?.frames.length || 1)); }
  if (now - fpsT > 1000) { $("#stFps").textContent = `${fpsN} fps`; fpsN = 0; fpsT = now; }
  if (ch) { lastMove = now; setPR(PR_LO); } else if (now - lastMove > 250) setPR(PR_HI);
  if (!(ch || dirty)) return;
  dirty = false; render(); fpsN++;
}
/* Khung "Dựng lại" và "Mặt nạ" (bố cục 3) dùng chung một camera: kéo ở khung nào thì khung kia theo. */
function syncLinked() {
  const a = views[0], b = views[4]; if (!a?.controls || !b?.controls || a.type !== "persp" || b.type !== "mask") return false;
  const lead = S.hover === b ? b : a, fol = lead === a ? b : a;
  if (fol.camera.position.distanceToSquared(lead.camera.position) < 1e-12 && fol.controls.target.distanceToSquared(lead.controls.target) < 1e-12 && fol.camera.zoom === lead.camera.zoom) return false;
  fol.camera.position.copy(lead.camera.position); fol.controls.target.copy(lead.controls.target); fol.camera.zoom = lead.camera.zoom; fol.camera.up.copy(lead.camera.up);
  fol.controls.update(); return true;
}
/* Mỗi khung có thể có cách hiển thị riêng (khung Mặt nạ: tô phẳng, chỉ thân/cành và quả); đặt tạm rồi trả lại. */
function withDisplay(v, fn) {
  if (v.type !== "mask") return fn();
  const sh = S.shade, ly = S.layers;
  S.shade = "result"; S.layers = { ...ly, ...MASK_LAYERS };
  setShadeMaterials(); setLayerVisibility();
  G.fruits.visible = false; G.maskFruits.visible = true;   // quả là khối đặc, không có nhãn số
  try { return fn(); } finally { S.shade = sh; S.layers = ly; G.fruits.visible = true; G.maskFruits.visible = false; setShadeMaterials(); setLayerVisibility(); }
}
function render() {
  const cr = canvas.getBoundingClientRect();
  if (cr.width !== cssSize.w || cr.height !== cssSize.h) { renderer.setSize(cr.width, cr.height, false); cssSize.w = cr.width; cssSize.h = cr.height; }
  renderer.setScissorTest(false); renderer.setClearColor(0x131518); renderer.clear(); renderer.setScissorTest(true);
  const pr = renderer.getPixelRatio();
  for (const v of activeViews()) {
    const r = v.body.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue;
    let x = r.left - cr.left, y = r.top - cr.top, w = r.width, h = r.height;
    const isCam = v.type === "cam"; let pose = null;
    if (isCam) {
      pose = framePose(S.frame); v.note.hidden = !!pose;
      if (!pose) { renderer.setViewport(x, cr.height - y - h, w, h); renderer.setScissor(x, cr.height - y - h, w, h); renderer.setClearColor(0x111214); renderer.clear(); continue; }
      const a = S.frames.aspect || 0.5625; const ww = Math.min(w, h * a), hh = ww / a; x += (w - ww) / 2; y += (h - hh) / 2; w = ww; h = hh;
      v.camera.fov = pose.fov; v.camera.aspect = a; v.camera.position.copy(pose.pos); v.camera.quaternion.copy(pose.q); v.camera.updateProjectionMatrix(); v.camera.updateMatrixWorld();
      v.label.textContent = `${stem(pose.f.name)} · ${num(pose.f.t, 1)} s · fov ${num(pose.fov, 0)}°`;
    } else if (v.camera.isOrthographicCamera) {
      const e = v.ext; v.camera.left = -e * w / h; v.camera.right = e * w / h; v.camera.top = e; v.camera.bottom = -e; v.camera.updateProjectionMatrix();
      const span = (2 * e) / v.camera.zoom; v.label.textContent = `${VIEW_TYPES[v.type]} · trực giao · khung cao ${num(span, 2)} m`;
    } else {
      v.camera.aspect = w / h; v.camera.updateProjectionMatrix();
      const p = v.camera.position; v.label.textContent = `${v.type === "mask" ? "Mặt nạ" : "Phối cảnh"} · cam ${num(p.x, 1)} ${num(p.y, 1)} ${num(p.z, 1)}`;
    }
    v.rect = { x: x + cr.left, y: y + cr.top, w, h };
    renderer.setViewport(x, cr.height - y - h, w, h); renderer.setScissor(x, cr.height - y - h, w, h);
    renderer.setClearColor(isCam ? 0x0f1012 : 0x1d2024); renderer.clear();
    G.frustum.visible = S.helpers.frustum && !isCam;
    const ks = v.camera.isOrthographicCamera ? 1.07 * v.ext / v.camera.zoom : 1; // sprite cỡ cố định: khung trực giao cần đổi sang mét
    for (const gg of [G.fruits, G.measure]) gg.traverse((o) => { if (o.isSprite && o.material.sizeAttenuation === false) { o.userData.base ??= o.scale.clone(); o.scale.copy(o.userData.base).multiplyScalar(ks); } });
    for (const o of variantCache.values()) o.traverse((q) => { if (q.userData.kind === "splat") q.material.uniforms.uViewH.value = h * pr / 2; });
    for (const o of variantCache.values()) if (o.visible) o.traverse((q) => { if (q.userData.kind === "gsplat") q.userData.prepare(v.camera, w * pr, h * pr); });
    withDisplay(v, () => renderer.render(scene, v.camera));
    if (isCam && S.mix > 0) {
      const tex = photoTexture(S.frame);
      if (tex) { photoMat.map = tex; photoMat.opacity = S.mix; photoMat.needsUpdate = true; renderer.clearDepth(); renderer.render(photoScene, photoCam); }
    }
    if (v.type === "persp") drawGizmo(v);
  }
}
function photoTexture(i) {
  const f = S.frames?.frames?.[i]; if (!f) return null;
  let t = photoCache.get(f.image);
  if (!t) {
    t = new THREE.TextureLoader().load(file(f.image), () => redraw()); t.colorSpace = THREE.SRGBColorSpace; photoCache.set(f.image, t);
    if (photoCache.size > 24) { const [k, old] = photoCache.entries().next().value; photoCache.delete(k); old.dispose(); }
  }
  return t.image ? t : null;
}
requestAnimationFrame(tick);

/* ================================================================== dữ liệu cây */
async function loadTrees(selectId) {
  S.trees = await api("/api/trees");
  S.branchSets = await api("/api/branches").catch(() => []);
  $("#empty").hidden = S.trees.length > 0;
  $("#treeSel").innerHTML = S.trees.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}${PUB ? "" : ` · ${t.n_fruits} quả`}</option>`).join("");
  if (!S.trees.length) { $("#loading").hidden = true; return; }
  const [hid, hf] = location.hash.slice(1).split(":");
  const want = selectId || hid || S.tree || S.trees[0].id;
  await loadTwin(S.trees.some((t) => t.id === want) ? want : S.trees[0].id);
  if (hf && !selectId) selectFruits([+hf], { fly: true });
}
async function loadTwin(id) {
  $("#loading").hidden = false; $("#loadingText").textContent = "Đang tải twin…";
  const tw = await api(`/api/trees/${encodeURIComponent(id)}`);
  const base = `twin/data/trees/${id}`;
  const [frames, lm] = await Promise.all([getJSON(`${base}/frames.json`), getJSON(`${base}/layers.json`)]);
  S.twin = tw; S.tree = id; S.frames = frames; S.layersMeta = lm;
  S.sel.clear(); S.active = null; S.olSel = null; S.hiddenFruits.clear(); S.measures = []; S.mPending = null;
  $("#treeSel").value = id; history.replaceState(null, "", `${location.search}#${id}`);
  UH.value = Math.max(1, tw.tree?.height_m || 4);
  for (const g of Object.values(G)) clearGroup(g);
  for (const o of variantCache.values()) disposeTree(o); variantCache.clear();
  const vs = variantList(); const qv = qs.get("v");
  // mặc định mở bản 3D Gaussian Splatting (id gs*, kind splat/gsplat) nếu cây có; không có thì bản đánh dấu default, rồi bản đầu
  const is3dgs = (v) => /^gs/i.test(v.id) && (v.kind === "splat" || v.kind === "gsplat");
  S.variant = qv && vs.some((v) => v.id === qv) ? qv : (vs.find(is3dgs) || vs.find((v) => v.default) || vs[0]).id;
  buildHelpers(); buildFruits(); buildTimeline();
  const qf = qs.get("f"); const fi = qf != null ? frameIndex(qf) : -1;
  setFrame(fi >= 0 ? fi : firstCropFrame() ?? Math.floor((frames?.frames.length || 1) / 2), false);
  for (const v of views) { if (v.type === "persp" || v.type === "mask") fitPersp(v, false); else if (v.camera.isOrthographicCamera) placeOrtho(v); }
  log(`Mở cây ${tw.name}: ${PUB ? "" : `${tw.fruits?.length || 0} quả, `}${frames ? frames.frames.length + " khung có tư thế" : "chưa có tư thế camera"}, nhãn lớp: ${lm ? lm.source : "chưa có (tách theo hình học)"}`);
  renderTopbar(); renderOutliner(); renderProps();
  fetch(file(`${base}/${id}_twin.blend`), { method: "HEAD" }).then((r) => { $("#blendBtn").hidden = !r.ok; }).catch(() => { $("#blendBtn").hidden = true; });
  await showVariant(S.variant);
  const off = qs.get("off"); if (off) { off.split(",").forEach((k) => { if (k in S.layers) S.layers[k] = false; }); applyLayers(); }
}
function variantList() {
  const tw = S.twin; if (!tw) return [];
  return [{ id: "cloud", name: "Đám điểm Pi4 (pipeline)", kind: "ply", exp: "fuse", generated: false, path: tw.cloud.path, rank: 99,
    summary: "Bản dựng nhanh của pipeline upload: đám điểm Pi4 hợp nhất, màu từ ảnh gốc. Luôn có cho mọi cây.",
    metrics: { "Điểm": fmtK(tw.cloud.n_points) } }, ...(tw.variants || [])];
}
const curVariant = () => variantList().find((v) => v.id === S.variant);

/* ---- tải bản dựng + tách lớp ---- */
const variantCache = new Map();
async function loadLabels(vid) {
  const m = S.layersMeta?.variants?.[vid]; if (!m) return null;
  const out = {};
  await Promise.all(Object.entries(m).map(async ([node, p]) => { try { const r = await fetch(file(p)); if (r.ok) out[node] = new Uint8Array(await r.arrayBuffer()); } catch { /* bỏ qua */ } }));
  return Object.keys(out).length ? out : null;
}
async function loadVariantObject(v) {
  let obj;
  if (v.kind === "ply") {
    const geo = await new PLYLoader().loadAsync(file(v.path));
    const col = geo.getAttribute("color");
    if (col) { const a = col.array; for (let i = 0; i < a.length; i++) a[i] = srgb2lin(a[i]); }
    obj = new THREE.Points(geo, new THREE.PointsMaterial({ size: S.psize / 1000, vertexColors: !!col }));
    obj.name = "points";
  } else if (v.kind === "glb") {
    const g = await new GLTFLoader().loadAsync(file(v.path)); obj = g.scene;
    obj.traverse((o) => {
      if (!o.isMesh) return;
      const ca = o.geometry.getAttribute("color"); const ms = [].concat(o.material);
      if (ca && !ms.some((m) => m.map)) { // màu đỉnh trimesh là sRGB đã "bake" ánh sáng thật → tuyến tính, không chiếu sáng thêm
        const a = ca.array; const div = a instanceof Float32Array ? 1 : a instanceof Uint8Array ? 255 : 65535;
        const lin = new Float32Array(ca.count * ca.itemSize);
        for (let i = 0; i < lin.length; i++) lin[i] = i % ca.itemSize === 3 ? a[i] / div : srgb2lin(a[i] / div);
        o.geometry.setAttribute("color", new THREE.BufferAttribute(lin, ca.itemSize));
        o.material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
      } else ms.forEach((m) => { m.side = THREE.DoubleSide; });
    });
  } else if (v.kind === "gsplat") {
    const buf = await (await fetch(file(v.path))).arrayBuffer();
    const { mesh, counts, n } = makeGSplat(buf, (await loadLabels(v.id))?.splat, redraw);
    const stats = { labeled: !!S.layersMeta?.variants?.[v.id], unit: "splat" }; LK.forEach((k, i) => (stats[k] = counts[i] || 0));
    mesh.name = "gsplat"; Object.assign(mesh.userData, { layer: "multi", kind: "gsplat", mat0: mesh.material, hasColor: true });
    obj = mesh; obj.userData.presetStats = stats; log(`${v.name}: ${fmtK(n)} splat`);
  } else if (v.kind === "splat") {
    const buf = await (await fetch(file(v.path))).arrayBuffer();
    const n = Math.floor(buf.byteLength / 32); const f = new Float32Array(buf); const u = new Uint8Array(buf);
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 4), rad = new Float32Array(n), orig = new Uint32Array(n);
    let m = 0;
    for (let i = 0; i < n; i++) {
      const r = Math.max(f[i * 8 + 3], f[i * 8 + 4], f[i * 8 + 5]) * 2.0, al = u[i * 32 + 27] / 255;
      if (al < 0.35 || r > 0.05) continue; // bỏ splat mờ và splat "bay" quá to (thường là trời/nhiễu)
      pos.set([f[i * 8], f[i * 8 + 1], f[i * 8 + 2]], m * 3); rad[m] = r; orig[m] = i;
      for (let k = 0; k < 3; k++) col[m * 4 + k] = srgb2lin(u[i * 32 + 24 + k] / 255);
      col[m * 4 + 3] = al; m++;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos.subarray(0, m * 3), 3)); geo.setAttribute("rgba", new THREE.BufferAttribute(col.subarray(0, m * 4), 4)); geo.setAttribute("radius", new THREE.BufferAttribute(rad.subarray(0, m), 1));
    obj = new THREE.Points(geo, splatMaterial()); obj.userData.splatOrig = orig.subarray(0, m); obj.name = "splat";
  }
  const holder = new THREE.Group(); holder.add(obj);
  if (v.matrix) { holder.matrixAutoUpdate = false; holder.matrix.fromArray(v.matrix); }
  holder.updateMatrixWorld(true);
  if (!v.overlay?.length) return holder;
  // bản dựng ghép: thêm lớp phủ (vd. 3DGS + 8 quả mẫu của thí nghiệm 140), mỗi lớp giữ ma trận căn riêng
  const root = new THREE.Group(); root.add(holder);
  for (const ov of v.overlay) {
    const sub = await loadVariantObject({ ...ov, overlay: null });
    if (ov.layer === "fruit") sub.traverse((o) => { if (o.isMesh) o.name = "fruit_" + (o.name || ""); });   // splitLayers xếp cả lưới vào lớp Quả 3D
    root.add(sub);
  }
  root.updateMatrixWorld(true);
  return root;
}
function geoLabel(objWorld, x, y, z, spheres, tmp) {
  tmp.set(x, y, z).applyMatrix4(objWorld);
  for (const s of spheres) if (tmp.distanceToSquared(s.c) < s.r2) return 2;
  return tmp.y < 0.22 ? 3 : 0;
}
function splitLayers(root, labels) {
  root.updateMatrixWorld(true);
  const stats = { leaf: 0, wood: 0, fruit: 0, ground: 0, fill: 0, labeled: !!labels, unit: "tam giác" };
  const spheres = visibleFruitsAll().map((f) => ({ c: new THREE.Vector3(...f.center), r2: Math.max(0.05, 0.6 * (f.diameter_m || 0.15)) ** 2 }));
  const jobs = []; root.traverse((o) => { if ((o.isMesh || o.isPoints) && !o.userData.layer) jobs.push(o); });
  const used = new Set(); const tmp = new THREE.Vector3();
  for (const o of jobs) {
    const geo = o.geometry; const pos = geo.getAttribute("position"); const idx = geo.index ? geo.index.array : null;
    const isPts = o.isPoints; const nItem = isPts ? pos.count : (idx ? idx.length / 3 : pos.count / 3);
    if (isPts) stats.unit = "điểm";
    let lab = null;
    if (labels) {
      let key = labels[o.name] ? o.name : null;
      if (!key) key = Object.keys(labels).find((k) => !used.has(k) && labels[k].length === (o.userData.splatOrig ? 0 : nItem)) || null;
      if (o.userData.splatOrig && labels.splat) { const L = labels.splat, or = o.userData.splatOrig; lab = new Uint8Array(nItem); for (let i = 0; i < nItem; i++) lab[i] = L[or[i]]; }
      else if (key && labels[key].length === nItem) { lab = labels[key]; used.add(key); }
    }
    if (!lab) { // không có nhãn: quả theo hình cầu quanh tâm quả, đất theo độ cao, còn lại tính là lá
      lab = new Uint8Array(nItem); const W = o.matrixWorld; const nm = (o.name || "").toLowerCase();
      const whole = nm.includes("fruit") ? 2 : nm.includes("foliage") || nm.includes("leaf") ? 0 : nm.includes("wood") ? 1 : -1;
      for (let i = 0; i < nItem; i++) {
        if (whole >= 0) { lab[i] = whole; continue; }
        if (isPts) lab[i] = geoLabel(W, pos.getX(i), pos.getY(i), pos.getZ(i), spheres, tmp);
        else { const a = idx ? idx[i * 3] : i * 3; lab[i] = geoLabel(W, pos.getX(a), pos.getY(a), pos.getZ(a), spheres, tmp); }
      }
    }
    const cnt = new Array(5).fill(0); for (let i = 0; i < nItem; i++) cnt[Math.min(4, lab[i])]++;
    const kind = o.userData.splatOrig ? "splat" : isPts ? "points" : "mesh";
    const hasColor = !!geo.getAttribute("color");
    for (let L = 0; L < 5; L++) {
      if (!cnt[L]) continue;
      const out = new Uint32Array(isPts ? cnt[L] : cnt[L] * 3); let m = 0;
      for (let i = 0; i < nItem; i++) if (lab[i] === L) { if (isPts) out[m++] = i; else { out[m++] = idx ? idx[i * 3] : i * 3; out[m++] = idx ? idx[i * 3 + 1] : i * 3 + 1; out[m++] = idx ? idx[i * 3 + 2] : i * 3 + 2; } }
      const g2 = new THREE.BufferGeometry(); for (const [k, at] of Object.entries(geo.attributes)) g2.setAttribute(k, at);
      g2.setIndex(new THREE.BufferAttribute(out, 1)); g2.boundingSphere = null;
      const mat0 = kind === "splat" ? splatMaterial() : o.material;
      const part = isPts ? new THREE.Points(g2, mat0) : new THREE.Mesh(g2, mat0);
      part.matrixAutoUpdate = false; part.matrix.copy(o.matrix);
      part.userData = { layer: LK[L], kind, mat0, hasColor, src: o.name };
      o.parent.add(part); stats[LK[L]] += cnt[L];
    }
    o.parent.remove(o);
  }
  return stats;
}
async function showVariant(id) {
  const v = variantList().find((x) => x.id === id) || variantList()[0];
  S.variant = v.id;
  for (const [k, o] of variantCache) o.visible = k === v.id;
  renderTopbar(); renderOutliner(); if (S.ptab === "variant" || S.ptab === "tree") renderProps();
  if (!variantCache.has(v.id)) {
    $("#loading").hidden = false; $("#loadingText").textContent = `Đang tải ${v.name}${v.size_mb ? ` (${v.size_mb} MB)` : ""}…`;
    const t0 = performance.now();
    try {
      const [o, labels] = await Promise.all([loadVariantObject(v), loadLabels(v.id)]);
      $("#loadingText").textContent = "Đang tách lớp lá / thân / quả / đất…"; await new Promise((r) => setTimeout(r, 20));
      const split = splitLayers(o, labels); let preset = null; o.traverse((x) => { if (x.userData.presetStats) preset = x.userData.presetStats; });
      o.userData.stats = preset || split;
      o.visible = S.variant === v.id;
      variantCache.set(v.id, o); G.variant.add(o);
      const st = o.userData.stats;
      log(`Tải ${v.name}: ${LAYERS.filter((l) => st[l.k]).map((l) => `${l.name} ${fmtK(st[l.k])}`).join(" · ")} ${st.unit} (${num((performance.now() - t0) / 1000, 1)} s${st.labeled ? ", nhãn " + (S.layersMeta?.source || "") : ", nhãn theo hình học"})`);
      // giữ tối đa 2 bản dựng trong bộ nhớ
      for (const [k, old] of variantCache) { if (variantCache.size <= 2) break; if (k !== S.variant) { G.variant.remove(old); disposeTree(old); variantCache.delete(k); } }
    } catch (e) { $("#loadingText").textContent = "Lỗi tải bản dựng: " + e.message; log(`Lỗi tải ${v.name}: ${e.message}`, "e"); return; }
  }
  $("#loading").hidden = true;
  applyShade(); applyLayers(); renderOutliner(); renderStatusGeo(); if (S.ptab === "variant" || S.ptab === "object") renderProps();
}
function setLayerVisibility() {
  for (const o of variantCache.values()) o.traverse((x) => {
    if (x.userData.kind === "gsplat") x.userData.mat0.uniforms.uShow.value = LK.reduce((m, k, i) => (S.layers[k] ? m | (1 << i) : m), 0);
    else if (x.userData.layer) x.visible = S.layers[x.userData.layer]; });
}
function applyLayers() {
  setLayerVisibility();
  renderStatusGeo(); redraw();
}

/* ================================================================== trợ giúp hình học, quả, đo */
function line(pts, color, dashed = false, opacity = 1) {
  const g = new THREE.BufferGeometry().setFromPoints(pts);
  const m = dashed ? new THREE.LineDashedMaterial({ color, dashSize: 0.08, gapSize: 0.06, transparent: opacity < 1, opacity }) : new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
  const l = new THREE.Line(g, m); if (dashed) l.computeLineDistances(); return l;
}
function buildHelpers() {
  for (const k of ["grid", "canopy", "axis", "campath"]) clearGroup(G[k]);
  const t = S.twin.tree || {}; const H = treeH();
  const size = Math.max(6, Math.ceil(treeR() * 2.6) * 2);
  const minor = new THREE.GridHelper(size, size * 4, 0x2a2e33, 0x2a2e33); minor.material.transparent = true; minor.material.opacity = 0.7; G.grid.add(minor);
  const major = new THREE.GridHelper(size, size, 0x3d424a, 0x3d424a); major.position.y = 0.001; G.grid.add(major);
  G.grid.add(line([new THREE.Vector3(-size / 2, 0.003, 0), new THREE.Vector3(size / 2, 0.003, 0)], 0x9a3b37));
  G.grid.add(line([new THREE.Vector3(0, 0.003, -size / 2), new THREE.Vector3(0, 0.003, size / 2)], 0x2f5a9c));
  for (let r = 1; r <= size / 2; r++) { const s = textSprite(`${r} m`, "#6b717a", 0.07); s.position.set(r + 0.03, 0.02, 0.03); G.grid.add(s); }
  // trục thân + thước cao
  G.axis.add(line([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, H, 0)], 0x5fb3ff, true));
  for (let h = 0.5; h <= H + 1e-6; h += 0.5) {
    const w = Number.isInteger(h) ? 0.09 : 0.05; G.axis.add(line([new THREE.Vector3(-w, h, 0), new THREE.Vector3(w, h, 0)], 0x5fb3ff));
    if (Number.isInteger(h)) { const s = textSprite(`${h} m`, "#5fb3ff", 0.075); s.position.set(0.1, h, 0); G.axis.add(s); }
  }
  if (t.height_m) { const s = textSprite(`${t.height_is_lower_bound ? "≥ " : ""}${num(t.height_m, 2)} m`, "#9fd0ff", 0.1); s.position.set(0.12, H + 0.12, 0); G.axis.add(s); }
  if (t.canopy_radius_m) {
    const R = t.canopy_radius_m; const pts = []; for (let i = 0; i <= 160; i++) { const a = (i / 160) * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a) * R, 0.01, Math.sin(a) * R)); }
    G.canopy.add(line(pts, 0x46c98b, true));
    const disc = new THREE.Mesh(new THREE.CircleGeometry(R, 96), new THREE.MeshBasicMaterial({ color: 0x46c98b, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false }));
    disc.rotation.x = -Math.PI / 2; disc.position.y = 0.006; G.canopy.add(disc);
    G.canopy.add(line([new THREE.Vector3(0, 0.012, 0), new THREE.Vector3(R, 0.012, 0)], 0x46c98b));
    const s = textSprite(`r tán ${num(R, 2)} m`, "#46c98b", 0.085); s.position.set(R * 0.35, 0.08, 0); G.canopy.add(s);
  }
  const cams = S.twin.cameras || [];
  if (cams.length > 1) {
    G.campath.add(line(cams.map((c) => new THREE.Vector3(...c)), 0xf0b545, false, 0.85));
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(cams.flat(), 3));
    G.campath.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xf0b545, size: 4, sizeAttenuation: false })));
  }
  applyHelpers();
}
function applyHelpers() { for (const k of ["grid", "canopy", "axis", "campath"]) G[k].visible = S.helpers[k]; G.fruits.visible = true; redraw(); }
function buildFrustum() {
  clearGroup(G.frustum); const p = framePose(S.frame); if (!p) return;
  const d = 0.32, a = S.frames.aspect || 0.5625; const hh = Math.tan((p.fov * Math.PI) / 360) * d, hw = hh * a;
  const loc = [[0, 0, 0], [-hw, -hh, -d], [hw, -hh, -d], [hw, hh, -d], [-hw, hh, -d]].map((q) => new THREE.Vector3(...q).applyQuaternion(p.q).add(p.pos));
  const segs = [[0, 1], [0, 2], [0, 3], [0, 4], [1, 2], [2, 3], [3, 4], [4, 1]];
  const g = new THREE.BufferGeometry().setFromPoints(segs.flatMap(([i, j]) => [loc[i], loc[j]]));
  G.frustum.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x4f9cff })));
  const up = new THREE.Vector3(0, hh * 1.5, -d).applyQuaternion(p.q).add(p.pos); // tam giác "lên"
  G.frustum.add(line([loc[4], up, loc[3]], 0x4f9cff));
}
const confColor = (c) => (c === "cao" ? "#46c98b" : c === "vừa" ? "#f0b545" : "#ff6b6b");
const visibleFruitsAll = () => (S.twin?.fruits || []).filter((f) => !S.onlyConf || f.confidence !== "thấp");
const visibleFruits = () => visibleFruitsAll().filter((f) => !S.hiddenFruits.has(f.idx));
/* ---- hình quả (khung Mặt nạ và vỏ làm nổi quả đang chọn) ----
   Mẫu quả sầu riêng chung: thân hình trứng (đầu cuống hẹp), gai chóp xếp xoắn ốc cỡ thật (~1,4 cm), co theo dài × rộng đo được
   nhưng GIỚI HẠN trong cỡ hợp lý (số đo xa lạ, vd dài 1,5 m, chỉ làm hình vẽ méo; bảng số liệu vẫn giữ số gốc).
   KHÔNG phải hình riêng từng quả: hình riêng cần mặt nạ SAM từng khung kèm pose, Twin không lưu.
   (Đã thử lưới quả AI của bản lai 099: hình hạt đậu, không giống quả thật nên bỏ.) */
const clampN = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
function fruitDims(f) {   // nửa rộng w, nửa dài l (m) dùng để vẽ
  let w = clampN(f.width_m || f.diameter_m || 0.14, 0.07, 0.24), l = clampN(f.length_m || f.diameter_m || 0.2, 0.10, 0.36);
  l = clampN(l, w * 1.05, w * 1.9);
  return { w: w / 2, l: l / 2 };
}
const fruitGeoCache = new Map();
function fruitGeo(f) {
  const { w, l } = fruitDims(f); const key = `${w.toFixed(3)}|${l.toFixed(3)}`;
  if (fruitGeoCache.has(key)) return fruitGeoCache.get(key);
  const egg = (y, th) => { const r = Math.sqrt(Math.max(0, 1 - y * y)) * (1 - 0.14 * y) / 1.1; return new THREE.Vector3(r * Math.cos(th), y, r * Math.sin(th)); };   // y: -1 (đáy) … +1 (cuống)
  const body = new THREE.SphereGeometry(1, 24, 16); const pos = body.getAttribute("position");
  for (let i = 0; i < pos.count; i++) { const v = egg(pos.getY(i), Math.atan2(pos.getZ(i), pos.getX(i))); pos.setXYZ(i, v.x * w, v.y * l, v.z * w); }
  const parts = [body.toNonIndexed()];
  const area = 4 * Math.PI * Math.pow((Math.pow(w * l, 1.6) * 2 + Math.pow(w * w, 1.6)) / 3, 1 / 1.6);   // diện tích mặt (công thức Thomsen)
  const N = clampN(Math.round(area / 0.0011), 50, 240), ga = Math.PI * (3 - Math.sqrt(5)), h = Math.min(0.016, w * 0.16), bs = h * 0.75;
  for (let i = 0; i < N; i++) {   // gai: điểm Fibonacci trên mặt trứng, chóp 4 cạnh dựng theo pháp tuyến của mặt đã co
    const y = 1 - (2 * (i + 0.5)) / N; if (y > 0.93) continue;
    const pu = egg(y, i * ga), p = new THREE.Vector3(pu.x * w, pu.y * l, pu.z * w), n = new THREE.Vector3(pu.x / w, pu.y / l, pu.z / w).normalize();
    const t = new THREE.Vector3(0, 1, 0).cross(n).normalize(); if (t.lengthSq() < 1e-6) t.set(1, 0, 0); const b = n.clone().cross(t).normalize();
    const a = p.clone().addScaledVector(n, -h * 0.4), apex = p.clone().addScaledVector(n, h);
    const c = [a.clone().addScaledVector(t, bs).addScaledVector(b, bs), a.clone().addScaledVector(t, -bs).addScaledVector(b, bs), a.clone().addScaledVector(t, -bs).addScaledVector(b, -bs), a.clone().addScaledVector(t, bs).addScaledVector(b, -bs)];
    const tri = []; for (let k = 0; k < 4; k++) tri.push(apex, c[k], c[(k + 1) % 4]);
    parts.push(new THREE.BufferGeometry().setFromPoints(tri));
  }
  const geo = mergeGeometries(parts.map((g) => { for (const k of Object.keys(g.attributes)) if (k !== "position") g.deleteAttribute(k); return g; }), false);
  fruitGeoCache.set(key, geo); return geo;
}
function buildMaskFruits() {   // khung Mặt nạ: quả tô phẳng đặt tại tâm quả
  clearGroup(G.maskFruits);
  const mat = new THREE.MeshBasicMaterial({ color: MASK.fruit, side: THREE.DoubleSide });
  for (const f of visibleFruits()) { const m = new THREE.Mesh(fruitGeo(f), mat); m.position.set(...f.center); G.maskFruits.add(m); }
}
function buildFruits() {
  clearGroup(G.fruits);
  buildMaskFruits();
  for (const f of visibleFruits()) {
    const g = new THREE.Group(); g.position.set(...f.center); g.userData.fruit = f;
    const st = S.active === f.idx ? 2 : S.sel.has(f.idx) ? 1 : 0;
    if (S.helpers.markers || st) { const sp = markerSprite(String(f.idx), confColor(f.confidence), st); sp.position.y = (f.diameter_m || 0.15) * 0.7; g.add(sp); }
    const dm = fruitDims(f); const hit = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.09, dm.l * 1.2), 12, 8), new THREE.MeshBasicMaterial({ visible: false }));
    hit.userData.fruit = f; g.add(hit);
    // quả đang chọn: chỉ nhãn số + đường nối xuống đất, KHÔNG phủ lưới hình quả lên trên để thấy đúng hình dựng gốc (người dùng 23/12)
    if (st === 2) g.add(line([new THREE.Vector3(0, -dm.l, 0), new THREE.Vector3(0, -f.center[1], 0)], 0xff9f3a, true));
    G.fruits.add(g);
  }
  redraw();
}
function buildMeasures() {
  clearGroup(G.measure);
  const dot = (p, c) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 8), new THREE.MeshBasicMaterial({ color: c, depthTest: false })); m.position.copy(p); m.renderOrder = 15; return m; };
  S.measures.forEach((m, i) => {
    const a = new THREE.Vector3(...m.a), b = new THREE.Vector3(...m.b);
    const l = line([a, b], 0xff9f3a); l.material.depthTest = false; l.renderOrder = 15; G.measure.add(l, dot(a, 0xff9f3a), dot(b, 0xff9f3a));
    const s = textSprite(`#${i + 1} ${num(a.distanceTo(b), 3)} m`, "#ffb867", 0.032, true); s.position.copy(a).lerp(b, 0.5); G.measure.add(s);
  });
  if (S.mPending) G.measure.add(dot(new THREE.Vector3(...S.mPending), 0xffffff));
  redraw();
}

/* ================================================================== chọn, đo, khoanh */
function ndc(v, e) {
  const r = v.rect || v.body.getBoundingClientRect();
  return new THREE.Vector2(((e.clientX - r.x) / r.w) * 2 - 1, -((e.clientY - r.y) / r.h) * 2 + 1);
}
function inRect(v, e) { const r = v.rect; return r && e.clientX >= r.x && e.clientX <= r.x + r.w && e.clientY >= r.y && e.clientY <= r.y + r.h; }
function pickFruit(v, e) {
  if (!inRect(v, e)) return null;
  raycaster.setFromCamera(ndc(v, e), v.camera);
  const h = raycaster.intersectObjects(G.fruits.children, true).find((x) => x.object.userData.fruit);
  return h ? h.object.userData.fruit : null;
}
function pickSurface(v, e) {
  if (!inRect(v, e)) return null;
  raycaster.setFromCamera(ndc(v, e), v.camera);
  const f = raycaster.intersectObjects(G.fruits.children, true).find((x) => x.object.userData.fruit);
  const objs = []; const cur = variantCache.get(S.variant);
  cur?.traverse((x) => { if ((x.isMesh || x.isPoints) && x.visible && x.userData.layer && S.layers[x.userData.layer]) objs.push(x); });
  const hit = raycaster.intersectObjects(objs, false)[0];
  if (f && (!hit || f.distance < hit.distance + 0.1)) return { p: new THREE.Vector3(...f.object.userData.fruit.center), what: `tâm quả ${f.object.userData.fruit.idx}` };
  if (hit) return { p: hit.point.clone(), what: LAYERS.find((l) => l.k === hit.object.userData.layer)?.name || "bề mặt" };
  const g = new THREE.Vector3(); if (raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), g) && Math.hypot(g.x, g.z) < 50) return { p: g, what: "mặt đất (y=0)" };
  return null;
}
function bindViewEvents(v) {
  const b = v.body;
  b.addEventListener("pointerdown", (e) => {
    v.down = [e.clientX, e.clientY, e.button]; if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    if (S.tool === "box" && e.button === 0) { b.setPointerCapture(e.pointerId); S.box = { v, x0: e.clientX, y0: e.clientY, add: e.ctrlKey || e.metaKey || e.shiftKey }; drawBox(e); }
  });
  b.addEventListener("pointermove", (e) => { if (S.box) return drawBox(e); if (!e.buttons) hoverAt(v, e); });
  b.addEventListener("pointerup", (e) => {
    if (S.box) return endBox(e);
    const d = v.down; v.down = null;
    if (!d || d[2] !== 0 || Math.hypot(e.clientX - d[0], e.clientY - d[1]) > 5) return;
    clickAt(v, e);
  });
  b.addEventListener("dblclick", (e) => { const f = pickFruit(v, e); if (f) { selectFruits([f.idx], { fly: true, view: v }); } });
  b.addEventListener("pointerleave", () => { $("#tip").style.display = "none"; });
}
function clickAt(v, e) {
  if (S.tool === "measure") {
    const h = pickSurface(v, e); if (!h) return;
    const p = h.p.toArray().map((x) => +x.toFixed(4));
    if (!S.mPending) { S.mPending = p; S.mPendingWhat = h.what; log(`Đo: điểm A tại ${h.what} (${p.map((x) => num(x, 2)).join(", ")})`); }
    else {
      S.measures.push({ a: S.mPending, b: p, wa: S.mPendingWhat, wb: h.what }); S.mPending = null;
      const m = S.measures.at(-1); log(`Đo #${S.measures.length}: ${num(new THREE.Vector3(...m.a).distanceTo(new THREE.Vector3(...m.b)), 3)} m (${m.wa} → ${m.wb})`, "b");
      S.ptab = "measure"; renderProps();
    }
    buildMeasures(); return;
  }
  const f = pickFruit(v, e); const add = e.ctrlKey || e.metaKey || e.shiftKey;
  if (f) selectFruits([f.idx], { add, toggle: add, fly: !add, view: v }); else if (!add) clearSelection();
}
let hoverRaf = 0;
function hoverAt(v, e) {
  if (hoverRaf) return;
  hoverRaf = requestAnimationFrame(() => {
    hoverRaf = 0;
    const tip = $("#tip"); const f = pickFruit(v, e);
    v.body.style.cursor = f ? "pointer" : S.tool === "measure" ? "crosshair" : S.tool === "box" ? "crosshair" : "";
    const vr = $("#viewports").getBoundingClientRect();
    if (f) {
      tip.innerHTML = `<b>${esc(f.label)}</b> · ⌀ ${num(f.diameter_m * 100, 0)} cm · cao ${num(f.height_above_ground_m, 2)} m · ${f.n_views} góc nhìn · tin cậy ${esc(f.confidence)}`;
      tip.style.left = e.clientX - vr.left + 14 + "px"; tip.style.top = e.clientY - vr.top + 12 + "px"; tip.style.display = "block";
    } else tip.style.display = "none";
    if (!inRect(v, e)) return;
    raycaster.setFromCamera(ndc(v, e), v.camera);
    const g = new THREE.Vector3();
    $("#stCursor").textContent = raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), g) && Math.hypot(g.x, g.z) < 50  // tia gần song song mặt đất → bỏ
      ? `mặt đất x ${num(g.x, 2)} z ${num(g.z, 2)} · cách trục ${num(Math.hypot(g.x, g.z), 2)} m` : "—";
  });
}
function drawBox(e) {
  const vr = $("#viewports").getBoundingClientRect(); const b = S.box; const el = $("#boxsel");
  const x = Math.min(b.x0, e.clientX), y = Math.min(b.y0, e.clientY), w = Math.abs(e.clientX - b.x0), h = Math.abs(e.clientY - b.y0);
  Object.assign(el.style, { left: x - vr.left + "px", top: y - vr.top + "px", width: w + "px", height: h + "px" }); el.hidden = false;
}
function endBox(e) {
  const b = S.box; S.box = null; $("#boxsel").hidden = true;
  const x0 = Math.min(b.x0, e.clientX), x1 = Math.max(b.x0, e.clientX), y0 = Math.min(b.y0, e.clientY), y1 = Math.max(b.y0, e.clientY);
  const r = b.v.rect; const got = [];
  if (r && x1 - x0 > 3) for (const f of visibleFruits()) {
    const p = new THREE.Vector3(...f.center).project(b.v.camera); if (p.z > 1) continue;
    const sx = r.x + (p.x + 1) / 2 * r.w, sy = r.y + (1 - p.y) / 2 * r.h;
    if (sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1) got.push(f.idx);
  }
  if (got.length) selectFruits(got, { add: b.add }); else if (!b.add) clearSelection();
  log(`Khoanh chọn: ${got.length} quả`); setTool("select");
}
function selectFruits(list, { add = false, toggle = false, fly: doFly = false, view = null } = {}) {
  if (!add) S.sel.clear();
  for (const i of list) { if (toggle && S.sel.has(i)) S.sel.delete(i); else S.sel.add(i); }
  S.active = S.sel.has(list.at(-1)) ? list.at(-1) : [...S.sel].at(-1) ?? null;
  S.olSel = null;
  if (doFly && S.active != null) focusFruit(S.active, view);
  if (S.active != null && S.tree) history.replaceState(null, "", `${location.search}#${S.tree}:${S.active}`);
  buildFruits(); renderOutliner(); S.ptab = "object"; renderProps(); renderTimelineMarks();
}
function clearSelection() {
  S.sel.clear(); S.active = null; S.olSel = null; if (S.tree) history.replaceState(null, "", `${location.search}#${S.tree}`);
  buildFruits(); renderOutliner(); renderProps(); renderTimelineMarks();
}
function focusFruit(idx, view) {
  const f = S.twin.fruits.find((x) => x.idx === idx); const v = view?.type === "persp" || view?.type === "mask" ? view : mainView(); if (!f || !v) return;
  // f.view (bản công khai tính sẵn, scripts/twin_static_build.py): chọn trong các camera THẬT thấy quả, góc ít bị lá/splat che nhất,
  // đứng gần hơn vật chắn gần nhất; target = tâm các splat quả quanh f.center (khớp hình 3DGS)
  if (f.view?.pos && f.view?.target) {
    const t = new THREE.Vector3(...f.view.target), p = new THREE.Vector3(...f.view.pos), d = p.clone().sub(t); const dv = d.length();
    const r = v.body.getBoundingClientRect(), tv = Math.tan(THREE.MathUtils.degToRad(v.camera.fov) / 2), th = Math.min(tv, tv * r.width / Math.max(1, r.height));
    const dm = fruitDims(f); const want = Math.max(0.35, (Math.max(dm.l, dm.w) * 2 * 3.2) / (2 * th));
    flyTo(v, t, t.clone().add(d.normalize().multiplyScalar(Math.min(dv, want))));   // không lùi quá điểm đã tính (xa hơn là vào lá)
    return;
  }
  const tgt = new THREE.Vector3(...f.center); let dir = v.camera.position.clone().sub(v.controls.target).normalize();
  // bay theo hướng của camera THẬT đã chụp ảnh cận quả này: camera đó thấy quả không bị che, nên lá phía trước không chắn tầm nhìn
  const fr = S.frames?.frames?.[frameIndex(f.crops?.[0]?.frame)];
  let lim = Infinity;
  if (fr?.pos) { const d = new THREE.Vector3(...fr.pos).sub(tgt); lim = d.length(); if (lim > 0.05) dir = d.normalize(); }
  // quả choán cỡ 1/4 cạnh nhỏ của khung (khung dọc hẹp thì lùi xa hơn khung ngang); gần hơn thì splat nhoè
  const r = v.body.getBoundingClientRect(), tv = Math.tan(THREE.MathUtils.degToRad(v.camera.fov) / 2), th = Math.min(tv, tv * r.width / Math.max(1, r.height));
  const dm = fruitDims(f); const dist = Math.min(4, Math.max(0.6, 0.85 * lim), Math.max(0.8, (Math.max(dm.l, dm.w) * 2 * 4) / (2 * th)));   // không lùi quá camera thật
  flyTo(v, tgt, tgt.clone().add(dir.multiplyScalar(dist)));
}
function setTool(t) {
  S.tool = t; S.mPending = t === "measure" ? S.mPending : null;
  $$("#toolshelf [data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
  for (const v of views) if (v.controls) v.controls.enabled = t !== "box";
  $("#stHint").textContent = {
    select: "Chọn: click quả (tự bay tới) · Ctrl+click chọn thêm · B khoanh · M đo · F vừa khung · ? phím tắt",
    box: "Khoanh chọn: kéo chuột trái quanh các quả (Ctrl để thêm) · Esc huỷ",
    measure: "Đo: click điểm A rồi điểm B trên bề mặt hoặc nhãn quả · Esc huỷ điểm đang chờ",
  }[t];
  buildMeasures();
}

/* ================================================================== thanh trên */
function renderTopbar() {
  const vs = variantList();
  $("#variantSel").innerHTML = vs.map((v) => `<option value="${esc(v.id)}" ${v.id === S.variant ? "selected" : ""}>${esc(v.name)}${v.generated ? " · có lớp AI" : ""}</option>`).join("");
  const v = curVariant(); const ch = $("#variantChip");
  ch.className = "chip " + (v?.generated ? "ai" : "real"); ch.textContent = v?.generated ? "có lớp sinh AI" : "dữ liệu thật";
}

/* ================================================================== outliner */
const ICON = {
  tree: `<svg viewBox="0 0 16 16"><path d="M8 15v-5M8 10c-3.2 0-5-2-5-4.4S5.6 1.5 8 1.5s5 1.7 5 4.1S11.2 10 8 10z"/></svg>`,
  variant: `<svg viewBox="0 0 16 16"><path d="M8 1.5l5.5 3v7L8 14.5l-5.5-3v-7z"/></svg>`,
  layers: `<svg viewBox="0 0 16 16"><path d="M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3"/></svg>`,
  fruit: `<svg viewBox="0 0 16 16"><ellipse cx="8" cy="8.5" rx="4.5" ry="5.5"/><path d="M8 3V1.5"/></svg>`,
  helper: `<svg viewBox="0 0 16 16"><path d="M2 14L14 2M2 9l5 5M7 2l7 7"/></svg>`,
  eye: `<svg viewBox="0 0 16 16"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>`,
  eyeoff: `<svg viewBox="0 0 16 16"><path d="M2 2l12 12M6.5 4C7 3.7 7.5 3.5 8 3.5c4 0 6.5 4.5 6.5 4.5s-.7 1.3-2 2.5M4 5.5C2.4 6.7 1.5 8 1.5 8S4 12.5 8 12.5c1 0 1.9-.3 2.7-.7"/></svg>`,
  on: `<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/><circle cx="8" cy="8" r="2.4" fill="currentColor"/></svg>`,
  off: `<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></svg>`,
};
function olRow({ depth = 0, tw = null, icon = "", name, meta = "", eye = null, radio = null, cls = "", data = "", extra = "" }) {
  return `<div class="ol-row ${cls}" ${data} style="padding-left:${4 + depth * 14}px">
    <span class="tw" ${tw ? `data-tw="${tw}"` : ""}>${tw ? (S.olOpen[tw] ? "▾" : "▸") : ""}</span>
    ${radio != null ? `<span class="radio" data-radio>${radio ? ICON.on : ICON.off}</span>` : ""}
    <span class="ic">${icon}</span><span class="nm">${name}</span>${extra}<span class="meta">${meta}</span>
    ${eye != null ? `<span class="eye ${eye ? "" : "off"}" data-eye>${eye ? ICON.eye : ICON.eyeoff}</span>` : ""}</div>`;
}
function renderOutliner() {
  const tw = S.twin; if (!tw) { $("#outliner").innerHTML = ""; return; }
  const q = ($("#olFilter").value || "").toLowerCase(); const m = (s) => !q || String(s).toLowerCase().includes(q);
  const vs = variantList(); const st = variantCache.get(S.variant)?.userData.stats;
  let h = `<div class="ol">` + olRow({ icon: ICON.tree, name: `<b>${esc(tw.name)}</b>`, meta: PUB ? "" : `${tw.fruits?.length || 0} quả` });
  h += olRow({ depth: 1, tw: "variants", icon: ICON.variant, name: "Bản dựng", meta: vs.length });
  if (S.olOpen.variants) for (const v of vs) if (m(v.name)) h += olRow({ depth: 2, radio: v.id === S.variant, icon: "", name: esc(v.name), meta: v.size_mb ? `${num(v.size_mb, 0)} MB` : "", cls: v.id === S.variant ? "active" : "", data: `data-variant="${esc(v.id)}"`, extra: v.generated ? `<span class="badge ai">AI</span>` : "" });
  h += olRow({ depth: 1, tw: "layers", icon: ICON.layers, name: "Lớp", meta: st ? (st.labeled ? "nhãn tự động" : "hình học") : "" });
  if (S.olOpen.layers) {
    for (const l of LAYERS) {
      const n = st?.[l.k] || 0; if (l.k === "fill" && !n) continue; if (!m(l.name)) continue;
      const isSel = S.olSel?.type === "layer" && S.olSel.k === l.k;
      h += olRow({ depth: 2, icon: `<span class="sw" style="background:${l.color}"></span>`, name: l.name, meta: n ? fmtK(n) : "0", eye: S.layers[l.k], cls: `${S.layers[l.k] ? "" : "hid"} ${isSel ? "active" : ""}`, data: `data-layer="${l.k}"` });
    }
    if (st && !st.labeled) h += `<div class="ol-note">Bản dựng này chưa có nhãn thân/lá: chỉ tách quả (quanh tâm quả) và đất (độ cao); phần còn lại xếp vào Lá.</div>`;
  }
  const fr = visibleFruitsAll();
  h += olRow({ depth: 1, tw: "fruits", icon: ICON.fruit, name: "Quả", meta: PUB ? (S.sel.size ? `chọn ${S.sel.size}` : "") : `${fr.length}${S.sel.size ? ` · chọn ${S.sel.size}` : ""}` });
  if (S.olOpen.fruits) for (const f of fr) {
    if (!m(f.label)) continue;
    const hid = S.hiddenFruits.has(f.idx);
    h += olRow({ depth: 2, icon: `<span class="sw" style="background:${f.color ? `rgb(${f.color.rgb.join(",")})` : "#555"};border-radius:50%"></span>`, name: esc(f.label),
      meta: `⌀${num(f.diameter_m * 100, 0)}`, eye: !hid, cls: `${hid ? "hid" : ""} ${S.active === f.idx ? "active" : S.sel.has(f.idx) ? "sel" : ""}`, data: `data-fruit="${f.idx}"`,
      extra: `<span class="badge ${esc(f.confidence)}">${esc(f.confidence)}</span>` });
  }
  h += olRow({ depth: 1, tw: "helpers", icon: ICON.helper, name: "Trợ giúp hiển thị", meta: "" });
  if (S.olOpen.helpers) for (const x of HELPERS) if (m(x.name)) h += olRow({ depth: 2, icon: "", name: x.name, eye: S.helpers[x.k], cls: S.helpers[x.k] ? "" : "hid", data: `data-helper="${x.k}"` });
  $("#outliner").innerHTML = h + "</div>";
}
$("#outliner").addEventListener("click", (e) => {
  const tw = e.target.closest("[data-tw]"); if (tw) { S.olOpen[tw.dataset.tw] = !S.olOpen[tw.dataset.tw]; store.set("olOpen", S.olOpen); return renderOutliner(); }
  const row = e.target.closest(".ol-row"); if (!row) return;
  const eye = e.target.closest("[data-eye]");
  if (row.dataset.variant) return showVariant(row.dataset.variant);
  if (row.dataset.layer) {
    const k = row.dataset.layer;
    if (eye) { S.layers[k] = !S.layers[k]; applyLayers(); }
    else if (e.altKey) { LK.forEach((x) => (S.layers[x] = x === k)); applyLayers(); } // Alt+click: chỉ hiện lớp này
    else { S.olSel = { type: "layer", k }; S.ptab = "object"; renderProps(); }
    return renderOutliner();
  }
  if (row.dataset.fruit) {
    const i = +row.dataset.fruit;
    if (eye) { S.hiddenFruits.has(i) ? S.hiddenFruits.delete(i) : S.hiddenFruits.add(i); buildFruits(); return renderOutliner(); }
    const multi = e.ctrlKey || e.metaKey; return selectFruits([i], { add: multi, toggle: multi, fly: !multi });
  }
  if (row.dataset.helper) {
    const k = row.dataset.helper; S.helpers[k] = !S.helpers[k];
    if (k === "markers") buildFruits(); else if (k === "frustum") redraw(); else applyHelpers();
    return renderOutliner();
  }
});
$("#outliner").addEventListener("dblclick", (e) => { const row = e.target.closest("[data-fruit]"); if (row) focusFruit(+row.dataset.fruit); });
$("#olFilter").addEventListener("input", renderOutliner);

/* ================================================================== thuộc tính */
const PT_TITLE = { tree: "Cây", object: "Đối tượng", variant: "Bản dựng", env: "Môi trường lúc quay", measure: "Phép đo", capture: "Dữ liệu quay" };
const pr = (k, v, u = "", sub = "") => `<div class="pr"><span>${k}</span><span>${v}${u ? `<span class="u">${u}</span>` : ""}${sub ? `<span class="sub">${sub}</span>` : ""}</span></div>`;
const grp = (id, title, body, right = "") => `<div class="grp ${S.grpClosed[id] ? "closed" : ""}" data-grp="${id}"><div class="grp-h">${title}<span class="r">${right}</span></div><div class="grp-b">${body}</div></div>`;
const big = (l, v, u, s) => `<div><div class="l">${l}</div><div class="v">${v}${u ? `<small>${u}</small>` : ""}</div>${s ? `<div class="s">${s}</div>` : ""}</div>`;
function colorWord(c) {
  if (!c || c.hue_deg == null) return "không rõ (xa/tối)";
  return c.hue_deg > 105 ? "xanh" : c.hue_deg > 88 ? "xanh vàng" : c.hue_deg > 70 ? "vàng xanh" : "vàng/nâu";
}
function renderProps() {
  $$("#pTabs button").forEach((b) => b.classList.toggle("on", b.dataset.ptab === S.ptab));
  $("#pTitle").textContent = PT_TITLE[S.ptab];
  const tw = S.twin; const body = $("#pBody");
  if (!tw) { body.innerHTML = ""; return; }
  body.innerHTML = ({ tree: propsTree, object: propsObject, variant: propsVariant, env: propsEnv, measure: propsMeasure, capture: propsCapture }[S.ptab] || propsTree)(tw);
}
$("#pTabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; S.ptab = b.dataset.ptab; renderProps(); });
$("#pBody").addEventListener("click", (e) => {
  const gh = e.target.closest(".grp-h"); if (gh) { const id = gh.parentElement.dataset.grp; S.grpClosed[id] = !S.grpClosed[id]; store.set("grpClosed", S.grpClosed); gh.parentElement.classList.toggle("closed"); return; }
  const a = e.target.closest("[data-act]"); if (a) return act(a.dataset.act, a.dataset);
  const im = e.target.closest("img[data-lb]"); if (im) return openLb(JSON.parse(im.closest("[data-lbset]").dataset.lbset), +im.dataset.lb);
  const tr = e.target.closest("tr[data-fruit]"); if (tr) return selectFruits([+tr.dataset.fruit], { fly: true });
  const tv = e.target.closest("tr[data-variant]"); if (tv) return showVariant(tv.dataset.variant);
});
function propsTree(tw) {
  const t = tw.tree || {}, fs = tw.fruit_summary || {}, c = tw.capture || {}; const fr = tw.fruits || [];
  const colored = fr.filter((f) => f.color && f.color.hue_deg != null);
  const hue = colored.length ? (Math.atan2(colored.reduce((a, f) => a + Math.sin(f.color.hue_deg * Math.PI / 180), 0), colored.reduce((a, f) => a + Math.cos(f.color.hue_deg * Math.PI / 180), 0)) * 180) / Math.PI : null;
  const conf = fr.filter((f) => f.confidence === "cao").length;
  // khoảng số quả: cận trên = số máy đếm được (máy thường đếm thừa; người dùng 23/12),
  // cận dưới = bỏ các quả tin cậy thấp (cấu hình 22/12 đã lọc ≥3 góc nhìn nên estimate_low thường = visible)
  const lowConf = fr.filter((f) => f.confidence === "thấp").length;
  const hiN = fs.visible ?? fr.length, loN = Math.max(0, Math.min(fs.estimate_low ?? hiN, hiN - lowConf));
  const fsNote = "Khoảng = số máy đếm được trừ các quả tin cậy thấp → số máy đếm được (máy thường đếm thừa nên lấy số đếm làm cận trên; quả bị lá che kín vẫn có thể sót). " +
    String(fs.note || "").replace(/^Khoảng ước lượng[^.]*\.\s*/, "");
  const bs = (S.branchSets || []).filter((s) => s.tree_ids?.includes(tw.id));
  const branchGrp = grp("t-branch", "Cành từ thân", (bs.length ? bs.map((s) => `<div class="big">
      ${big("Số cành", s.ready ? (s.counts.low === s.counts.likely ? s.counts.low : `${s.counts.low}–${s.counts.likely}`) : "—", "", s.ready ? `${s.counts.confirmed} chắc · ${s.counts.probable} khá chắc` : "chưa đánh dấu thân")}
      ${big("Đã thấy tối đa", s.ready ? s.counts.seen : "—", "", s.field_count == null ? "chưa có số đếm thực địa" : `thực địa: ${s.field_count}`)}</div>
      <div class="note">Đánh dấu tay trên video quay gần thân; cành bị lá che chưa tính. <a href="branches.html?set=${encodeURIComponent(s.id)}" style="color:var(--accent)">Mở bộ đếm →</a></div>`).join("")
    : `<div class="note">Chưa đếm cành cho cây này. <a href="branches.html" style="color:var(--accent)">Mở trang đếm cành →</a></div>`));
  return grp("t-size", "Kích thước cây", `<div class="big">
      ${big("Chiều cao", (t.height_is_lower_bound ? "≥" : "") + num(t.height_m, 2), "m", `±${t.scale_uncertainty_pct ?? 10}% thang đo`)}
      ${big("Đường kính tán", num(t.canopy_diameter_m, 2), "m", "phần đã quay")}</div>
      ${pr("Bán kính tán", num(t.canopy_radius_m, 2), "m", "phân vị 90 khoảng cách ngang, điểm cao > 1,2 m")}
      ${t.height_is_lower_bound ? pr("Ngọn cây", "có thể ngoài khung", "", "chiều cao là cận dưới") : ""}
      ${pr("Cung quay đã phủ", num(c.arc_deg, 0), "° / 360°")}<div class="meter"><i style="width:${Math.min(100, (c.arc_deg || 0) / 3.6)}%"></i></div>
      <div class="note">${esc(t.note || "")}</div>`)
    + branchGrp + grp("t-fruit", "Quả", `<div class="big">
      ${big("Số quả ước lượng", loN === hiN ? `${hiN}` : `${loN}–${hiN}`, "", PUB ? "khoảng, máy đếm" : `${fs.visible ?? "—"} máy đếm · ${conf} tin cậy cao`)}
      ${big("Đường kính quả", num((fs.median_diameter_m || 0) * 100, 0), "cm", "trung vị")}</div>
      ${pr("Màu vỏ (chỉ báo)", hue == null ? "—" : colorWord({ hue_deg: hue }), "", hue == null ? "" : `góc màu ${num(hue, 0)}° · camera chưa hiệu chuẩn`)}
      <table class="tbl" style="margin-top:6px"><tr><th>#</th><th>⌀ cm</th><th>cao m</th><th>view</th><th>tin cậy</th></tr>
      ${fr.map((f) => `<tr class="clk" data-fruit="${f.idx}"><td>${f.idx}</td><td>${num(f.diameter_m * 100, 0)}</td><td>${num(f.height_above_ground_m, 2)}</td><td>${f.n_views}</td><td><span class="badge ${esc(f.confidence)}">${esc(f.confidence)}</span></td></tr>`).join("")}</table>
      <div class="note">${esc(fsNote)}</div>`, PUB ? "" : `${fr.length} quả`);
}
function propsObject(tw) {
  if (S.olSel?.type === "layer") {
    const l = LAYERS.find((x) => x.k === S.olSel.k); const st = variantCache.get(S.variant)?.userData.stats || {};
    return grp("o-layer", `<span class="sw" style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${l.color}"></span> Lớp: ${l.name}`,
      `${pr("Số " + (st.unit || "phần tử"), fmtK(st[l.k] || 0))}${pr("Đang hiện", S.layers[l.k] ? "có" : "không")}${pr("Nguồn nhãn", st.labeled ? esc(S.layersMeta?.source || "") : "hình học (quả + đất)")}
       <div class="btnrow"><button class="tb-btn sm" data-act="solo" data-k="${l.k}">Chỉ hiện lớp này</button><button class="tb-btn sm" data-act="showall">Hiện mọi lớp</button></div>
       <div class="note">${esc(S.layersMeta?.note || "Chưa có nhãn ngữ nghĩa cho bản dựng này.")}</div>`);
  }
  const fr = tw.fruits || [];
  if (S.sel.size > 1) {
    const list = fr.filter((f) => S.sel.has(f.idx)); const md = list.reduce((a, f) => a + f.diameter_m, 0) / list.length;
    return grp("o-multi", `Đã chọn ${list.length} quả`, `${pr("Đường kính TB", num(md * 100, 1), "cm")}${pr("Thấp nhất / cao nhất", `${num(Math.min(...list.map((f) => f.height_above_ground_m)), 2)} / ${num(Math.max(...list.map((f) => f.height_above_ground_m)), 2)}`, "m")}
      <table class="tbl" style="margin-top:6px"><tr><th>#</th><th>⌀ cm</th><th>cao m</th><th>cách thân</th><th>view</th></tr>
      ${list.map((f) => `<tr class="clk" data-fruit="${f.idx}"><td>${f.idx}</td><td>${num(f.diameter_m * 100, 0)}</td><td>${num(f.height_above_ground_m, 2)}</td><td>${num(f.dist_to_trunk_m, 2)}</td><td>${f.n_views}</td></tr>`).join("")}</table>
      <div class="btnrow"><button class="tb-btn sm" data-act="hidesel">Ẩn các quả này (H)</button></div>`);
  }
  const f = fr.find((x) => x.idx === S.active);
  if (!f) return `<div class="empty-p">Chưa chọn gì.<br>Click một quả trong khung nhìn, trong Outliner hoặc bảng quả; Ctrl+click hoặc phím B để chọn nhiều. Click một lớp trong Outliner để xem thông tin lớp.</div>`;
  const imgs = [...(f.context ? [{ path: f.context, cap: "Khung gốc có quả được khoanh" }] : []), ...f.crops.map((x) => ({ path: x.path, cap: `${x.frame}${x.t != null ? ` · t=${num(x.t, 1)} s` : ""}` }))];
  const c = f.color; const off = f.context ? 1 : 0;
  return `<div data-lbset='${esc(JSON.stringify(imgs))}'>` + grp("o-fruit", `${esc(f.label)}`, `
      ${f.context ? `<img class="ctx" src="${file(f.context)}" data-lb="0" alt="khung gốc">` : ""}
      <div class="btnrow"><button class="tb-btn sm" data-act="focus">⌖ Tới quả</button><button class="tb-btn sm" data-act="bestframe">▶ Khung ảnh cận trên dòng thời gian</button><button class="tb-btn sm" data-act="hidesel">Ẩn (H)</button></div>`, `<span class="badge ${esc(f.confidence)}">tin cậy ${esc(f.confidence)}</span>`)
    + grp("o-crops", `Ảnh cận ngoài đời`, `<div class="crops">${f.crops.map((x, i) => `<img loading="lazy" src="${file(x.path)}" data-lb="${i + off}" title="${esc(x.frame)}">`).join("")}</div>
      <div class="note">Cắt từ chính các khung video có quả này (theo dõi SAM 3 → hợp nhất 3D). Bấm để phóng to, ← → để lật.</div>`, `${f.crops.length} ảnh`)
    + grp("o-geo", "Hình học", `${pr("Đường kính", num(f.diameter_m * 100, 1), "cm")}${pr("Chiều dài", num(f.length_m * 100, 1), "cm")}
      ${pr("Cao so mặt đất", num(f.height_above_ground_m, 2), "m")}${pr("Cách trục thân", num(f.dist_to_trunk_m, 2), "m")}
      ${pr("Tâm (x, y, z)", f.center.map((x) => num(x, 2)).join("  "), "m")}${pr("Số góc nhìn", f.n_views)}${pr("Độ phân tán tâm", num(f.dispersion_m * 100, 1), "cm")}${pr("Track SAM 3", esc(f.track_ids.join(", ")))}
      <div class="note">Kích thước theo thang Pi4 (±10%).</div>`)
    + (c ? grp("o-color", "Màu vỏ (chỉ báo)", `<div class="colorbox"><div class="sw" style="background:rgb(${c.rgb.join(",")})"></div><div style="flex:1">
      ${pr("Nhận xét", colorWord(c))}${pr("L* a* b*", `${num(c.L, 0)} · ${num(c.a, 1)} · ${num(c.b, 1)}`)}${pr("Độ đều giữa view", "±" + num(c.hue_spread_deg, 0), "°")}</div></div>
      <div class="note">Theo cân bằng trắng của máy quay; là chỉ báo tương đối giữa các quả, chưa hiệu chuẩn để kết luận độ chín.</div>`) : "") + "</div>";
}
function propsVariant() {
  const v = curVariant(); if (!v) return "";
  const st = variantCache.get(v.id)?.userData.stats;
  return grp("v-cur", esc(v.name), `<div class="btnrow" style="margin:0 0 6px">${v.generated ? `<span class="chip ai">có lớp sinh AI — không dùng cho số đo</span>` : `<span class="chip real">dựng từ dữ liệu thật</span>`}</div>
      <div class="note" style="margin:0 0 6px">${esc(v.summary || "")}</div>
      ${pr("Loại", { glb: "lưới (glb)", ply: "đám điểm (ply)", splat: "gaussian splat", gsplat: "gaussian splat (trộn)" }[v.kind] || v.kind)}${pr("Thí nghiệm", esc(v.exp || "—"))}
      ${v.size_mb ? pr("Dung lượng", num(v.size_mb, 1), "MB") : ""}
      ${st ? pr("Số " + st.unit, fmtK(LK.reduce((a, k) => a + (st[k] || 0), 0))) : ""}
      ${v.align ? pr("Căn vào hệ twin", `RMSE ${num(v.align.rmse_m * 100, 1)} cm`, "", `${v.align.n_cams} camera · tỉ lệ ${num(v.align.scale, 4)}`) : ""}
      ${st ? pr("Nhãn lớp", st.labeled ? esc(S.layersMeta?.source || "có") : "hình học (quả + đất)") : ""}
      ${Object.entries(v.metrics || {}).map(([k, x]) => pr(esc(k), esc(x))).join("")}`)
    + grp("v-all", "Tất cả bản dựng", `<table class="tbl"><tr><th>Tên</th><th>loại</th><th>MB</th></tr>${variantList().map((x) => `<tr class="clk" data-variant="${esc(x.id)}" style="${x.id === S.variant ? "color:var(--accent)" : ""}"><td style="font-family:inherit">${esc(x.name)} ${x.generated ? `<span class="badge ai">AI</span>` : ""}</td><td>${x.kind}</td><td>${x.size_mb ? num(x.size_mb, 0) : "—"}</td></tr>`).join("")}</table>`, `${variantList().length}`);
}
function propsEnv(tw) {
  const s = tw.sun, wx = tw.weather, w = tw.wind || {};
  let sun = `<div class="empty-p">Không có GPS/giờ trong video.</div>`;
  if (s) {
    const a = ((s.azimuth_deg - 90) * Math.PI) / 180; const rr = 40 * (1 - Math.max(0, s.elevation_deg) / 90); const x = 50 + Math.cos(a) * rr, y = 50 + Math.sin(a) * rr;
    sun = `<div class="compass"><svg width="104" height="104" viewBox="0 0 100 100" style="flex:none"><circle cx="50" cy="50" r="40" stroke="#3a3e44"/><circle cx="50" cy="50" r="26.7" stroke="#2e3136"/><circle cx="50" cy="50" r="13.3" stroke="#2e3136"/>
      <path d="M50 8v84M8 50h84" stroke="#2e3136"/><text x="50" y="7" fill="#b8bcc2" font-size="8" text-anchor="middle" stroke="none">B</text><text x="96" y="53" fill="#777" font-size="8" text-anchor="middle" stroke="none">Đ</text><text x="50" y="99" fill="#777" font-size="8" text-anchor="middle" stroke="none">N</text><text x="4" y="53" fill="#777" font-size="8" text-anchor="middle" stroke="none">T</text>
      <line x1="50" y1="50" x2="${x}" y2="${y}" stroke="#f0b545" stroke-dasharray="2 2"/><circle cx="${x}" cy="${y}" r="5.5" fill="#f0b545" stroke="none"/></svg>
      <div style="flex:1">${pr("Hướng", esc(s.compass))}${pr("Phương vị", num(s.azimuth_deg, 0), "°")}${pr("Độ cao", num(s.elevation_deg, 0), "°")}</div></div>
      <div class="note">Tính theo NOAA từ GPS + giờ trong video. Mô hình 3D chưa có hướng Bắc (video không ghi la bàn) nên không vẽ mặt trời trong cảnh.</div>`;
  }
  const wxb = wx && wx.status === "ok"
    ? `<div class="big">${big("Trời", esc(wx.summary), "", "")}${big("Nhiệt độ", num(wx.temperature_c, 1), "°C", "")}</div>
      ${pr("Độ ẩm", wx.humidity_pct ?? "—", "%")}${pr("Mây che", wx.cloud_cover_pct ?? "—", "%")}${pr("Mưa", num(wx.precipitation_mm, 1), "mm")}${pr("Bức xạ", wx.radiation_wm2 ?? "—", "W/m²")}
      ${pr("Giờ số liệu", wx.hour_utc ? new Date(wx.hour_utc).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : "—")}
      <div class="note">${esc(wx.source || "")}. ${esc(wx.note || "")}</div>`
    : `<div class="empty-p">${wx?.status === "error" ? "Lỗi lấy thời tiết" : "Chưa bật thời tiết"}. ${esc(wx?.note || "")}</div>`;
  const wind = (wx && wx.status === "ok" ? `<div class="big">${big("Gió", num(wx.wind_speed_kmh, 0), "km/h", `cấp ${wx.beaufort} · ${esc(wx.beaufort_name)}`)}${big("Gió giật", num(wx.wind_gusts_kmh, 0), "km/h", `từ hướng ${esc(wx.wind_from || "—")}`)}</div>` : "")
    + pr("Rung quả (đo từ video)", w.sway_index_m == null ? "—" : num(w.sway_index_m * 100, 1), "cm", "độ lệch tâm quả giữa các góc nhìn; thí nghiệm 108 chưa tách được gió khỏi chuyển động camera");
  return grp("e-sun", "Mặt trời lúc quay", sun) + grp("e-wx", "Thời tiết (Open-Meteo)", wxb) + grp("e-wind", "Gió", wind);
}
function propsMeasure() {
  const rows = S.measures.map((m, i) => { const a = new THREE.Vector3(...m.a), b = new THREE.Vector3(...m.b); return `<tr><td>${i + 1}</td><td>${num(a.distanceTo(b), 3)}</td><td>${num(b.y - a.y, 2)}</td><td>${num(Math.hypot(b.x - a.x, b.z - a.z), 2)}</td><td style="font-family:inherit" class="dim">${esc(m.wa)} → ${esc(m.wb)}</td><td><button class="ib" data-act="delm" data-i="${i}">✕</button></td></tr>`; }).join("");
  return grp("m-list", "Khoảng cách", `${S.measures.length ? `<table class="tbl"><tr><th>#</th><th>m</th><th>Δcao</th><th>ngang</th><th>từ → tới</th><th></th></tr>${rows}</table>` : `<div class="empty-p">Chưa có phép đo.</div>`}
      <div class="btnrow"><button class="tb-btn sm" data-act="tool" data-t="measure">${S.tool === "measure" ? "Đang đo…" : "Bắt đầu đo (M)"}</button>${S.measures.length ? `<button class="tb-btn sm" data-act="clearm">Xoá hết</button>` : ""}</div>
      <div class="note">Click điểm A rồi B trên bề mặt bản dựng đang hiện (lớp bị tắt không bắt điểm), trên nhãn quả (lấy tâm quả) hoặc mặt đất. Đơn vị mét theo thang Pi4 (±10%). Tắt lớp Lá để đo tới thân/cành bên trong.</div>`, `${S.measures.length}`);
}
function propsCapture(tw) {
  const c = tw.capture || {}; const g = c.gps;
  return grp("c-video", "Video", `${pr("Thiết bị", esc(c.device || "—"))}${pr("Thời điểm", esc(c.time_local || "—"))}${pr("Thời lượng", num(c.duration_s, 1), "s")}${pr("Số khung xử lý", c.frames ?? "—")}
      ${pr("Khung có tư thế", S.frames ? S.frames.frames.length : "—")}${pr("GPS", g ? `${num(g.lat, 4)}, ${num(g.lon, 4)}` : "—")}${pr("Độ cao GPS", g?.alt_m ? num(g.alt_m, 0) : "—", "m")}`)
    + grp("c-qual", "Chất lượng quay", `${pr("Cung quanh cây", num(c.arc_deg, 0), "°")}<div class="meter"><i style="width:${Math.min(100, (c.arc_deg || 0) / 3.6)}%"></i></div>
      ${pr("Khoảng cách camera", num(c.median_cam_dist_m, 2), "m")}${pr("Góc ngẩng lớn nhất", num(c.max_cam_pitch_deg, 0), "°")}${pr("Lệch so tham chiếu", c.ate_to_ref_m != null ? num(c.ate_to_ref_m * 100, 1) : "—", "cm")}
      <div class="note">Quay đủ vòng quanh cây và ngẩng lên ngọn sẽ giúp chiều cao, tán và số quả chính xác hơn. ${esc(tw.cloud?.note || "")}</div>`)
    + grp("c-method", "Phương pháp", `<div class="note" style="margin:0">SAM 3 phát hiện + theo dõi quả → Pi4 dựng điểm 3D và tư thế camera → hợp nhất tracklet thành quả 3D → ảnh cận cắt từ chính khung gốc. Lớp lá/thân: SAM 3 "tree trunk/branch" bỏ phiếu đa góc lên lưới (thí nghiệm 115). Mọi số là ước lượng chưa có nhãn đối chiếu.</div>
      ${$("#blendBtn").hidden ? "" : `<div class="btnrow"><a class="tb-btn sm" href="${file(`twin/data/trees/${S.tree}/${S.tree}_twin.blend`)}" download style="text-decoration:none">⬇ Tải file Blender (.blend)</a></div>`}`);
}
function act(a, d = {}) {
  if (a === "focus") return focusFruit(S.active);
  if (a === "bestframe") {
    const f = S.twin.fruits.find((x) => x.idx === S.active); const i = f ? frameIndex(f.crops?.[0]?.frame) : -1;
    if (i >= 0) { setFrame(i); ensureCamView(); setBTab("timeline"); }
    return;
  }
  if (a === "hidesel") return hideSelection();
  if (a === "solo") { LK.forEach((k) => (S.layers[k] = k === d.k)); applyLayers(); renderOutliner(); return renderProps(); }
  if (a === "showall") { LK.forEach((k) => (S.layers[k] = true)); applyLayers(); renderOutliner(); return renderProps(); }
  if (a === "delm") { S.measures.splice(+d.i, 1); buildMeasures(); return renderProps(); }
  if (a === "clearm") { S.measures = []; S.mPending = null; buildMeasures(); return renderProps(); }
  if (a === "tool") { setTool(d.t); return renderProps(); }
}
function hideSelection() {
  if (S.sel.size) { S.sel.forEach((i) => S.hiddenFruits.add(i)); log(`Ẩn ${S.sel.size} quả`); S.sel.clear(); S.active = null; buildFruits(); renderOutliner(); renderProps(); }
  else if (S.olSel?.type === "layer") { S.layers[S.olSel.k] = false; applyLayers(); renderOutliner(); }
}
function unhideAll() { S.hiddenFruits.clear(); LK.forEach((k) => (S.layers[k] = true)); applyLayers(); buildFruits(); renderOutliner(); }

/* ---- lightbox ---- */
let LB = { items: [], i: 0 };
function openLb(items, i) { LB = { items, i }; $("#lb").hidden = false; lbShow(); }
function lbShow() { const it = LB.items[LB.i]; $("#lbi").src = file(it.path); $("#lbc").textContent = `${LB.i + 1}/${LB.items.length} · ${it.cap}`; }
function lbStep(k) { LB.i = (LB.i + k + LB.items.length) % LB.items.length; lbShow(); }
const closeLb = () => { $("#lb").hidden = true; };
$("#lbx").onclick = closeLb; $("#lbp").onclick = () => lbStep(-1); $("#lbn").onclick = () => lbStep(1);
$("#lb").addEventListener("click", (e) => { if (e.target.id === "lb") closeLb(); });

/* ================================================================== dòng thời gian */
let frameIdxMap = new Map();
function frameIndex(name) { if (name == null) return -1; const k = stem(name); if (/^\d+$/.test(k)) return Math.min(+k, (S.frames?.frames.length || 1) - 1); return frameIdxMap.get(k) ?? -1; }
function firstCropFrame() { const f = S.twin?.fruits?.[0]; const i = f ? frameIndex(f.crops?.[0]?.frame) : -1; return i >= 0 ? i : null; }
function buildTimeline() {
  const fr = S.frames?.frames || [];
  frameIdxMap = new Map(fr.map((f, i) => [stem(f.name), i]));
  $("#tlStrip").innerHTML = fr.length ? fr.map((f, i) => `<div class="fr" data-i="${i}" title="${esc(stem(f.name))} · ${num(f.t, 1)} s"><img loading="lazy" src="${file(f.thumb)}" alt=""><span>${i}</span></div>`).join("")
    : `<div class="empty-p">Chưa có tư thế camera / ảnh khung cho cây này (chạy twin/prep_ui.py).</div>`;
  renderTimelineMarks();
}
function renderTimelineMarks() {
  const fr = S.frames?.frames || []; const n = fr.length; const ru = $("#tlRuler");
  if (!n) { ru.innerHTML = ""; return; }
  const T = fr[n - 1].t || n; let h = "";
  const step = T > 60 ? 10 : 5;
  for (let s = 0; s <= T; s += step) h += `<div class="tick" style="left:${(s / T) * 100}%">${s}s</div>`;
  const all = new Map(); // khung → có quả đang chọn?
  for (const f of S.twin?.fruits || []) for (const c of f.crops || []) { const i = frameIndex(c.frame); if (i >= 0) all.set(i, all.get(i) || S.sel.has(f.idx)); }
  for (const [i, sel] of all) h += `<div class="mk ${sel ? "sel" : ""}" style="left:${(fr[i].t / T) * 100}%"></div>`;
  h += `<div class="ph" id="tlPh" style="left:${(fr[S.frame]?.t / T) * 100}%"></div>`;
  ru.innerHTML = h;
  $$("#tlStrip .fr").forEach((el) => { const i = +el.dataset.i; el.classList.toggle("mk", all.has(i)); el.classList.toggle("mksel", !!all.get(i)); });
}
function setFrame(i, scroll = true) {
  const fr = S.frames?.frames || []; if (!fr.length) { buildFrustum(); return; }
  S.frame = Math.max(0, Math.min(fr.length - 1, i)); const f = fr[S.frame]; const T = fr[fr.length - 1].t || fr.length;
  $$("#tlStrip .fr.on").forEach((el) => el.classList.remove("on"));
  const el = $(`#tlStrip .fr[data-i="${S.frame}"]`); el?.classList.add("on");
  if (el && scroll) { const s = $("#tlStrip"); const l = el.offsetLeft - s.offsetLeft; if (l < s.scrollLeft + 40 || l > s.scrollLeft + s.clientWidth - 80) s.scrollLeft = l - s.clientWidth / 2; }
  const ph = $("#tlPh"); if (ph) ph.style.left = (f.t / T) * 100 + "%";
  $("#tlInfo").textContent = `${stem(f.name)} · ${num(f.t, 2)} s · ${S.frame + 1}/${fr.length}`;
  buildFrustum(); redraw();
}
function ensureCamView() {
  if (activeViews().some((v) => v.type === "cam")) return;
  if (S.layout === "1") S.layout = "2";
  S.maxView = null; if (views[3].type !== "cam") setViewType(views[3], "cam");
  applyLayout();
}
$("#tlStrip").addEventListener("click", (e) => { const el = e.target.closest(".fr"); if (el) setFrame(+el.dataset.i, false); });
$("#tlStrip").addEventListener("dblclick", (e) => { const el = e.target.closest(".fr"); if (el) { setFrame(+el.dataset.i, false); ensureCamView(); } });
function rulerSeek(e) {
  const fr = S.frames?.frames || []; if (!fr.length) return;
  const r = $("#tlRuler").getBoundingClientRect(); const t = ((e.clientX - r.left) / r.width) * (fr[fr.length - 1].t || 1);
  let best = 0; fr.forEach((f, i) => { if (Math.abs(f.t - t) < Math.abs(fr[best].t - t)) best = i; }); setFrame(best);
}
$("#tlRuler").addEventListener("pointerdown", (e) => { rulerSeek(e); const mv = (ev) => rulerSeek(ev); const up = () => { removeEventListener("pointermove", mv); removeEventListener("pointerup", up); }; addEventListener("pointermove", mv); addEventListener("pointerup", up); });
$("#tlPrev").onclick = () => setFrame(S.frame - 1); $("#tlNext").onclick = () => setFrame(S.frame + 1);
function togglePlay() { S.playing = !S.playing; $("#tlPlay").textContent = S.playing ? "⏸" : "▶"; }
$("#tlPlay").onclick = togglePlay;
$("#mix").value = Math.round(S.mix * 100);
$("#mix").oninput = (e) => { S.mix = +e.target.value / 100; if (S.mix > 0) ensureCamView(); redraw(); };
$("#tlCam").onclick = () => { ensureCamView(); if (S.mix === 0) { S.mix = 0.5; $("#mix").value = 50; } redraw(); };
function setBTab(t) {
  S.btab = t; $$("#bTabs [data-btab]").forEach((b) => b.classList.toggle("on", b.dataset.btab === t));
  $$("#bBody [data-bpane]").forEach((p) => (p.hidden = p.dataset.bpane !== t));
  if (t === "log") renderLog(); if (t === "jobs") pollJobs();
  $(".center").classList.remove("colB");
}
$("#bTabs").addEventListener("click", (e) => { const b = e.target.closest("[data-btab]"); if (b) setBTab(b.dataset.btab); });

/* ================================================================== thanh công cụ, phím tắt, dock */
$("#toolshelf").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.tool) return setTool(b.dataset.tool);
  const a = b.dataset.act;
  if (a === "fit") return fitHovered();
  if (a === "focus") return S.active != null && focusFruit(S.active);
  if (a === "camview") return viewFromCamera();
});
function fitHovered() {
  const v = S.hover && activeViews().includes(S.hover) ? S.hover : mainView();
  if (!v) return; if (v.type === "persp" || v.type === "mask") fitPersp(v); else if (v.camera.isOrthographicCamera) placeOrtho(v);
}
function viewFromCamera() {
  const v = mainView(); const p = framePose(S.frame); if (!v || !p) return;
  flyTo(v, p.pos.clone().add(p.fwd.clone().multiplyScalar(1.6)), p.pos.clone());
}
$("#layoutSeg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; S.layout = b.dataset.layout; S.maxView = null; applyLayout(); });
$("#shadeSeg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; S.shade = b.dataset.shade; applyShade(); });
$("#psize").oninput = (e) => setPointSize(+e.target.value);
$("#onlyConf").onchange = (e) => { S.onlyConf = e.target.checked; buildFruits(); renderOutliner(); };
$("#treeSel").onchange = (e) => loadTwin(e.target.value);
$("#variantSel").onchange = (e) => showVariant(e.target.value);
$("#helpBtn").onclick = () => ($("#helpModal").hidden = false);
$("#blendBtn").onclick = () => { location.href = file(`twin/data/trees/${S.tree}/${S.tree}_twin.blend`); };
// nút mở lại dock (khi thu gọn)
$(".vp-toolbar").insertAdjacentHTML("beforeend", `<span class="tsep"></span><button class="ib" id="togL" title="Outliner (T)">◧</button><button class="ib" id="togR" title="Thuộc tính (N)">◨</button>`);
const togL = () => { $("#work").classList.toggle("colL"); redraw(); };
const togR = () => { $("#work").classList.toggle("colR"); redraw(); };
$("#togL").onclick = togL; $("#togR").onclick = togR;
$$("[data-collapse]").forEach((b) => (b.onclick = () => { const k = b.dataset.collapse; if (k === "dockL") togL(); else if (k === "dockR") togR(); else { $(".center").classList.toggle("colB"); redraw(); } }));
// kéo giãn dock
for (const sp of $$(".split")) {
  sp.addEventListener("pointerdown", (e) => {
    e.preventDefault(); sp.classList.add("drag"); sp.setPointerCapture(e.pointerId);
    const k = sp.dataset.split; const root = document.documentElement; const st = getComputedStyle(root);
    const start = { x: e.clientX, y: e.clientY, L: parseFloat(st.getPropertyValue("--L")), R: parseFloat(st.getPropertyValue("--R")), B: parseFloat(st.getPropertyValue("--B")) };
    const mv = (ev) => {
      if (k === "L") root.style.setProperty("--L", Math.max(170, Math.min(520, start.L + ev.clientX - start.x)) + "px");
      if (k === "R") root.style.setProperty("--R", Math.max(240, Math.min(620, start.R - (ev.clientX - start.x))) + "px");
      if (k === "B") root.style.setProperty("--B", Math.max(90, Math.min(460, start.B - (ev.clientY - start.y))) + "px");
      redraw();
    };
    const up = () => { sp.classList.remove("drag"); sp.removeEventListener("pointermove", mv); sp.removeEventListener("pointerup", up); store.set("dock", { L: root.style.getPropertyValue("--L"), R: root.style.getPropertyValue("--R"), B: root.style.getPropertyValue("--B") }); };
    sp.addEventListener("pointermove", mv); sp.addEventListener("pointerup", up);
  });
}
{ const d = store.get("dock", null); if (d) for (const k of ["L", "R", "B"]) if (d[k]) document.documentElement.style.setProperty("--" + k, d[k]); }

addEventListener("keydown", (e) => {
  const typing = e.target.matches("input[type=text],input:not([type]),textarea,select");
  if (e.key === "Escape") {
    if (!$("#lb").hidden) return closeLb();
    const m = $$(".modal").find((x) => !x.hidden); if (m) { m.hidden = true; return; }
    if (S.box) { S.box = null; $("#boxsel").hidden = true; }
    if (S.mPending) { S.mPending = null; buildMeasures(); return; }
    if (S.tool !== "select") return setTool("select");
    return clearSelection();
  }
  if (typing) return;
  if (!$("#lb").hidden) { if (e.key === "ArrowRight") lbStep(1); if (e.key === "ArrowLeft") lbStep(-1); return; }
  const k = e.key; const v = S.hover && activeViews().includes(S.hover) ? S.hover : mainView();
  if (e.ctrlKey && k === " ") { e.preventDefault(); if (v) toggleMax(v); return; }
  if (e.ctrlKey || e.metaKey) return;
  if (k === "?") $("#helpModal").hidden = false;
  else if (k === "q" || k === "Q") setTool("select");
  else if (k === "b" || k === "B") setTool("box");
  else if (k === "m" || k === "M") setTool("measure");
  else if (k === "f" || k === "F") fitHovered();
  else if (k === "." || e.code === "NumpadDecimal") { if (S.active != null) focusFruit(S.active, v); }
  else if (k === "1" || e.code === "Numpad1") { if (v?.type === "persp") snapView(v, frontDir()); }
  else if (k === "3" || e.code === "Numpad3") { if (v?.type === "persp") snapView(v, rightDir()); }
  else if (k === "7" || e.code === "Numpad7") { if (v?.type === "persp") snapView(v, new THREE.Vector3(0, 1, 0)); }
  else if (k === "0" || e.code === "Numpad0") viewFromCamera();
  else if (k === "l" || k === "L") { S.layout = { 1: "2", 2: "3", 3: "4", 4: "1" }[S.layout] || "1"; S.maxView = null; applyLayout(); }
  else if ((k === "h" || k === "H") && e.altKey) { e.preventDefault(); unhideAll(); }
  else if (k === "h" || k === "H") hideSelection();
  else if (k === "g" || k === "G") { S.helpers.grid = !S.helpers.grid; applyHelpers(); renderOutliner(); }
  else if (k === "z" || k === "Z") { S.shade = SHADES[(SHADES.indexOf(S.shade) + 1) % SHADES.length]; applyShade(); }
  else if (k === "t" || k === "T") togL();
  else if (k === "n" || k === "N") togR();
  else if (k === "ArrowRight") setFrame(S.frame + 1);
  else if (k === "ArrowLeft") setFrame(S.frame - 1);
  else if (k === " ") { e.preventDefault(); togglePlay(); }
});

/* ================================================================== thanh trạng thái */
function renderStatusGeo() {
  const st = variantCache.get(S.variant)?.userData.stats; if (!st) { $("#stGeo").textContent = "—"; return; }
  const tot = LK.reduce((a, k) => a + (st[k] || 0), 0), vis = LK.reduce((a, k) => a + (S.layers[k] ? st[k] || 0 : 0), 0);
  $("#stGeo").textContent = `${st.unit === "điểm" ? "●" : "△"} ${fmtK(vis)} / ${fmtK(tot)} ${st.unit}`;
}
async function pollStatus() {
  try {
    const s = await api("/api/status"); const gpu = s.gpu ? `GPU ${num(s.gpu.mem_used_mb / 1024, 1)}/${num(s.gpu.mem_total_mb / 1024, 0)} GB ${s.gpu.util_pct}%` : "GPU —";
    $("#stSys").innerHTML = `<span class="sdot ${s.loop_running ? "run" : ""}"></span>vòng NC ${s.loop_running ? "đang chạy" : "nghỉ"} · RAM trống ${num(s.mem_available_mb / 1024, 1)} GB · ${gpu}`;
  } catch { $("#stSys").textContent = "máy chủ không phản hồi"; }
}
setInterval(pollStatus, 6000);

/* ================================================================== tải video + hàng đợi */
$$("[data-close]").forEach((b) => (b.onclick = () => (b.closest(".modal").hidden = true)));
$$(".modal").forEach((m) => m.addEventListener("click", (e) => { if (e.target === m) m.hidden = true; }));
let upFile = null;
$("#uploadBtn").onclick = () => { $("#uploadModal").hidden = false; };
$("#file").onchange = (e) => setFile(e.target.files[0]);
const drop = $("#drop");
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.remove("over"); setFile(e.dataTransfer.files[0]); });
let dragN = 0;
addEventListener("dragenter", (e) => { if ([...(e.dataTransfer?.types || [])].includes("Files") && $("#uploadModal").hidden) { dragN++; $("#dropall").hidden = false; } });
addEventListener("dragleave", () => { if (--dragN <= 0) { dragN = 0; $("#dropall").hidden = true; } });
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => { e.preventDefault(); dragN = 0; $("#dropall").hidden = true; const f = e.dataTransfer?.files?.[0]; if (f) { setFile(f); $("#uploadModal").hidden = false; } });
function setFile(f) {
  upFile = f || null; $("#fileName").textContent = f ? `${f.name} · ${(f.size / 1048576).toFixed(0)} MB` : "";
  if (f && !$("#treeName").value) $("#treeName").value = f.name.replace(/\.[^.]+$/, "");
  $("#upGo").disabled = !f;
}
$("#upGo").onclick = () => {
  if (!upFile) return;
  const xhr = new XMLHttpRequest(); xhr.open("POST", "/api/upload");
  xhr.setRequestHeader("X-Filename", encodeURIComponent(upFile.name)); xhr.setRequestHeader("X-Tree-Name", encodeURIComponent($("#treeName").value));
  xhr.upload.onprogress = (e) => { $("#upBar").style.width = ((e.loaded / e.total) * 100).toFixed(1) + "%"; $("#upMsg").textContent = `Đang tải lên ${(e.loaded / 1048576).toFixed(0)}/${(e.total / 1048576).toFixed(0)} MB`; };
  xhr.onload = () => {
    const j = JSON.parse(xhr.responseText || "{}");
    if (xhr.status !== 200) { $("#upMsg").textContent = "Lỗi: " + (j.error || xhr.status); return; }
    log(`Đã tải lên ${upFile.name}, xếp hàng xử lý`); $("#upMsg").textContent = ""; $("#uploadModal").hidden = true; $("#upBar").style.width = "0"; setFile(null); $("#treeName").value = "";
    setBTab("jobs");
  };
  xhr.onerror = () => ($("#upMsg").textContent = "Lỗi mạng khi tải lên");
  $("#upGo").disabled = true; xhr.send(upFile);
};
const STATE_VI = { uploading: "đang tải lên", queued: "chờ xử lý", running: "đang xử lý", done: "xong", error: "lỗi" };
let lastDone = null;
async function pollJobs() {
  let jobs = [];
  try { jobs = await api("/api/jobs"); } catch { return; }
  const active = jobs.some((j) => j.state === "running" || j.state === "queued");
  $("#jobsDot").className = "dot" + (active ? " run" : jobs.length ? " ok" : "");
  $("#jobsList").innerHTML = `<div class="btnrow" style="margin:0"><button class="tb-btn sm primary" id="jobsUp">＋ Tải video cây</button><span class="dim" style="align-self:center">Kéo thả video vào bất kỳ đâu trong cửa sổ cũng được.</span></div>`
    + (jobs.length ? jobs.map((j) => `<div class="job"><div class="h"><b>${esc(j.name)}</b><span class="badge">${STATE_VI[j.state] || j.state}</span><span class="spacer"></span>
      ${j.state === "error" ? `<button class="tb-btn sm" data-retry="${j.id}">Chạy lại</button>` : ""}${j.state === "done" ? (j.kind === "branches" ? `<a class="tb-btn sm" href="branches.html?set=${encodeURIComponent(j.set_id)}">Mở đếm cành</a>` : `<button class="tb-btn sm" data-open="${j.tree_id}">Mở twin</button>`) : ""}</div>
      <div class="steps">${j.steps.map((s) => `<div class="step ${s.state}">${esc(s.label)}${s.seconds ? ` · ${num(s.seconds / 60, 1)}′` : ""}${s.detail ? `<br><span class="mono">${esc(s.detail)}</span>` : ""}</div>`).join("")}</div>
      ${j.waiting ? `<div class="note">Đang chờ: ${esc(j.waiting)}</div>` : ""}${j.error ? `<div class="note" style="color:var(--bad)">${esc(j.error)}</div>` : ""}
      ${j.log_tail?.length && j.state !== "done" ? `<pre class="log" style="padding:4px 0 0">${esc(j.log_tail.slice(-4).join("\n"))}</pre>` : ""}</div>`).join("") : `<div class="dim">Chưa có video nào được tải lên.</div>`);
  $("#jobsUp").onclick = () => ($("#uploadModal").hidden = false);
  $$("#jobsList [data-retry]").forEach((b) => (b.onclick = () => api(`/api/jobs/${b.dataset.retry}/retry`, { method: "POST" }).then(pollJobs)));
  $$("#jobsList [data-open]").forEach((b) => (b.onclick = () => loadTrees(b.dataset.open)));
  const done = new Set(jobs.filter((j) => j.state === "done").map((j) => j.tree_id));
  if (lastDone && [...done].some((x) => !lastDone.has(x))) { log("Có twin mới xử lý xong"); loadTrees(S.tree); }
  lastDone = done;
}
setInterval(() => { if (S.btab === "jobs" || $("#jobsDot").classList.contains("run")) pollJobs(); }, 3000);

/* ================================================================== khởi động */
makeView(0, "persp"); makeView(1, "top"); makeView(2, "front"); makeView(3, "cam"); makeView(4, "mask");
applyLayout(); setTool("select"); setBTab(S.btab); renderProps();
$$("#shadeSeg button").forEach((b) => b.classList.toggle("on", b.dataset.shade === S.shade));
setPointSize(+$("#psize").value);
loadTrees().then(() => { if (qs.get("sel")) selectFruits(qs.get("sel").split(",").map(Number)); if (qs.get("ptab")) { S.ptab = qs.get("ptab"); renderProps(); } }).catch((e) => { $("#loadingText").textContent = "Lỗi: " + e.message; log("Lỗi: " + e.message, "e"); });
pollJobs(); pollStatus();
