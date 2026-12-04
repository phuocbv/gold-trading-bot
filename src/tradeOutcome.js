/**
 * Quy tắc tính kết quả lệnh dùng chung cho backtest và theo dõi tín hiệu thật.
 * Backtest chấm bằng nến khung của lệnh; bot thật chấm thêm bằng nến khung nhỏ nhất và nến đang chạy nên lệnh khung lớn
 * đóng ngay khi giá chạm TP1/SL. Hai bên chỉ khác khi một nến khung lớn chạm cả TP1 lẫn SL: backtest tính SL,
 * bot thật tính theo mức chạm trước.
 *
 * Lệnh có SL đuổi theo giá (trailDistance): stopLoss là SL hiện tại, initialStopLoss là SL lúc vào lệnh (1R tính theo
 * SL ban đầu). Lệnh đóng ở SL đã dời có kết quả 'TSL' (có thể lãi hoặc lỗ).
 */

// SL đã được dời khỏi mức ban đầu
function stopMoved(trade) {
  return trade.initialStopLoss != null && trade.stopLoss !== trade.initialStopLoss;
}

/**
 * Nến có chạm SL hoặc TP1 của lệnh không: 'SL' | 'TSL' (SL đã dời) | 'TP' | null.
 * Nếu SL và TP1 cùng nằm trong một nến thì tính là chạm SL (giả định bi quan).
 */
function checkCandleHit(trade, candle) {
  const isBuy = trade.action === 'BUY';
  if (isBuy ? candle.low <= trade.stopLoss : candle.high >= trade.stopLoss) return stopMoved(trade) ? 'TSL' : 'SL';
  if (isBuy ? candle.high >= trade.takeProfit : candle.low <= trade.takeProfit) return 'TP';
  return null;
}

/**
 * Giá thoát lệnh khi chạm mức `hit` của checkCandleHit
 */
function hitPrice(trade, hit) {
  return hit === 'TP' ? trade.takeProfit : trade.stopLoss;
}

/**
 * Lãi/lỗ theo R (1R = khoảng cách Entry -> SL ban đầu) nếu thoát lệnh tại exitPrice
 */
function rMultiple(trade, exitPrice) {
  const risk = Math.abs(trade.entry - (trade.initialStopLoss ?? trade.stopLoss));
  if (!risk) return 0;
  const move = trade.action === 'BUY' ? exitPrice - trade.entry : trade.entry - exitPrice;
  return move / risk;
}

/**
 * SL đuổi theo giá: sau một nến đã đóng mà lệnh chưa chạm SL/TP1, cập nhật giá tốt nhất từ lúc vào lệnh (đỉnh với lệnh
 * MUA, đáy với lệnh BÁN) và dời SL tới giá tốt nhất - trailDistance (lệnh BÁN: + trailDistance), chỉ dời theo hướng có lợi.
 * Lệnh không có trailDistance thì bỏ qua. Ghi trực tiếp vào trade (bestPrice, stopLoss).
 * @param {object} trade
 * @param {object} candle - Nến đã đóng { high, low, close }
 * @param {boolean} [moveStop] - false: chỉ cập nhật giá tốt nhất, chưa dời SL (chưa tới mốc dời SL)
 * @returns {boolean} true nếu SL vừa dời và giá đóng cửa đã vượt qua SL mới (thoát lệnh tại giá đóng cửa)
 */
function trailStop(trade, candle, moveStop = true) {
  if (!trade.trailDistance) return false;
  const isBuy = trade.action === 'BUY';
  const best = trade.bestPrice ?? trade.entry;
  trade.bestPrice = isBuy ? Math.max(best, candle.high) : Math.min(best, candle.low);
  if (!moveStop) return false;
  const next = isBuy ? trade.bestPrice - trade.trailDistance : trade.bestPrice + trade.trailDistance;
  if (isBuy ? next <= trade.stopLoss : next >= trade.stopLoss) return false;
  if (trade.initialStopLoss == null) trade.initialStopLoss = trade.stopLoss;
  trade.stopLoss = next;
  return isBuy ? candle.close <= next : candle.close >= next;
}

/**
 * Thắng (1), thua (-1) hay không tính (0, lệnh hết hạn) để tính tỉ lệ thắng: chạm TP1 là thắng, chạm SL là thua,
 * chạm SL đã dời tính theo R sau chi phí (lãi là thắng)
 */
function resultOf(outcome, net) {
  if (outcome === 'TP') return 1;
  if (outcome === 'SL') return -1;
  if (outcome === 'TSL') return net > 0 ? 1 : -1;
  return 0;
}

/**
 * Tên ngắn của chiến lược chính, bỏ tiền tố hợp lưu và phần mô tả trong ngoặc
 * ('Hợp lưu [2 Chiến Lược]: Smart Money Flow (VWAP + ...)' -> 'Smart Money Flow')
 */
function primaryStrategyName(strategy) {
  return (strategy.split(']: ')[1] || strategy).split(' (')[0];
}

module.exports = {
  checkCandleHit,
  hitPrice,
  rMultiple,
  trailStop,
  resultOf,
  primaryStrategyName,
};
