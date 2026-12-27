const CONFIG = require('../config');
const { checkCandleHit, hitPrice, rMultiple, trailStop, primaryStrategyName } = require('../tradeOutcome');
const { resolveSymbolSources, timeframeToMs } = require('./marketData');
const { readJson, writeJson } = require('./jsonStore');
const { dbEnabled, query, withTransaction } = require('./db');

// Danh sách tín hiệu đã ghi nhận, đọc từ file JSON ở lần dùng đầu tiên (có Postgres thì gộp thêm khi khởi động)
let records = null;

// SL đuổi theo giá: dời SL khi mỗi nến 15m đóng (mốc :00, :15, :30, :45), báo Telegram khi SL đã dời thêm ít nhất 0.5R
// kể từ lần báo trước
const TRAIL_UPDATE_MS = 15 * 60 * 1000;
const TRAIL_NOTIFY_STEP_R = 0.5;

function load() {
  if (!records) {
    const saved = readJson(CONFIG.signalDbPath, []);
    records = Array.isArray(saved) ? saved : [];
  }
  return records;
}

/**
 * Khóa định danh luồng giá của một nguồn dữ liệu: cùng sàn + cùng mã thì cùng giá,
 * vd 'TradingView (BINANCE:ETHUSDT)' và 'Binance Spot (ETHUSDT)' đều là 'BINANCE:ETHUSDT'
 */
function feedKey(source) {
  const match = /\(([^)]+)\)/.exec(source || '');
  const ticker = (match ? match[1] : source || '').toUpperCase();
  return /^binance/i.test(source || '') && !ticker.includes(':') ? `BINANCE:${ticker}` : ticker;
}

// Có Postgres: mọi thay đổi được ghi ngay vào file JSON, còn Postgres (bản sao lâu dài) chỉ được ghi ngay với thay đổi quan
// trọng (tín hiệu đã gửi, lệnh đã gửi đóng lệnh, SL đã báo Telegram, tiến trình khác ghi). Thay đổi thường xuyên của lệnh
// đang mở (giá tạm tính, số nến, SL đuổi chưa báo) và tín hiệu bị loại nằm ở pendingIds, lưu gộp mỗi DB_SYNC_MINUTES phút
// cùng lần kéo các bản ghi mới trong Postgres (vd: tín hiệu bổ sung bằng npm run backtest:day). Nhờ vậy Postgres serverless
// (vd: Neon) được nghỉ giữa các lần đồng bộ thay vì chạy liên tục. Lần đầu kết nối được thì gộp dữ liệu hai bên trước
// (dbSynced); lỗi kết nối thì thử lại sau mỗi DB_RETRY_MS
const DB_SYNC_MS = CONFIG.dbSyncMinutes * 60 * 1000;
const DB_RETRY_MS = 60 * 1000;
// Không có Postgres: bot đọc lại file JSON mỗi phút để thấy tín hiệu do npm run backtest:day ghi vào file
const FILE_PULL_MS = 60 * 1000;
const pendingIds = new Set();
let ownsStore = false;
let dbSynced = false;
let dbFailing = false;
let dbQueue = Promise.resolve();
let dbQueued = false;
let lastPulledAt = null;
let lastPullMs = 0;
let lastAttemptMs = 0;

// Mức tiến triển của một bản ghi để chọn bản mới hơn khi gộp: tín hiệu bot thật > tín hiệu bổ sung từ backtest,
// rồi đã đóng lệnh > số nến đã theo dõi > đã kiểm tra bằng nến khung nhỏ tới đâu > đã gửi
function progress(rec) {
  return [rec.origin === 'backtest' ? 0 : 1, rec.status !== 'OPEN' ? 1 : 0, rec.barsHeld || 0, Date.parse(rec.fineCheckedUntil) || 0,
    rec.sent ? 1 : 0, rec.delivered ? 1 : 0];
}

function compareProgress(a, b) {
  const pa = progress(a);
  const pb = progress(b);
  const i = pa.findIndex((v, k) => v !== pb[k]);
  return i < 0 ? 0 : pa[i] - pb[i];
}

