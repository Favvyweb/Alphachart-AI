// Serverless 24/7 Cloud Background Monitor: /api/alerts/cron
// Monitors Binance markets continuously, detects confirmed BUY, SELL, TP1, TP2, and SL signals on candle close,
// and sends native Web Push notifications directly to users' phones even when the app is completely closed.

const { webpush, getSubscriptions, removeSubscription, hasSentEvent, markSentEvent } = require('./_config');

// Deduplication map to ensure each candle's signal is notified exactly ONCE
global._sentSignalKeys = global._sentSignalKeys || new Set();

function toFuturesSymbol(baseSymbol) {
  if (baseSymbol === 'PEPE') return '1000PEPEUSDT';
  if (baseSymbol === 'BONK') return '1000BONKUSDT';
  if (baseSymbol === 'FLOKI') return '1000FLOKIUSDT';
  if (baseSymbol === 'SHIB') return 'SHIB1000USDT';
  if (baseSymbol === 'LUNC') return '1000LUNCUSDT';
  if (baseSymbol === 'XEC') return '1000XECUSDT';
  if (baseSymbol === 'RATS') return '1000RATSUSDT';
  if (baseSymbol === 'SATS') return '10000SATSUSDT';
  if (baseSymbol === 'CAT') return '1000000CATUSDT';
  return `${baseSymbol}USDT`;
}

function formatPrice(price) {
  const p = Number(price || 0);
  if (p >= 1000) return p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(2);
  if (p >= 0.01) return p.toFixed(4);
  if (p >= 0.0001) return p.toFixed(6);
  return p.toFixed(8);
}

async function fetchCandlesForSymbol(symbol, interval = '5m', limit = 100) {
  const baseSymbol = symbol.replace(/[\s\-_/.]/g, '').replace(/USDT$/i, '').replace(/USD$/i, '').toUpperCase();
  const futSym = toFuturesSymbol(baseSymbol);
  const bybitIntv = (interval === '60' || interval === '1h') ? '60' : ((interval === '15' || interval === '15m') ? '15' : '5');

  // 1. Try Bybit Linear Futures (prioritized)
  for (const host of ['https://api.bytick.com', 'https://api.bybit.com']) {
    try {
      const bUrl = `${host}/v5/market/kline?category=linear&symbol=${futSym}&interval=${bybitIntv}&limit=${limit}`;
      const res = await fetch(bUrl);
      if (res.ok) {
        const raw = await res.json();
        if (raw && raw.result && Array.isArray(raw.result.list) && raw.result.list.length >= 10) {
          return raw.result.list.map(k => ({
            time: Math.floor(parseInt(k[0], 10) / 1000),
            open: parseFloat(k[1]),
            high: parseFloat(k[2]),
            low: parseFloat(k[3]),
            close: parseFloat(k[4]),
            volume: parseFloat(k[5] || 0)
          })).reverse();
        }
      }
    } catch (e) { }
  }

  // 2. Try Binance USDⓈ-M Futures (fapi)
  for (const bSym of Array.from(new Set([futSym, `${baseSymbol}USDT`]))) {
    try {
      const fUrl = `https://fapi.binance.com/fapi/v1/klines?symbol=${bSym}&interval=${interval}&limit=${limit}`;
      const res = await fetch(fUrl);
      if (res.ok) {
        const raw = await res.json();
        if (Array.isArray(raw) && raw.length >= 10) {
          return raw.map(k => ({
            time: Math.floor(k[0] / 1000),
            open: parseFloat(k[1]),
            high: parseFloat(k[2]),
            low: parseFloat(k[3]),
            close: parseFloat(k[4]),
            volume: parseFloat(k[5] || 0)
          }));
        }
      }
    } catch (e) { }
  }

  // 3. Try Binance Spot
  try {
    const sUrl = `https://data-api.binance.vision/api/v3/klines?symbol=${baseSymbol}USDT&interval=${interval}&limit=${limit}`;
    const res = await fetch(sUrl);
    if (res.ok) {
      const raw = await res.json();
      if (Array.isArray(raw) && raw.length >= 10) {
        return raw.map(k => ({
          time: Math.floor(k[0] / 1000),
          open: parseFloat(k[1]),
          high: parseFloat(k[2]),
          low: parseFloat(k[3]),
          close: parseFloat(k[4]),
          volume: parseFloat(k[5] || 0)
        }));
      }
    }
  } catch (e) { }

  // 4. Try Gate.io Futures + Spot
  for (const gUrl of [
    `https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=${baseSymbol}_USDT&interval=${interval}&limit=${limit}`,
    `https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${baseSymbol}_USDT&interval=${interval}&limit=${limit}`
  ]) {
    try {
      const res = await fetch(gUrl);
      if (res.ok) {
        const raw = await res.json();
        if (Array.isArray(raw) && raw.length >= 10) {
          return raw.map(k => {
            if (typeof k === 'object' && !Array.isArray(k)) {
              return {
                time: parseInt(k.t, 10),
                open: parseFloat(k.o),
                high: parseFloat(k.h),
                low: parseFloat(k.l),
                close: parseFloat(k.c),
                volume: parseFloat(k.v || 0)
              };
            }
            return {
              time: parseInt(k[0], 10),
              open: parseFloat(k[5]),
              high: parseFloat(k[3]),
              low: parseFloat(k[4]),
              close: parseFloat(k[2]),
              volume: parseFloat(k[6] || k[1] || 0)
            };
          });
        }
      }
    } catch (e) { }
  }

  return null;
}

