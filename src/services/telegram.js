const axios = require('axios');
const https = require('https');
const CONFIG = require('../config');

// HTTPS Agent cưỡng chế IPv4 (family: 4) để tránh lỗi ETIMEDOUT do ISP Việt Nam bị treo/chặn IPv6 Telegram
const httpsAgent = new https.Agent({
  family: 4,
  keepAlive: true,
});

/**
 * Gửi tin nhắn raw qua Telegram Bot API (có tự động retry và fallback)
 * @param {string} text
 * @param {object} [options] - { chatId: nhóm nhận (mặc định TELEGRAM_CHAT_ID), maxRetries }
 */
async function sendRawMessage(text, { chatId = CONFIG.telegramChatId, maxRetries = 3 } = {}) {
  if (!CONFIG.telegramToken || CONFIG.telegramToken.includes('YOUR_TELEGRAM')) {
    console.log(`\n📢 [TELEGRAM PREVIEW - Chưa điền Telegram Token trong .env]\n${text}\n`);
    return false;
  }

  const apiBase = (CONFIG.telegramApiBase || 'https://api.telegram.org').replace(/\/+$/, '');
  const url = `${apiBase}/bot${CONFIG.telegramToken}/sendMessage`;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await axios.post(
        url,
        {
          chat_id: chatId,
          text: text,
          parse_mode: 'Markdown',
        },
        {
          httpsAgent,
          timeout: 12000,
        }
      );
      return true;
    } catch (error) {
      const errorData = error.response?.data;
      const desc = errorData?.description || error.message;

      // Nếu lỗi định dạng Markdown của Telegram, thử gửi lại dạng plain text
      if (desc && desc.toLowerCase().includes("can't parse entities")) {
        try {
          await axios.post(
            url,
            {
              chat_id: chatId,
              text: text,
            },
            {
              httpsAgent,
              timeout: 12000,
            }
          );
          return true;
        } catch (fallbackErr) {
          console.error('❌ [Telegram] Lỗi gửi tin nhắn (plain text fallback):', fallbackErr.message);
        }
      }

      if (attempt < maxRetries) {
        console.warn(`⚠️ [Telegram] Lần gửi ${attempt}/${maxRetries} thất bại (${desc}), đang thử lại sau 2 giây...`);
        await new Promise((r) => setTimeout(r, 2000));
      } else {
        console.error('❌ [Telegram] Lỗi gửi tin nhắn sau', maxRetries, 'lần thử:', errorData || error.message);
        return false;
      }
    }
  }
  return false;
}

/**
 * Định dạng và gửi tín hiệu giao dịch hoàn chỉnh
 * @param {object} signal
 * {
 *   strategy: string,
 *   action: 'BUY' | 'SELL',
 *   entry: number,
 *   stopLoss: number,
 *   takeProfit: number,
 *   takeProfit2?: number,
 *   rrRatio: string,
 *   indicators: { rsi, atr, currentPrice, ema20, ema50, ema200, ... },
 *   aiReview?: { confidence, reasoning, trend, support, resistance }
 * }
 * @param {object} [options] - { chatId: nhóm nhận, mặc định TELEGRAM_CHAT_ID }
 */
