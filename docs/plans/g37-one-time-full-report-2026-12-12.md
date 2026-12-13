# G37 — Full Business Report trả tiền một lần (A$9.99) thay report miễn phí + AI routing tiết kiệm + email follow-up

**Ngày:** 12/12/2026 · **Owner quyết định:** founder · **Trạng thái:** **LIVE 13/12/2026** — `payg_enabled` ON 08:50 UTC; deploy `982a9e131` → `675535ca2` → `8ddbd2c92` → **`ad2d41a76`** (xem §6). Stripe live: `report_full` `price_1Ulz8BJ7OAnXQ9sVDup6wUzE`, `report_funding` `price_1Ulz8BJ7OAnXQ9sViM94Ww2Q` (999¢ AUD GST incl.).
**Hợp nhất:** SOT §12.16 (G37), §1 goal-table, §17 change log; **sửa đổi** G35 [pricing-v5-plan.md](../pricing-v5-plan.md) (D25–D27: giá Full, Snapshot, Money Finder) và quy tắc "2 report đầu miễn phí" của G25-C (founder 21/09). Ràng buộc giữ nguyên: review-before-pay (G25-D), email marketing tạm dừng (25/09), không coupon/pilot (G25), report-scoped AI chỉ DeepInfra (G30), một ledger `report_orders` (G35).

**Yêu cầu founder (12/12, nguyên văn rút gọn):** review biz model; đề xuất giá one-time full report để kiếm tiền nhanh mà không chờ đối tác cân nhắc subscription; **thay report miễn phí bằng report full trả tiền 1 lần** (ví dụ A$9.99, 10–25 trang tuỳ mức đầy đủ của mô tả); report đúng format BlockID: 8 dimension, rủi ro, next step, target, KPI, định giá cụ thể tại thời điểm xem, so sánh đối thủ; email report khi xong + báo thời gian chờ ước lượng; Stripe đồng bộ để thanh toán ngay; agent kiểm tra AI agents dùng API DeepInfra phù hợp + tiết kiệm nhất kết hợp Claude để tóm tắt + review; đăng ký phải có email để trao đổi/follow-up user muốn xem thêm hoặc demo; triển khai tự động, test, review UI/UX, unit test, go live.

---

## 1. Review biz model — bằng chứng 12/12/2026

| Chỉ số | Giá trị | Nguồn |
|---|---|---|
| Doanh thu luỹ kế | **A$15** (A$9 credit pack 06/08, A$3 subscribe 06/08, A$3 guest report 05/10) | `revenue_events` |
| Đơn report trả tiền | **0** (`report_orders` 0 dòng; `guest_analyses` 2 delivered / 2 abandoned) | DB |
| Free report đã cấp | 12 lượt / **9 email** trong 21/09–11/12 (6 → 3 → 1 → 2 theo tháng) | `free_report_grants` |
| Report run 30 ngày | 11 (6 là self-analysis BlockID hằng tuần), thành công 10/11 | `tbr-quality.jsonl` |
| Chi phí AI / Full report | median **US$0,062**, max US$0,10 (≈ A$0,10–0,16) | `ai_runs` |
| Thời gian sinh | p50 **256 s**, p95 ≈ 335 s, max 337 s | `tbr-quality.jsonl`, `tbr-stage-timings.jsonl` |
| Độ dài Full | median 6.893 từ (3.912–7.408) ≈ 23 trang | idem |

**Kết luận:** nút thắt không phải giá mà là **ma sát + niềm tin + lưu lượng**. Subscription (Scout A$79 … Fund A$999) đòi quyết định lớn; PAYG v5 (A$19/49/149) code-complete từ 21/10 nhưng **chưa từng bật** (`payg_enabled` OFF, chưa mint Price). Free report tạo 9 lead trong 3 tháng và 0 chuyển đổi. Một SKU duy nhất, giá impulse, thanh toán thẻ ngay, giao report đầy đủ bằng email là đường ngắn nhất tới khách trả tiền đầu tiên và testimonial.

### 1.1 Đối thủ / neo giá

