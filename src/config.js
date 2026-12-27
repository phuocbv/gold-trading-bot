require('dotenv').config();

const path = require('path');
const dns = require('dns');
if (dns.setDefaultResultOrder) {
  dns.setDefaultResultOrder('ipv4first');
}

// Gộp cả GEMINI_API_KEYS và GEMINI_API_KEY (bỏ giá trị mẫu), để giá trị mẫu của biến này không che key thật của biến kia
function parseGeminiKeys() {
  const raw = [process.env.GEMINI_API_KEYS, process.env.GEMINI_API_KEY].filter(Boolean).join(',');
  const keys = raw
    .split(/[,\n]/)
    .map((k) => k.trim())
    .filter((k) => k && !k.includes('YOUR_GEMINI'));
  return [...new Set(keys)];
}

const geminiApiKeys = parseGeminiKeys();

function parseList(raw) {
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

// Số không âm từ biến môi trường; bỏ trống hoặc không hợp lệ thì dùng giá trị mặc định
function parseNonNegative(raw, fallback) {
  const value = parseFloat(raw);
  return raw != null && raw.trim() !== '' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

const rawSymbols = process.env.SYMBOLS || process.env.SYMBOL || 'XAU/USD';
const timeframe = process.env.TIMEFRAME || '15m';

// Phương pháp và khung thời gian chạy: "tên@khung" cách nhau bởi dấu phẩy; thiếu "@khung" thì dùng TIMEFRAME.
// Theo backtest Vàng (2 năm gần nhất và 40 năm khung ngày, đã trừ spread):
// - Donchian 55 lãi cả hai năm ở mọi khung từ 30m tới 1D, đạt chuẩn ở 1h (+0.21R/lệnh), 2h (+0.38R), 4h (+0.34R) và 1D
// - Supertrend(10,3) chỉ có lợi thế ở khung ngày (lãi ở cả 5 giai đoạn thị trường 1990-2026)
// - BB Squeeze (phá vỡ sau khi dải Bollinger nén) khung 2h: Vàng giao ngay 2009-2026 +0.19R/lệnh, ~21 lệnh/năm; chạy luồng
//   riêng nên vẫn phát khi Donchian 2h vừa vào lệnh cùng chiều
// - MACD Cross (MACD 12,26,9 cắt Signal cùng phía đường 0 + EMA200) khung 4h: Vàng giao ngay 2009-2026 +0.11R/lệnh,
//   ~37 lệnh/năm, vượt lệnh ngẫu nhiên p = 0.035; chạy luồng riêng như BB Squeeze
// - Order Flow lỗ ở gần như mọi khung nên mặc định tắt (vẫn bật lại được bằng "order-flow")
const DEFAULT_STRATEGIES = 'trend-following,mean-reversion,volatility-breakout,smc-lite,rsi-divergence,smart-money-flow,'
  + 'donchian-55@1h,donchian-55@2h,donchian-55@4h,donchian-55@1d,supertrend@1d,bb-squeeze@2h,macd@4h';
function parseStrategyPlan(raw) {
  return parseList(raw).map((entry) => {
    const [key, tf] = entry.split('@');
    return { key: key.trim().toLowerCase(), timeframe: (tf || timeframe).trim().toLowerCase() };
  });
}
const parsedSymbols = rawSymbols.split(',').map((s) => s.trim()).filter(Boolean);

const CONFIG = {
  // Cấu hình thị trường & Nguồn dữ liệu (Hỗ trợ đa tài sản Vàng & Crypto)
  symbols: parsedSymbols.length > 0 ? parsedSymbols : ['XAU/USD'],
  symbol: parsedSymbols[0] || 'XAU/USD',
  timeframe,
  strategyPlan: parseStrategyPlan(process.env.STRATEGIES || DEFAULT_STRATEGIES),
  higherTimeframe: process.env.HIGHER_TIMEFRAME || '1h',
  cronSchedule: process.env.CRON_SCHEDULE || '*/5 * * * *',
  minConfluenceScore: parseInt(process.env.MIN_CONFLUENCE_SCORE || '65', 10),
  marketDataSource: (process.env.MARKET_DATA_SOURCE || 'TRADINGVIEW').toUpperCase(),
  tradingViewSymbol: process.env.TRADINGVIEW_SYMBOL || 'OANDA:XAUUSD',
  priceOffset: parseFloat(process.env.PRICE_OFFSET || '0'),

  // Cấu hình Telegram
  telegramToken: process.env.TELEGRAM_BOT_TOKEN,
  telegramChatId: process.env.TELEGRAM_CHAT_ID,
  // Nhóm thứ hai (tùy chọn) chỉ nhận các lệnh đã qua AI và được ghi vào dashboard, để số tin khớp số lệnh trên dashboard.
  // Bot phải là thành viên của nhóm; bỏ trống thì không gửi
  telegramDashboardChatId: process.env.TELEGRAM_DASHBOARD_CHAT_ID || '',
  // Phương pháp gửi vào nhóm dashboard: "tên" hoặc "tên@khung" cách nhau bởi dấu phẩy (cùng tên với STRATEGIES),
  // thiếu "@khung" là mọi khung; bỏ trống thì gửi mọi phương pháp
  telegramDashboardStrategies: parseList(process.env.TELEGRAM_DASHBOARD_STRATEGIES || '').map((entry) => {
    const [key, tf] = entry.split('@');
    return { key: key.trim().toLowerCase(), timeframe: tf ? tf.trim().toLowerCase() : null };
  }),
  telegramApiBase: process.env.TELEGRAM_API_BASE || 'https://api.telegram.org',

  // Cấu hình AI (Gemini)
  geminiApiKeys,
  geminiApiKey: geminiApiKeys[0] || null,
  geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash',
  // AI_FILTER_ENABLED=false tắt hẳn bộ lọc (vẫn giữ key cho bản tin định kỳ); không đặt thì bật khi có key
  aiFilterEnabled: process.env.AI_FILTER_ENABLED ? process.env.AI_FILTER_ENABLED === 'true' : geminiApiKeys.length > 0,
  aiMinConfidence: parseInt(process.env.AI_MIN_CONFIDENCE || '75', 10),

  // Cấu hình Quản lý Rủi ro & Ngưỡng điểm chiến lược
  minStrategyScore: parseInt(process.env.MIN_STRATEGY_SCORE || '70', 10),
  // Không phát lại tín hiệu cùng chiều trên cùng tài sản trong N nến kể từ lần gửi trước
  signalCooldownBars: parseInt(process.env.SIGNAL_COOLDOWN_BARS || '4', 10),
  // Giờ UTC bắt đầu phiên để reset VWAP (0 = 00:00 UTC; Forex/Vàng có thể dùng 22)
  vwapSessionUtcHour: parseInt(process.env.VWAP_SESSION_UTC_HOUR || '0', 10),
  riskRewardMin: 1.5,
  atrMultiplierSl: 1.5,
  atrMultiplierTp: 3.0,
  // SL đuổi theo giá của Donchian, Supertrend, BB Squeeze và MACD Cross trên Vàng (crypto giữ SL cố định): SL cách giá tốt nhất từ lúc vào lệnh
  // N x ATR (ATR lúc vào lệnh), chỉ dời theo hướng có lợi, TP1 giữ nguyên. Bot thật dời SL mỗi 15 phút, backtest dời khi
  // nến khung của lệnh đóng. 0 = tắt
  trailingStopAtr: parseNonNegative(process.env.TRAILING_STOP_ATR, 2),
  // Bộ lọc xu hướng ngày cho Vàng (crypto không lọc): chỉ MUA khi giá đóng cửa ngày gần nhất trên SMA N ngày, chỉ BÁN khi
  // dưới. Vàng giao ngay 2009-2026: R/lệnh tăng ở mọi khung (Donchian 4h +0.08 -> +0.11, BB Squeeze 2h +0.18 -> +0.23),
  // tổng R không giảm vì các lệnh bị chặn có tổng ≈ 0 hoặc âm. 0 = tắt
  dailyTrendSma: Math.floor(parseNonNegative(process.env.DAILY_TREND_SMA, 50)),

  // Theo dõi kết quả tín hiệu & Dashboard thống kê
  signalDbPath: process.env.SIGNAL_DB_PATH || path.join(__dirname, '..', 'data', 'signals.json'),
  // Lệnh chưa chạm TP1/SL sau N nến thì chốt theo giá đóng cửa (giống horizon mặc định của backtest)
  signalTrackHorizonBars: parseInt(process.env.SIGNAL_TRACK_HORIZON_BARS || '48', 10),
  // Lịch cập nhật lãi/lỗ và TP1/SL của lệnh đang mở (mặc định giây 30 của mỗi phút, lệch với lượt quét tín hiệu ở giây 0)
  signalUpdateCron: process.env.SIGNAL_UPDATE_CRON || '30 * * * * *',
  // Tài khoản đăng nhập dashboard (/login); đặt cả hai thì phải đăng nhập mới xem được dashboard và API
  dashboardUsername: process.env.DASHBOARD_USERNAME || '',
  dashboardPassword: process.env.DASHBOARD_PASSWORD || '',
  // Nếu đặt, dashboard cũng nhận ?token=... trên URL (cách cũ, vẫn dùng được cùng đăng nhập)
  dashboardToken: process.env.DASHBOARD_TOKEN || '',

  // Lịch tin tức kinh tế (ForexFactory): nhắn Telegram trước giờ ra tin & chặn tín hiệu quanh giờ ra tin
  newsEnabled: process.env.NEWS_ENABLED !== 'false',
  newsCurrencies: parseList(process.env.NEWS_CURRENCIES || 'USD').map((c) => c.toUpperCase()),
  // Chuẩn hóa theo cách viết của ForexFactory: High | Medium | Low
  newsImpacts: parseList(process.env.NEWS_IMPACTS || 'High').map((i) => i.charAt(0).toUpperCase() + i.slice(1).toLowerCase()),
  newsAlertMinutes: parseInt(process.env.NEWS_ALERT_MINUTES || '30', 10),
  newsBlackoutMinutes: parseInt(process.env.NEWS_BLACKOUT_MINUTES || '30', 10),
  // Feed đầu tiên là nguồn chính (tuần này); các feed sau là phụ (feed tuần sau thường 404 tới cuối tuần)
  newsFeedUrls: parseList(process.env.NEWS_FEED_URLS ||
    'https://nfs.faireconomy.media/ff_calendar_thisweek.json,https://nfs.faireconomy.media/ff_calendar_nextweek.json'),
  newsStatePath: process.env.NEWS_STATE_PATH || path.join(__dirname, '..', 'data', 'news.json'),

  // Báo cáo backtest trên dashboard: chạy định kỳ ở tiến trình riêng (mặc định 9:00 Chủ nhật, thị trường Vàng nghỉ)
  backtestReportEnabled: process.env.BACKTEST_REPORT_ENABLED !== 'false',
  backtestReportCron: process.env.BACKTEST_REPORT_CRON || '0 9 * * 0',
  backtestReportTimeframes: parseList(process.env.BACKTEST_REPORT_TIMEFRAMES || '15m,30m,1h,2h,4h,1d').map((t) => t.toLowerCase()),
  backtestReportPath: process.env.BACKTEST_REPORT_PATH || path.join(__dirname, '..', 'data', 'backtest-report.json'),
  // Backtest theo tháng và theo ngày (năm hiện tại) của các phương pháp đang bật, tạo cùng lịch với báo cáo backtest
  backtestMonthlyPath: process.env.BACKTEST_MONTHLY_PATH || path.join(__dirname, '..', 'data', 'backtest-monthly.json'),

  // Postgres lưu lâu dài tín hiệu và mọi lần tạo báo cáo backtest (vd: postgres://user:pass@host:5432/db?sslmode=require).
  // Bỏ trống thì chỉ lưu file JSON trong data/ như trước
  databaseUrl: process.env.DATABASE_URL || '',
  // Chu kỳ (phút) đồng bộ với Postgres: lưu gộp thay đổi thường xuyên của lệnh đang mở, nạp tín hiệu do tiến trình khác ghi,
  // kiểm tra báo cáo backtest mới. Thay đổi quan trọng (tín hiệu đã gửi, đóng lệnh, SL đã báo) vẫn được lưu ngay. Dài hơn
  // thời gian chờ tự tắt của Postgres serverless (Neon: 5 phút) thì Postgres được nghỉ giữa các lần đồng bộ
  // 0 = ghi Postgres ở mọi thay đổi như trước
  dbSyncMinutes: parseNonNegative(process.env.DB_SYNC_MINUTES, 30),
};

module.exports = CONFIG;