async function upsertSignal(client, rec) {
  await client.query(
    `INSERT INTO signals (id, symbol, timeframe, strategy, action, sent, status, candle_time, closed_time, r_multiple, origin, data, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now())
     ON CONFLICT (id) DO UPDATE SET symbol = EXCLUDED.symbol, timeframe = EXCLUDED.timeframe, strategy = EXCLUDED.strategy,
       action = EXCLUDED.action, sent = EXCLUDED.sent, status = EXCLUDED.status, candle_time = EXCLUDED.candle_time,
       closed_time = EXCLUDED.closed_time, r_multiple = EXCLUDED.r_multiple, origin = EXCLUDED.origin, data = EXCLUDED.data, updated_at = now()`,
    [rec.id, rec.symbol, rec.timeframe || CONFIG.timeframe, rec.strategy, rec.action, Boolean(rec.sent), rec.status,
      rec.candleTime, rec.closedTime, rec.status === 'OPEN' ? null : rMultiple(rec, rec.exitPrice), rec.origin || 'bot', rec]);
}

async function upsertSignals(list) {
  await withTransaction(async (client) => {
    for (const rec of list) await upsertSignal(client, rec);
  });
}

// Gộp hai danh sách bản ghi: mỗi id giữ bản tiến triển hơn, sắp theo thời gian tín hiệu
function mergeRecords(local, stored) {
  const merged = new Map(local.map((r) => [r.id, r]));
  for (const rec of stored) {
    if (!merged.has(rec.id) || compareProgress(rec, merged.get(rec.id)) > 0) merged.set(rec.id, rec);
  }
  return [...merged.values()].sort((a, b) => Date.parse(a.candleTime) - Date.parse(b.candleTime));
}

/**
 * Gộp tín hiệu trong Postgres với file JSON: bản ghi chỉ có ở một bên được bổ sung sang bên kia, bản ghi có ở cả hai
 * giữ bản tiến triển hơn (vd: file đã có kết quả lệnh nhưng bot dừng trước khi kịp lưu vào Postgres). Lần đầu lấy toàn bộ,
 * các lần sau chỉ lấy bản ghi đổi gần đây (lùi 5 phút để không sót bản ghi của giao dịch ghi xong muộn)
 */
async function syncWithDb() {
  load();
  const full = !dbSynced || !lastPulledAt;
  const { rows: [{ at }] } = await query('SELECT now() AS at');
  const { rows } = full
    ? await query('SELECT data FROM signals')
    : await query('SELECT data FROM signals WHERE updated_at > $1', [new Date(lastPulledAt.getTime() - 5 * 60 * 1000)]);
  const stored = new Map(rows.map((r) => [r.data.id, r.data]));
  const local = new Map(records.map((r) => [r.id, r]));
  records = mergeRecords(records, [...stored.values()]);
  for (const rec of records) {
    const db = stored.get(rec.id);
    if (db ? compareProgress(rec, db) > 0 : full) pendingIds.add(rec.id);
  }
  const added = records.filter((rec) => !local.has(rec.id)).length;
  if (records.some((rec) => rec !== local.get(rec.id))) writeJson(CONFIG.signalDbPath, records);
  dbSynced = true;
  lastPulledAt = at;
  lastPullMs = Date.now();
  if (full) console.log(`🗄️ [SignalTracker] Đã đồng bộ ${records.length} tín hiệu với Postgres (${pendingIds.size} bản ghi cần lưu thêm).`);
  else if (added > 0) console.log(`🗄️ [SignalTracker] Đã nạp ${added} tín hiệu mới từ Postgres.`);
}

/**
 * Lưu các bản ghi đang chờ vào Postgres, lần lượt và không chặn bot; lỗi thì giữ lại để thử ở lần sau
 */
