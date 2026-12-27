# Gold & Crypto Trading Bot (Node.js AI Co-Pilot & Order Flow Engine)

Hệ thống tự động phân tích thị trường Vàng (XAU/USD) & Crypto (ETH, BTC) theo thời gian thực kết hợp **Đa Chiến Lược Kỹ Thuật (Multi-Strategy)**, **Hệ Thống Bắt Đỉnh Đáy Order Flow (Confluence Scoring)** và **Trợ Lý AI (Google Gemini Multi-Key Pool)** thẩm định bẫy giá và phát tín hiệu chất lượng cao về Telegram.

---

## 🌟 Tính Năng Nổi Bật

### 1. 7 Phương Pháp Phân Tích Kỹ Thuật & Dòng Lệnh Chuyên Nghiệp:
- 💎 **Order Flow & Liquidity Reversal (High Win-Rate 75-85%)**: Tích hợp từ engine `crypto-gold-detector`, phát hiện đỉnh/đáy đa chiều dựa trên **5 trụ cột đồng thuận**:
  1. *Smart Money Sweep*: Quét qua đỉnh/đáy 25 nến trước đó (quét sạch Stop Loss) kèm râu nến từ chối $\ge 35\% - 50\%$.
  2. *Volume Climax & Order Flow Delta*: Khối lượng giao dịch đột biến $\ge 1.5x - 2.0x$ Volume SMA 20 + Delta hấp thụ cung/cầu (Taker Buy vs Sell Volume).
  3. *Momentum RSI & Swing Divergence*: Phân kỳ âm tại đỉnh / Phân kỳ dương tại đáy hoặc vùng quá mua/quá bán cực độ.
  4. *Bollinger Bands 2.0σ*: Thủng dải Band rồi nén ngược vào trong (Mean Reversion).
  5. *Trend Filter EMA 50*: Thuận sóng hồi xu hướng ngắn hạn.
- 📈 **Trend Following (Bám Xu Hướng)**: Kết hợp EMA Ribbon (20/50/200), MACD Crossover và RSI pullback để bắt sóng thuận trend lớn.
- 🔄 **Mean Reversion (Đảo Chiều Ngắn Hạn)**: Dùng Bollinger Bands (20, 2) + RSI quá mua/quá bán kết hợp nến rút chân/đảo chiều khi thị trường sideway.
- 💥 **Volatility Breakout (Bùng Nổ Biên Độ)**: Phá vỡ đỉnh/đáy 20 nến (Donchian Range) kèm biên độ nến vượt 1.2x ATR.
- 🏛 **SMC Lite (Smart Money Concepts)**: Nhận diện khoảng trống FVG (Fair Value Gap) và phản ứng khi giá retest khối lệnh Order Block.
- ⚡ **RSI Divergence (Phân Kỳ Đỉnh Đáy)**: Phát hiện phân kỳ thường giữa giá và RSI kết hợp xác nhận nến Pinbar/Engulfing.
- 🌊 **Smart Money Flow (Volume VWAP ADX)**: Đánh giá sức mạnh dòng tiền tổ chức qua VWAP và MFI.

