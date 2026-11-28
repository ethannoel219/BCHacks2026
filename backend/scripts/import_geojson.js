const fs = require('fs');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { Pool } = require('pg');
const { from: copyFrom } = require('pg-copy-streams');
const { chain } = require('stream-chain');
const { parser } = require('stream-json');
const { pick } = require('stream-json/filters/Pick');
const { streamArray } = require('stream-json/streamers/StreamArray');

const GEOJSON_PATH = '/Users/conja/Desktop/Classes/Second-Year/Term 1/Hackathon/BCGW_02001F02_1795850715001_11204/FTEN_ROAD_SECTION_LINES_SVW.geojson';

const TABLE = 'public.road_segments';
const ID_COLUMN = '"OBJECTID"';   // use objectid (no quotes) if the table column is lowercase
const STAGING = 'public.road_geom_staging';
const SOURCE_SRID = 4326;         // set to 3005 if the GeoJSON is in BC Albers
const WRAP_MULTI = false;         // true only if your geom column is MultiLineString

const COPY_SEGMENT_SIZE = 5000;   // features per COPY
const UPDATE_CHUNK_ROWS = 5000;   // rows per UPDATE statement
const CONCURRENCY = 4;            // parallel UPDATE workers
const MAX_ATTEMPTS = 5;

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
// No statement timeout on any connection this script opens.
pool.on('connect', (client) => {
  client.query('SET statement_timeout = 0').catch(() => {});
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isTransient(err) {
  const codes = ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNREFUSED', '57P01', '08000', '08003', '08006'];
  return codes.includes(err.code) || /Connection terminated|timeout/i.test(err.message || '');
}

async function withRetry(label, fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isTransient(err) || attempt >= MAX_ATTEMPTS) throw err;
      const wait = attempt * 2000;
      console.warn(`${label} failed (${err.code || err.message}); retry ${attempt}/${MAX_ATTEMPTS - 1} in ${wait / 1000}s...`);
      await sleep(wait);
    }
  }
}

const geomCore = `ST_Force2D(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(s.geojson), ${SOURCE_SRID}), 4326))`;
const GEOM_EXPR = WRAP_MULTI ? `ST_Multi(${geomCore})` : geomCore;

// No cast on r.<ID_COLUMN> so Postgres can use an index on it.
// (If that column is text rather than an integer type, this will error; tell me and I'll adjust.)
const UPDATE_SQL = `
  UPDATE ${TABLE} r
  SET geom = ${GEOM_EXPR}
  FROM ${STAGING} s
  WHERE s.objectid BETWEEN $1 AND $2
    AND r.${ID_COLUMN} = s.objectid
    AND r.geom IS NULL
`;

async function prepare() {
  await pool.query(
    `CREATE UNLOGGED TABLE IF NOT EXISTS ${STAGING} (objectid bigint PRIMARY KEY, geojson text NOT NULL)`
  );
  // Skip this if OBJECTID is already the primary key (a duplicate index is harmless but wasteful).
  await pool.query(
    `CREATE INDEX IF NOT EXISTS road_segments_objectid_idx ON ${TABLE} (${ID_COLUMN})`
  );
}

// A failed COPY inserts nothing, so retrying a segment is safe.
async function copySegment(text) {
  const client = await pool.connect();
  try {
    const copyStream = client.query(
      copyFrom(`COPY ${STAGING} (objectid, geojson) FROM STDIN WITH (FORMAT csv)`)
    );
    await pipeline(Readable.from([text]), copyStream);
    client.release();
  } catch (err) {
    client.release(true); // discard the broken connection
    throw err;
  }
}

