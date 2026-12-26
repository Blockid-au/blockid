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

## 5. Sửa đổi 26/12 — nhận diện khách và lưu nội dung đã nhập (founder yêu cầu; thay phần tương ứng ở mục 2)
Mục tiêu: biết ai vào, ai quay lại, đã làm gì, đã nhập gì.

**Nhận diện (3 mức)**
1. `account`: đã đăng nhập → `analytics_events.user_id` = tài khoản (bỏ quy tắc "luôn null").
2. `visitor`: khách bấm đồng ý analytics → cookie bên thứ nhất `blockid_vid` (uuid ngẫu nhiên, 13 tháng, SameSite=Lax, Secure), ghi `params.visitor_id`. Từ chối, rút đồng ý hoặc GPC → không đặt / xoá cookie.
3. `day`: còn lại → chỉ `session_id` theo ngày như mục 2.
`params.identity` = `account|visitor|day`. Khi khách đăng nhập hoặc gửi email, nối `visitor_id` với tài khoản/email để xem lại các lượt trước của chính cookie đó. Không fingerprint, không nối mức `day` qua ngày.

**Bảng mới (một migration, chỉ thêm, RLS chỉ service_role; founder ĐÃ DUYỆT 26/12/2026 cho đúng 2 bảng dưới đây, sao lưu trước khi áp dụng)**
- `customer_identities`: `id, visitor_id, user_id, email, first_seen_at, last_seen_at, created_at`.
- `intake_records`: `id, created_at, surface, input_kind, outcome, reason, visitor_id, user_id, email, session_id, content jsonb, analysis_id, guest_analysis_id, traffic`. `content` = trường khách **đã bấm gửi** (mô tả, URL, tên file, văn bản trích từ deck nếu có), tối đa 64 KB; lượt thành công trỏ tới `analyses`/`guest_analyses` thay vì chép lại. Sự kiện `intake_attempt` vẫn không chứa nội dung.
- Không bao giờ lưu: phím gõ chưa gửi, mật khẩu, mã đăng nhập, dữ liệu thẻ, token.
- Khi bảng chưa tồn tại, mọi luồng khách vẫn chạy bình thường và báo cáo ghi "chưa bật".

**Quyền khách:** Privacy, banner và ghi chú tại form nói rõ việc lưu, mục đích (cung cấp dịch vụ, hiểu và hỗ trợ khách, cải thiện sản phẩm), không dùng để huấn luyện AI, không bán. Xoá/xuất tài khoản phải gồm hai bảng này. Giữ `intake_records` 24 tháng, `customer_identities` 24 tháng kể từ lần cuối, page view 180 ngày. Mọi lần admin mở nội dung khách đều ghi `audit_events`.

**Báo cáo:** `/admin/customers` (danh sách: mới / quay lại, số ngày hoạt động, lần đầu, lần cuối, nguồn, lượt nhập, đã trả tiền) và trang chi tiết với dòng thời gian từng khách. Email chỉ có số tổng và email đã che, không có nội dung khách nhập.

## 6. Kết quả (26/12)
- **LIVE `aa2af80a3`** 26/12 01:54 UTC, 10/10 gate; unit 45.323 đạt trước khi gộp lane A, bộ test đầy đủ chạy lại trong gate 4. Lần deploy đầu bị gate link chặn (anchor `/startup-package#cap-table`).
- **qa:live** sau deploy: 308 đạt / 1 lỗi / 15 bỏ qua. Lỗi ở `/funding`: chẩn đoán đầu (mất click trước hydrate) SAI; nguyên nhân thật là banner cookie desktop cao 190 px che ô "stage" và test dùng `force: true` nên bấm trúng banner. Người dùng cuộn thêm là bấm được.
- **Database:** 0489 (2 bảng) đã áp dụng sau khi sao lưu; anon/authenticated bị từ chối. 0490 và 0491 CHƯA áp dụng.
- **robots.txt:** nginx có "cầu tạm G30" trả bản đóng băng từ 22/09 → đã gỡ, bản lưu `/etc/nginx/blockid-live.pre-g42-robots`.
- **Số thật:** 32 tài khoản khách (443 nội bộ/thử/đã xoá); 4 thanh toán của 3 khách, A$18; GA4 28 ngày của riêng blockid.au khoảng 41 người (property gộp cả startupvalueindex.com).
- **Privacy điều 10 (báo trước 14 ngày qua in-product + email):** lưu nội dung nhập và nhận diện khách bắt đầu sớm nhất 17/01/2027, mặc định TẮT. Trình tự bật: founder duyệt email → gửi → chờ đủ 14 ngày → áp dụng 0490 → đặt `G42_IDENTITY_CAPTURE=on` → restart.