| Sản phẩm | Giá | Ghi chú |
|---|---|---|
| DimeADozen.AI | free score → US$9 starter → **US$129** full | one-time |
| BizChecker AI | US$39 one-time | idea analysis |
| Equidam | ~US$150 one-time (12 tháng) | valuation engine; listing bên thứ ba |
| Kế toán AU (Standard Ledger, ESS) | **từ A$1.200 + GST** | valuation report thủ công |

BlockID Full = 16 section + định giá + 8 chiều + rủi ro + kế hoạch 90 ngày + KPI + đối thủ → giá trị nhận thức ≥ A$100; A$9.99 là **giá ra mắt** để hạ rào cản, không phải định vị dài hạn.

### 1.2 Kinh tế đơn vị (A$9.99 GST incl.)

| Dòng | A$ |
|---|---|
| Giá khách trả | 9,99 |
| GST (1/11) | −0,91 |
| Phí Stripe thẻ nội địa AU (~1,7 % + 0,30) | −0,47 (thẻ quốc tế ~3,5 % + 0,30 = −0,65) |
| AI (DeepInfra + reviewer) | −0,10 … −0,20 |
| Email/PDF/hạ tầng biên | ≈ 0 |
| **Đóng góp / report** | **≈ A$8,40 (≈ 84 %)** |

Rủi ro chính: tranh chấp thẻ (phí dispute Stripe ≈ A$25 = ~3 report) → giảm bằng mô tả nội dung rõ ở bước review, receipt + tax invoice, link xem lại vĩnh viễn, refund chủ động khi pipeline lỗi. Trần chi DeepInfra hiện **US$20/chu kỳ** (đã dùng ~55 %, ≈130 report) → founder nâng trần/bật auto top-up trước khi quảng bá.

---

## 2. Quyết định (D31–D36) — đề xuất của AI theo uỷ quyền "giá mà bạn đề xuất"

| ID | Quyết định | Lý do |
|---|---|---|
| **D31** | **Full Business Report = A$9.99 (AUD, GST incl.), one-time, giá ra mắt.** Không hết hạn truy cập. Xem lại sau **50 đơn trả tiền hoặc 13/02/2027** (cái nào tới trước); ứng viên tiếp theo A$19. Đổi giá = mint Price mới + đổi env, không coupon. | Bằng chứng §1: ma sát là nút thắt; biên 84 %; A$9.99 thấp hơn mọi đối thủ có valuation |
| **D32** | **Bỏ report miễn phí**: allowance free mặc định 0 (`FREE_REPORTS_DAILY_CAP` default 0, env vẫn bật lại được). Subscriber dùng quota included như cũ; admin bypass giữ. Report đã giao giữ nguyên. Email vẫn bắt buộc trước khi chạy. | Yêu cầu founder; thay G25-C |
| **D33** | **Một offer công khai**: chỉ Full. Snapshot rút khỏi offer; Verified A$149 ẩn (`payg_verified_max_open=0`) tới khi có reviewer; Price upgrade không mint. Money Finder full report = **A$9.99** (một mức giá entry). Credits: Full = **10 credits**. Bật `payg_enabled` (D25–D27 đã duyệt 20/10) với giá mới. | Một con số dễ hiểu; tránh Snapshot A$19 > Full A$9.99 |
| **D34** | **AI routing tiết kiệm nhất đạt chất lượng** (theo eval 12/12): chương có citation = DeepSeek-V3.2 primary (đủ thời gian, không để V4-Flash thắng vì tốc độ: grounding 0,85 vs 0,65); synthesis/tóm tắt = **GLM-5.3-Flash** (quality 0,983, p95 3,1 s) → V3.2; reviewer/judge khác family = **Llama-3.3-70B-Turbo**; extraction = V4-Flash-0731. Từ chối đề xuất Kimi-K2.6 (16/11). | Yêu cầu founder "API DeepInfra phù hợp và tiết kiệm nhất" |
| **D35** (sửa 12/12 theo founder: "dùng model phù hợp, tiết kiệm nhưng chất lượng tóm tắt tốt nhất trên DeepInfra API key đã có") | **Tóm tắt + review chạy hoàn toàn trên DeepInfra**: executive summary = **GLM-5.3-Flash** (eval 12/12: quality 0,983, grounding 0,95, p95 3,1 s, US$0,15/0,50 per 1M) → V3.2 → V4-Flash; reviewer = **Llama-3.3-70B-Turbo** (khác family với writer DeepSeek/GLM). **Không** có đường Anthropic/Claude trong report khách (report scope giữ DeepInfra-only, không lỗ allow-list). **Claude CLI bị gỡ khỏi market research của report khách**; thay bằng Brave (khi còn quota) → DeepInfra đề xuất đối thủ + domain, code fetch trang chủ để xác minh ("website verified" / "AI-identified, unverified"). Claude CLI chỉ dùng cho QA nội bộ. | Gói Max cá nhân không phải giấy phép sản phẩm; DeepInfra rẻ và đo được chất lượng |
| **D36** | **Email + follow-up**: mọi đường tạo account đã bắt buộc email (xác nhận 12/12). Thêm: checkbox đồng ý nhận liên hệ (không tick sẵn) + lựa chọn quan tâm (demo / nội dung / report / đối tác) ở contact, magic link, Google, review-before-pay; danh sách **express consent** tách khỏi consent giả định trước 25/09; 1 email xác nhận giao dịch cho người vừa yêu cầu demo/liên hệ; hộp thư admin `/admin/leads` để follow-up thủ công. **Không** bật lại cron drip đang PAUSED. | Spam Act 2003 + quyết định tạm dừng email 25/09 |

