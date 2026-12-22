# Durian Twin: bản xem mẫu (trang tĩnh)

Giao diện Durian Twin (Three.js) chạy trên GitHub Pages, hiển thị 9 cây dựng sẵn từ video: cây thật có quả, cây thật chưa có quả, cây giả lập (Unity) có quả, ít quả, cây non, ra hoa.

- **Chỉ để xem.** Không nhận video: dựng cây từ video cần GPU (SAM 3 + Pi4), host tĩnh không chạy được.
- Số quả là số máy đếm, không phải đếm tay (trừ ghi chú trong tên cây).
- Mở: https://mymirajane.github.io/durian-twin-site/ (nhấp quả để bay tới; chọn bản dựng "3D Gaussian Splatting").

## Cấu trúc
| Đường dẫn | Nội dung |
|---|---|
| `index.html`, `app.js`, `gsplat.js`, `style.css`, `vendor/` | giao diện Twin, giữ nguyên mã gốc (chỉ `app.js` đổi `"/file/"` thành `"file/"`, `index.html` nạp thêm `static_shim.js`) |
| `static_shim.js` | thay `/api/*` và `/file/*` của máy chủ bằng tệp tĩnh; giải nén tệp `.gz` lớn bằng `DecompressionStream` |
| `data/trees.json`, `data/gz.json` | danh sách cây; danh sách tệp lưu nén |
| `file/twin/data/trees/<id>/` | dữ liệu từng cây: `twin.json`, khung ảnh, quả, các bản dựng (đám điểm, 3DGS, mesh) |

Sinh ra bằng `scripts/twin_static_build.py` của dự án durian (đọc `twin/static` và `demo_app/showcase.json`). Dữ liệu đã bỏ GPS, giờ quay, đường dẫn máy; tệp `twin_outer*.json`, sao lưu và `.blend` không đưa lên.
Cây giả lập là cảnh mô phỏng Unity, không phải vườn thật.
