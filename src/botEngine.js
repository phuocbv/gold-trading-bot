const CONFIG = require('./config');
const { fetchCandles, getClosedCandles, timeframeToMs } = require('./services/marketData');
const { evaluatePlanSignals, strategies, registry, getStrategyPlan } = require('./strategies');
const { primaryStrategyName } = require('./tradeOutcome');
const { getMinScore, SignalCooldown, laneSymbol } = require('./signalFilter');
const { validateTradeSignal, generateMarketDigest } = require('./ai/geminiAnalyzer');
const { sendTradeAlert, sendStopUpdate, sendMarketDigest } = require('./services/telegram');
const signalTracker = require('./services/signalTracker');
const { getNewsBlackout, describeEvent } = require('./services/newsCalendar');
const { liveDailyTrend, againstTrend, describeTrend } = require('./dailyTrend');

// Kế hoạch chạy: khung thời gian -> các chiến lược (cấu hình STRATEGIES)
const strategyPlan = getStrategyPlan();
// Khung nhỏ nhất đang quét: nến của khung này (cả nến đang chạy) dùng để cập nhật lãi/lỗ và TP1/SL của mọi lệnh đang mở,
// không chờ nến khung của lệnh đóng. Có phương pháp dùng SL đuổi theo giá thì khung theo dõi không lớn hơn 15m để dời SL
// mỗi 15 phút (vd: chỉ chạy Donchian từ 1h trở lên thì lệnh mở vẫn được theo dõi bằng nến 15m)
const hasTrailingStop = [...strategyPlan.values()].some((list) => list.some((s) => s.trailingStop));
const trackingTimeframe = [...strategyPlan.keys(), ...(hasTrailingStop ? ['15m'] : [])]
  .sort((a, b) => timeframeToMs(a) - timeframeToMs(b))[0];

// Phương pháp gửi vào nhóm Telegram dashboard (TELEGRAM_DASHBOARD_STRATEGIES), so theo tên phương pháp chính và khung
// của lệnh như bộ lọc trên dashboard; null = mọi phương pháp
const dashboardGroupRules = CONFIG.telegramDashboardStrategies.length === 0 ? null : CONFIG.telegramDashboardStrategies.flatMap(({ key, timeframe }) => {
  if (!registry[key]) {
    console.warn(`⚠️ [Telegram] TELEGRAM_DASHBOARD_STRATEGIES: không có phương pháp "${key}" (có: ${Object.keys(registry).join(', ')}), bỏ qua.`);
    return [];
  }
  if (timeframe && !/^\d+[mhdw]$/.test(timeframe)) {
    console.warn(`⚠️ [Telegram] TELEGRAM_DASHBOARD_STRATEGIES: khung "${timeframe}" của "${key}" không hợp lệ (vd: 15m, 1h, 4h), bỏ qua.`);
    return [];
  }
  return [{ name: primaryStrategyName(registry[key].name), timeframe }];
});

function sendsToDashboardGroup(rec) {
  return !dashboardGroupRules || dashboardGroupRules.some((r) => r.name === rec.strategy && (!r.timeframe || r.timeframe === rec.timeframe));
}

/**
 * Mô tả nhóm Telegram dashboard cho log khởi động
 */
function describeDashboardGroup() {
  if (!CONFIG.telegramDashboardChatId) return 'tắt (đặt TELEGRAM_DASHBOARD_CHAT_ID để bật)';
  if (!dashboardGroupRules) return 'mọi phương pháp';
  if (dashboardGroupRules.length === 0) return 'không phương pháp nào (TELEGRAM_DASHBOARD_STRATEGIES không hợp lệ)';
  return dashboardGroupRules.map((r) => `${r.name}${r.timeframe ? ` @${r.timeframe}` : ' (mọi khung)'}`).join(', ');
}

// Thời điểm mở của nến đã đóng gần nhất đã được phân tích, theo từng tài sản + khung thời gian
const lastAnalyzedCandle = new Map();

// Cooldown theo khung thời gian: tín hiệu đã gửi, và riêng cho việc ghi nhận tín hiệu bị loại theo từng lý do
// (để một setup kéo dài không bị ghi lặp ở mọi nến)
const cooldowns = new Map();
function cooldownsFor(timeframe) {
  if (!cooldowns.has(timeframe)) {
    const windowMs = timeframeToMs(timeframe);
    const filtered = new Map();
    cooldowns.set(timeframe, {
      sent: new SignalCooldown(CONFIG.signalCooldownBars, windowMs),
      filtered: (reason) => {
        if (!filtered.has(reason)) filtered.set(reason, new SignalCooldown(CONFIG.signalCooldownBars, windowMs));
        return filtered.get(reason);
      },
    });
  }
  return cooldowns.get(timeframe);
}