### 2. Quét Đa Tài Sản (Multi-Asset) & Dữ Liệu Order Flow Delta Thực:
- Hỗ trợ quét đồng thời: **Vàng (XAU/USD)**, **Ethereum (ETH/USDT)**, **Bitcoin (BTC/USDT)**.
- Kết nối trực tiếp **TradingView WebSocket Datafeed** (chuẩn 100% Forex) và **Binance Spot Datafeed** (lấy chính xác Taker Buy/Sell Volume để tính Order Flow Delta).
- Hỗ trợ chế độ kiểm tra nhanh 1 lần: `node bot.js --once`.
- Theo dõi kết quả tín hiệu (tab **Tín hiệu thực tế**): mỗi phút (`SIGNAL_UPDATE_CRON`), khi còn lệnh đang mở bot tải nến của khung nhỏ nhất đang chạy (vd 15m), kể cả nến chưa đóng, để cập nhật lãi/lỗ tạm tính và đóng lệnh ngay khi giá chạm TP1/SL, cho cả lệnh khung 1h/2h/4h/1D; thị trường nghỉ thì giãn ra 15 phút. Số nến theo dõi và hết hạn (`SIGNAL_TRACK_HORIZON_BARS`) vẫn tính theo nến khung của lệnh. So với backtest (chấm bằng nến khung của lệnh) chỉ khác khi một nến khung lớn chạm cả TP1 lẫn SL: backtest tính SL, bot thật tính theo mức chạm trước.
- **SL đuổi theo giá** cho Donchian Breakout, Supertrend, BB Squeeze và MACD Cross trên Vàng (`TRAILING_STOP_ATR`, mặc định 2, `0` = tắt; ETH/crypto giữ SL cố định vì trên ETH backtest SL đuổi 2 ATR kém hơn ở 4h và 1D): vào lệnh với SL 1,5 ATR và TP1 2R như cũ; mỗi khi một nến 15m đóng (mỗi 15 phút), bot dời SL tới cách giá tốt nhất từ lúc vào lệnh (đỉnh với lệnh MUA, đáy với lệnh BÁN) 2 ATR (ATR lúc vào lệnh), chỉ dời theo hướng có lợi, TP1 giữ nguyên. Giá đóng cửa nến 15m đã vượt qua SL mới thì đóng lệnh ở giá đóng cửa. Lệnh đóng ở SL đã dời có trạng thái **Chạm SL dời** (`TSL`), tính thắng nếu có lãi, thua nếu lỗ; R vẫn tính theo SL ban đầu. Tin Telegram của tín hiệu ghi rõ khoảng cách SL đuổi, và bot nhắn **DỜI SL** (vào đúng các nhóm đã nhận tín hiệu) mỗi khi SL dời thêm từ 0,5R trở lên so với lần báo trước. Có phương pháp dùng SL đuổi thì bot luôn theo dõi lệnh mở bằng nến 15m, kể cả khi `STRATEGIES` không có khung 15m. Lệnh đã mở trước khi bật tính năng giữ SL cố định. Backtest (báo cáo, theo tháng, theo ngày) dời SL khi nến khung của lệnh đóng; thử trên dữ liệu 15m Binance XAUUSDT 12/2025-12/2026, dời mỗi 15 phút cho kết quả gần như nhau (Donchian 2h +0,50R so với +0,51R/lệnh, 4h bằng nhau; khung 1D mới có 13 lệnh nên chưa so được). Kết quả backtest Vàng, SL đuổi 2 ATR so với SL cố định: Donchian 2h +0,39 → +0,42R/lệnh (PF 1,73 → 2,14), 4h +0,35 → +0,31R (PF 1,63 → 1,83, sụt giảm tối đa 10,1 → 6,4R), 1D +0,25 → +0,27R (PF 1,43 → 1,66), Supertrend 1D +0,39 → +0,41R (PF 1,74 → 2,02); số lệnh mất trọn 1R giảm từ khoảng 55% còn khoảng 20%.
- **Bộ lọc xu hướng ngày** cho Vàng (`DAILY_TREND_SMA`, mặc định 50, `0` = tắt; crypto không lọc): mọi phương pháp chỉ vào lệnh MUA khi giá đóng cửa ngày gần nhất (nến ngày OANDA đã đóng, 17:00 New York) trên SMA50 ngày, chỉ BÁN khi dưới. Áp dụng cho bot thật và mọi backtest (báo cáo, theo tháng, theo ngày, `npm run backtest`); lệnh ngẫu nhiên đối chứng cũng chỉ vào cùng chiều xu hướng ngày để so sánh công bằng. Kiểm tra tín hiệu theo ngày liệt kê tín hiệu bị chặn với lý do "ngược xu hướng ngày". Không đọc được nến ngày thì bot không chặn (như bộ chặn tin tức). Backtest bằng engine của bot (TradingView, đã trừ spread): Donchian 2h +0,53 → +0,67R/lệnh (tổng R như nhau với ít hơn 21% số lệnh), 4h +0,30 → +0,36R (tổng +51,6 → +55,7R), MACD Cross 4h +0,25 → +0,33R, Supertrend 1D +0,23 → +0,31R, BB Squeeze 2h +0,75 → +0,90R (tổng +23,4 → +21,6R, 7 lệnh bị chặn), Donchian 1D không đổi (phá đỉnh/đáy 55 ngày gần như luôn cùng chiều SMA50). Trên Vàng giao ngay 2009–2026 R/lệnh tăng ở mọi khung đã thử (Donchian 4h +0,08 → +0,11, BB Squeeze 2h +0,18 → +0,23). Giai đoạn giá đi ngang dưới SMA50 từ 21/11 đến 17/12/2026: nhóm 2h/4h từ −7,4R còn −2,4R. Cái giá: bỏ lỡ vài lệnh đầu xu hướng mới khi giá chưa cắt qua SMA50 ngày.

