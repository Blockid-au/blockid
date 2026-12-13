# G39 — DeepInfra web research (thay Brave) + báo cáo submissions cho admin + email tuần + cảnh báo ngân sách 20%

**Ngày mở:** 13/12/2026 · **Trạng thái:** **LIVE 13/12/2026** (`9b45b7eb3`) · SOT §12.18 · Tiếp nối G37 (§12.16) và G38 (§12.17)

## 1. Yêu cầu của founder (13/12/2026)

1. "hãy làm theo bạn đề xuất, dùng deepinfra model phù hợp và tiết kiệm để search theo mô hình responsive, không dùng brave search nữa, không cần làm thật bằng thẻ, mô phỏng test ok là được, chi phí deepinfra đã là 30$"
2. "cần tạo thêm report trong dashboard admin và gửi email về báo cáo có bao nhiêu người đã submit định giá và biz report và chi phí AI tốn bao nhiêu, thời gian bao lâu và tóm tắt nội dung, tiêu đề, website hoặc tóm tắt thông tin, định giá doanh nghiệp nếu có, đính kèm báo cáo tuần … thông báo khi ngân sách còn 20% để tôi nạp thêm kịp thời cho deepinfra"

## 2. Bằng chứng (đo 13/12/2026)

- **DeepInfra không có tool web search dựng sẵn.** Gọi `POST /v1/openai/responses` với `tools:[{"type":"web_search"}]`: tool bị bỏ qua (input chỉ 24 token, model trả lời từ trí nhớ). Với `web_search_preview`: lỗi `hosted tool 'web_search_preview' is not supported`. **Function tools chạy được:** model trả về `function_call` đúng định dạng.
- **"Search theo mô hình Responses"** vì vậy là vòng lặp tool trên Responses API. Model chọn truy vấn và trang cần đọc; code của BlockID thực thi các tool:
  - Wikipedia search: API MediaWiki công khai, miễn phí.
  - Mở trang qua bộ fetch R01: chặn SSRF, tối đa 2 MB, chuyển hướng được kiểm tra lại.
- **Đo trên 3 ca** (Canva, một startup agtech, một SaaS childcare chưa có doanh thu):

| Model | Thời gian/vòng | Chi phí/vòng | Chất lượng |
|---|---|---|---|
| DeepSeek-V4-Flash-0731 (0,06/0,18 US$/1M) | 6,7–8,4 s | ≈ US$0,0007 | tìm đúng đối thủ (Figma, Xplor), trang ngành, Wikipedia |
| GLM-5.3-Flash (0,15/0,50) | 3,8–17 s | ≈ US$0,0006–0,0013 | gọn; đôi khi chọn khách hàng thay vì đối thủ |
| Llama-3.3-70B-Turbo | 9,5 s | — | kém (chỉ trả abs.gov.au trang chủ) |
| DeepSeek-V3.2 | 18 s | — | không submit kịp |

- **Brave:** quota 0 từ 27/09/2026, giá list US$5/1.000 truy vấn; từ đó mọi run đi đường "knowledge". Bỏ Brave tiết kiệm cả chi phí lẫn một nhà xử lý dữ liệu ở Mỹ.
- **Trần chi DeepInfra:** đọc trực tiếp 13/12 11:23 UTC: limit **US$30**, đã dùng US$11,04 (36,8 %), số dư US$55,19, burn ≈ US$0,02/ngày. Cron `ai-balance` chạy mỗi giờ.

## 3. Quyết định

- **D37** Market research dùng **DeepInfra web research**: vòng lặp tool trên Responses API, model chính **V4-Flash-0731**, dự phòng **GLM-5.3-Flash**.
  - Giới hạn: ≤ 6 lượt, ≤ 6 lần search Wikipedia, ≤ 8 lần mở trang, 25 s.
  - Chỉ giữ URL mà vòng lặp đã thật sự thấy.
  - Đối thủ chỉ "verified" khi trang chủ đã được mở và có tên thương hiệu trong title, og:site_name hoặc h1.
  - Fact vẫn qua một lần trích xuất và phải có câu trích dẫn nguyên văn trong trang.
  - Mỗi lượt reserve và settle theo ngân sách US$0,50/report.
  - Vòng lặp thất bại hoặc không tìm được gì → đường knowledge của G37 (giữ nguyên).