---

## 3. Phạm vi triển khai (4 lane)

### Lane A — Commerce: một SKU Full A$9.99 (agent A)

1. Catalogue `web/src/lib/pricing/v5-payg.ts`: `report_full` 999¢, `report_funding` 999¢; `validatePaygConfig` bỏ ràng buộc Snapshot < Full khi Snapshot không bán; offer chỉ Full (`guestPaygTiers`, `buildPaygOffer`, `PaygTierPicker`); `FEATURE_COSTS.report_full=10`; mirror ở `scripts/stripe/mint-payg-v5.mjs` + test.
2. Free allowance mặc định 0 (`free-grants-rules.ts`), gate trả quote Full; copy EN/VI mọi nơi hứa "2 report miễn phí" → "Full report A$9.99, one-time".
3. **Mua bằng mô tả gõ tay**: guest create-order nhận `description` (cùng giới hạn như `/api/intake`) ngoài `website_url`/`pitch_file`; input đang nhập trên /analyze được giữ nguyên khi chuyển sang trả tiền (không bắt nhập lại). Người đã đăng nhập cũng mua bằng thẻ (email account; order tự gắn vào account khi đăng nhập).
4. **Review-before-pay** (dialog đã allow-list): tên report, 16 section + danh sách nội dung, **ước lượng 10–25 trang theo độ đầy đủ đầu vào** (thang đo + gợi ý "thêm website/pitch deck để report sâu hơn"), thời gian chờ ước lượng (~5 phút, tối đa 10), email nhận report, giá A$9.99 inc. GST, one-off, điều khoản hoàn tiền; nút **Pay A$9.99** riêng.
5. Trang success: poll trạng thái → chuyển sang timeline trực tiếp `/analyze/<id>?t=` với ETA; email receipt kèm ETA + link theo dõi; email giao report + PDF khi xong (đã có `deliverReportV2`).
6. `/api/stripe/analysis` (A$3 cũ) bị khoá khi cờ bật; JSON-LD Offer A$9.99; `/pricing` block PAYG một card; homepage tiers; `/one-click-report`; `/solutions/*`; FAQ; terms (one-off report không hoàn sau khi giao trừ ACL; lỗi pipeline → hoàn tự động).
7. Pipeline lỗi hết lượt retry ở guest Full → **hoàn tiền tự động** (hiện chỉ alert).
8. Tests + guard + live-qa lanes 21/34/43 theo luật mới.

### Lane B — Nội dung report đầy đủ (agent B)

