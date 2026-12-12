const BaseStrategy = require('./baseStrategy');
const CONFIG = require('../config');

/**
 * MACD(12, 26, 9) cắt đường Signal ở cùng phía đường 0, thuận xu hướng dài hạn EMA200.
 * MUA khi MACD cắt lên Signal lúc MACD > 0 và giá trên EMA200; BÁN khi MACD cắt xuống Signal lúc MACD < 0 và giá dưới
 * EMA200. SL ban đầu 1.5 ATR, TP1 2R, SL đuổi theo giá TRAILING_STOP_ATR x ATR như Donchian.
 * Chạy luồng riêng (independent): không gộp hợp lưu, không bị xung đột hay chung cooldown với phương pháp khác cùng khung,
 * nên vẫn phát khi Donchian 4h vừa vào lệnh cùng chiều.
 * Chỉ chạy cho Vàng: chưa kiểm chứng trên crypto.
 * Backtest Vàng khung 4h (engine của bot, trừ spread $0.35, SL đuổi 2 ATR, 12/2026):
 * - Giao ngay 10/2009-12/2026 (HistData + OANDA): 641 lệnh (~37/năm), thắng 38%, +0.11R/lệnh, PF 1.24, sụt giảm tối đa 28R,
 *   chuỗi thua dài nhất 14, vượt lệnh ngẫu nhiên p = 0.035 (Donchian 4h cùng dữ liệu +0.04R, p = 0.29); 13/18 năm có lãi,
 *   lỗ nặng nhất 2019 (-7.9R) và 2021 (-8.5R). Khoảng 6/10 lệnh không có tín hiệu Donchian 4h cùng chiều trong 6 nến trước.
 *   Mọi bộ tham số thử (8/17/9, 12/26/5, 19/39/9) đều lãi ở khung 3h-8h; khung 2h yếu (+0.04 đến +0.07R).
 * - OANDA 05/2024-12/2026 (dữ liệu dashboard): 107 lệnh, +0.25R/lệnh, nhưng chưa hơn lệnh ngẫu nhiên (+0.18R, p = 0.29).
 */
class MacdCrossStrategy extends BaseStrategy {
  constructor() {
    super(
      'MACD Cross (12,26,9 + EMA200)',
      'MACD cắt đường Signal ở cùng phía đường 0, thuận xu hướng EMA200',
      50,
      'TREND'
    );
    // Quy tắc vào lệnh đã được kiểm chứng bằng backtest, không lọc thêm bằng thang điểm chung
    this.minScore = 0;
    // Lệnh Vàng dùng SL đuổi theo giá (TRAILING_STOP_ATR, 0 = tắt)
    this.trailingStop = CONFIG.trailingStopAtr > 0;
    // Luồng riêng: phát độc lập với các phương pháp khác cùng khung
    this.independent = true;
    // Chỉ kiểm chứng trên Vàng: không có tín hiệu với crypto, bỏ khỏi backtest crypto
    this.goldOnly = true;
  }

  analyze(marketData) {
    if (!marketData || marketData.isCrypto || marketData.closes.length < 210) return null;

    // MACD(12, 26, 9) EMA của bộ chỉ báo chung
    const ind = this.calculateIndicators(marketData);
    const { currentPrice, atr, ema200, macd, prevMacd } = ind;
    if (!atr || !ema200 || !macd || !prevMacd || macd.signal == null || prevMacd.signal == null) return null;

    let direction = 0;
    if (macd.MACD > macd.signal && prevMacd.MACD <= prevMacd.signal && macd.MACD > 0 && currentPrice > ema200) direction = 1;
    else if (macd.MACD < macd.signal && prevMacd.MACD >= prevMacd.signal && macd.MACD < 0 && currentPrice < ema200) direction = -1;
    if (!direction) return null;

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
        macdLine: macd.MACD,
        macdSignal: macd.signal,
      },
    }, ind);
  }
}

module.exports = MacdCrossStrategy;