// Khôi phục cooldown từ các tín hiệu đã lưu để khởi động lại bot không phát lại tín hiệu của nến cũ
try {
  for (const rec of signalTracker.listSignals()) {
    // Tín hiệu bổ sung từ backtest (npm run backtest:day) bot chưa từng phát nên không tính cooldown
    if (rec.origin === 'backtest') continue;
    const cd = cooldownsFor(rec.timeframe || CONFIG.timeframe);
    (rec.sent ? cd.sent : cd.filtered(signalTracker.rejectReasonOf(rec))).record(laneSymbol(rec.symbol, rec.lane), rec.action, Date.parse(rec.candleTime));
  }
} catch (err) {
  console.error('❌ [SignalTracker] Không khôi phục được cooldown từ dữ liệu đã lưu:', err.message);
}

/**
 * Chạy một tác vụ phụ (thống kê tín hiệu, lịch tin) mà không để lỗi của nó chặn việc quét và phát tín hiệu
 */
function runSafely(label, fn, fallback) {
  try {
    return fn();
  } catch (err) {
    console.error(`❌ [${label}] ${err.message}`);
    return fallback;
  }
}

/**
 * Vẽ thanh đo điểm số Confluence trực quan trên console (từ crypto-gold-detector)
 */
function renderScoreBar(score) {
  const totalBars = 10;
  const filledBars = Math.min(10, Math.max(0, Math.round((score / 100) * totalBars)));
  const emptyBars = totalBars - filledBars;
  const bar = '█'.repeat(filledBars) + '░'.repeat(emptyBars);
  const color = score >= 80 ? '\x1b[32m' : '\x1b[33m';
  return `${color}[${bar}] ${score}/100đ\x1b[0m`;
}

/**
 * Trích xuất snapshot thị trường để phục vụ thẩm định và báo cáo
 * Dùng lại bộ chỉ báo đã tính cho các chiến lược (cache theo marketData) để AI thấy đúng số liệu chiến lược đã dùng
 */
function createMarketSnapshot(marketData, timeframe = CONFIG.timeframe) {
  const { highs, lows, candles } = marketData;
  const ind = strategies[0].calculateIndicators(marketData);

  const lookback = 20;
  const recentHighs = highs.slice(-lookback);
  const recentLows = lows.slice(-lookback);

  return {
    symbol: marketData.symbol || CONFIG.symbol,
    displayName: marketData.displayName || marketData.symbol || CONFIG.symbol,
    timeframe,
    currentPrice: ind.currentPrice,
    ema20: ind.ema20,
    ema50: ind.ema50,
    ema200: ind.ema200,
    rsi: ind.rsi,
    atr: ind.atr,
    adx: ind.adx,
    pdi: ind.pdi,
    mdi: ind.mdi,
    stochK: ind.stochRsi ? ind.stochRsi.k : null,
    stochD: ind.stochRsi ? ind.stochRsi.d : null,
    vwap: ind.vwap,
    mfi: ind.mfi,
    delta: ind.delta,
    recentHigh: Math.max(...recentHighs),
    recentLow: Math.min(...recentLows),
    recentCandles: candles.slice(-5).map((c) => ({
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    })),
  };
}

/**
 * Quét một tài sản trên một khung thời gian với các chiến lược được cấu hình cho khung đó
 * @param {string} symbol - Ví dụ: XAU/USD, ETH/USDT
 * @param {string} [timeframe] - Khung nến, mặc định TIMEFRAME
 * @param {Array<object>} [strategyList] - Chiến lược chạy trên khung này, mặc định theo cấu hình STRATEGIES
 */
