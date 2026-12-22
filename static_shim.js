// Thay phần máy chủ của Durian Twin bằng tệp tĩnh: /api/trees, /api/trees/<id>, /file/... đều đọc từ thư mục này.
// Tệp lớn lưu dạng .gz (data/gz.json liệt kê), giải nén ngay trong trình duyệt. Bản này chỉ xem: không có tải video, không có GPU.
window.TWIN_PUBLIC = true;   // app.js: chỉ hiện khoảng ước lượng số quả ở thanh bên phải, không hiện số đếm ở chỗ khác
(() => {
  const BASE = new URL("./", document.baseURI).pathname;
  const orig = window.fetch.bind(window);
  const GZ = new Set();
  const gzReady = orig(BASE + "data/gz.json").then((r) => r.json()).then((a) => a.forEach((p) => GZ.add(p))).catch(() => {});
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json" } });
  window.fetch = async (u, o) => {
    const url0 = typeof u === "string" ? u : (u && u.url) || "";
    let url = url0.startsWith("file/") ? "/" + url0 : url0;            // app.js (bản tĩnh) tạo đường dẫn tương đối "file/..." để <img> cũng chạy
    if (/^https?:/i.test(url)) {   // GLTFLoader/PLYLoader đổi "file/..." thành đường dẫn tuyệt đối: đưa về "/file/..." để còn giải nén .gz
      try { const U = new URL(url); if (U.origin === location.origin && U.pathname.startsWith(BASE + "file/")) url = "/" + U.pathname.slice(BASE.length) + U.search; } catch (e) {}
    }
    if (!url.startsWith("/") || url.startsWith("//")) return orig(u, o);
    const path = url.split("?")[0];
    let m;
    if (path === "/api/trees") return orig(BASE + "data/trees.json");
    if ((m = path.match(/^\/api\/trees\/([A-Za-z0-9_-]+)$/))) return orig(BASE + "file/twin/data/trees/" + m[1] + "/twin.json");
    if (path === "/api/branches" || path === "/api/jobs") return json([]);
    if (path === "/api/status") return json({ loop_running: false, mem_available_mb: null });
    if (path === "/api/upload") return json({ error: "Bản xem mẫu tĩnh: không nhận video.", code: "view_only" }, 403);
    if (path.startsWith("/file/")) {
      await gzReady;
      const rel = path.slice(6);
      if (/\.blend$/i.test(rel)) return new Response(null, { status: 404 });   // trang tĩnh không có tệp .blend: trả 404 tại chỗ, khỏi gọi mạng
      const get = !o || !o.method || o.method === "GET";
      if (get && GZ.has(decodeURIComponent(rel))) {
        const r = await orig(BASE + "file/" + rel + ".gz", o);
        if (!r.ok) return r;
        return new Response(r.body.pipeThrough(new DecompressionStream("gzip")), { status: 200, headers: { "Content-Type": "application/octet-stream" } });
      }
      return orig(BASE + "file/" + rel, o);
    }
    return orig(u, o);
  };
  // Không có chỗ nhận video: ẩn nút tải, chặn kéo-thả video vào trang.
  for (const ev of ["dragover", "drop"]) window.addEventListener(ev, (e) => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
  const st = document.createElement("style");
  st.textContent = "#branchBtn,#stSys,#uploadBtn{display:none!important}#pubNote{position:fixed;left:12px;bottom:36px;z-index:60;max-width:360px;background:#3a2c10;" +
    "color:#fff;padding:8px 10px;border-radius:8px;font-size:13px;line-height:1.4}#pubNote a{color:#ffd37a}";
  document.head.appendChild(st);
  addEventListener("DOMContentLoaded", () => {
    const note = document.createElement("div");
    note.id = "pubNote";
    note.innerHTML = "<b>Bản xem mẫu (trang tĩnh).</b> Cây thật và cây giả lập dựng sẵn từ video, chỉ để xem. Số quả là khoảng máy ước lượng, chưa kiểm tay. " +
      "Không nhận video mới. <a href=\"../\">Trang demo</a>";
    document.body.appendChild(note);
  });
})();