function persistToDb() {
  if (!dbEnabled() || dbQueued) return dbQueue;
  dbQueued = true;
  dbQueue = dbQueue.then(async () => {
    dbQueued = false;
    lastAttemptMs = Date.now();
    let ids = [];
    try {
      if (!dbSynced || (ownsStore && Date.now() - lastPullMs >= DB_SYNC_MS)) await syncWithDb();
      ids = [...pendingIds];
      pendingIds.clear();
      if (ids.length > 0) await upsertSignals(records.filter((r) => ids.includes(r.id)));
      if (dbFailing) console.log('🗄️ [SignalTracker] Đã kết nối lại Postgres và lưu các tín hiệu còn chờ.');
      dbFailing = false;
    } catch (err) {
      ids.forEach((id) => pendingIds.add(id));
      // Chỉ báo lỗi một lần cho mỗi đợt mất kết nối để không làm ngập log
      if (!dbFailing) console.error(`❌ [SignalTracker] Chưa lưu được tín hiệu vào Postgres (${err.message}), sẽ thử lại sau.`);
      dbFailing = true;
    }
  });
  return dbQueue;
}

// Tới hạn ghi Postgres: lỗi kết nối hoặc chưa gộp được lần đầu thì thử lại sau DB_RETRY_MS, không thì sau DB_SYNC_MS
function dbDue(now = Date.now()) {
  if (dbFailing || !dbSynced) return now - lastAttemptMs >= DB_RETRY_MS;
  return now - lastPullMs >= DB_SYNC_MS;
}

/**
 * Ghi file JSON và đưa bản ghi vào hàng chờ Postgres
 * @param {Iterable<object>} changed - Bản ghi vừa đổi
 * @param {boolean} urgent - Ghi Postgres ngay (thay đổi quan trọng), không thì chờ lần đồng bộ định kỳ
 */
function save(changed, urgent = true) {
  // Không có Postgres: file có thể vừa được npm run backtest:day bổ sung tín hiệu, gộp trước khi ghi để không ghi đè mất
  if (!dbEnabled()) records = mergeRecords(records, readJson(CONFIG.signalDbPath, []));
  writeJson(CONFIG.signalDbPath, records);
  if (!dbEnabled()) return;
  for (const rec of changed) pendingIds.add(rec.id);
  // Tiến trình khác bot (vd: script chạy tay) không có lần đồng bộ định kỳ nên luôn ghi ngay
  if (urgent || !ownsStore || dbDue()) persistToDb();
}

// Thay đổi cần ghi Postgres ngay: liên quan tới tín hiệu bot đã gửi đi
const isLiveSent = (rec) => rec.sent && rec.origin !== 'backtest';

/**
 * Nạp tín hiệu đã lưu trước lượt quét đầu tiên: có Postgres thì gộp với file JSON (lỗi kết nối thì dùng file và thử lại sau)
 */
async function initSignalStore() {
  ownsStore = true;
  load();
  await persistToDb();
}

// Bot: tới hạn thì nạp bản ghi mới từ Postgres (không chặn, kết quả có ở lần đọc sau) hoặc từ file JSON khi không có Postgres
function pullIfDue() {
  if (!ownsStore) return;
  if (dbEnabled()) {
    if (dbDue()) persistToDb();
  } else if (Date.now() - lastPullMs > FILE_PULL_MS) {
    lastPullMs = Date.now();
    records = mergeRecords(load(), readJson(CONFIG.signalDbPath, []));
  }
}

/**
 * Chỉ đọc: nạp thêm tín hiệu đã lưu trong Postgres vào bộ nhớ, không ghi file hay Postgres. Dùng cho script chạy tay
 * (vd: backtest:day) để đối chiếu với tín hiệu bot thật kể cả khi bot chạy ở tiến trình hoặc máy khác
 */
async function loadStoredSignals() {
  load();
  if (!dbEnabled()) return;
  const { rows } = await query('SELECT data FROM signals');
  records = mergeRecords(records, rows.map((r) => r.data));
}

/**
 * Mã tín hiệu: tài sản | chiều | giờ mở nến tín hiệu (ms) | khung. Nhiều khung có cùng giờ mở nến (vd 15m, 1h, 2h, 4h lúc
 * 12:00) nên mã phải có khung, không thì tín hiệu cùng chiều của khung khác bị gộp mất. Bản ghi cũ có mã không gồm khung
 * (legacySignalId) vẫn được nhận ra theo khung của bản ghi. Tín hiệu của chiến lược chạy luồng riêng (lane) có thêm
 * | khóa chiến lược để không trùng với tín hiệu cùng nến, cùng chiều của phương pháp khác
 */