async function scanSingleSymbol(symbol, timeframe = CONFIG.timeframe, strategyList = strategyPlan.get(timeframe) || []) {
  if (strategyList.length === 0) return;
  const stateKey = `${symbol}|${timeframe}`;
  const timeframeMs = timeframeToMs(timeframe);

  // Nến kế tiếp của khung này chưa thể đóng thì không cần tải lại dữ liệu (vd: khung 4h không tải mỗi 5 phút)
  const lastAnalyzed = lastAnalyzedCandle.get(stateKey);
  if (lastAnalyzed != null && Date.now() < lastAnalyzed + 2 * timeframeMs) return;

  const timestamp = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
  console.log(`\n[${timestamp}] 🔍 Đang quét thị trường: ${symbol} (${timeframe})...`);

  const rawData = await fetchCandles(symbol, timeframe, 14);
  // Chỉ phân tích nến đã đóng để tín hiệu không bị vẽ lại (repaint) khi nến đang chạy thay đổi
  const marketData = rawData && getClosedCandles(rawData, timeframe);
  if (!marketData || marketData.closes.length < 50) {
    console.log(`⚠️ [${symbol} ${timeframe}] Chưa gom đủ dữ liệu nến.`);
    return;
  }

  // Cập nhật kết quả TP1/SL của các tín hiệu đã phát trước đó theo các nến mới đóng của khung này
  trackOpenSignals(symbol, timeframe, rawData, marketData);

  // Mỗi nến đã đóng chỉ phân tích một lần (cron chạy dày hơn khung nến; cuối tuần thị trường Vàng đóng cửa)
  const lastClosed = marketData.candles[marketData.candles.length - 1];
  const candleTime = new Date(lastClosed.date).getTime();
  const candleLabel = new Date(candleTime).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
  // So sánh <= để một nguồn dự phòng trả dữ liệu trễ không làm phân tích lại nến cũ
  if (lastAnalyzed != null && candleTime <= lastAnalyzed) {
    console.log(`ℹ️ [${symbol} ${timeframe}] Nến ${candleLabel} đã được phân tích, chờ nến mới đóng.`);
    return;
  }
  // Nến đã đóng quá một khung thời gian (thị trường đóng cửa cuối tuần, dữ liệu trễ, bot vừa khởi động lại):
  // không phát tín hiệu theo giá cũ
  if (Date.now() - (candleTime + timeframeMs) > timeframeMs) {
    console.log(`ℹ️ [${symbol} ${timeframe}] Nến gần nhất (${candleLabel}) đã đóng quá lâu (thị trường đóng cửa hoặc dữ liệu trễ), bỏ qua.`);
    return;
  }
  lastAnalyzedCandle.set(stateKey, candleTime);
  const { sent: signalCooldown, filtered: filteredCooldown } = cooldownsFor(timeframe);

  const snapshot = createMarketSnapshot(marketData, timeframe);
  const prevPrice = marketData.closes[marketData.closes.length - 2];
  const diff = snapshot.currentPrice - prevPrice;
  const changeText = diff >= 0 ? `+${diff.toFixed(2)}` : `${diff.toFixed(2)}`;

  const adxText = snapshot.adx ? ` | ADX: ${snapshot.adx.toFixed(1)} (${snapshot.adx >= 22 ? 'Trend' : 'Sideway'})` : '';
  const stochText = snapshot.stochK != null ? ` | StochRSI: ${snapshot.stochK.toFixed(0)}` : '';
  const vwapText = snapshot.vwap ? ` | VWAP: $${snapshot.vwap.toFixed(1)}` : '';
  const deltaText = snapshot.delta !== 0 ? ` | Delta: ${snapshot.delta > 0 ? '+' : ''}${snapshot.delta.toFixed(1)}` : '';

  console.log(`💵 [${snapshot.displayName} ${timeframe}]: $${snapshot.currentPrice.toFixed(2)} (${changeText}) | EMA20: ${snapshot.ema20?.toFixed(2) || 'N/A'} | RSI: ${snapshot.rsi?.toFixed(1) || 'N/A'}${adxText}${stochText}${vwapText}${deltaText} | ATR: ${snapshot.atr?.toFixed(2) || 'N/A'}`);

  // 1. Chạy các chiến lược được cấu hình cho khung thời gian này (chiến lược independent chạy luồng riêng)
  const candidateSignals = evaluatePlanSignals(marketData, strategyList);

  if (candidateSignals.length === 0) {
    console.log(`ℹ️ [Trạng thái - ${snapshot.displayName} ${timeframe}]: Đã quét ${strategyList.length} chiến lược -> Chưa có tín hiệu vào lệnh.`);
    return;
  }

  // Không phát tín hiệu trong khung ±N phút quanh giờ ra tin tác động mạnh (giá giật mạnh, giãn spread)
  // Không đọc được lịch tin thì không chặn (đã ghi log lỗi), để lỗi phụ không làm mất tín hiệu
  // Xét lùi theo cây nến tối đa 60 phút: đủ để chặn nến 15m-1h chứa cú giật của tin, nhưng không chặn
  // tín hiệu nến 2h/4h/1D chỉ vì có tin ra từ nhiều giờ trước trong cùng cây nến
  const blackoutFrom = Math.max(candleTime, Date.now() - 60 * 60 * 1000);
  const newsEvents = runSafely('News', () => getNewsBlackout(Date.now(), blackoutFrom), []);
  const newsText = newsEvents.map(describeEvent).join(', ');

  console.log(`⚡ [${snapshot.displayName}] Phát hiện ${candidateSignals.length} tín hiệu kỹ thuật tiềm năng tại giá $${snapshot.currentPrice.toFixed(2)}! Bắt đầu chấm điểm & thẩm định...`);

  // Ghi nhận cả tín hiệu bị loại kèm lý do để dashboard đánh giá được từng bộ lọc. Mỗi lý do chỉ ghi một lần trong
  // khoảng cooldown, giống tín hiệu đã gửi, để một setup kéo dài không bị ghi lặp ở mọi nến
  const recordFiltered = (signal, reason, detail) => {
    const cd = filteredCooldown(reason);
    const key = laneSymbol(symbol, signal.lane);
    if (cd.isCoolingDown(key, signal.action, candleTime)) return;
    cd.record(key, signal.action, candleTime);
    runSafely('SignalTracker', () => signalTracker.recordSignal(signal, {
      candleTime, sent: false, delivered: false, source: marketData.source, rejectReason: reason, rejectDetail: detail,
    }));
  };

  // Vàng: xu hướng ngày (giá đóng cửa ngày gần nhất so với SMA); null khi bộ lọc tắt, với crypto hoặc khi không đọc được nến ngày
  const dailyTrend = await liveDailyTrend(symbol);

  // 2. Chấm điểm trọng số và Thẩm định tín hiệu qua AI
  for (const signal of candidateSignals) {
    signal.symbol = symbol;
    signal.displayName = snapshot.displayName;
    signal.timeframe = timeframe;

    const scoreDisplay = signal.score != null ? ` | Confluence: ${renderScoreBar(signal.score)}` : '';
    const gradeBadge = signal.rankBadge || signal.grade || signal.rank || '';
    console.log(`\n👉 [${snapshot.displayName}] [${signal.strategy}] - ${signal.action} tại $${signal.entry.toFixed(2)}${scoreDisplay}  ${gradeBadge}`);

    if (signal.breakdown && signal.breakdown.length > 0) {
      console.log(`   🔍 Yếu tố hội tụ tạo nên tỉ lệ thắng cao:`);
      signal.breakdown.forEach((f) => console.log(`      \x1b[32m✓\x1b[0m \x1b[2m${f}\x1b[0m`));
    }

    // Vàng chỉ đánh theo xu hướng ngày: MUA khi giá đóng cửa ngày trên SMA, BÁN khi dưới (DAILY_TREND_SMA)
    if (againstTrend(signal, dailyTrend)) {
      console.log(`↕️ Bỏ qua: ngược xu hướng ngày (${describeTrend(dailyTrend)}).`);
      recordFiltered(signal, 'trend', describeTrend(dailyTrend));
      continue;
    }

    // Lọc theo ngưỡng điểm tối thiểu (mặc định 65 cho Order Flow, 70 cho chiến lược chung)
    const minThreshold = getMinScore(signal);

    if (signal.score != null && signal.score < minThreshold) {
      console.log(`✋ Tín hiệu bị loại bỏ do điểm chất lượng (${signal.score}/100) thấp hơn ngưỡng tối thiểu (${minThreshold}).`);
      recordFiltered(signal, 'score', `${signal.score}/100, ngưỡng ${minThreshold}`);
      continue;
    }

    // Cooldown theo tài sản + chiều; chiến lược chạy luồng riêng có cooldown riêng
    const cooldownKey = laneSymbol(symbol, signal.lane);
    if (signalCooldown.isCoolingDown(cooldownKey, signal.action, candleTime)) {
      console.log(`⏳ Bỏ qua: đã phát tín hiệu ${signal.action} cho ${snapshot.displayName} (${timeframe}) trong ${CONFIG.signalCooldownBars} nến gần đây.`);
      const last = signalCooldown.lastTime(cooldownKey, signal.action);
      recordFiltered(signal, 'cooldown', `đã phát ${signal.action === 'BUY' ? 'MUA' : 'BÁN'} ở nến ${shortTime(last)}, chờ ${CONFIG.signalCooldownBars} nến`);
      continue;
    }

    // Xét sau ngưỡng điểm và cooldown để tín hiệu bị chặn vì tin là tín hiệu lẽ ra đã được gửi
    if (newsEvents.length > 0) {
      console.log(`⛔ Bỏ qua: đang trong khung ±${CONFIG.newsBlackoutMinutes} phút quanh tin ${newsText}.`);
      recordFiltered(signal, 'news', `±${CONFIG.newsBlackoutMinutes} phút quanh tin ${newsText}`);
      continue;
    }

    let aiReview = null;
    let shouldSend = true;

    if (CONFIG.aiFilterEnabled) {
      aiReview = await validateTradeSignal(signal, snapshot);
      const keyInfo = aiReview.keyUsed ? ` (${aiReview.keyUsed} | ${aiReview.modelUsed})` : '';
      console.log(`🤖 Kết quả AI [${aiReview.mode}${keyInfo}]: Điểm tin cậy: ${aiReview.confidence}% | Duyệt: ${aiReview.approved ? '✅ ĐỒNG THUẬN' : '❌ TỪ CHỐI'}`);
      console.log(`💬 Lý do AI: ${aiReview.reasoning}`);

      if (!aiReview.approved) {
        shouldSend = false;
        console.log(`✋ Tín hiệu bị loại bỏ do không đạt chuẩn độ tin cậy AI tối thiểu (${CONFIG.aiMinConfidence}%).`);
      }
    }

    signal.aiReview = aiReview;
    if (!shouldSend) {
      recordFiltered(signal, 'ai', `tin cậy ${aiReview.confidence}% (cần ${CONFIG.aiMinConfidence}%). ${aiReview.reasoning || ''}`.trim());
      continue;
    }

    const delivered = await sendTradeAlert(signal);
    signalCooldown.record(cooldownKey, signal.action, candleTime);
    console.log(`🚀 ĐÃ PHÁT TÍN HIỆU THÀNH CÔNG: [${snapshot.displayName}] ${signal.action} $${signal.entry.toFixed(2)} [Điểm: ${signal.score || 'N/A'}] qua Telegram!\n`);
    const rec = runSafely('SignalTracker', () => signalTracker.recordSignal(signal, { candleTime, sent: true, delivered, source: marketData.source }));
    // Nhóm dashboard chỉ nhận lệnh đã qua AI và thật sự được ghi vào dashboard (không gồm lệnh trùng mã với lệnh đã có),
    // thuộc các phương pháp trong TELEGRAM_DASHBOARD_STRATEGIES
    if (rec && rec.sent && CONFIG.telegramDashboardChatId && sendsToDashboardGroup(rec)) {
      const ok = await sendTradeAlert(signal, { chatId: CONFIG.telegramDashboardChatId });
      if (ok) console.log(`📒 Đã gửi lệnh ${rec.id} (${rec.timeframe}) vào nhóm Telegram dashboard.`);
    }
  }
}