### 3. Chạy Nhiều Khung Thời Gian & Báo Cáo Backtest:
- Mỗi phương pháp chạy ở khung riêng qua biến `STRATEGIES` (vd: `donchian-55@4h`). Mặc định: 6 phương pháp cũ ở `TIMEFRAME` (15m, đã tắt Order Flow), **Donchian Breakout (Turtle 55 + EMA200)** ở khung 1h, 2h, 4h, 1D, **Supertrend (10,3 + EMA200)** ở khung 1D **BB Squeeze (Bollinger 20,2 + EMA200)** ở khung 2h và **MACD Cross (12,26,9 + EMA200)** ở khung 4h.
- Donchian và Supertrend được thêm vì đạt chuẩn backtest trên Vàng thật (đã trừ spread): lãi ở cả giai đoạn đầu và sau, vượt lệnh ngẫu nhiên cùng xu hướng (p < 0,05), profit factor ≥ 1,2. Donchian 2h (2 năm gần nhất): 181 lệnh, thắng 46%, +0,38R/lệnh; Supertrend 1D lãi ở cả 5 giai đoạn thị trường 1990-2026.
- **BB Squeeze** (`bb-squeeze`, chỉ Vàng): độ rộng dải Bollinger(20, 2) xuống mức thấp nhất của 129 nến trước trong 10 nến gần nhất (giá nén), rồi nến đầu tiên đóng cửa ra ngoài dải thuận EMA200 thì vào lệnh; SL 1,5 ATR, TP1 2R, SL đuổi 2 ATR như Donchian. Backtest Vàng giao ngay 2009-2026 (HistData + OANDA, spread $0.35) khung 2h: 361 lệnh (~21/năm), thắng 41%, +0,19R/lệnh, PF 1,41, sụt giảm tối đa 28R, vượt lệnh ngẫu nhiên p < 0,01 (Donchian 2h cùng dữ liệu: +0,03R/lệnh); dữ liệu OANDA 04/2025-12/2026: 40 lệnh, thắng 53%, +0,57R/lệnh. Điểm yếu: 2018-2024 lỗ tổng -21R, lãi dồn vào 2010-2017 và 2025-2026; khung 4h không hơn lệnh ngẫu nhiên nên chỉ chạy 2h. Phương pháp chạy **luồng riêng**: không gộp hợp lưu, không xung đột và không chung cooldown với phương pháp khác cùng khung, nên vẫn phát khi Donchian 2h vừa vào lệnh cùng chiều (khoảng một nửa số lệnh BB trùng một cú phá vỡ với Donchian, khi đó cả hai lệnh cùng mở); mã tín hiệu có thêm `|bb-squeeze` để không trùng với tín hiệu Donchian cùng nến.
- **MACD Cross** (`macd`, chỉ Vàng): MACD(12, 26, 9) cắt lên đường Signal khi MACD > 0 và giá trên EMA200 thì MUA, cắt xuống khi MACD < 0 và giá dưới EMA200 thì BÁN; SL 1,5 ATR, TP1 2R, SL đuổi 2 ATR như Donchian. Backtest bằng engine của bot trên Vàng giao ngay 10/2009-12/2026 (HistData + OANDA, spread $0.35) khung 4h: 641 lệnh (~37/năm), thắng 38%, +0,11R/lệnh, PF 1,24, sụt giảm tối đa 28R, chuỗi thua dài nhất 14, vượt lệnh ngẫu nhiên p = 0,035 (Donchian 4h cùng dữ liệu: +0,04R/lệnh, p = 0,29); 13/18 năm có lãi, lỗ nặng nhất 2019 (-7,9R) và 2021 (-8,5R). Mọi bộ tham số thử đều lãi ở khung 3h-8h; khung 2h yếu nên chỉ chạy 4h. Dữ liệu OANDA 05/2024-12/2026: 107 lệnh, +0,25R/lệnh, nhưng chưa hơn lệnh ngẫu nhiên trong giai đoạn vàng tăng mạnh này (+0,18R). Chạy **luồng riêng** như BB Squeeze (mã tín hiệu có thêm `|macd`); khoảng 6/10 lệnh không có tín hiệu Donchian 4h cùng chiều trong 6 nến trước.
- Dashboard `/dashboard#backtest`: ma trận phương pháp × khung (15m/30m/1h/2h/4h/1D) với tỉ lệ thắng, R/lệnh, profit factor, đối chứng ngẫu nhiên. Bot tự cập nhật báo cáo hằng tuần ở tiến trình riêng; chạy tay: `npm run backtest:report`.
- Mục **Thống kê theo khoảng thời gian** trên tab báo cáo: chọn khoảng (1 tháng → 10 năm, từng năm, hoặc tự nhập ngày), khung, phương pháp; bảng xếp hạng theo tổng R / R/lệnh / tỉ lệ thắng / PF và biểu đồ R tích lũy so sánh tối đa 5 phương pháp. Số liệu tính lại từ danh sách lệnh lưu trong báo cáo (có Postgres thì từ toàn bộ lệnh cộng dồn qua các lần tạo báo cáo, xem mục 4); báo cáo tạo bằng phiên bản cũ được bot tự tạo lại khi khởi động.
- Mục **Theo tháng** trên tab báo cáo: tỉ lệ thắng và tổng R từng tháng của năm hiện tại (có Postgres thì chọn được cả các năm trước) cho mỗi phương pháp đang bật, kèm dòng gộp theo quy trình bot ở mỗi khung và dòng toàn bot. Khung 15m của Vàng lấy dữ liệu Binance Futures XAUUSDT (lọc theo giờ giao dịch OANDA) vì TradingView ẩn danh chỉ có ~5.500 nến 15m. Tạo cùng lịch với báo cáo backtest; chạy tay: `npm run backtest:monthly` hoặc `node scripts/backtestMonthly.js XAU/USD --year 2026`.
- Mục **Theo ngày** ngay bên dưới: chọn một tháng, mỗi dòng là một ngày (giờ VN) với tổng R và số lệnh chạm TP1 ở từng khung (theo quy trình bot) và toàn bot, rê chuột vào ô để xem từng lệnh (giờ vào, chiều, phương pháp, kết quả); cuối bảng có số ngày lãi/lỗ. In bảng theo ngày ra màn hình: `npm run backtest:daily` (tháng gần nhất) hoặc `node scripts/backtestMonthly.js --year 2025 --days 3`.
- Mục **Kiểm tra tín hiệu theo ngày**: chọn một ngày (mặc định hôm nay, hoặc bấm vào ngày trong bảng theo ngày) để chạy các phương pháp đang bật theo đúng quy trình bot trên dữ liệu mới nhất: tín hiệu bot sẽ phát (giờ vào, entry, SL, TP1, kết quả tới hiện tại), tín hiệu riêng của từng phương pháp bị bot lọc kèm lý do (ngược chiều cùng nến, cooldown) và tín hiệu bot thật đã ghi nhận để đối chiếu. Chạy tay: `npm run backtest:day` (hôm nay) hoặc `npm run backtest:day -- 22/10` (cũng nhận `22/10/2025`, `2025-10-22`); có Postgres thì mỗi lần chạy tay được lưu lại (xem mục 4). Chạy tay cũng bổ sung các tín hiệu bot sẽ phát vào **Danh sách tín hiệu** (nhãn "backtest", lọc bằng ô "Nguồn") để có dữ liệu những ngày bot chưa chạy: chống trùng theo mã tín hiệu như bot thật (tài sản | chiều | giờ nến), đã có tín hiệu bot thật thì bỏ qua, chạy lại chỉ cập nhật kết quả lệnh còn mở. Tín hiệu bổ sung chưa qua bộ lọc AI và chặn tin tức.
- Backtest dòng lệnh: `npm run backtest` (theo `STRATEGIES`), hoặc `node scripts/backtest.js XAU/USD --timeframe 4h --strategies donchian-55`.
- Backtest riêng cho **BTC/ETH** (không ảnh hưởng tín hiệu và báo cáo của bot): `npm run backtest:crypto` chạy trên dữ liệu Binance Spot từ 2017 hai nhóm phương pháp: nhóm xu hướng thoát bằng trailing stop (Donchian 20/55, Keltner, Bollinger, Supertrend + EMA200, Pullback RSI, EMA20×50, MACD, Bollinger thắt lại; khung 1h/2h/4h/1D, thêm TSMOM 28 ngày và giá cắt SMA50 ở khung ngày; SL 2 ATR + trailing 3 ATR, không TP) và 9 phương pháp của bot (SL/TP cố định; 15m chỉ 2 năm gần nhất). Mọi kết quả đã trừ phí 0.1% mỗi chiều. Mất khoảng 8 phút cho cả hai tài sản; `--skip-bot` chỉ chạy nhóm xu hướng (khoảng 1 phút), `npm run backtest:crypto -- BTC/USDT` một tài sản. Kết quả xem ở `/crypto-backtest` (cùng đăng nhập với dashboard): mỗi tài sản một tab, chọn khoảng thời gian (năm nay, 12 tháng, từ 2023, từng năm, toàn bộ), xếp hạng phương pháp × khung × chiều, so sánh lãi/lỗ cộng dồn, nhãn "Ổn định" cho dòng có lãi có ý nghĩa thống kê trên toàn bộ dữ liệu và có lãi cả trước lẫn từ 2023.