function signalId(symbol, action, candleTime, timeframe, lane = null) {
  return `${symbol}|${action}|${new Date(candleTime).getTime()}|${timeframe}${lane ? `|${lane}` : ''}`;
}
const legacySignalId = (rec) => `${rec.symbol}|${rec.action}|${Date.parse(rec.candleTime)}`;

// Bản ghi của cùng tín hiệu (cùng tài sản, chiều, nến, khung) theo mã mới, hoặc mã cũ cùng khung
function findSameSignal(byId, rec) {
  if (byId.has(rec.id)) return byId.get(rec.id);
  // Mã cũ chỉ có ở luồng chung (trước khi có chiến lược chạy luồng riêng)
  if (rec.lane) return null;
  const legacy = byId.get(legacySignalId(rec));
  return legacy && (legacy.timeframe || CONFIG.timeframe) === rec.timeframe ? legacy : null;
}

/**
 * Bổ sung tín hiệu tính lại bằng backtest (npm run backtest:day) vào danh sách tín hiệu, có chống trùng theo mã tín hiệu
 * (signalId, giống bot thật): đã có tín hiệu bot thật thì bỏ qua (kể cả tín hiệu bot đã loại ở cùng nến và khung), đã có
 * tín hiệu bổ sung thì chỉ cập nhật khi tiến triển hơn (vd: lần trước còn mở, nay đã chạm TP1).
 * Có Postgres thì ghi vào Postgres (bot đang chạy tự nạp ở lần đồng bộ kế tiếp, mặc định trong vòng 30 phút), không có thì ghi vào file JSON.
 * @param {Array<object>} list - Bản ghi cùng cấu trúc recordSignal, origin = 'backtest'
 * @returns {Promise<{added: number, updated: number, unchanged: number, live: number}>}
 */
async function backfillSignals(list) {
  const counts = { added: 0, updated: 0, unchanged: 0, live: 0 };
  const decide = (existing, rec) => {
    if (!existing) return 'added';
    if (existing.origin !== 'backtest') return 'live';
    return compareProgress(rec, existing) > 0 ? 'updated' : 'unchanged';
  };
  // Cập nhật bản ghi mã cũ thì giữ mã đó để không thành hai dòng
  const rowFor = (rec, existing) => (existing ? { ...rec, id: existing.id } : rec);

  if (dbEnabled()) {
    await withTransaction(async (client) => {
      const ids = list.flatMap((r) => [r.id, legacySignalId(r)]);
      const { rows } = await client.query('SELECT data FROM signals WHERE id = ANY($1) FOR UPDATE', [ids]);
      const byId = new Map(rows.map((r) => [r.data.id, r.data]));
      for (const rec of list) {
        const existing = findSameSignal(byId, rec);
        const result = decide(existing, rec);
        counts[result]++;
        if (result === 'added' || result === 'updated') {
          const row = rowFor(rec, existing);
          await upsertSignal(client, row);
          byId.set(row.id, row);
        }
      }
    });
    return counts;
  }

  load();
  const byId = new Map(records.map((r) => [r.id, r]));
  for (const rec of list) {
    const existing = findSameSignal(byId, rec);
    const result = decide(existing, rec);
    counts[result]++;
    if (result === 'added' || result === 'updated') {
      const row = rowFor(rec, existing);
      if (existing) records[records.indexOf(existing)] = row;
      else records.push(row);
      byId.set(row.id, row);
    }
  }
  if (counts.added + counts.updated > 0) {
    records.sort((a, b) => Date.parse(a.candleTime) - Date.parse(b.candleTime));
    writeJson(CONFIG.signalDbPath, records);
  }
  return counts;
}

/**
 * Chờ lưu xong các thay đổi vào Postgres (dùng trước khi tắt bot)
 */
function flushSignals() {
  return pendingIds.size > 0 ? persistToDb() : dbQueue;
}

// Lý do bot không gửi một tín hiệu (rejectReason), theo thứ tự bộ lọc
const REJECT_REASONS = {
  trend: 'Ngược xu hướng ngày',
  score: 'Dưới ngưỡng điểm',
  cooldown: 'Trong cooldown',
  news: 'Trùng giờ ra tin',
  ai: 'AI từ chối',
};