1. **KPI & targets**: bảng KPI (tên, giá trị hiện tại/“chưa có dữ liệu”, mục tiêu 30/60/90 ngày, chiều SVI liên quan, cách đo) sinh theo stage/sector + dữ liệu đầu vào; gắn với kế hoạch 90 ngày.
2. **So sánh đối thủ**: bảng 3–6 đối thủ/thay thế (tên, định vị, giá nếu công khai, điểm mạnh, điểm yếu, nguồn) — chỉ tên có nguồn hoặc ghi rõ "AI-identified, unverified"; không bịa số.
3. **Định giá tại thời điểm xem**: trường `valuation.asOf` + dòng "Valued as at <ngày> (AEST)" trên web/PDF/email.
4. Gỡ Claude CLI khỏi market search; Brave → DeepInfra đề xuất đối thủ + xác minh trang chủ bằng fetch. Sửa market research trả `no_facts` từ 27/09 (lỗi extraction bị nuốt ở `market-research.ts:235`) — đối thủ + định giá phụ thuộc mục này.
5. Render ở web (ReportV2), PDF (`tbr-pdf.tsx`), tier projection; test schema + render.

### Lane C — AI routing + reviewer (agent C)

1. Admit GLM-5.3-Flash, Llama-3.3-70B-Turbo, V4-Flash-0731 vào `report-admitted-models.ts` / policy (D34); ladder synthesis GLM → V3.2 → V4-Flash; chương: V3.2 primary với cửa sổ thời gian đủ (`pipeline-timeouts.ts`, `model-throughput.ts`), báo cáo tỷ lệ section theo model.
2. Bước **summary + reviewer** mới `report-pipeline/report-reviewer.ts`: DeepInfra Llama-3.3-70B-Turbo (D35 sửa — không có đường Anthropic); reviewer chỉ trả flag JSON (uncited / contradiction / number_mismatch) đã được code kiểm, chỉ đánh dấu "unverified" hoặc cắt, không viết lại; timeout → giữ audit DeepInfra; không chặn giao.
3. `ai_runs` ghi provider:model thật; cảnh báo trần chi DeepInfra từ 70 %; từ chối proposal Kimi; `anthropic-tier.ts` → claude-haiku-5-5 / claude-sonnet-5-5; sync-prices bỏ alert model không được phép.

### Lane D — Email, consent, follow-up (agent D)

1. Migration `leads`: `status`, `notes`, `topic`, `interest`, `name`, `follow_up_at`, `consent_at`, `updated_at` (sửa lỗi P1: `/api/admin/leads` đọc/ghi `status`/`notes` không tồn tại → danh sách admin rỗng).
2. Contact/demo form: checkbox consent + interest; email xác nhận giao dịch cho người gửi; admin alert link đúng.
3. Magic link + Google: checkbox opt-in (không tick sẵn) + interest → `recordMarketingConsent` method `magic_link` / `google`, version wording mới.
4. `/admin/leads`: inbox hợp nhất (leads + tbr_leads + contact_unlock_requests), lọc theo interest/status, follow-up date, nút trả lời (mailto template), CSV export express-consent.

### Lane E — Phiên chính

Mint live Stripe Price (`mint-payg-v5.mjs --mode live --confirm-live`, founder yêu cầu "tạo stripe đồng bộ để thanh toán ngay"), set env, bật `payg_enabled` + giá display, apply migration, merge tuần tự, full vitest + tsc + lint, deploy `deploy-auto.sh` (chờ peer), review → test → fix sau mỗi deploy, UI/UX review (ui-ux-pro-max, light template), `qa:live`, Checkout Session live smoke (tạo rồi expire, không charge), QA nội bộ report mẫu bằng Claude, cập nhật SOT/ROADMAP/pricing docs.

---

## 4. Acceptance (go-live)

- Guest + signed-in mua Full A$9.99 bằng thẻ sau review dialog; webhook idempotent; report 16 section + KPI + đối thủ + "valued as at" giao qua web + email PDF; ETA hiển thị từ lúc thanh toán; receipt có tax invoice + ABN.
- Không còn copy "2 report miễn phí" (EN/VI, email, JSON-LD); không A$3 bán ra; legacy route khoá.
- Pipeline lỗi → refund tự động + email; `ai_runs` đúng model; reviewer không chặn giao; chi phí/report ≤ US$0,15.
- `/admin/leads` hiển thị status/notes/topic/interest; contact gửi email xác nhận; consent ghi đúng method.
- tsc 0, lint 0 error, full vitest 0 fail, build, `qa:live` pass, Checkout Session live tạo được.