async function sendTradeAlert(signal, { chatId } = {}) {
  const isBuy = signal.action.toUpperCase() === 'BUY';
  const icon = isBuy ? '🟢 MUA (BUY)' : '🔴 BÁN (SELL)';
  const headerIcon = isBuy ? '🚀' : '🔻';
  const assetName = signal.displayName || signal.symbol || CONFIG.symbol;

  let msg = `${headerIcon} *TÍN HIỆU GIAO DỊCH (${assetName})* ${headerIcon}\n\n`;
  msg += `📌 *Chiến Lược:* \`${signal.strategy}\`\n`;
  msg += `👉 *Hành Động:* *${icon}*\n`;
  msg += `⏱ *Khung Giờ:* \`${signal.timeframe || CONFIG.timeframe}\`\n`;

  if (signal.score != null) {
    msg += `🏆 *Đánh Giá:* \`${signal.score}/100\` — *${signal.rankBadge || signal.grade || signal.rank}*\n`;
    if (signal.alliedStrategies && signal.alliedStrategies.length > 1) {
      msg += `🤝 *Hợp Lưu Đồng Thuận:* \`${signal.alliedStrategies.join(' + ')}\`\n`;
    }
  }
  msg += `\n`;

  msg += `🎯 *THÔNG SỐ VÀO LỆNH:*\n`;
  msg += `• *Entry:* \`$${signal.entry.toFixed(2)}\`\n`;
  msg += `• *Stop Loss (SL):* \`$${signal.stopLoss.toFixed(2)}\`\n`;
  msg += `• *Take Profit 1 (TP1):* \`$${signal.takeProfit.toFixed(2)}\`\n`;
  if (signal.takeProfit2) {
    msg += `• *Take Profit 2 (TP2):* \`$${signal.takeProfit2.toFixed(2)}\`\n`;
  }
  msg += `• *Tỉ lệ R:R:* \`${signal.rrRatio || '1 : 2'}\`\n`;
  if (signal.trailDistance) {
    msg += `• *SL đuổi theo giá:* cách giá tốt nhất \`$${signal.trailDistance.toFixed(2)}\` (${CONFIG.trailingStopAtr} ATR), dời mỗi 15 phút, TP1 giữ nguyên; bot nhắn khi SL dời\n`;
  }
  msg += `\n`;

  // Danh sách các yếu tố hội tụ (từ crypto-gold-detector)
  const factorsList = signal.factors || (signal.breakdown && signal.breakdown.filter((f) => !f.includes('Cơ sở')));
  if (factorsList && factorsList.length > 0) {
    msg += `🔍 *YẾU TỐ HỘI TỤ TẠO NÊN TỈ LỆ THẮNG CAO:*\n`;
    factorsList.forEach((f) => {
      msg += `• _${f}_\n`;
    });
    msg += `\n`;
  }

  msg += `📊 *CHỈ SỐ KỸ THUẬT:*\n`;
  if (signal.indicators.rsi != null) msg += `• RSI(14): \`${signal.indicators.rsi.toFixed(1)}\`\n`;
  if (signal.indicators.delta != null && signal.indicators.delta !== 0) {
    msg += `• Order Flow Delta: \`${signal.indicators.delta > 0 ? '+' : ''}${signal.indicators.delta.toFixed(1)}\`\n`;
  }
  if (signal.indicators.volRatio && signal.indicators.volRatio !== 'N/A') {
    msg += `• Đột biến Volume: \`${signal.indicators.volRatio}\`\n`;
  } else if (signal.indicators.volumeRatio && signal.indicators.volumeRatio !== 'N/A') {
    msg += `• Đột biến Volume: \`${signal.indicators.volumeRatio}\`\n`;
  }
  if (signal.indicators.upperWickRatio) msg += `• Râu trên từ chối: \`${signal.indicators.upperWickRatio}\`\n`;
  if (signal.indicators.lowerWickRatio) msg += `• Rút chân hỗ trợ: \`${signal.indicators.lowerWickRatio}\`\n`;
  if (signal.indicators.adx != null && signal.indicators.adx > 0) {
    msg += `• ADX(14): \`${signal.indicators.adx.toFixed(1)}\` (${signal.indicators.adx >= 22 ? 'Xu hướng mạnh' : 'Sideway'})\n`;
  }
  if (signal.indicators.stochRsiK != null) msg += `• StochRSI (%K): \`${signal.indicators.stochRsiK.toFixed(1)}\`\n`;
  if (signal.indicators.vwap != null) msg += `• VWAP: \`$${signal.indicators.vwap.toFixed(2)}\`\n`;
  if (signal.indicators.mfi != null) msg += `• MFI(14): \`${signal.indicators.mfi.toFixed(1)}\`\n`;
  if (signal.indicators.divergenceDetail) {
    msg += `• Phân kỳ: _${signal.indicators.divergenceDetail}_\n`;
  }
  if (signal.indicators.candlePattern || signal.indicators.pattern) {
    msg += `• Nến xác nhận: \`${signal.indicators.candlePattern || signal.indicators.pattern}\`\n`;
  }
  if (signal.indicators.donchianHigh != null && signal.indicators.donchianLow != null) {
    msg += `• Kênh Donchian: \`$${signal.indicators.donchianLow.toFixed(2)} - $${signal.indicators.donchianHigh.toFixed(2)}\`\n`;
  }
  if (signal.indicators.supertrendLine != null) {
    msg += `• Đường Supertrend: \`$${signal.indicators.supertrendLine.toFixed(2)}\`\n`;
  }
  if (signal.indicators.bbUpper != null && signal.indicators.bbLower != null) {
    msg += `• Dải Bollinger: \`$${signal.indicators.bbLower.toFixed(2)} - $${signal.indicators.bbUpper.toFixed(2)}\``;
    if (signal.indicators.bbWidthPct != null && signal.indicators.bbSqueezeWidthPct != null) {
      msg += ` (rộng ${signal.indicators.bbWidthPct.toFixed(2)}%, lúc nén ${signal.indicators.bbSqueezeWidthPct.toFixed(2)}%)`;
    }
    msg += '\n';
  }
  if (signal.indicators.macdLine != null && signal.indicators.macdSignal != null) {
    msg += `• MACD / Signal: \`${signal.indicators.macdLine.toFixed(2)} / ${signal.indicators.macdSignal.toFixed(2)}\`\n`;
  }
  if (signal.indicators.fvgZone) {
    msg += `• Vùng FVG: \`${signal.indicators.fvgZone}\`\n`;
  }
  if (signal.indicators.atr != null) msg += `• ATR(14): \`${signal.indicators.atr.toFixed(2)}\`\n`;
  if (signal.indicators.ema20 != null) msg += `• EMA20: \`${signal.indicators.ema20.toFixed(2)}\`\n`;
  if (signal.indicators.ema50 != null) msg += `• EMA50: \`${signal.indicators.ema50.toFixed(2)}\`\n`;
  if (signal.indicators.ema200 != null) msg += `• EMA200: \`${signal.indicators.ema200.toFixed(2)}\`\n`;

  if (signal.aiReview) {
    msg += `\n🤖 *HỘI ĐỒNG AI THẨM ĐỊNH (Gemini):*\n`;
    msg += `• *Độ tin cậy:* \`${signal.aiReview.confidence}%\`\n`;
    msg += `• *Cấu trúc thị trường:* \`${signal.aiReview.trend || 'N/A'}\`\n`;
    if (signal.aiReview.support && signal.aiReview.resistance) {
      msg += `• *Vùng Hỗ trợ / Cản:* \`$${signal.aiReview.support} - $${signal.aiReview.resistance}\`\n`;
    }
    msg += `• *Nhận định AI:* _${signal.aiReview.reasoning}_\n`;
  } else {
    msg += `\n⚙️ *Chế độ:* Phân tích Kỹ thuật Thuần (Rule-based)\n`;
  }

  msg += `\n⚠️ _Lưu ý: Luôn tuân thủ kỷ luật quản lý vốn tối đa 1-2% tài khoản cho mỗi lệnh._`;

  return await sendRawMessage(msg, { chatId });
}

