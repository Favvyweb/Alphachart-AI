// Vercel / Node.js Serverless API Endpoint: /api/auth/sync
// Persists Gmail logins AND unifies all user state (favorites, chart settings, alerts, targets, preferences)
// across mobile and web via PostgreSQL.

const { getDatabaseUrl, updateSubscriptionPairsByEmail } = require('../alerts/_config');

global._userAppStateMemory = global._userAppStateMemory || new Map();

function normalizeFavoritesList(list) {
  if (!Array.isArray(list)) return ['BTC'];
  const seen = new Set();
  const cleaned = [];
  for (const raw of list) {
    const sym = String(raw || '')
      .toUpperCase()
      .replace(/\.P$/i, '')
      .replace(/[\s\-_/.]/g, '')
      .replace(/USDT$/i, '')
      .replace(/USD$/i, '')
      .trim();
    if (sym && !seen.has(sym)) {
      seen.add(sym);
      cleaned.push(sym);
    }
  }
  if (!cleaned.includes('BTC')) {
    cleaned.unshift('BTC');
  } else if (cleaned[0] !== 'BTC') {
    const idx = cleaned.indexOf('BTC');
    cleaned.splice(idx, 1);
    cleaned.unshift('BTC');
  }
  return cleaned.slice(0, 7);
}

function mergeTimestampedSection(existingSec, incomingSec, transformFn) {
  if (!incomingSec || typeof incomingSec !== 'object') return existingSec || null;
  if (!existingSec || typeof existingSec !== 'object') {
    return transformFn ? transformFn(incomingSec) : incomingSec;
  }
  const exTs = Number(existingSec.updatedAt || 0);
  const inTs = Number(incomingSec.updatedAt || 0);
  if (inTs >= exTs) {
    return transformFn ? transformFn(incomingSec) : incomingSec;
  }
  return existingSec;
}

function mergeSignalHistory(existingArr, incomingArr) {
  const combined = [
    ...(Array.isArray(incomingArr) ? incomingArr : []),
    ...(Array.isArray(existingArr) ? existingArr : [])
  ];
  const map = new Map();
  for (const item of combined) {
    if (!item || typeof item !== 'object') continue;
    const key = item.dedupeKey || `${item.pair || ''}_${item.type || ''}_${item.candleTime || item.time || item.id || ''}`;
    if (!key) continue;
    if (!map.has(key)) {
      map.set(key, item);
    }
  }
  return Array.from(map.values())
    .sort((a, b) => Number(b.timestamp || b.time || 0) - Number(a.timestamp || a.time || 0))
    .slice(0, 50);
}

function mergeUniqueStrings(existingArr, incomingArr, limit = 300) {
  const set = new Set();
  const out = [];
  for (const arr of [existingArr, incomingArr]) {
    if (!Array.isArray(arr)) continue;
    for (const v of arr) {
      const s = String(v || '');
      if (s && !set.has(s)) {
        set.add(s);
        out.push(s);
      }
    }
  }
  return out.length > limit ? out.slice(out.length - limit) : out;
}

function mergeUniqueNumbers(existingArr, incomingArr, limit = 500) {
  const set = new Set();
  for (const arr of [existingArr, incomingArr]) {
    if (!Array.isArray(arr)) continue;
    for (const v of arr) {
      const n = Number(v);
      if (!isNaN(n) && n > 0) set.add(n);
    }
  }
  const out = Array.from(set);
  return out.length > limit ? out.slice(out.length - limit) : out;
}