- **D38** **Gỡ Brave hoàn toàn**: provider, budgeted discovery, budget store, admission. Privacy v2.6 bỏ Brave và nêu tên Wikimedia Foundation (truy vấn chỉ gồm thông tin công khai). Registry `0486`.
- **D39** Thanh toán được kiểm bằng **mô phỏng**, không cần mua thật bằng thẻ:
  1. Tạo đơn thật qua `/api/guest-analysis/create-order`; session Stripe live được tạo rồi expire.
  2. Gửi webhook `checkout.session.completed` có chữ ký HMAC hợp lệ tới production.
  3. Đơn chuyển paid → report chạy với web research mới → email → `done`.
  4. Dọn dữ liệu sau test: xoá dòng revenue giả, đánh dấu đơn là QA.
- **D40** Cảnh báo trần chi **khi chỉ còn 20 %** (≥ 80 % đã dùng; trước đây là 70 %). Mức critical vẫn là 90 %.
  - Nội dung cảnh báo nêu số US$ còn lại và việc cần làm (nâng trần hoặc nạp tiền).
  - Kênh gửi: Telegram, nếu lỗi thì email ops, kèm một dòng `founder_notifications`.
  - Mỗi (mức, limit, ngày) chỉ gửi một lần.
- **D41** **Báo cáo submissions cho admin + email tuần**:
  - Trang `/admin/submissions` có tiles tổng, bảng từng submission và xuất CSV.
  - Cron thứ Hai 08:00 giờ Sydney gửi email cho founder, kèm CSV và báo cáo tuần.
  - Mỗi dòng gồm: ngày; loại (định giá / biz report; free / trả phí); trạng thái; tiêu đề hoặc tên công ty; website; tóm tắt ≤ 300 ký tự lấy từ executive summary đã lưu (không gọi AI); định giá nếu có; chi phí AI; thời lượng; số tiền đã trả.
  - Tổng kết: số lượng theo loại và trạng thái, doanh thu, chi phí AI (tổng và trung bình mỗi report), p50/p90 thời lượng, số lỗi.
  - Email khách hàng được che (a***@domain); tài khoản QA bị loại.
  - Đây là email ops nội bộ, được phép trong đợt tạm dừng email 25/09.

## 4. Lanes

| Lane | Nội dung | Trạng thái |
|---|---|---|
| A | `deepinfra-web-search.ts` + `callDeepInfraResponses` (ai-client) + rewire `market-research.ts` + `rankSources` tách từng bài Wikipedia + xoá Brave | **done** `a8d5e9f29` (53 test research pass) |
| B | Privacy v2.6 + registry 0486 (đã apply) | **done** `19d6a6b83`, `391d63949`, `a1946118b` |
| C | `/admin/submissions` + CSV + cron email tuần + đính kèm | **done** merge `dafb4ed9d` (188 test); crontab đã cài (`27 21 * * 0`) |
| D | Cảnh báo trần chi 20 % còn lại | **done** `e3e85d354` |
| E | Deploy → mô phỏng mua A$9.99 end-to-end → qa:live → review | **done** — xem §7 |

## 5. Acceptance

1. Một report thật trên production có `marketResearch.retrieval = "deepinfra_web"`, ≥ 1 nguồn đã fetch, chi phí search ≤ US$0,005, wall ≤ 60 s.
2. Không còn đường code nào gọi `api.search.brave.com`.
3. Mô phỏng thanh toán: order `pending` → `paid` → `done`, email giao report gửi tới hộp QA, success page và timeline hiển thị đúng; sau test không còn dòng revenue giả.
4. Cảnh báo bắn ở 80 % (test), có số US$ còn lại; production đọc limit US$30 trực tiếp.
5. `/admin/submissions` chỉ admin truy cập được; CSV đúng cột; email tuần `?dry=1` render được; gửi thật một lần mỗi tuần.
6. Unit test, typecheck, qa:live xanh; review sau deploy.

## 6. Founder-only

- Không có việc bắt buộc. Tuỳ chọn: thu hồi key Brave trong dashboard Brave. File key `~/.local/state/blockid-research/brave.env` không còn được đọc.