// 'HH:MM DD-MM' theo giờ VN, cùng kiểu cột thời gian trên dashboard
function shortTime(t) {
  return new Date(t).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
}

/**
 * Cập nhật lệnh đang mở theo nến vừa tải; nến khung nhỏ nhất (kể cả nến đang chạy) còn dùng cho lệnh của mọi khung lớn hơn.
 * Trả về nến đang chạy (null nếu nến cuối đã đóng, vd thị trường nghỉ)
 */
function trackOpenSignals(symbol, timeframe, rawData, marketData) {
  const tracking = timeframe === trackingTimeframe;
  const forming = rawData.candles.length > marketData.candles.length ? rawData.candles[rawData.candles.length - 1] : null;
  const moves = runSafely('SignalTracker', () => signalTracker.updateOpenSignals(symbol, marketData.candles, {
    source: marketData.source,
    isFallback: marketData.isFallback,
    timeframe,
    finer: tracking,
    forming: tracking ? forming : null,
  }), []);
  for (const move of moves || []) notifyStopMove(move);
  return forming;
}

/**
 * Báo Telegram lệnh vừa dời SL đuổi theo giá, vào đúng các nhóm đã nhận tín hiệu đó (không chặn lượt cập nhật)
 */
function notifyStopMove({ rec, previousStopLoss }) {
  console.log(`🔒 [SignalTracker] ${rec.displayName} ${rec.action} (${rec.strategy} ${rec.timeframe}) dời SL ${previousStopLoss.toFixed(2)} -> ${rec.stopLoss.toFixed(2)}`);
  (async () => {
    if (rec.delivered) await sendStopUpdate(rec, previousStopLoss);
    if (CONFIG.telegramDashboardChatId && sendsToDashboardGroup(rec)) {
      await sendStopUpdate(rec, previousStopLoss, { chatId: CONFIG.telegramDashboardChatId });
    }
  })().catch((err) => console.error('❌ [Telegram] Không gửi được tin dời SL:', err.message));
}