### 4. Lưu Trữ Lâu Dài Bằng PostgreSQL:
Đặt `DATABASE_URL` trong `.env` để lưu tín hiệu và báo cáo vào Postgres có sẵn (Supabase, Neon, RDS, server riêng...). Bot tự tạo bảng ở lần chạy đầu và chuyển dữ liệu đang có trong `data/*.json` sang; file JSON vẫn được ghi song song làm bản dự phòng. Bỏ trống `DATABASE_URL` thì bot chạy như cũ, chỉ dùng file JSON.

```env
DATABASE_URL=postgres://user:password@host:5432/dbname?sslmode=require
# Nhà cung cấp dùng chứng chỉ riêng (vd: Supabase) mà gặp lỗi "self-signed certificate": đổi thành sslmode=no-verify
```

| Bảng | Nội dung |
| --- | --- |
| `signals` | Tín hiệu bot đã phát (hoặc AI từ chối) và kết quả: `status` là `'TP'`, `'SL'`, `'TSL'` (chạm SL đã dời), `'EXPIRED'` hoặc `'OPEN'`; cột `data` là bản ghi đầy đủ (lệnh có SL đuổi: `stopLoss` là SL hiện tại, `initialStopLoss` là SL lúc vào lệnh), `r_multiple` là R của lệnh đã đóng (theo SL ban đầu), `origin` là `'bot'` (bot thật) hoặc `'backtest'` (bổ sung bằng `npm run backtest:day`) |
| `backtest_runs` | Mỗi lần tạo báo cáo backtest là một bản riêng, không ghi đè: `kind = 'report'` tổng hợp, `'monthly'` theo tháng của `year`, `'day'` kết quả `npm run backtest:day` (mỗi ngày mỗi tài sản một dòng, chạy lại thì thay bằng lần mới nhất; ngày ở `payload->>'day'`) |
| `backtest_trades` | Từng lệnh backtest của báo cáo tổng hợp, cộng dồn qua các lần chạy nên giữ được cả giai đoạn TradingView ẩn danh không còn trả về (15m chỉ ~2 tháng gần nhất) |
| `crypto_backtest_runs` | Kết quả `npm run backtest:crypto`, bảng riêng tạo ở lần dùng đầu: mỗi lần chạy mỗi tài sản một dòng (`symbol` vd `BTCUSDT`), `payload` gồm danh sách lệnh của từng phương pháp × khung × chiều; giữ 10 lần gần nhất mỗi tài sản. Không có Postgres thì lưu `data/crypto-backtest-<MÃ>.json` |

