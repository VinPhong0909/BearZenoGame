# BearZeno Games – Landing page

Static site (HTML/CSS/JS, no build) listing our Google Play games, plus `app-ads.txt` for AdMob verification.

## Trang admin – thêm / sửa game

Mở <https://www.bearzenogames.com/admin/>. Trang admin đọc và ghi trực tiếp vào repo GitHub qua GitHub API,
sau đó Vercel tự deploy lại (~1 phút). Không cần server.

1. Tạo **fine-grained token**: <https://github.com/settings/personal-access-tokens/new>
   - **Resource owner**: chủ của repo. Repo thuộc organization thì phải chọn organization, không chọn tài khoản cá nhân
   - Repository access: *Only select repositories* → chọn repo này
   - Repository permissions → **Contents: Read and write**
   - Nếu token hiện *Pending*: owner duyệt tại Organization → Settings → Personal access tokens → Pending requests
2. Dán token vào màn hình **Xác nhận token** → *Xác nhận*. Chỉ token ghi được vào repo này mới vào được.
3. Tab **Games**: thêm, sửa, xoá, sắp xếp, chọn game nổi bật, upload icon (tự cắt vuông 512×512).
   Ô package có thể dán thẳng link Google Play.
4. Tab **Privacy Policy**: thêm / sửa / xoá policy riêng cho từng game bằng Markdown (hỗ trợ nhập thẳng file `.md`, chèn mẫu Local/AdMob hoặc Cloud Save, xem trước HTML, copy link dán vào Google Play Console). Khi bấm **Publish**, admin tự lưu `policies.json`, tự sinh file HTML tĩnh `/privacy/<slug>/index.html` và tự cập nhật trang tổng hợp `/privacy-policy.html`.
5. Tab **Studio**: tên, giới thiệu, link developer, email.
6. Tab **app-ads.txt**: sửa file và tự kiểm tra định dạng / publisher ID.
7. Bấm **Publish** — mỗi lần publish sẽ commit vào repo và Vercel tự deploy lại.

Token chỉ lưu trên trình duyệt của bạn và chỉ gửi tới `api.github.com`. Không tick "Ghi nhớ" thì token mất khi đóng tab;
bấm **Đăng xuất** để xoá token ngay. Repo đích cố định trong `REPO` ở đầu `admin/admin.js`.

Màn hình xác nhận chạy phía trình duyệt: nó che giao diện quản trị, còn lớp bảo vệ dữ liệu thật là quyền ghi của GitHub.
`games.json`, `app-ads.txt` và mã nguồn trang vẫn là file công khai — không đặt thông tin bí mật vào đó.

### Sửa tay (không dùng admin)

Dữ liệu nằm ở **`games.json`**:

- `studio` – tên studio, mô tả, link trang developer trên Google Play, email liên hệ.
- `games` – mỗi game một object:
  - `id`: package name (phần sau `?id=` trong link Play Store)
  - `name`, `genre`, `tagline`
  - `icon`: đường dẫn ảnh trong `assets/games/`. Để `""` sẽ hiện icon chữ cái tạm.
  - `featured: true` để game đó hiện ở khung nổi bật đầu trang.

Nút lọc theo thể loại tự xuất hiện khi có từ 2 `genre` khác nhau trở lên.

## app-ads.txt

Site deploy trên **Vercel** với domain `bearzenogames.com` (`bearzenogames.com` tự chuyển sang `www`).
Link xác minh: <https://www.bearzenogames.com/app-ads.txt>

1. Sửa `app-ads.txt` (hoặc tab *app-ads.txt* trong admin). Nếu dùng thêm mạng quảng cáo khác (mediation), thêm dòng của từng mạng vào file.
2. Trong **Google Play Console**, mỗi app → *Store presence → Store settings → Contact details → Website* = `https://www.bearzenogames.com`.
3. AdMob → Apps → *app-ads.txt* → bấm *Check for updates*. Việc crawl có thể mất tới 24h.

AdMob chỉ đọc `app-ads.txt` ở **gốc domain**, không đọc trong thư mục con.

## Chạy thử local

```bash
python -m http.server 8080
```

Mở http://localhost:8080