## 5. Việc chỉ founder làm được

1. Nâng trần chi DeepInfra US$20 → **US$30/chu kỳ** (founder xác nhận 12/12 sẽ làm; ≈ 300 report/chu kỳ ở US$0,06–0,10). DeepInfra là provider duy nhất cho report.
2. (Tuỳ chọn) nạp quota Brave Search (thẻ trong Brave dashboard) để market research có nguồn web thật thay vì chỉ xác minh trang chủ đối thủ.
3. Mua 1 report thật A$9.99 bằng thẻ (canary end-to-end) rồi refund trong Stripe Dashboard nếu muốn.
4. Chốt D31 sau 50 đơn / 13/02/2027.

---

## 6. Kết quả triển khai (12–13/12/2026)

| Bước | Kết quả |
|---|---|
| Lane A–D + D2 merge | `a3d561ea8` (D), `e3ce117f6` (D2), `6eac4eccb` (C), `4520e41ec` (B), `982a9e131` (A) |
| Migration | 0480 leads follow-up · 0481 erasure leads · 0482 guest typed description · 0483 Terms v2.3 · 0484 erasure guest_analyses — **đã apply** |
| Review trước khi bật cờ | 1 P1 mới (đơn trả tiền có thể kẹt) + 1 P1 cũ (`/tmp` upload path) + 6 P2 → sửa F1 `a5914526c`, F2 `4c5fa7431` |
| Deploy 1 / 2 | `982a9e131` (cờ OFF) · `675535ca2` (fix F1/F2) — gates + soak OK |
| Crontab | `guest-analysis-reconcile?email=0` bật lại (phase 1, không gửi email) |
| Bật cờ | `platform_config`: `payg_enabled=true`, `payg_full_cents=999`, `payg_verified_max_open=0` |
| Smoke checkout live | session 999¢ AUD, Price đúng, "BlockID Full Business Report", invoice + automatic tax, metadata đúng → expire (không thu tiền) |
| Full unit suite | 44.941 pass / 0 fail; typecheck 0 |
| qa:live | 303 pass / 6 fail (đều là spec cũ theo A$3/A$19/5-pack/redeem thiếu tier) → sửa spec |
| UI/UX review production | 5 P1 (email không mang sang dialog, "Add more detail" xoá mô tả, focus dialog, 3 ô consent, "free" còn sót) + P2 mobile/pricing/login → sửa `4800ace24`; PPTX bị chặn trước Pay `20e5050a7` |
| Bảo mật dependency | zod 4.6.7, undici 6.29.2, ws 8.23.2 (override). Còn lại không nằm trên đường request: Remotion (công cụ video), chuỗi puppeteer/basic-ftp (không dùng ftp://), cross-spawn (chỉ Windows) → lane riêng |
| Deploy 3 / 4 | `8ddbd2c92` (UI/UX fix + security deps) · `ad2d41a76` (banner consent nhường chỗ cho modal — từng che nút Pay; spec advisor) |
| qa:live cuối | **307 pass / 2 fail** — 2 fail là CSP inline-script race trên `/funding`, `/funding/grants` ngay sau deploy (đã biết từ G36); probe lại sau regenerate: 0 lỗi console |
| Hiệu năng | TTFB 0,08–0,32 s các trang chính; `report-order-drain` + paid sweep < 1 s/lần |
| Hệ thống | disk `/` 23 % `/data` 26 %, load < 1, 7 unit origin cũ reset, 5 worktree đã merge được dọn |

Còn mở: hỗ trợ PPTX cho report trả phí (upload route + runner); bump Remotion đồng bộ; quyết định nhãn AEDT/AEST; webhook handler khác vẫn ack retry như duplicate (có sẵn từ trước).