- Mỗi lần chạy, lệnh trong khoảng dữ liệu của lần đó được thay bằng kết quả mới nhất, lệnh cũ hơn được giữ nguyên. Nếu sửa logic một phương pháp, lệnh cũ ngoài khoảng dữ liệu vẫn theo logic trước: muốn tính lại từ đầu thì xóa lệnh của phương pháp đó (`DELETE FROM backtest_trades WHERE strategy = 'donchian-55'`).
- Báo cáo theo tháng của năm trước được bot tự tạo lại một lần sau khi năm đó kết thúc để đủ các ngày cuối năm.
- Ít truy vấn để Postgres serverless (vd: Neon, tự tắt sau 5 phút không dùng) được nghỉ: file JSON được ghi ở mọi thay đổi, còn Postgres chỉ được ghi ngay khi có tín hiệu đã gửi, lệnh đã gửi đóng lệnh hoặc SL đã báo Telegram; thay đổi khác (giá tạm tính, số nến, SL đuổi chưa báo, tín hiệu bị loại) được lưu gộp mỗi `DB_SYNC_MINUTES` phút (mặc định 30, `0` = ghi ở mọi thay đổi như trước), cùng lúc bot nạp tín hiệu mới do `npm run backtest:day` ghi vào Postgres. Dashboard đọc tín hiệu từ bộ nhớ của bot và giữ báo cáo backtest đã đọc (kiểm tra bản mới cùng chu kỳ, hoặc ngay khi bot tạo xong báo cáo), nên mở dashboard không đánh thức Postgres.
- Mất kết nối Postgres: bot vẫn chạy và ghi file JSON, phần chưa lưu được tự lưu bổ sung khi kết nối lại (hoặc ở lần khởi động sau).
- Ví dụ thống kê trực tiếp bằng SQL:

