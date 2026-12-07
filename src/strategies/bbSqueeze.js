const BaseStrategy = require('./baseStrategy');
const CONFIG = require('../config');

/**
 * Phá vỡ sau giai đoạn nén của dải Bollinger (BB Squeeze), thuận xu hướng dài hạn EMA200.
 * Giá đang nén: độ rộng dải Bollinger(20, 2) so với đường giữa xuống mức thấp nhất của 129 nến trước đó trong 10 nến gần nhất.
 * Nến hiện tại là nến đầu tiên đóng cửa ra ngoài dải: MUA khi vượt dải trên và trên EMA200, BÁN khi thủng dải dưới và dưới
 * EMA200. SL ban đầu 1.5 ATR, TP1 2R, SL đuổi theo giá TRAILING_STOP_ATR x ATR như Donchian.
 * Chạy luồng riêng (independent): không gộp hợp lưu, không bị xung đột hay chung cooldown với phương pháp khác cùng khung,
 * nên vẫn phát khi Donchian vừa vào lệnh cùng chiều (khoảng một nửa số lệnh trùng một cú phá vỡ với Donchian).
 * Chỉ chạy cho Vàng: chưa kiểm chứng trên crypto.
 * Backtest Vàng giao ngay 2009-2026 (HistData + OANDA, trừ spread $0.35, SL đuổi 2 ATR, 12/2026):
 * - Khung 2h: 361 lệnh (~21/năm), thắng 41%, +0.19R/lệnh, PF 1.41, sụt giảm tối đa 28R, vượt lệnh ngẫu nhiên p < 0.01;
 *   lãi ở mọi bộ tham số thử (+0.08 đến +0.19R). Điểm yếu: 2018-2024 lỗ tổng -21R, lãi dồn vào 2010-2017 và 2025-2026.
 * - Khung 4h không hơn lệnh ngẫu nhiên (+0.06R, p = 0.39) nên chỉ chạy ở 2h.
 */
class BollingerSqueezeStrategy extends BaseStrategy {
  constructor({ period = 20, stdDev = 2, lookback = 129, recent = 10 } = {}) {
    super(
      `BB Squeeze (Bollinger ${period},${stdDev} + EMA200)`,
      `Dải Bollinger(${period}, ${stdDev}) nén hẹp nhất ${lookback} nến trong ${recent} nến gần đây, giá đóng cửa ra ngoài dải thuận xu hướng EMA200`,
      50,
      'BREAKOUT'
    );
    this.period = period;
    this.stdDev = stdDev;
    this.lookback = lookback;
    this.recent = recent;
    // Quy tắc vào lệnh đã được kiểm chứng bằng backtest, không lọc thêm bằng thang điểm chung
    this.minScore = 0;
    // Lệnh Vàng dùng SL đuổi theo giá (TRAILING_STOP_ATR, 0 = tắt)
    this.trailingStop = CONFIG.trailingStopAtr > 0;
    // Luồng riêng: phát độc lập với các phương pháp khác cùng khung
    this.independent = true;
    // Chỉ kiểm chứng trên Vàng: không có tín hiệu với crypto, bỏ khỏi backtest crypto
    this.goldOnly = true;
  }

  /**
   * Dải Bollinger tại nến i: đường giữa SMA(period), dải trên/dưới ± stdDev độ lệch chuẩn (tổng thể, như TradingView),
   * độ rộng = (dải trên - dải dưới) / đường giữa
   */
  band(closes, i) {
    let sum = 0;
    for (let k = i - this.period + 1; k <= i; k++) sum += closes[k];
    const mean = sum / this.period;
    let squares = 0;
    for (let k = i - this.period + 1; k <= i; k++) squares += (closes[k] - mean) ** 2;
    const offset = this.stdDev * Math.sqrt(squares / this.period);
    return { upper: mean + offset, lower: mean - offset, width: (2 * offset) / mean };
  }

  analyze(marketData) {
    if (!marketData || marketData.isCrypto) return null;
    const { closes } = marketData;
    const last = closes.length - 1;
    if (last < Math.max(210, this.lookback + this.period + 1)) return null;

    // Nến hiện tại là nến đầu tiên đóng cửa ra ngoài dải
    const now = this.band(closes, last);
    const prev = this.band(closes, last - 1);
    let direction = 0;
    if (closes[last] > now.upper && closes[last - 1] <= prev.upper) direction = 1;
    else if (closes[last] < now.lower && closes[last - 1] >= prev.lower) direction = -1;
    if (!direction) return null;

    // Giá vừa nén: độ rộng thấp nhất của `lookback` nến trước rơi vào `recent` nến gần nhất
    let narrowest = Infinity;
    let recentNarrowest = Infinity;
    for (let i = last - this.lookback; i < last; i++) {
      const { width } = this.band(closes, i);
      narrowest = Math.min(narrowest, width);
      if (i >= last - this.recent) recentNarrowest = Math.min(recentNarrowest, width);
    }
    if (recentNarrowest > narrowest) return null;

    const ind = this.calculateIndicators(marketData);
    const { currentPrice, atr, ema200 } = ind;
    if (!atr || !ema200) return null;
    if (direction > 0 ? currentPrice <= ema200 : currentPrice >= ema200) return null;

    const risk = 1.5 * atr;
    return this.buildSignal({
      action: direction > 0 ? 'BUY' : 'SELL',
      entry: currentPrice,
      stopLoss: currentPrice - direction * risk,
      takeProfit: currentPrice + direction * 2 * risk,
      takeProfit2: currentPrice + direction * 3 * risk,
      trailDistance: CONFIG.trailingStopAtr * atr,
      indicators: {
        currentPrice,
        atr,
        ema200,
        bbUpper: now.upper,
        bbLower: now.lower,
        bbWidthPct: now.width * 100,
        bbSqueezeWidthPct: narrowest * 100,
      },
    }, ind);
  }
}

module.exports = BollingerSqueezeStrategy;
