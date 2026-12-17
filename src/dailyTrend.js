/**
 * Bộ lọc xu hướng ngày cho Vàng: chỉ MUA khi giá đóng cửa ngày gần nhất trên SMA N ngày (DAILY_TREND_SMA, mặc định 50),
 * chỉ BÁN khi dưới. Dùng chung cho bot thật và backtest để báo cáo khớp với tín hiệu bot phát. Crypto không lọc.
 * Chỉ dùng nến ngày đã đóng trước thời điểm tín hiệu (nến ngày OANDA mở 17:00 New York, đóng sau đúng 24 giờ).
 */
const CONFIG = require('./config');
const { fetchCandles, fetchTradingViewHistory, getClosedCandles, resolveSymbolSources } = require('./services/marketData');

const DAY_MS = 24 * 3600 * 1000;
// Bot thật đọc lại nến ngày sau mỗi khoảng này (nến ngày chỉ đóng mỗi ngày một lần)
const LIVE_REFRESH_MS = 10 * 60 * 1000;

function dailyTrendEnabled(symbol, isCrypto = null) {
  return CONFIG.dailyTrendSma > 1 && !(isCrypto ?? resolveSymbolSources(symbol).isCrypto);
}

/**
 * Hàm tra xu hướng ngày tại thời điểm t (ms): { trend: 1 giá trên SMA | -1 dưới | 0 bằng, close, sma, period, closedAt }
 * của nến ngày đã đóng gần nhất trước hoặc đúng t; null khi chưa đủ dữ liệu
 * @param {Array<object>} dailyCandles - Nến ngày đã đóng, cũ nhất -> mới nhất
 */
function createDailyTrend(dailyCandles, period = CONFIG.dailyTrendSma) {
  const closedAt = [];
  const close = [];
  const sma = [];
  let sum = 0;
  dailyCandles.forEach((c, i) => {
    closedAt.push(new Date(c.date).getTime() + DAY_MS);
    close.push(c.close);
    sum += c.close;
    if (i >= period) sum -= dailyCandles[i - period].close;
    sma.push(i >= period - 1 ? sum / period : null);
  });
  return (t) => {
    let lo = 0;
    let hi = closedAt.length - 1;
    let k = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (closedAt[m] <= t) { k = m; lo = m + 1; } else hi = m - 1;
    }
    if (k < 0 || sma[k] == null) return null;
    return { trend: Math.sign(close[k] - sma[k]), close: close[k], sma: sma[k], period, closedAt: closedAt[k] };
  };
}

/**
 * Tín hiệu ngược xu hướng ngày (bị bộ lọc chặn). Không có dữ liệu xu hướng (null) thì không chặn
 */
function againstTrend(signal, info) {
  return Boolean(info && info.trend !== 0 && info.trend !== (signal.action === 'BUY' ? 1 : -1));
}

function describeTrend(info) {
  if (!info) return 'chưa có dữ liệu xu hướng ngày';
  return `giá đóng cửa ngày ${info.close.toFixed(2)} ${info.trend > 0 ? 'trên' : info.trend < 0 ? 'dưới' : 'bằng'} SMA${info.period} ngày (${info.sma.toFixed(2)})`;
}

/**
 * Hàm tra xu hướng cho một lần backtest; null nếu không lọc (crypto hoặc DAILY_TREND_SMA = 0).
 * Khung 1D dùng chính nến của lần backtest; khung khác cần nến ngày (loadDailyCandles)
 */
function dailyTrendFor(symbol, timeframe, candles, dailyCandles = null, isCrypto = null) {
  if (!dailyTrendEnabled(symbol, isCrypto)) return null;
  const daily = dailyCandles || (timeframe === '1d' ? candles : null);
  if (!daily) throw new Error(`Bộ lọc xu hướng ngày (DAILY_TREND_SMA) cần nến ngày để backtest ${symbol} ${timeframe}`);
  return createDailyTrend(daily);
}

// Nến ngày cho backtest, mỗi tài sản tải một lần (tải lại khi cần lịch sử dài hơn)
const historyCache = new Map();

/**
 * Nến ngày đủ để tính xu hướng cho chuỗi nến của một lần backtest; null khi không cần (crypto, bộ lọc tắt, khung 1D)
 * @param {Array<object>} candles - Nến của lần backtest (lấy thời điểm nến đầu tiên)
 */
async function loadDailyCandles(symbol, timeframe, candles) {
  if (timeframe === '1d' || !dailyTrendEnabled(symbol) || candles.length === 0) return null;
  const bars = Math.ceil((Date.now() - new Date(candles[0].date).getTime()) / DAY_MS) + CONFIG.dailyTrendSma + 10;
  const cached = historyCache.get(symbol);
  if (!cached || cached.bars < bars) {
    const promise = fetchTradingViewHistory(resolveSymbolSources(symbol).tradingViewSymbol, '1d', bars)
      .then((raw) => getClosedCandles({ candles: raw }, '1d').candles);
    historyCache.set(symbol, { bars, promise });
    promise.catch(() => historyCache.delete(symbol));
  }
  return historyCache.get(symbol).promise;
}

// Bot thật: xu hướng ngày hiện tại của từng tài sản, đọc lại sau LIVE_REFRESH_MS
const liveCache = new Map();
let liveFailing = false;

/**
 * Xu hướng ngày hiện tại cho bot thật; null nếu không lọc hoặc không đọc được nến ngày (khi đó không chặn tín hiệu,
 * để lỗi phụ không làm mất tín hiệu, giống bộ chặn tin tức)
 */
async function liveDailyTrend(symbol) {
  if (!dailyTrendEnabled(symbol)) return null;
  const cached = liveCache.get(symbol);
  if (!cached || Date.now() - cached.at > LIVE_REFRESH_MS) {
    try {
      const raw = await fetchCandles(symbol, '1d', 365);
      const daily = raw && getClosedCandles(raw, '1d').candles;
      if (!daily || daily.length < CONFIG.dailyTrendSma) throw new Error(`chỉ có ${daily ? daily.length : 0} nến ngày`);
      liveCache.set(symbol, { at: Date.now(), trendAt: createDailyTrend(daily) });
      if (liveFailing) console.log('📈 [DailyTrend] Đã đọc lại được nến ngày.');
      liveFailing = false;
    } catch (err) {
      if (!liveFailing) console.error(`❌ [DailyTrend] Không đọc được nến ngày ${symbol} (${err.message}), tạm không lọc theo xu hướng ngày.`);
      liveFailing = true;
      if (!cached) return null;
    }
  }
  return liveCache.get(symbol).trendAt(Date.now());
}

module.exports = {
  dailyTrendEnabled,
  createDailyTrend,
  againstTrend,
  describeTrend,
  dailyTrendFor,
  loadDailyCandles,
  liveDailyTrend,
};