```sql
-- Tín hiệu bot thật đã gửi theo tháng (giờ VN) và phương pháp: số lệnh đã đóng, tỉ lệ thắng (TP1 hoặc SL dời có lãi) / (thắng + thua), tổng R
-- (bỏ "AND origin = 'bot'" để tính cả tín hiệu bổ sung từ backtest)
SELECT date_trunc('month', candle_time AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS month, strategy, count(*) AS trades,
       round(avg((status = 'TP' OR (status = 'TSL' AND r_multiple > 0))::int) FILTER (WHERE status IN ('TP', 'SL', 'TSL')) * 100) AS win_pct,
       round(sum(r_multiple)::numeric, 2) AS total_r
FROM signals WHERE sent AND status <> 'OPEN' AND origin = 'bot' GROUP BY 1, 2 ORDER BY 1 DESC, 2;

-- Kết quả npm run backtest:day ngày 22/10/2026: số tín hiệu bot sẽ phát và số tín hiệu bot thật đã ghi nhận
SELECT payload->>'symbol' AS symbol, generated_at,
       (SELECT count(*) FROM jsonb_array_elements(payload->'timeframes') t, jsonb_array_elements(t->'signals')) AS signals,
       jsonb_array_length(payload->'live') AS live
FROM backtest_runs WHERE kind = 'day' AND payload->>'day' = '2026-10-22';

-- Backtest Donchian 55 khung 2h theo năm: số lệnh, tổng R sau chi phí
SELECT extract(year FROM entry_time AT TIME ZONE 'Asia/Ho_Chi_Minh') AS year, count(*) AS trades, round(sum(net_r)::numeric, 1) AS total_r
FROM backtest_trades WHERE symbol = 'XAU/USD' AND timeframe = '2h' AND strategy = 'donchian-55' GROUP BY 1 ORDER BY 1;
```

---

## 📁 Cấu Trúc Dự Án

```
gold-trading-bot/
├── .env                     # File cấu hình biến môi trường
├── .env.example             # Mẫu biến môi trường
├── package.json             # Khai báo dependency
├── bot.js                   # Entrypoint chính
└── src/
    ├── index.js             # Scheduler & khởi chạy bot
    ├── config.js            # Quản lý cấu hình tập trung
    ├── botEngine.js         # Điều phối quét nến, chạy chiến lược & AI
    ├── services/
    │   ├── marketData.js    # Tải dữ liệu nến từ Yahoo Finance v4
    │   ├── db.js            # Kết nối PostgreSQL (DATABASE_URL) & tạo bảng
    │   └── telegram.js      # Định dạng và gửi thông báo Telegram giàu Markdown
    ├── strategies/
    │   ├── baseStrategy.js  # Lớp cơ sở tính toán chỉ báo kỹ thuật
    │   ├── trendFollowing.js# Chiến lược Trend Ribbon (EMA + MACD + RSI)
    │   ├── meanReversion.js # Chiến lược Bollinger Bands + RSI Extremes
    │   ├── breakoutAtr.js   # Chiến lược Volatility Breakout
    │   ├── smcOrderBlock.js # Chiến lược SMC Fair Value Gap & OB
    │   └── index.js         # Tổng hợp các chiến lược
    └── ai/
        ├── prompts.js       # Prompt tài chính tối ưu cho AI
        └── geminiAnalyzer.js# Gọi Google Gemini thẩm định tín hiệu
```

---

## 🚀 Hướng Dẫn Cài Đặt & Chạy