// Lý do của tín hiệu không gửi; bản ghi cũ chưa có rejectReason là tín hiệu bị AI từ chối
function rejectReasonOf(rec) {
  return rec.sent ? null : rec.rejectReason || 'ai';
}

/**
 * Ghi nhận một tín hiệu vừa phát, hoặc bị loại (dưới ngưỡng điểm, cooldown, giờ ra tin, AI từ chối), để theo dõi kết quả
 * TP1/SL
 * @param {object} signal - Tín hiệu đã chấm điểm (có symbol, displayName, timeframe, aiReview)
 * @param {object} meta - { candleTime, sent: đã qua mọi bộ lọc và gửi đi, delivered: Telegram gửi thành công,
 *   source: nguồn dữ liệu nến, rejectReason: khóa của REJECT_REASONS khi không gửi, rejectDetail: chi tiết lý do }
 * @returns {object|null} Bản ghi vừa thêm vào dashboard, hoặc bản ghi cũ vừa chuyển từ bị loại sang đã gửi;
 *   null nếu bot đã ghi nhận tín hiệu này (cùng nến, khung, chiều)
 */
function recordSignal(signal, { candleTime, sent, delivered, source, rejectReason = null, rejectDetail = null }) {
  load();
  const timeframe = signal.timeframe || CONFIG.timeframe;
  const signalTime = new Date(candleTime).toISOString();
  const ai = signal.aiReview;
  const sameCandle = (r) => r.symbol === signal.symbol && r.action === signal.action && r.candleTime === signalTime &&
    (r.timeframe || CONFIG.timeframe) === timeframe && (r.lane || null) === (signal.lane || null);
  // Bot đã ghi nhận đúng nến, khung, chiều này (vd khởi động lại bot thì nến gần nhất được phân tích lại)
  const same = records.find((r) => r.origin !== 'backtest' && sameCandle(r));
  if (same) {
    if (!sent || same.sent) return null;
    // Lần phân tích trước bị loại (vd AI từ chối), nay được duyệt và gửi đi: cập nhật để thống kê tính đúng là đã gửi
    Object.assign(same, {
      sent: true,
      delivered: Boolean(delivered),
      aiMode: ai ? ai.mode : null,
      aiConfidence: ai ? ai.confidence : null,
      rejectReason: null,
      rejectDetail: null,
    });
    save([same], true);
    return same;
  }

  // Tín hiệu bổ sung từ backtest cùng nến được thay bằng tín hiệu bot thật, giữ mã của bản ghi đó (bản ghi cũ có mã
  // không gồm khung) để Postgres ghi đè đúng dòng
  const backfilled = records.find((r) => r.origin === 'backtest' && sameCandle(r));
  if (backfilled) records.splice(records.indexOf(backfilled), 1);

  const rec = {
    id: backfilled ? backfilled.id : signalId(signal.symbol, signal.action, candleTime, timeframe, signal.lane),
    symbol: signal.symbol,
    displayName: signal.displayName || signal.symbol,
    strategy: primaryStrategyName(signal.strategy),
    alliedStrategies: (signal.alliedStrategies || []).map(primaryStrategyName),
    // Luồng riêng của chiến lược independent (cooldown riêng), null: luồng chung
    lane: signal.lane || null,
    action: signal.action,
    entry: signal.entry,
    stopLoss: signal.stopLoss,
    // SL đuổi theo giá: stopLoss là SL hiện tại, initialStopLoss là SL lúc vào lệnh (1R), bestPrice là giá tốt nhất từ lúc
    // vào lệnh, notifiedStopLoss là SL đã báo qua Telegram gần nhất
    ...(signal.trailDistance ? {
      initialStopLoss: signal.stopLoss,
      trailDistance: signal.trailDistance,
      bestPrice: signal.entry,
      notifiedStopLoss: signal.stopLoss,
    } : {}),
    takeProfit: signal.takeProfit,
    takeProfit2: signal.takeProfit2 || null,
    score: signal.score ?? null,
    candleTime: signalTime,
    timeframe,
    source: source || null,
    sent,
    delivered: Boolean(delivered),
    aiMode: ai ? ai.mode : null,
    aiConfidence: ai ? ai.confidence : null,
    rejectReason: sent ? null : rejectReason || 'ai',
    rejectDetail: sent ? null : rejectDetail,
    status: 'OPEN',
    barsHeld: 0,
    lastCheckedTime: signalTime,
    lastPrice: signal.entry,
    exitPrice: null,
    closedTime: null,
  };
  records.push(rec);
  // Tín hiệu bị loại chỉ để thống kê: lưu gộp ở lần đồng bộ định kỳ
  save([rec], isLiveSent(rec));
  return rec;
}