function calculateATR(candles, period = 14) {
  const trs = [];
  for (let i = 0; i < candles.length; i++) {
    if (i === 0) {
      trs.push(candles[i].high - candles[i].low);
    } else {
      const hl = candles[i].high - candles[i].low;
      const hc = Math.abs(candles[i].high - candles[i - 1].close);
      const lc = Math.abs(candles[i].low - candles[i - 1].close);
      trs.push(Math.max(hl, hc, lc));
    }
  }
  const atr = [];
  let sum = 0;
  const initialLen = Math.min(period, trs.length);
  for (let i = 0; i < initialLen; i++) {
    sum += trs[i];
    atr.push(sum / (i + 1));
  }
  for (let i = period; i < trs.length; i++) {
    const val = ((atr[i - 1] * (period - 1)) + trs[i]) / period;
    atr.push(val);
  }
  return atr;
}

function evaluateSignals(candles, symbol = 'BTCUSDT') {
  if (!candles || candles.length < 30) return [];
  const atr = calculateATR(candles, 14);
  const mult = 1.6;
  const trend = [];
  const stop = [];
  let currTrend = -1;
  let currStop = candles[0].close + (mult * (atr[0] || 1));

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const a = atr[i] || (c.high - c.low);
    const up = c.low - (mult * a);
    const dn = c.high + (mult * a);

    if (currTrend === 1) {
      if (c.close < currStop) {
        currTrend = -1;
        currStop = dn;
      } else {
        currStop = Math.max(currStop, up);
      }
    } else {
      if (c.close > currStop) {
        currTrend = 1;
        currStop = up;
      } else {
        currStop = Math.min(currStop, dn);
      }
    }
    trend.push(currTrend);
    stop.push(currStop);
  }

  // Precompute 20-period rolling Volume Moving Average
  const volMA = [];
  for (let v = 0; v < candles.length; v++) {
    const vStart = Math.max(0, v - 19);
    let vSum = 0;
    let vCount = 0;
    for (let k = vStart; k <= v; k++) {
      vSum += (candles[k].volume || 0);
      vCount++;
    }
    volMA.push(vCount > 0 ? (vSum / vCount) : 0);
  }

  const cleanSym = (symbol || '').toUpperCase().replace(/[\s\-_/]/g, '');

  const signals = [];
  let activeTrade = null;
  let entryPrice = 0;
  let tp1Hit = false;
  let tp2Hit = false;
  let tp3Hit = false;
  let lastSignalIndex = -999;

  for (let i = 14; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const curDay = Math.floor(cur.time / 86400);
    const prevDay = Math.floor(prev.time / 86400);
    if (curDay !== prevDay) {
      activeTrade = null;
      tp1Hit = false;
      tp2Hit = false;
      tp3Hit = false;
      lastSignalIndex = -999;
    }

    const t = trend[i];
    const pt = trend[i - 1];
    const isFlipBull = (t === 1 && pt === -1);
    const isFlipBear = (t === -1 && pt === 1);

    // Active trade TP / SL milestones (10x Leverage on $10 Margin: TP1 +10%, TP2 +20%, TP3 +30%, SL -5%)
    if (activeTrade === 'BUY') {
      const roeHigh = ((cur.high - entryPrice) / entryPrice) * 1000;
      const roeLow = ((cur.low - entryPrice) / entryPrice) * 1000;
      if (roeHigh >= 10.0 && !tp1Hit) {
        tp1Hit = true;
        signals.push({ type: 'TP1', time: cur.time, price: cur.high, direction: 'BUY' });
      }
      if (roeHigh >= 20.0 && !tp2Hit) {
        tp2Hit = true;
        signals.push({ type: 'TP2', time: cur.time, price: cur.high, direction: 'BUY' });
      }
      if (roeHigh >= 30.0 && !tp3Hit) {
        tp3Hit = true;
        signals.push({ type: 'TP3', time: cur.time, price: cur.high, direction: 'BUY' });
        activeTrade = null;
      }
      if (roeLow <= -5.0 && !tp1Hit) {
        signals.push({ type: 'SL', time: cur.time, price: entryPrice * 0.995, direction: 'BUY' });
        activeTrade = null;
      }
    } else if (activeTrade === 'SELL') {
      const roeHigh = ((entryPrice - cur.low) / entryPrice) * 1000;
      const roeLow = ((entryPrice - cur.high) / entryPrice) * 1000;
      if (roeHigh >= 10.0 && !tp1Hit) {
        tp1Hit = true;
        signals.push({ type: 'TP1', time: cur.time, price: cur.low, direction: 'SELL' });
      }
      if (roeHigh >= 20.0 && !tp2Hit) {
        tp2Hit = true;
        signals.push({ type: 'TP2', time: cur.time, price: cur.low, direction: 'SELL' });
      }
      if (roeHigh >= 30.0 && !tp3Hit) {
        tp3Hit = true;
        signals.push({ type: 'TP3', time: cur.time, price: cur.low, direction: 'SELL' });
        activeTrade = null;
      }
      if (roeLow <= -5.0 && !tp1Hit) {
        signals.push({ type: 'SL', time: cur.time, price: entryPrice * 1.005, direction: 'SELL' });
        activeTrade = null;
      }
    }

    // 100% Deterministic Trend Trader Signals (matches chart & daily signals engine)
    const canBuy = isFlipBull;
    const canSell = isFlipBear;

    if (canBuy && activeTrade !== 'BUY') {
      activeTrade = 'BUY';
      entryPrice = cur.close;
      tp1Hit = false;
      tp2Hit = false;
      tp3Hit = false;
      lastSignalIndex = i;
      signals.push({ type: 'BUY', time: cur.time, price: cur.close });
    } else if (canSell && activeTrade !== 'SELL') {
      activeTrade = 'SELL';
      entryPrice = cur.close;
      tp1Hit = false;
      tp2Hit = false;
      tp3Hit = false;
      lastSignalIndex = i;
      signals.push({ type: 'SELL', time: cur.time, price: cur.close });
    }
  }

  return signals;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const subscriptions = await getSubscriptions();
  if (!subscriptions || subscriptions.length === 0) {
    return res.status(200).json({
      success: true,
      message: 'Cloud monitor ran. No subscriptions registered yet.'
    });
  }

  // Dynamically collect ALL unique favorite coins across active user subscriptions
  const allSubscribedSymbols = new Set();
  for (const sub of subscriptions) {
    const rawPairs = sub.pairs || sub.pair || 'BTC';
    const list = Array.isArray(rawPairs) ? rawPairs : String(rawPairs).split(',');
    for (const item of list) {
      if (!item) continue;
      const clean = item.replace(/[\s\-_/.]/g, '').replace(/USDT$/i, '').replace(/USD$/i, '').toUpperCase();
      if (clean) allSubscribedSymbols.add(clean);
    }
  }

  if (allSubscribedSymbols.size === 0) allSubscribedSymbols.add('BTC');
  const monitoredPairs = Array.from(allSubscribedSymbols).map(s => `${s}USDT`);

  const newTriggers = [];

  for (const sym of monitoredPairs) {
    try {
      const candles = await fetchCandlesForSymbol(sym, '5m', 80);
      if (!candles || candles.length < 30) continue;
      const signals = evaluateSignals(candles, sym);

      // Inspect confirmed closed candles (safely covers last 2 closed candles so no jitter misses an event)
      const lastCandle = candles[candles.length - 2]; // Last closed candle
      if (!lastCandle) continue;

      const checkCutoff = candles[candles.length - 3] ? candles[candles.length - 3].time : lastCandle.time;
      const latestSignals = signals.filter(s => s.time >= checkCutoff);

      for (const sig of latestSignals) {
        const dedupeKey = `${sym}_5m_${sig.time}_${sig.type}`;
        const alreadySent = await hasSentEvent(dedupeKey);
        if (!alreadySent) {
          await markSentEvent(dedupeKey);
          newTriggers.push({
            symbol: sym,
            baseSymbol: sym.replace(/USDT$/i, '').toUpperCase(),
            pairFormatted: sym.replace(/USDT$/i, ' / USDT'),
            ...sig
          });
        }
      }
    } catch (err) {
      console.warn(`[Monitor] Error checking ${sym}:`, err.message);
    }
  }

  // Dispatch Web Push ONLY to subscribers who have this specific coin in their favorites!
  let sentCount = 0;
  for (const trig of newTriggers) {
    const isBuy = trig.type === 'BUY';
    const isSell = trig.type === 'SELL';
    const isTp = trig.type === 'TP1' || trig.type === 'TP2' || trig.type === 'TP3';
    const isSl = trig.type === 'SL';

    let title = '';
    let body = '';

    if (isBuy) {
      title = `🟢 BUY Signal Confirmed! ${trig.pairFormatted}`;
      body = `Entry: $${formatPrice(trig.price)} • TP1: $1.00 (+1%) | TP2: $2.00 (+2%) | TP3: $3.00 (+3%) | SL: -$0.50 (-0.5%) • Live Instant Alert`;
    } else if (isSell) {
      title = `🔴 SELL Signal Confirmed! ${trig.pairFormatted}`;
      body = `Entry: $${formatPrice(trig.price)} • TP1: $1.00 (+1%) | TP2: $2.00 (+2%) | TP3: $3.00 (+3%) | SL: -$0.50 (-0.5%) • Live Instant Alert`;
    } else if (isTp) {
      const tpProfit = trig.type === 'TP3' ? '+$3.00 (+30% ROE)' : (trig.type === 'TP2' ? '+$2.00 (+20% ROE)' : '+$1.00 (+10% ROE)');
      title = `🎯 ${trig.type} Profit Hit! ${trig.pairFormatted}`;
      body = `${trig.type} target reached at $${formatPrice(trig.price)} (${tpProfit})! Profit booked. Click to view chart.`;
    } else if (isSl) {
      title = `🛑 Stop Loss Hit: ${trig.pairFormatted}`;
      body = `Protected exit at $${formatPrice(trig.price)} (-$0.50 • -5% ROE). Trend Trader resetting for next entry.`;
    }

    const payload = JSON.stringify({
      title,
      body,
      tag: `alphachart-${trig.symbol}-${trig.type}-${trig.time}`,
      url: '/#charts',
      signal: trig
    });

    // STRICT FAVORITE FILTER: Only send push alert to subscriptions containing this exact coin!
    const matchingSubs = subscriptions.filter(sub => {
      const rawPairs = sub.pairs || sub.pair || '';
      const list = Array.isArray(rawPairs) ? rawPairs : String(rawPairs).split(',');
      return list.some(item => {
        const clean = item.replace(/[\s\-_/.]/g, '').replace(/USDT$/i, '').replace(/USD$/i, '').toUpperCase();
        return clean === trig.baseSymbol;
      });
    });

    await Promise.all(matchingSubs.map(async (sub) => {
      try {
        await webpush.sendNotification(sub, payload);
        sentCount++;
      } catch (err) {
        if (err.statusCode === 410 || err.statusCode === 404) {
          await removeSubscription(sub.endpoint);
        }
      }
    }));
  }

  return res.status(200).json({
    success: true,
    newTriggersCount: newTriggers.length,
    notificationsSent: sentCount,
    activeSubscribers: subscriptions.length,
    timestamp: new Date().toISOString()
  });
};