async function loadStaging() {
  const { rows } = await pool.query(`SELECT objectid FROM ${STAGING}`);
  const have = new Set(rows.map((r) => Number(r.objectid)));
  console.log(`Staging already holds ${have.size} features (these will be skipped).`);

  const stream = chain([
    fs.createReadStream(GEOJSON_PATH),
    parser(),
    pick({ filter: 'features' }),
    streamArray(),
  ]);

  let segment = [];
  let inflight = null;
  let read = 0, staged = 0, skippedBad = 0, skippedExisting = 0;

  const sendSegment = async () => {
    if (!segment.length) return;
    const text = segment.join('');
    segment = [];
    if (inflight) await inflight; // one upload in flight while the next segment is parsed
    const p = withRetry('COPY segment', () => copySegment(text));
    p.catch(() => {});            // surfaced when awaited above/below
    inflight = p;
  };

  for await (const { value: feature } of stream) {
    read++;
    const props = feature.properties || {};
    const rawId = props.OBJECTID ?? props.objectid;
    const id = Number(rawId);

    if (rawId == null || !Number.isFinite(id) || !feature.geometry) { skippedBad++; continue; }
    if (have.has(id)) { skippedExisting++; continue; } // already staged, or a duplicate in the file
    have.add(id);

    const json = JSON.stringify(feature.geometry).replace(/"/g, '""'); // CSV-quote the JSON
    segment.push(`${id},"${json}"\n`);
    staged++;

    if (segment.length >= COPY_SEGMENT_SIZE) await sendSegment();
    if (read % 20000 === 0) console.log(`Read ${read} features, staged ${staged} new...`);
  }
  await sendSegment();
  if (inflight) await inflight;

  console.log(`Load done: read ${read}, newly staged ${staged}, already staged/duplicate ${skippedExisting}, skipped (no id/geom) ${skippedBad}.`);
}

async function applyGeometries() {
  const { rows } = await pool.query(`SELECT objectid FROM ${STAGING} ORDER BY objectid`);
  const ids = rows.map((r) => Number(r.objectid));

  const chunks = [];
  for (let i = 0; i < ids.length; i += UPDATE_CHUNK_ROWS) {
    chunks.push([ids[i], ids[Math.min(i + UPDATE_CHUNK_ROWS, ids.length) - 1]]);
  }

  let next = 0, done = 0, updated = 0, failed = false;

  const worker = async () => {
    while (!failed) {
      const i = next++;
      if (i >= chunks.length) return;
      const [lo, hi] = chunks[i];
      try {
        const res = await withRetry(`UPDATE chunk ${i + 1}/${chunks.length}`, () =>
          pool.query(UPDATE_SQL, [lo, hi])
        );
        updated += res.rowCount;
        done++;
        if (done % 10 === 0 || done === chunks.length) {
          console.log(`Updated ${done}/${chunks.length} chunks (${updated} rows)...`);
        }
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return updated;
}

async function main() {
  const t0 = Date.now();
  try {
    await prepare();
    await loadStaging();
    console.log(`Load phase took ${((Date.now() - t0) / 1000).toFixed(0)}s. Applying geometries...`);

    const updated = await applyGeometries();

    const { rows: [s] } = await pool.query(`
      SELECT
        (SELECT count(*) FROM ${STAGING}) AS staged,
        (SELECT count(*) FROM ${STAGING} st
           WHERE NOT EXISTS (SELECT 1 FROM ${TABLE} r WHERE r.${ID_COLUMN} = st.objectid)) AS not_in_table,
        (SELECT count(*) FROM ${STAGING} st JOIN ${TABLE} r ON r.${ID_COLUMN} = st.objectid
           WHERE r.geom IS NULL) AS still_null,
        (SELECT count(*) FROM ${TABLE} WHERE geom IS NULL) AS table_missing
    `);

    console.log('--- Done ---');
    console.log(`Rows updated this run:             ${updated}`);
    console.log(`Features staged:                   ${s.staged}`);
    console.log(`Staged IDs not found in table:     ${s.not_in_table}`);
    console.log(`Staged IDs whose geom is still NULL: ${s.still_null}`);
    console.log(`Table rows still missing geom:     ${s.table_missing}`);
    console.log(`Total time: ${((Date.now() - t0) / 1000).toFixed(0)}s`);

    if (Number(s.still_null) === 0) {
      await pool.query(`DROP TABLE IF EXISTS ${STAGING}`);
      console.log('Staging table dropped.');
    } else {
      console.log(`Staging table kept for debugging; drop it with: DROP TABLE ${STAGING};`);
    }
  } catch (err) {
    console.error('Error during import:', err);
    console.error('Safe to rerun: it resumes where it left off.');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();