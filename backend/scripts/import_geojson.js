const fs = require('fs');
const { Pool } = require('pg');
const { chain } = require('stream-chain');
const { parser } = require('stream-json');
const { pick } = require('stream-json/filters/Pick');
const { streamArray } = require('stream-json/streamers/StreamArray');

const GEOJSON_PATH = '/Users/conja/Desktop/Classes/Second-Year/Term 1/Hackathon/BCGW_02001F02_1795850715001_11204/FTEN_ROAD_SECTION_LINES_SVW.geojson';
const PROGRESS_FILE = './geom_import_progress.json';

const TABLE = 'public.road_segments';   // schema.table
const ID_COLUMN = 'OBJECTID';           // expected (capitalized) column names
const GEOM_COLUMN = 'GEOM';
const RENAME_TO_UPPERCASE = true;       // rename "geom"/"objectid" to the names above if needed
const SOURCE_SRID = 4326;               // set to 3005 if the GeoJSON is in BC Albers
const WRAP_MULTI = true;                // your column is MultiLineString

const BATCH_SIZE = 200;
const CONCURRENCY = 2;                  // gentle on a small project
const MAX_ATTEMPTS = 5;
const DB_SIZE_LIMIT_MB = 450;           // abort if the database grows past this (free plan limit is 500)
const SIZE_CHECK_EVERY_BATCHES = 25;
const RESUME = true;                    // resume an interrupted run; a finished run starts fresh next time

const ID = `"${ID_COLUMN}"`;
const GEOM = `"${GEOM_COLUMN}"`;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: CONCURRENCY + 1,
  keepAlive: true,
  connectionTimeoutMillis: 15000,
});

pool.on('error', (err) => {
  console.warn('Pool connection error (will reconnect):', err.code || err.message);
});
pool.on('connect', (client) => {
  client.query('SET statement_timeout = 0').catch(() => {});
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isTransient(err) {
  const codes = ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', '57P01', '57P03', '08000', '08003', '08006'];
  return codes.includes(err.code) || /Connection terminated|timeout/i.test(err.message || '');
}

async function withRetry(label, fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isTransient(err) || attempt >= MAX_ATTEMPTS) throw err;
      const wait = attempt * 3000;
      console.warn(`${label} failed (${err.code || err.message}); retry ${attempt}/${MAX_ATTEMPTS - 1} in ${wait / 1000}s...`);
      await sleep(wait);
    }
  }
}

const quoteIdent = (name) => '"' + String(name).replace(/"/g, '""') + '"';

// Makes sure the column exists with the expected capitalized name (renames it if allowed).
async function ensureColumnName(wanted) {
  const [schema, table] = TABLE.split('.');
  const { rows } = await pool.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = $2 AND lower(column_name) = lower($3)`,
    [schema, table, wanted]
  );
  if (!rows.length) throw new Error(`Column ${wanted} not found in ${TABLE}.`);
  const actual = rows[0].column_name;
  if (actual === wanted) return;
  if (!RENAME_TO_UPPERCASE) {
    throw new Error(`Column is named "${actual}" but "${wanted}" is expected. Set RENAME_TO_UPPERCASE = true or rename it yourself.`);
  }
  await pool.query(`ALTER TABLE ${TABLE} RENAME COLUMN ${quoteIdent(actual)} TO ${quoteIdent(wanted)}`);
  console.log(`Renamed column "${actual}" -> "${wanted}".`);
}

const geomExpr = `ST_Force2D(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(s.geojson), ${SOURCE_SRID}), 4326))`;

// Always overwrites GEOM (no COALESCE, no "only if NULL").
const UPDATE_SQL = `
  UPDATE ${TABLE} r
  SET ${GEOM} = ${WRAP_MULTI ? `ST_Multi(${geomExpr})` : geomExpr}
  FROM unnest($1::bigint[], $2::text[]) AS s(objectid, geojson)
  WHERE r.${ID} = s.objectid