### 1. Cài đặt thư viện:
```bash
pnpm install
# hoặc: npm install
```

### 2. Cấu hình file `.env`:
Tạo file `.env` (hoặc sao chép từ `.env.example`):
```env
# Telegram
TELEGRAM_BOT_TOKEN=your_telegram_bot_token
TELEGRAM_CHAT_ID=your_telegram_chat_id
# (Tùy chọn) Nhóm thứ hai chỉ nhận các lệnh được ghi vào dashboard
TELEGRAM_DASHBOARD_CHAT_ID=your_dashboard_group_chat_id
# (Tùy chọn) Phương pháp gửi vào nhóm dashboard: "tên" (mọi khung) hoặc "tên@khung"; bỏ trống = mọi phương pháp
TELEGRAM_DASHBOARD_STRATEGIES=donchian-55@4h,donchian-55@1d,supertrend

# Thị trường & Nguồn dữ liệu
SYMBOL=XAU/USD
TIMEFRAME=15m
CRON_SCHEDULE=*/5 * * * *
MARKET_DATA_SOURCE=TRADINGVIEW
TRADINGVIEW_SYMBOL=OANDA:XAUUSD

# Trợ lý AI (Google Gemini - Hỗ trợ 1 hoặc nhiều key phân tách bởi dấu phẩy)
GEMINI_API_KEYS=gemini_key_1,gemini_key_2,gemini_key_3
GEMINI_MODEL=gemini-3.8-flash
AI_MIN_CONFIDENCE=75

# Đăng nhập dashboard (http://<host>:3000/dashboard): đặt cả hai thì phải đăng nhập mới xem được
DASHBOARD_USERNAME=admin
DASHBOARD_PASSWORD=mat_khau_dai_kho_doan
```

Dashboard chỉ cần đăng nhập khi đặt cả `DASHBOARD_USERNAME` và `DASHBOARD_PASSWORD`; phiên đăng nhập giữ 30 ngày, sai mật khẩu 5 lần thì khóa 15 phút, đổi mật khẩu thì mọi phiên cũ phải đăng nhập lại. Chạy sau HTTPS (nginx, Render...) thì cookie tự bật `Secure`; mở thẳng `http://IP:3000` thì mật khẩu đi qua mạng không mã hóa, nên đặt dashboard sau HTTPS khi dùng ngoài mạng nội bộ.

---

## 🌐 Hướng Dẫn Deploy Lên Server Chạy 24/24

### Lựa chọn 1: Tự động Deploy lên VPS Linux (Khuyên dùng)
Dự án đã tích hợp sẵn script tự động rsync mã nguồn, cài đặt Node.js, pnpm và PM2 lên VPS:
```bash
./deploy.sh
```
Script sẽ hỏi IP VPS, Username SSH và tự động cấu hình PM2 tự khởi động cùng hệ thống khi reboot.

### Lựa chọn 2: Chạy bằng Docker & Docker Compose (Rất tiện lợi)
Nếu VPS của bạn đã cài sẵn Docker:
```bash
# Khởi chạy ngầm bot trong container
docker compose up -d

# Xem log trực tiếp
docker compose logs -f

# Khởi động lại hoặc dừng
docker compose restart
docker compose down
```

### Lựa chọn 3: Triển khai thủ công bằng PM2 trên Server
```bash
# 1. Cài đặt PM2
npm install -g pm2

# 2. Khởi chạy bot thông qua ecosystem
pm2 start ecosystem.config.js

# 3. Xem log thời gian thực
pm2 logs gold-trading-bot

# 4. Lưu lại để server khởi động lại vẫn tự chạy
pm2 save
pm2 startup
```

### Lựa chọn 4: Deploy Miễn Phí lên Cloud (Render.com / Railway / Koyeb)
Bot đã tích hợp sẵn Express dummy server (port 3000):
1. Đẩy mã nguồn lên GitHub (Private repo).
2. Đăng nhập [Render.com](https://render.com) -> Tạo **New Web Service**.
3. Chọn repo GitHub của bot -> Chọn Runtime **Node**.
4. Cài đặt Build Command: `npm install` hoặc `pnpm install`.
5. Start Command: `node bot.js`.
6. Thêm các biến môi trường từ `.env` vào mục **Environment Variables** trên Render.
7. Nhấn **Deploy Web Service** -> Bot sẽ chạy 24/7 hoàn toàn miễn phí.