// Thị trường nghỉ (cuối tuần, ngày lễ): tạm thưa lịch cập nhật lệnh đang mở của tài sản đó để không tải dữ liệu mỗi phút
const MARKET_IDLE_BACKOFF_MS = 15 * 60 * 1000;
const idleUntil = new Map();
let refreshingOpenSignals = false;

/**
 * Cập nhật lãi/lỗ tạm tính và TP1/SL của các lệnh đang mở theo giá mới nhất, chạy dày hơn lượt quét tín hiệu
 * (SIGNAL_UPDATE_CRON); chỉ tải dữ liệu cho tài sản còn lệnh mở
 */
async function refreshOpenSignals() {
  if (refreshingOpenSignals || !trackingTimeframe) return;
  refreshingOpenSignals = true;
  try {
    for (const symbol of CONFIG.symbols || [CONFIG.symbol]) {
      if (!signalTracker.hasOpenSignals(symbol) || Date.now() < (idleUntil.get(symbol) || 0)) continue;
      try {
        const rawData = await fetchCandles(symbol, trackingTimeframe, 14);
        const marketData = rawData && getClosedCandles(rawData, trackingTimeframe);
        if (!marketData || marketData.candles.length === 0) continue;
        const forming = trackOpenSignals(symbol, trackingTimeframe, rawData, marketData);
        // Không có nến đang chạy và nến cuối đã đóng quá một khung: thị trường đang nghỉ
        const last = new Date(marketData.candles[marketData.candles.length - 1].date).getTime() + timeframeToMs(trackingTimeframe);
        if (!forming && Date.now() - last > timeframeToMs(trackingTimeframe)) idleUntil.set(symbol, Date.now() + MARKET_IDLE_BACKOFF_MS);
      } catch (err) {
        console.error(`❌ [SignalTracker] Lỗi khi cập nhật lệnh đang mở ${symbol}:`, err.message);
      }
    }
  } finally {
    refreshingOpenSignals = false;
  }
}

