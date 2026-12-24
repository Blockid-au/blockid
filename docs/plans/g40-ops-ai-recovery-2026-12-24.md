# G40 — Khôi phục vận hành AI: token Claude, Telegram, model DeepInfra (24/12/2026)

**Final goal:** không còn lỗi vận hành AI nào cần người xử lý tay ngoài lần đăng nhập Claude định kỳ; mọi cảnh báo tới được founder; mỗi loại việc AI dùng model DeepInfra tốt nhất đo được với chi phí thấp nhất; bản live đã test và review.

## 1. Nguyên nhân gốc

| Triệu chứng | Nguyên nhân |
|---|---|
| Claude CLI hết hạn 23/12 16:30 UTC, mất khoảng 8 giờ | CLI chỉ tự gia hạn trong ~5 phút cuối; guardian đặt ngưỡng 15 phút nhưng cron chạy mỗi 30 phút, nên chỉ có một lần thử đúng lúc hết hạn. `refresh-tokens.sh` gọi `claude auth status`, lệnh này không gia hạn. |
| Telegram 401 | Bot token bị thu hồi từ 09/2026, không còn token hợp lệ nào. Cảnh báo đã đi qua email. |
| Model AI "tạm ngưng" | Groq hết quota ngày, model `:free` của OpenRouter 429/404/rỗng. DeepInfra vẫn chạy (US$11,6/30). |
| Email CEO báo 14/14 agent YELLOW | Regex không đọc được `**Status:** RED`. |

## 2. Quyết định

- **D42 — Token Claude:** gia hạn khi còn ≤ 95 phút, tức khoảng 3 lần thử (~90, ~60, ~30 phút) trước khi hết hạn. Dùng đăng nhập headless chính thức của CLI trong thư mục riêng; chỉ ghi đè khi token mới hợp lệ và không ai đăng nhập lại trong lúc đó. **Giới hạn:** gia hạn không kéo dài phiên đăng nhập (~28 ngày); guardian cảnh báo mỗi ngày trong 5 ngày cuối.
- **D43 — Telegram:** gỡ hẳn; email là kênh cảnh báo duy nhất.
- **D44 — Model** (thay thứ tự của D34, giữ phạm vi chỉ DeepInfra cho báo cáo khách hàng):

| Việc | Trước | Sau |
|---|---|---|
| Chương báo cáo | V3.2 → Qwen3-235B → V4-Flash | **Hy4-flash** → Qwen3-235B → V4-Flash |
| Tóm tắt CEO | GLM-5.3-Flash → V3.2 → V4-Flash | **Hy4-flash** → GLM-5.3-Flash → V4-Flash |
| Phân loại / trích xuất (ngoài báo cáo) | free trước, rồi gpt-oss-120b | **DeepInfra V4-Flash-0731** → V4-Flash → gpt-oss-120b; free là dự phòng |
| Reviewer | Llama-3.3-70B-Turbo | giữ nguyên |

## 3. Số đo (golden set, 60 ca mỗi model, 24/12/2026)

| Việc | Model | Đạt | Có dẫn chứng | p95 | US$/60 ca |
|---|---|---|---|---|---|
| Chương | Hy4-flash (2 lần đo) | 0,60 / 0,48 | 0,84 / 0,81 | 5,1 / 5,8 s | 0,011 |
| Chương | Qwen3-235B | 0,35 | 0,76 | 29,0 s | 0,015 |
| Chương | V3.2 | 0,10 | 0,50 | 24,7 s | 0,018 |
| Chương | V4-Flash | 0,08 | 0,59 | 2,4 s | 0,007 |
| Tóm tắt | Hy4-flash | 0,98 | 1,00 | 3,9 s | 0,008 |
| Tóm tắt | GLM-5.3-Flash | 0,90 | 0,94 | 3,0 s | 0,014 |

Còn yếu: Hy4-flash tiếng Việt chỉ đạt dẫn chứng 0,69 (tiếng Anh 0,92), nên KPI 0,85 chưa đạt cho báo cáo tiếng Việt.

**Báo cáo đầy đủ, startup hư cấu, chạy ngoài production (1 lần mỗi bên, tiếng Anh):**

