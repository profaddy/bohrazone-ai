const cron = require("node-cron");
const { Pool } = require("pg");
const { MongoClient } = require("mongodb");
require("dotenv").config();

const config = require("./config");
const {
  chunkJson,
  calculateTableChecksums,
  getEmbeddings,
} = require("./utils");

const pool = new Pool(config.database.postgres);
const mongoClient = new MongoClient(config.database.mongodb.url);

const cliTable =
  (process.argv[2] && process.argv[2].trim()) ||
  (process.env.SYNC_TABLE && process.env.SYNC_TABLE.trim()) ||
  null;

/**
 * Perform initial one-time sync
 * If a table name is provided (argument or env), only that table is synced.
 */
async function initialSync(tablesOverride) {
  try {
    await mongoClient.connect();
    const db = mongoClient.db(config.database.mongodb.db);
    const tables =
      tablesOverride || (cliTable ? [cliTable] : config.tables.toSync);

    console.log("🔄 Starting initial sync...");

    for (const table of tables) {
      console.log(`📦 Syncing ${table}...`);
      const docs = await db.collection(table).find().toArray();

      if (docs.length === 0) {
        console.log(`  └─ No documents found in ${table}`);
        continue;
      }

      await processAndUpsert(docs, table);
      console.log(`  ✓ Synced ${docs.length} documents`);
    }

    // Store checksums
    const checksums = await calculateTableChecksums(db, tables);
    for (const [table, checksum] of Object.entries(checksums)) {
      await pool.query(
        `INSERT INTO sync_checksums (table_name, checksum) 
         VALUES ($1, $2) 
         ON CONFLICT (table_name) DO UPDATE SET checksum = EXCLUDED.checksum`,
        [table, checksum],
      );
    }

    console.log("✅ Initial sync complete!");
  } catch (error) {
    console.error("❌ Sync error:", error);
    process.exit(1);
  } finally {
    await mongoClient.close();
    pool.end();
  }
}

/**
 * Process documents and upsert to pgvector
 */
async function processAndUpsert(docs, tableName) {
  const chunks = await chunkJson(docs);

  if (chunks.length === 0) return;

  // Delete old embeddings
  await pool.query(
    "DELETE FROM knowledge_vectors WHERE metadata->>'source' = $1",
    [`mongo_${tableName}`],
  );

  // Get embeddings
  const texts = chunks.map((c) => c.text);
  const embeddings = await getEmbeddings(texts);

  // Bulk upsert
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    for (let i = 0; i < chunks.length; i++) {
      await client.query(
        `
        INSERT INTO knowledge_vectors (id, content, metadata, embedding)
        VALUES ($1, $2, $3, $4)
      `,
        [
          chunks[i].id,
          chunks[i].text,
          {
            ...chunks[i].metadata,
            tags: [tableName],
            source: `mongo_${tableName}`,
          },
          JSON.stringify(embeddings[i]),
        ],
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Weekly drift detection and resync
 */
cron.schedule("0 3 * * 0", async () => {
  console.log("🔍 Running weekly drift detection...");

  try {
    await mongoClient.connect();
    const db = mongoClient.db(config.database.mongodb.db);
    const tables = config.tables.toSync;

    const currentChecksums = await calculateTableChecksums(db, tables);
    const stored = await pool.query("SELECT * FROM sync_checksums");

    const storedMap = {};
    stored.rows.forEach((row) => (storedMap[row.table_name] = row.checksum));

    for (const table of tables) {
      if (currentChecksums[table] !== storedMap[table]) {
        console.log(`⚠️  Drift detected in ${table}, resyncing...`);
        const docs = await db.collection(table).find().toArray();
        await processAndUpsert(docs, table);

        await pool.query(
          "UPDATE sync_checksums SET checksum = $1 WHERE table_name = $2",
          [currentChecksums[table], table],
        );
      }
    }

    console.log("✅ Drift detection complete");
  } catch (error) {
    console.error("❌ Drift detection error:", error);
  } finally {
    await mongoClient.close();
  }
});

// Run if called directly
if (require.main === module) {
  initialSync();
}

module.exports = { initialSync, processAndUpsert };