function hasOpenSignals(symbol) {
  return load().some((rec) => rec.symbol === symbol && rec.status === 'OPEN');
}

function closeTrade(rec, status, exitPrice, closedTime) {
  rec.status = status;
  rec.exitPrice = exitPrice;
  rec.closedTime = new Date(closedTime).toISOString();
  const r = rMultiple(rec, exitPrice);
  console.log(`📒 [SignalTracker] ${rec.displayName} ${rec.action} (${rec.strategy} ${rec.timeframe || CONFIG.timeframe}) đóng lệnh: ${status} | ${r >= 0 ? '+' : ''}${r.toFixed(2)}R`);
}

// Giá tạm tính của lệnh đang mở; không ghi đè bằng giá cũ hơn (vd: nến khung lớn đóng sau khi đã có giá của nến khung nhỏ)
function setPrice(rec, price, at) {
  if (Date.parse(rec.priceTime) > at) return;
  rec.lastPrice = price;
  rec.priceTime = new Date(at).toISOString();
}

// Chạm TP1/SL thì đóng lệnh ngay tại mức đó (cùng nến chạm cả hai tính SL), không thì cập nhật giá tạm tính
function checkFiner(rec, candle, closedAt) {
  const hit = checkCandleHit(rec, candle);
  if (hit) closeTrade(rec, hit, hitPrice(rec, hit), candle.date);
  else setPrice(rec, candle.close, closedAt);
}

/**
 * Dời SL đuổi theo giá sau một nến đã đóng (lệnh còn mở): giá đóng cửa đã vượt SL mới thì đóng lệnh ở giá đóng cửa.
 * SL dời thêm từ TRAIL_NOTIFY_STEP_R trở lên so với lần báo trước (lệnh bot thật đã gửi) thì thêm vào `moves` để báo Telegram
 */
function applyTrailing(rec, candle, moveStop, moves) {
  const before = rec.stopLoss;
  if (trailStop(rec, candle, moveStop)) {
    closeTrade(rec, 'TSL', candle.close, candle.date);
    return;
  }
  if (rec.stopLoss === before) return;
  const risk = Math.abs(rec.entry - rec.initialStopLoss);
  const notified = rec.notifiedStopLoss ?? rec.initialStopLoss;
  if (rec.sent && rec.origin !== 'backtest' && Math.abs(rec.stopLoss - notified) >= TRAIL_NOTIFY_STEP_R * risk) {
    moves.push({ rec: { ...rec }, previousStopLoss: notified });
    rec.notifiedStopLoss = rec.stopLoss;
  }
}

/**
 * Cập nhật các lệnh đang mở của một tài sản theo các nến đã đóng mới (chạm TP1 / SL / hết hạn)
 * Nguồn chính (MARKET_DATA_SOURCE) luôn được dùng để chấm, kể cả cho lệnh phát lúc đang dùng nguồn dự phòng,
 * vì người dùng đặt lệnh theo giá thật của tài sản. Nến từ nguồn dự phòng (vd: Binance PAXG thay cho OANDA XAU)
 * lệch giá vài đô nên chỉ dùng cho lệnh cùng luồng giá; lệnh khác nguồn chờ nguồn chính có lại, trừ khi
 * nguồn gốc mất liên tục quá thời gian theo dõi (vd: đã đổi TRADINGVIEW_SYMBOL) để lệnh không bị treo mãi.
 *
 * Với `finer` (khung nhỏ nhất bot đang quét), các nến này còn dùng để chấm sớm lệnh của khung lớn hơn, và nến đang chạy
 * (`forming`) dùng cho mọi lệnh: lệnh đóng ngay khi giá chạm TP1/SL thay vì chờ nến khung của lệnh đóng, giá tạm tính
 * cập nhật mỗi lượt quét. Số nến theo dõi và hết hạn vẫn tính theo nến khung của lệnh như backtest.
 * @param {string} symbol
 * @param {Array<object>} candles - Chỉ gồm các nến đã đóng, cũ nhất -> mới nhất
 * @param {object} [feed] - { source: marketData.source, isFallback: nến từ nguồn dự phòng, timeframe: khung của các nến, now,
 *   finer: dùng các nến này cho cả lệnh khung lớn hơn, forming: nến đang chạy (chưa đóng) }
 * @returns {Array<{rec: object, previousStopLoss: number}>} Lệnh vừa dời SL đuổi theo giá đủ xa để báo Telegram
 *   (rec là bản sao lúc dời SL)
 */