| | Trước | Sau |
|---|---|---|
| Thời gian | 92 s | 97 s |
| Model viết chính | V4-Flash 38/40 lượt | Hy4-flash 39/40 lượt |
| Số từ | 10.476 | 20.334 |
| Dẫn chứng trong bài | 181 | 389 |
| Lỗi nhất quán | 7 | 2 |

## 4. Kết quả đưa lên live (24/12/2026)

- `bd3032b08` — toàn bộ G40; `10474b7cb` — sửa nút nhận lời mời. Cả hai qua 10/10 cổng deploy, bản sau đã mark-good.
- Kiểm tra sau deploy: 28/28 (sửa script cũ: `/for/advisor` chuyển hướng sang `/solutions/advisor` là đúng thiết kế từ 10/09).
- Live QA đầy đủ trên `10474b7cb`: 309 đạt, 0 lỗi, 15 bỏ qua. Trên `bd3032b08` có 4 lỗi ở luồng thành viên: bấm "Accept invitation" trước khi React hydrate thì cú bấm bị mất. Nút giờ chỉ bật sau khi hydrate.

**Khi rollback:** bản trước G40 không biết Hy4-flash trong sổ chi phí, nên từ chối các báo cáo đang làm dở đã dùng model này ("ledger integrity mismatch"). Các báo cáo đó chỉ chạy tiếp được sau khi đưa bản G40 trở lại.

**Còn mở:** dẫn chứng tiếng Việt (xem §5); founder chạy `claude auth login` trước 21/01/2027 06:38 UTC.

## 5. G41 — Dẫn chứng tiếng Việt và số tiền sai kiểu (24/12/2026)

**Đính chính §3:** con số 0,69 của golden set phần lớn không phải lỗi model. Bộ chấm đòi dẫn chứng cả ở câu "Không có bằng chứng về…"; 57/57 điểm mạnh tiếng Việt đều có dẫn chứng. Ba báo cáo thử ở §3 chạy với hạn 240 giây; lượt tiếng Việt vì vậy thiếu 7 mục. Production dùng 420 giây, không bị thiếu.

| Lỗi | Sửa |
|---|---|
| "A$640 mỗi" bị đọc thành 640 triệu, câu dẫn chứng đúng bị trừ | Ranh giới từ theo Unicode; đọc được triệu / tỷ / nghìn, "2,1%", "A$1.200" |
| Một kết luận chương > 80 từ (do gắn dẫn chứng sau khi cắt) làm rơi cả 8 chương AI về bản dự phòng | Cắt lại trước khi kiểm cấu trúc; log ghi rõ trường lỗi |
| Hy4-flash đôi khi viết "A$78%", "A$7 months", "A$40$ clinics" | `figure-repair.ts` sửa mọi câu trả lời AI; chỉ bỏ ký hiệu, không đổi chữ số |
| Bộ phản biện không được xem bảng cộng điểm, cổng giai đoạn, mốc rubric, band biên lợi nhuận / ESOP, s 180–184 mà người viết được cho | Đưa vào phần bằng chứng của bộ phản biện |
| Dòng "supported" / "none" của bộ phản biện bị tính là lỗi | Lọc bỏ |

**Đo với cấu hình production, startup hư cấu (groundedShare trung bình):**

| | Trước | Sau |
|---|---|---|
| Tiếng Việt | 0,50 (2 lượt) | 0,77 (8 lượt, 0,64–0,91) |
| Tiếng Anh | 0,59 (1 lượt) | 0,70 (5 lượt, 0,55–0,82) |

KPI 0,85 **chưa đạt**. Phần còn lại chủ yếu là câu chữ quá đà của model ("nền tảng tốt", "lợi thế lớn"). 6/22 mục mỗi báo cáo chưa được bộ phản biện đọc (giới hạn 16).

**Live:** `cd2037a0f` (G41), rồi `a642a0475` (bộ lọc Cohort chờ hydrate). Kiểm tra sau deploy 28/28; live QA đầy đủ trên `a642a0475`: 309 đạt, 0 lỗi, 15 bỏ qua.