function mergeUserState(existing, patch) {
  const base = (existing && typeof existing === 'object') ? { ...existing } : {};
  if (!patch || typeof patch !== 'object') return base;

  const prevFavTs = Number(base.favorites && base.favorites.updatedAt || 0);

  if (patch.favorites) {
    base.favorites = mergeTimestampedSection(base.favorites, patch.favorites, (sec) => ({
      value: normalizeFavoritesList(sec.value),
      updatedAt: Number(sec.updatedAt || Date.now())
    }));
  }

  if (patch.chart_config) {
    base.chart_config = mergeTimestampedSection(base.chart_config, patch.chart_config);
  }
  if (patch.monthly_result) {
    base.monthly_result = mergeTimestampedSection(base.monthly_result, patch.monthly_result);
  }
  if (patch.journal_targets) {
    base.journal_targets = mergeTimestampedSection(base.journal_targets, patch.journal_targets);
  }
  if (patch.alerts_config) {
    base.alerts_config = mergeTimestampedSection(base.alerts_config, patch.alerts_config);
  }
  if (patch.active_tab) {
    base.active_tab = mergeTimestampedSection(base.active_tab, patch.active_tab);
  }
  if (Array.isArray(patch.signal_history)) {
    base.signal_history = mergeSignalHistory(base.signal_history, patch.signal_history);
  }
  if (Array.isArray(patch.notified_events)) {
    base.notified_events = mergeUniqueStrings(base.notified_events, patch.notified_events, 300);
  }
  if (Array.isArray(patch.deleted_trade_ids)) {
    base.deleted_trade_ids = mergeUniqueNumbers(base.deleted_trade_ids, patch.deleted_trade_ids, 500);
  }

  const nextFavTs = Number(base.favorites && base.favorites.updatedAt || 0);
  base._favoritesChanged = Boolean(patch.favorites && nextFavTs >= prevFavTs && nextFavTs > 0);
  return base;
}

async function openPgClient() {
  const dbUrl = getDatabaseUrl();
  if (!dbUrl) return null;

  let Client;
  try {
    const pg = require('pg');
    Client = pg.Client;
  } catch (err) {
    const neon = require('@neondatabase/serverless');
    Client = neon.Client;
  }

  const client = new Client({
    connectionString: dbUrl,
    ssl: { rejectUnauthorized: false }
  });
  await client.connect();
  return client;
}