function updateOpenSignals(symbol, candles, { source, isFallback = true, timeframe = CONFIG.timeframe, now = Date.now(), finer = false, forming = null } = {}) {
  load();
  const changed = new Set();
  const moves = [];
  const tfMs = timeframeToMs(timeframe);
  const open = new Set();

  for (const rec of records) {
    if (rec.symbol !== symbol || rec.status !== 'OPEN') continue;
    open.add(rec);
    const recTf = rec.timeframe || CONFIG.timeframe;
    const recTfMs = timeframeToMs(recTf);
    if (recTf !== timeframe) {
      if (finer && recTfMs > tfMs) checkFinerCandles(rec, candles, forming, { source, isFallback, tfMs, recTfMs, now }, changed, moves);
      continue;
    }
    if (isFallback && rec.source && source && feedKey(rec.source) !== feedKey(source)) {
      // Tính từ lúc bắt đầu mất nguồn (không phải lần cập nhật cuối) để khoảng nghỉ cuối tuần không bị tính là mất nguồn
      if (!rec.feedMissingSince) {
        rec.feedMissingSince = new Date(now).toISOString();
        changed.add(rec);
      }
      const horizonMs = CONFIG.signalTrackHorizonBars * timeframeToMs(rec.timeframe || CONFIG.timeframe);
      if (now - Date.parse(rec.feedMissingSince) <= horizonMs) continue;
    } else if (rec.feedMissingSince) {
      delete rec.feedMissingSince;
      changed.add(rec);
    }
    const checkedUntil = new Date(rec.lastCheckedTime).getTime();

    for (const candle of candles) {
      const time = new Date(candle.date).getTime();
      if (time <= checkedUntil) continue;

      rec.barsHeld++;
      rec.lastCheckedTime = new Date(time).toISOString();
      setPrice(rec, candle.close, time + tfMs);
      changed.add(rec);

      // Lệnh có SL đuổi theo giá: nến đã được chấm (một phần) bằng nến khung nhỏ thì không chấm lại bằng nến khung của lệnh,
      // vì đáy/đỉnh của nến lớn có thể xảy ra trước lúc SL được dời. Chưa có nến khung nhỏ (vd: bot vừa chạy lại, mất nguồn)
      // thì chấm bằng nến khung của lệnh và dời SL khi nến đóng như backtest
      const fineCovered = rec.trailDistance && (Date.parse(rec.fineCheckedUntil) || 0) > time;
      const hit = fineCovered ? null : checkCandleHit(rec, candle);
      if (hit) {
        closeTrade(rec, hit, hitPrice(rec, hit), time);
        break;
      }
      if (rec.trailDistance && !fineCovered) {
        applyTrailing(rec, candle, true, moves);
        rec.fineCheckedUntil = new Date(time + tfMs).toISOString();
        if (rec.status !== 'OPEN') break;
      }
      if (rec.barsHeld >= CONFIG.signalTrackHorizonBars) {
        closeTrade(rec, 'EXPIRED', candle.close, time);
        break;
      }
    }

    // Nến đang chạy: lệnh cùng khung được kiểm tra luôn, không chờ nến đóng
    if (finer && forming && rec.status === 'OPEN' && new Date(forming.date).getTime() >= Date.parse(rec.lastCheckedTime) + tfMs) {
      checkFiner(rec, forming, now);
      changed.add(rec);
    }
  }

  // Ghi Postgres ngay khi lệnh đã gửi vừa đóng hoặc SL vừa báo Telegram (để khởi động lại bot trên máy mất file JSON
  // không báo lại lần dời SL đó); còn lại lưu gộp ở lần đồng bộ định kỳ
  const urgent = moves.length > 0 || [...open].some((rec) => rec.status !== 'OPEN' && isLiveSent(rec));
  if (changed.size > 0) save(changed, urgent);
  else pullIfDue();
  return moves;
}