/**
 * Quét toàn bộ danh mục tài sản đã cấu hình, trên mọi khung thời gian có chiến lược
 */
async function scanMarket(targetSymbol = null) {
  const symbolsToScan = targetSymbol ? [targetSymbol] : (CONFIG.symbols || [CONFIG.symbol]);
  for (const sym of symbolsToScan) {
    for (const [timeframe, strategyList] of strategyPlan) {
      try {
        await scanSingleSymbol(sym, timeframe, strategyList);
      } catch (err) {
        console.error(`❌ [ScanMarket] Lỗi khi quét ${sym} (${timeframe}):`, err.message);
      }
    }
  }
}

/**
 * Bản tin tổng hợp thị trường định kỳ cho từng tài sản
 */
async function runMarketBriefing(targetSymbol = null) {
  const symbolsToBrief = targetSymbol ? [targetSymbol] : (CONFIG.symbols || [CONFIG.symbol]);
  for (const sym of symbolsToBrief) {
    try {
      console.log(`\n📊 Đang tạo bản tin thị trường định kỳ bằng AI cho ${sym}...`);
      const rawData = await fetchCandles(sym, CONFIG.timeframe, 14);
      const marketData = rawData && getClosedCandles(rawData, CONFIG.timeframe);
      if (!marketData || marketData.closes.length < 50) continue;

      const snapshot = createMarketSnapshot(marketData, CONFIG.timeframe);
      const digest = await generateMarketDigest(snapshot);

      if (digest) {
        digest.symbol = sym;
        digest.displayName = snapshot.displayName || sym;
        await sendMarketDigest(digest);
        console.log(`✅ Đã gửi bản tin thị trường định kỳ (${sym}) qua Telegram.`);
      }
    } catch (err) {
      console.error(`❌ [Briefing] Lỗi khi tạo bản tin ${sym}:`, err.message);
    }
  }
}

module.exports = {
  strategyPlan,
  describeDashboardGroup,
  scanMarket,
  refreshOpenSignals,
  scanSingleSymbol,
  runMarketBriefing,
  renderScoreBar,
};