`;

async function dbSizeMb() {
  const { rows: [r] } = await pool.query('SELECT pg_database_size(current_database()) AS b');
  return Number(r.b) / (1024 * 1024);
}

function loadCheckpoint() {
  if (!RESUME || !fs.existsSync(PROGRESS_FILE)) return 0;
  try {
    const p = JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8'));
    const size = fs.statSync(GEOJSON_PATH).size;
    if (p.file === GEOJSON_PATH && p.size === size && Number.isFinite(p.processed)) return p.processed;
  } catch (_) { /* ignore a bad progress file */ }
  return 0;
}

function saveCheckpoint(processed) {
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify({
    file: GEOJSON_PATH,
    size: fs.statSync(GEOJSON_PATH).size,
    processed,
  }));
}

async function main() {
  const t0 = Date.now();
  try {
    await ensureColumnName(ID_COLUMN);
    await ensureColumnName(GEOM_COLUMN);
    // Skip this if OBJECTID is already the primary key.
    await pool.query(`CREATE INDEX IF NOT EXISTS road_segments_objectid_idx ON ${TABLE} (${ID})`);

    const startSize = await dbSizeMb();
    console.log(`Database size: ${startSize.toFixed(0)} MB (abort limit ${DB_SIZE_LIMIT_MB} MB).`);
    if (startSize > DB_SIZE_LIMIT_MB) {
      throw new Error('Database is already above the size limit. Free space before running this.');
    }

    const resumeFrom = loadCheckpoint();
    if (resumeFrom > 0) console.log(`Resuming: skipping the first ${resumeFrom} features (already refreshed).`);

    const stream = chain([
      fs.createReadStream(GEOJSON_PATH),
      parser(),
      pick({ filter: 'features' }),
      streamArray(),
    ]);

    let ids = [], geoms = [];
    let read = 0, skippedBad = 0, sent = 0, updated = 0, batchSeq = 0;
    const inflight = new Set();
    let fatal = null;

    // Checkpoint = the highest feature index where every earlier batch has finished.
    const completed = new Map();
    let nextToCommit = 0;
    let checkpoint = resumeFrom;
    const markDone = (seq, endIndex) => {
      completed.set(seq, endIndex);
      while (completed.has(nextToCommit)) {
        checkpoint = completed.get(nextToCommit);
        completed.delete(nextToCommit);
        nextToCommit++;
      }
      saveCheckpoint(checkpoint);
    };

    const dispatch = async (params, seq, endIndex) => {
      while (inflight.size >= CONCURRENCY) await Promise.race(inflight);
      if (fatal) throw fatal;
      const p = withRetry('UPDATE batch', () => pool.query(UPDATE_SQL, params))
        .then((res) => { updated += res.rowCount; markDone(seq, endIndex); })
        .catch((err) => { fatal = fatal || err; })
        .finally(() => inflight.delete(p));
      inflight.add(p);
    };

    const flush = async () => {
      if (!ids.length) return;
      const seq = batchSeq++;
      const params = [ids, geoms];
      sent += ids.length;
      ids = []; geoms = [];

      if (seq > 0 && seq % SIZE_CHECK_EVERY_BATCHES === 0) {
        const size = await dbSizeMb();
        if (size > DB_SIZE_LIMIT_MB) {
          throw new Error(`Database size ${size.toFixed(0)} MB passed the ${DB_SIZE_LIMIT_MB} MB limit. Stopping to protect the project; rerun later to resume.`);
        }
      }
      await dispatch(params, seq, read);
    };

    for await (const { value: feature } of stream) {
      if (fatal) throw fatal;
      read++;
      if (read <= resumeFrom) continue;

      const props = feature.properties || {};
      const rawId = props.OBJECTID ?? props.objectid;
      const id = Number(rawId);
      if (rawId == null || !Number.isFinite(id) || !feature.geometry) { skippedBad++; continue; }

      ids.push(id);
      geoms.push(JSON.stringify(feature.geometry));

      if (ids.length >= BATCH_SIZE) await flush();
      if (read % 20000 === 0) console.log(`Read ${read} features, sent ${sent}, updated ${updated}...`);
    }
    await flush();
    await Promise.all(inflight);
    if (fatal) throw fatal;

    const { rows: [t] } = await pool.query(
      `SELECT count(*) AS total, count(*) FILTER (WHERE ${GEOM} IS NULL) AS missing_geom FROM ${TABLE}`
    );
    console.log('--- Done ---');
    console.log(`Features read: ${read}, skipped (no id/geometry): ${skippedBad}`);
    console.log(`Features sent: ${sent}, rows updated: ${updated}, features with no matching row: ${sent - updated}`);
    console.log(`Table rows: ${t.total}, still missing ${GEOM_COLUMN}: ${t.missing_geom}`);
    console.log(`Database size now: ${(await dbSizeMb()).toFixed(0)} MB`);
    console.log(`Total time: ${((Date.now() - t0) / 1000).toFixed(0)}s`);

    if (fs.existsSync(PROGRESS_FILE)) fs.unlinkSync(PROGRESS_FILE); // finished: next run starts fresh
  } catch (err) {
    console.error('Error during import:', err);
    console.error('If this was an interruption, rerun to resume from the last completed batch.');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();