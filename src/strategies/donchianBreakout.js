const BaseStrategy = require('./baseStrategy');
const CONFIG = require('../config');

/**
 * Phá vỡ kênh Donchian 55 nến (hệ thống Turtle 2) thuận xu hướng EMA200.
 * SL ban đầu 1.5 ATR, TP1 2R; SL đuổi theo giá cách giá tốt nhất TRAILING_STOP_ATR x ATR (mặc định 2).
 * Backtest SL đuổi 2 ATR (12/2026, giữ TP1 2R): lệnh mất trọn 1R giảm từ ~55% còn 16-21%, lỗ trung bình của lệnh thua
 * -1.0R -> -0.7R, R/lệnh gần như giữ nguyên (2h 0.39 -> 0.36, 4h 0.35 -> 0.32, 1D 0.25 -> 0.25), PF tăng.
 * Backtest Vàng (npm run backtest:report, trừ spread $0.35, 10/2026):
 * - Khung 4h (08/2023 - 10/2026): 215 lệnh, thắng 45%, +0.33R/lệnh, PF 1.60, p = 0.04
 * - Khung 1h (03/2025 - 10/2026): 382 lệnh, thắng 41%, +0.21R/lệnh, PF 1.35, p = 0.03 (sát ngưỡng, yếu từ 06/2026)
 * - Khung 15m và 30m: không có lợi thế (≤ +0.05R/lệnh), nên không chạy ở các khung này.
 */
class DonchianBreakoutStrategy extends BaseStrategy {
  constructor(lookback = 55) {
    super(
      `Donchian Breakout (Turtle ${lookback} + EMA200)`,
      `Đóng cửa vượt đỉnh/đáy ${lookback} nến trước đó, thuận xu hướng dài hạn EMA200`,
      50,
      'BREAKOUT'
    );
    this.lookback = lookback;
    // Quy tắc vào lệnh đã được kiểm chứng bằng backtest, không lọc thêm bằng thang điểm chung
    this.minScore = 0;
    // Lệnh Vàng dùng SL đuổi theo giá (TRAILING_STOP_ATR, 0 = tắt); crypto giữ SL cố định
    this.trailingStop = CONFIG.trailingStopAtr > 0;
  }

  analyze(marketData) {
    if (!marketData || marketData.closes.length < Math.max(210, this.lookback + 2)) return null;

    const ind = this.calculateIndicators(marketData);
    const { currentPrice, atr, ema200, highs, lows } = ind;
    if (!atr || !ema200) return null;

    // Kênh Donchian của các nến trước nến hiện tại
    const highestHigh = Math.max(...highs.slice(-this.lookback - 1, -1));
    const lowestLow = Math.min(...lows.slice(-this.lookback - 1, -1));

    let action = null;
    if (currentPrice > highestHigh && currentPrice > ema200) action = 'BUY';
    else if (currentPrice < lowestLow && currentPrice < ema200) action = 'SELL';
    if (!action) return null;

    const direction = action === 'BUY' ? 1 : -1;
    const risk = 1.5 * atr;

    return this.buildSignal({
      action,
      entry: currentPrice,
      stopLoss: currentPrice - direction * risk,
      takeProfit: currentPrice + direction * 2 * risk,
      takeProfit2: currentPrice + direction * 3 * risk,
      // SL đuổi theo giá chỉ dùng cho Vàng: trên ETH backtest cho kết quả kém hơn SL cố định (4h, 1D)
      trailDistance: marketData.isCrypto ? null : CONFIG.trailingStopAtr * atr,
      indicators: {
        currentPrice,
        atr,
        ema200,
        donchianHigh: highestHigh,
        donchianLow: lowestLow,
      },
    }, ind);
  }
}

module.exports = DonchianBreakoutStrategy;