### Còn mở
- Founder: duyệt email Privacy (`docs/ops/privacy-v2-7-notice-email.md`), duyệt 0491, quyền Editor GA4 + Admin API, `GA4_API_SECRET`.
- Hoàn tiền một phần chưa trừ trên `/admin/traffic`; mentor grants gọi route không tồn tại; hoàn tiền credit pack/subscription chưa ghi sổ.

### Đợt 3 và 4 (26/12/2026)

- **Đợt 3 LIVE `d70abb605`** 03:18 UTC, 10/10 gate; qa:live 308/1/15 (cùng lỗi `/funding` ở trên).
- **Đợt 4 LIVE `1b877397c`** 04:01 UTC, 10/10 gate, qa:live 309/0/15: banner cookie desktop 190 → 114 px và `scroll-padding-bottom` khi banner mở; test `/funding` bấm như người thật; `/sample-business-report` 308 → `/tbr/demo` (hai trang mẫu của cùng một báo cáo); hoàn tiền một phần được trừ khỏi doanh thu ở `/admin/traffic` và `/admin/customers` (hiện chưa có dòng hoàn tiền nào).
- **`/tbr/demo` giữ nguyên độ dài:** đó là báo cáo thật mà khách nhận.
- **Còn mở, cần thiết kế riêng: quyền cố vấn (mentor).** UI gọi `/api/mentor/grants*` (không tồn tại); route và loader đọc các cột không có trong `mentor_access_grants` (`status`, `mentor_user_id`, `subject_user_id`, `requested_tier`). Bảng có 0 dòng nên chưa ai bị ảnh hưởng; không mời reseller dùng tính năng này trước khi sửa.

### Quyết định founder 26/12/2026

- **Không gửi gì cho khách:** e-mail báo Privacy v2.7 KHÔNG gửi. Vì vậy `G42_IDENTITY_CAPTURE` giữ tắt, 0490 không áp dụng; mốc 17/01/2027 không còn hiệu lực cho tới khi có quyết định mới.
- **Làm đề xuất 1 và 2 (LIVE `4a89c68b6`, qa:live xem live-qa-latest.json):** nút đầu trang "Analyse a business" → `/analyze` (CTA id `nav_analyse`; "Start a cohort" chỉ còn ở trang programs); dòng "You see the price before you pay." cạnh ô nhập (EN + VI); `arm` GA4 = `g42-price-note-v1`.
- **GA4:** Admin API đã bật, đọc được. Tạo dimension bị `permission_denied`: service account chỉ có Viewer; cần Editor trên property 538350801 (chỉ admin GA4 làm được).
- **Không mua thử A$9.99.**

### Đợt 6 (26/12/2026, LIVE `c3d50fc22`)

- Hoàn tiền / chargeback của gói credit và thuê bao được ghi vào `revenue_events`: tìm giao dịch qua Checkout session hoặc hoá đơn trên Stripe; khoản không có dòng bán của BlockID bị bỏ qua (tài khoản Stripe dùng chung).
- Điện thoại: `/auth/login` không còn hộp Google One Tap che form (nút Google vẫn còn); nút cookie thu thành biểu tượng.
- `payg_paid` vào danh sách kiểm tra GA4 hằng tuần.
- **Quyền cố vấn:** không trang nào gắn nút yêu cầu và không e-mail nào gửi link duyệt, nên khách không vào được luồng hỏng. Làm thật cần bảng mới (`mentor_grant_requests`), chờ founder.
- **GA4 Editor:** vẫn `permission_denied` khi thử lại.