async function ensureTables(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      display_name VARCHAR(150),
      subscription_tier VARCHAR(50) DEFAULT 'PRO_TRIAL',
      login_count INT DEFAULT 1,
      device_platform VARCHAR(100),
      pwa_installed BOOLEAN DEFAULT FALSE,
      user_agent TEXT,
      ip_address VARCHAR(100),
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      last_login_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS user_sessions (
      id SERIAL PRIMARY KEY,
      user_id INT,
      email VARCHAR(255),
      device_type VARCHAR(100),
      platform VARCHAR(50),
      ip_address VARCHAR(100),
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS user_app_state (
      email VARCHAR(255) PRIMARY KEY,
      state JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  let client = null;

  try {
    // GET /api/auth/sync?email=user@example.com -> Pull unified user state
    if (req.method === 'GET') {
      const email = (req.query.email || '').trim().toLowerCase();
      if (!email || !email.includes('@')) {
        return res.status(400).json({ error: 'Valid email address required.' });
      }

      client = await openPgClient();
      if (client) {
        await ensureTables(client);
        const stateRes = await client.query(
          `SELECT state, updated_at FROM user_app_state WHERE email = $1`,
          [email]
        );
        const row = stateRes.rows && stateRes.rows[0];
        const rawState = row ? (typeof row.state === 'string' ? JSON.parse(row.state) : row.state) : {};
        return res.status(200).json({
          success: true,
          state: rawState || {},
          updatedAt: row ? row.updated_at : null
        });
      } else {
        const mem = global._userAppStateMemory.get(email) || {};
        return res.status(200).json({
          success: true,
          state: mem,
          localFallback: true
        });
      }
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method Not Allowed. Use GET or POST.' });
    }

    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch (err) { }
    }

    const {
      email,
      display_name,
      device_platform,
      pwa_installed,
      user_agent,
      state_patch,
      sync_only
    } = body || {};

    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'Invalid email address provided.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const username = cleanEmail.split('@')[0];
    const derivedName = display_name || username.charAt(0).toUpperCase() + username.slice(1);
    const platform = device_platform || 'Web/Mobile';
    const isPwa = Boolean(pwa_installed);
    const ua = user_agent || req.headers['user-agent'] || 'Unknown';
    const ip = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '127.0.0.1';

    client = await openPgClient();

    if (client) {
      await ensureTables(client);

      let user = null;
      if (!sync_only) {
        const upsertQuery = `
          INSERT INTO users (
            email, display_name, device_platform, pwa_installed, user_agent, ip_address, login_count, last_login_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, 1, CURRENT_TIMESTAMP)
          ON CONFLICT (email) DO UPDATE SET
            login_count = users.login_count + 1,
            last_login_at = CURRENT_TIMESTAMP,
            device_platform = EXCLUDED.device_platform,
            pwa_installed = EXCLUDED.pwa_installed,
            ip_address = EXCLUDED.ip_address
          RETURNING id, email, display_name, login_count, subscription_tier, created_at;
        `;
        const userResult = await client.query(upsertQuery, [cleanEmail, derivedName, platform, isPwa, ua, ip]);
        user = userResult.rows[0];

        try {
          await client.query(
            `INSERT INTO user_sessions (user_id, email, device_type, platform, ip_address) VALUES ($1, $2, $3, $4, $5)`,
            [user.id, cleanEmail, platform, ua.includes('Mobile') ? 'Mobile' : 'Desktop', ip]
          );
        } catch (e) {
          console.warn('Session logging warning:', e);
        }
      }

      // Fetch and merge unified app state
      const curStateRes = await client.query(
        `SELECT state FROM user_app_state WHERE email = $1`,
        [cleanEmail]
      );
      const existingState = (curStateRes.rows && curStateRes.rows[0])
        ? (typeof curStateRes.rows[0].state === 'string' ? JSON.parse(curStateRes.rows[0].state) : curStateRes.rows[0].state)
        : {};

      const merged = mergeUserState(existingState, state_patch);
      const favChanged = merged._favoritesChanged;
      delete merged._favoritesChanged;

      if (state_patch && typeof state_patch === 'object') {
        await client.query(`
          INSERT INTO user_app_state (email, state, updated_at)
          VALUES ($1, $2, CURRENT_TIMESTAMP)
          ON CONFLICT (email) DO UPDATE SET
            state = EXCLUDED.state,
            updated_at = CURRENT_TIMESTAMP;
        `, [cleanEmail, JSON.stringify(merged)]);
      }

      // Propagate updated favorites to ALL push subscriptions registered by this user (mobile + web)
      if (favChanged && merged.favorites && Array.isArray(merged.favorites.value)) {
        await updateSubscriptionPairsByEmail(cleanEmail, merged.favorites.value).catch(() => { });
      }

      return res.status(200).json({
        success: true,
        message: 'User synchronized with PostgreSQL database successfully.',
        state: merged,
        user: user ? {
          id: user.id,
          email: user.email,
          displayName: user.display_name,
          loginCount: user.login_count,
          tier: user.subscription_tier,
          memberSince: user.created_at
        } : undefined
      });
    } else {
      // Local fallback mode when DATABASE_URL is not set
      const existing = global._userAppStateMemory.get(cleanEmail) || {};
      const merged = mergeUserState(existing, state_patch);
      const favChanged = merged._favoritesChanged;
      delete merged._favoritesChanged;

      if (state_patch && typeof state_patch === 'object') {
        global._userAppStateMemory.set(cleanEmail, merged);
      }
      if (favChanged && merged.favorites && Array.isArray(merged.favorites.value)) {
        await updateSubscriptionPairsByEmail(cleanEmail, merged.favorites.value).catch(() => { });
      }

      return res.status(200).json({
        success: true,
        message: 'User synchronized in local fallback mode.',
        state: merged,
        user: !sync_only ? {
          email: cleanEmail,
          displayName: derivedName,
          platform: platform,
          pwaInstalled: isPwa
        } : undefined
      });
    }
  } catch (error) {
    console.error('PostgreSQL Sync Error:', error);
    return res.status(500).json({
      error: 'Failed to synchronize with PostgreSQL database.',
      details: error.message
    });
  } finally {
    if (client) {
      await client.end().catch(() => { });
    }
  }
};