/**
 * Chấm sớm một lệnh khung lớn bằng nến khung nhỏ hơn (đã đóng và đang chạy) từ chỗ chưa kiểm tra: sau phần đã chấm bằng
 * nến khung của lệnh (lastCheckedTime) và phần đã chấm bằng nến khung nhỏ trước đó (fineCheckedUntil).
 * Lệnh có SL đuổi theo giá chấm liên tục bằng nến khung nhỏ từ lúc vào lệnh (không chờ nến khung của lệnh) và dời SL
 * khi mỗi nến 15m đóng
 */
function checkFinerCandles(rec, candles, forming, { source, isFallback, tfMs, recTfMs, now }, changed, moves) {
  // Chỉ dùng nến cùng luồng giá với lệnh; mất nguồn chính thì để phần chấm theo khung của lệnh xử lý như trước
  if (isFallback && rec.source && source && feedKey(rec.source) !== feedKey(source)) return;
  const from = rec.trailDistance
    ? Date.parse(rec.fineCheckedUntil) || Date.parse(rec.candleTime) + recTfMs
    : Math.max(Date.parse(rec.lastCheckedTime) + recTfMs, Date.parse(rec.fineCheckedUntil) || 0);
  for (const candle of candles) {
    const time = new Date(candle.date).getTime();
    if (time < from) continue;
    rec.fineCheckedUntil = new Date(time + tfMs).toISOString();
    checkFiner(rec, candle, time + tfMs);
    if (rec.status === 'OPEN' && rec.trailDistance) applyTrailing(rec, candle, (time + tfMs) % TRAIL_UPDATE_MS === 0, moves);
    changed.add(rec);
    if (rec.status !== 'OPEN') return;
  }
  if (forming && new Date(forming.date).getTime() >= Math.max(from, Date.parse(rec.fineCheckedUntil) || 0)) {
    checkFiner(rec, forming, now);
    changed.add(rec);
  }
}

/**
 * Thông tin quy đổi khối lượng của tài sản: Vàng tính theo lot (1 lot = 100 oz), Crypto tính theo coin
 */
function describeAsset(symbol) {
  const { displayName, isCrypto } = resolveSymbolSources(symbol);
  return {
    symbol,
    displayName,
    contractSize: isCrypto ? 1 : 100,
    sizeUnit: isCrypto ? 'coin' : 'lot',
  };
}

/**
 * Danh sách tín hiệu kèm lãi/lỗ (lệnh đang mở tính tạm theo giá đóng cửa nến gần nhất)
 * pnlPerUnit: lãi/lỗ USD cho 1 đơn vị giá (1 oz Vàng / 1 coin)
 */
function withPnl(rec) {
  const exit = rec.status === 'OPEN' ? rec.lastPrice : rec.exitPrice;
  const direction = rec.action === 'BUY' ? 1 : -1;
  const { contractSize, sizeUnit } = describeAsset(rec.symbol);
  return {
    ...rec,
    r: rMultiple(rec, exit),
    pnlPerUnit: (exit - rec.entry) * direction,
    contractSize,
    sizeUnit,
  };
}

function listSignals() {
  pullIfDue();
  return load().map(withPnl);
}

module.exports = {
  initSignalStore,
  loadStoredSignals,
  backfillSignals,
  flushSignals,
  REJECT_REASONS,
  rejectReasonOf,
  signalId,
  recordSignal,
  hasOpenSignals,
  updateOpenSignals,
  listSignals,
  describeAsset,
  feedKey,
};
