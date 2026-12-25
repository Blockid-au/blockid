# G42 — Số liệu thật, rà soát toàn bộ và cải tiến (mở 25/12/2026)

Yêu cầu founder 25/12: review + fix toàn bộ (UI/UX, thanh toán, API/link, AI model, test); ghi nhận mọi lượt thử, truy cập, nhập liệu; dashboard + email theo số thật; SEO, GA4, hành vi người dùng theo trang; đề xuất nâng cấp; chạy 24/7.

## 1. Hiện trạng đo được 25/12 (read-only)
- `/api/status`: tất cả ok, uptime 24 h 100 %, 0 lỗi/giờ, 5/5 AI provider; qa:live 24/12: 309 đạt / 0 lỗi / 15 bỏ qua.
- `app_users`: 475 dòng, 441 là `@blockid.au`. `traffic-report` đếm tất cả là người dùng và đếm phân tích từ `svi_analyses` (rỗng) thay vì `analyses`; "paying" = mọi credit dương.
- `analyses` tháng 12: 4 dòng, 2 nội bộ. Funnel 28 ngày: 0 đăng ký, 2 phân tích, 0 trả tiền.
- nginx 11–25/12: `BlockID-LinkCheck/1.0` tải 24.105 trang; IP trong log là của Cloudflare nên không đếm được khách riêng biệt.
- GA4 chỉ có người bấm đồng ý (consent mặc định denied); audit 21/12 thấy 2/17 sự kiện mong đợi, dimension `arm` chưa đăng ký.
- `analytics_events.event_id` là uuid; `payg_paid:<cs>`, `payg_upgrade:`, `payg_verified_reviewed:`, SLA alert truyền chuỗi → insert lỗi và mất cả lô ≤ 20 sự kiện. `ai_runs` cũng có 2 lỗi uuid.

## 2. Hợp đồng dữ liệu (mọi lane dùng chung, không cần migration)
Bảng `analytics_events`, `source='web'`, `user_id` luôn null:
- `page_view` params: `path` (không query, id/token thay bằng `[id]`), `ref_host`, `utm_source|medium|campaign`, `device` mobile|tablet|desktop, `country` (CF-IPCountry), `lang`, `signed_in` bool, `traffic` = `human|bot|internal`, `bot_reason`.
- `page_engaged` params: `path`, `seconds` (tối đa 1800), `scroll_pct`, `traffic`.
- `intake_attempt` params: `surface`, `input_kind`, `outcome` = `started|submitted|rejected|failed|completed`, `reason` (mã lỗi, không bao giờ là nội dung nhập), `traffic`.
- `session_id` = HMAC(muối theo ngày, IP + UA), cắt 32 ký tự; muối đổi mỗi ngày Sydney, không lưu IP/UA. Không cookie, không nối được khách qua ngày; "khách theo tuần" là tổng khách-ngày và phải ghi đúng như vậy.
- `internal` = UA tự động của BlockID, tài khoản `@blockid.au`/admin, cookie QA. Báo cáo mặc định chỉ tính `human`.
- Tôn trọng GPC/DNT: chỉ tăng đếm, `session_id` null. Dữ liệu thô giữ 180 ngày. Privacy phải mô tả đúng việc này trong cùng lần deploy.

## 3. Lane
| Lane | Phạm vi |
|---|---|
| A Ghi nhận | beacon + endpoint, phân loại bot/nội bộ, `intake_attempt`, sửa uuid + cô lập dòng lỗi trong lô, retention, Privacy |
| B Báo cáo | `/admin/traffic`, sửa `traffic-report` + `daily-admin-report` theo số thật, script đọc lại log nginx |
| C SEO + GA4 | sitemap/meta/JSON-LD/canonical/hreflang, sự kiện GA4 thiếu, dimension |
| D Thanh toán + API + AI | Stripe, webhook, đơn khách, link/API, model AI, log lỗi |
| E UI/UX | sau A–D: luồng chính desktop + 375 px, a11y, điểm rơi hành vi |

## 4. Giới hạn
Không đổi giá, không gửi email khách hàng, không charge thật, không migration production khi founder chưa duyệt. Deploy bằng `deploy-auto.sh`, mỗi lần một bản, sau đó qa:live.