/**
 * Báo lệnh đang mở vừa dời SL đuổi theo giá
 * @param {object} rec - Bản ghi lệnh của signalTracker (stopLoss là SL mới, initialStopLoss là SL lúc vào lệnh)
 * @param {number} previousStopLoss - SL đã báo trước đó
 * @param {object} [options] - { chatId: nhóm nhận, mặc định TELEGRAM_CHAT_ID }
 */
async function sendStopUpdate(rec, previousStopLoss, { chatId } = {}) {
  const isBuy = rec.action === 'BUY';
  const risk = Math.abs(rec.entry - rec.initialStopLoss);
  const lockedR = ((rec.stopLoss - rec.entry) * (isBuy ? 1 : -1)) / risk;
  const lockText = lockedR >= 0
    ? `chạm SL vẫn lãi ${lockedR.toFixed(2)}R`
    : `chạm SL lỗ ${Math.abs(lockedR).toFixed(2)}R (ban đầu 1R)`;
  const vnTime = new Date(rec.candleTime).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

  let msg = `🔒 *DỜI SL (${rec.displayName || rec.symbol})*\n\n`;
  msg += `📌 \`${rec.strategy}\` · \`${rec.timeframe}\` · *${isBuy ? '🟢 MUA' : '🔴 BÁN'}* tại \`$${rec.entry.toFixed(2)}\` (nến ${vnTime})\n`;
  msg += `• *SL mới:* \`$${rec.stopLoss.toFixed(2)}\` (trước: \`$${previousStopLoss.toFixed(2)}\`) → ${lockText}\n`;
  msg += `• *TP1 giữ nguyên:* \`$${rec.takeProfit.toFixed(2)}\`\n`;
  if (rec.lastPrice != null) msg += `• *Giá hiện tại:* \`$${rec.lastPrice.toFixed(2)}\`\n`;
  msg += `\n_SL cách giá tốt nhất ($${rec.bestPrice.toFixed(2)}) một khoảng $${rec.trailDistance.toFixed(2)}, dời mỗi 15 phút._`;

  return await sendRawMessage(msg, { chatId });
}

/**
 * Gửi bản tin thị trường định kỳ do AI tổng hợp
 */
async function sendMarketDigest(digest) {
  const assetName = digest.displayName || digest.symbol || CONFIG.symbol;
  let msg = `📋 *BẢN TIN THỊ TRƯỜNG ĐỊNH KỲ (${assetName})* 📋\n\n`;
  msg += `🕒 *Thời gian:* ${new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}\n`;
  msg += `💰 *Giá hiện tại:* \`$${digest.currentPrice.toFixed(2)}\`\n\n`;
  msg += `📈 *Xu hướng chính:* \`${digest.trend}\`\n`;
  msg += `🛡 *Hỗ trợ gần nhất:* \`$${digest.support}\`\n`;
  msg += `🎯 *Kháng cự gần nhất:* \`$${digest.resistance}\`\n\n`;
  msg += `💡 *Nhận định & Kịch bản phiên:* \n${digest.summary}\n`;

  return await sendRawMessage(msg);
}

module.exports = {
  sendRawMessage,
  sendTradeAlert,
  sendStopUpdate,
  sendMarketDigest,
};