## 7. Kết quả (13/12/2026)

**Deploy**
- Lần 1 bị cổng chặn: test SMTP timeout khi tải máy ≈ 19. Sửa bằng timeout 20 s (`e2955ab17`).
- Lần 2 bị cổng chặn: claim chưa đăng ký trong commit G38 của phiên khác. Phiên đó tự sửa (`0667c3329`).
- Lần 3–4 tự huỷ: vòng lặp chờ của phiên G38 có chuỗi `deploy-live.sh`, nên script tưởng có deploy khác đang chạy (deadlock).
- **Live `0667c3329`** (G39 + G38-sub).
- Lần 6 bị cổng chặn: test taxonomy đọc mã nguồn `detectSector` theo dạng cũ. Sửa ở `dafe0a986`.
- **Live `9b45b7eb3`** (gồm thêm bản sửa ngành/đối thủ và G38 Terms v2.6).
- **Bài học:** không chờ deploy bằng lệnh có chuỗi `deploy-live.sh`; khi tải máy cao, test có dynamic import cần timeout rộng hơn.

**Mô phỏng thanh toán (D39)**
- Lần 1, đơn `efc29d65`:
  - Stripe live session 999¢ AUD, có automatic tax và hoá đơn; session đã expire, không thu tiền.
  - Webhook có chữ ký trả 200 → `paid` → `analyzing` → `delivered` sau 5 phút 13 giây.
  - 2 email T-class đã gửi (xác nhận thanh toán, giao report).
  - Dòng revenue giả đã xoá; `paid_amount_aud_cents` đặt về null.
  - Phát hiện **2 lỗi**:
    - **(a)** `detectSector` lấy quy tắc khớp đầu tiên: một chữ "patient" khiến airtasker.com bị xếp HealthTech, market research đọc nhầm số liệu ngành y tế.
    - **(b)** Vòng lặp hết 6 lượt trước khi mở trang chủ đối thủ, nên 0 đối thủ được xác minh.
  - Sửa ở `7aeb0e15e`:
    - (a) cách nhận ngành tính điểm cho mọi quy tắc (cả trang + trọng số ×2 cho 3.000 ký tự đầu; hoà điểm thì giữ thứ tự cũ; thêm cụm từ marketplace dịch vụ);
    - (b) sau submit, provider tự mở ≤ 4 trang chủ đối thủ chưa được mở, và nhắc model "submit now" ở lượt cuối.
- Lần 2, đơn `efb65778`, trên `9b45b7eb3`:
  - Ngành **Marketplace** (đúng). `retrieval: deepinfra_web`, 13,5 s, US$0,0012.
  - Đọc 3 nguồn: trang Airtasker, Wikipedia Airtasker, Wikipedia Oneflare.
  - **2 fact đối thủ + 4 comparables** đều có trích dẫn nguyên văn.
  - hipages được xác minh qua trang chủ.
  - `delivered` sau 5 phút 3 giây; đã dọn dữ liệu.

**Báo cáo admin và email tuần**
- Dry run trên production, tuần 7–13/12: 2 report định giá, chi phí AI US$0,17 (trung bình US$0,085/report), p50 178 s, p90 219 s.
- Đính kèm CSV + PDF. Người nhận là hộp ops (ALERT_EMAIL → ADMIN_EMAIL).
- Email tuần đầu tiên gửi 21:27 UTC ngày 13/12, tức 08:27 sáng thứ Hai giờ Sydney.

**qa:live trên `9b45b7eb3`:** 305 pass, 4 fail. Cả 4 nằm trong `26-member-lane`: nút Accept invitation không gửi POST do race hydration ngay sau deploy. Chạy lại riêng spec đó: 8/8 pass.

**Ngân sách:** trần US$30 đọc trực tiếp, đã dùng US$11,04 (36,8 %). Cảnh báo ở 80 %.

**Thiếu dữ liệu (đề xuất)**
- `ai_runs` không có job id, nên chi phí theo từng report lấy từ số đã lưu trên report hoặc ước tính.
- `assembled_reports` không lưu thời điểm bắt đầu và chi phí.
- Đề xuất thêm cột nullable `job_id` cho `ai_runs`.
