const { Pool } = require("pg");
const config = require("./config");
const { chunkJson, getEmbeddings } = require("./utils");
require("dotenv").config();

const pool = new Pool(config.database.postgres);

// We only initialize Queue if REDIS_URL is present, otherwise we skip it (Serverless mode)
let updateQueue = null;
if (process.env.REDIS_URL) {
  const Queue = require("bull");
  updateQueue = new Queue("pgvector updates", config.database.redis, {
    defaultJobOptions: {
      removeOnComplete: 100,
      removeOnFail: 100,
      attempts: 3,
    },
  });

  updateQueue.on("error", (err) => {
    console.error("[Queue] Error:", err);
  });

  updateQueue.on("failed", (job, err) => {
    console.error(`[Queue] Job ${job.id} failed:`, err.message);
  });

  updateQueue.on("completed", (job) => {
    console.log(`[Queue] Job ${job.id} completed`);
  });
}

/**
 * Core processing logic for updating vector DB
 * Can be called by Queue Worker (Redis) or Webhook (Serverless)
 */
async function processDocumentUpdate(doc, table, operation) {
  // If deletion, we need to handle it differently because doc might be null or partial
  if (operation === "delete") {
    // For delete, we expect doc to contain the _id (passed as docId from webhook)
    const docId = doc._id || doc;
    console.log(`[Processor] Processing DELETE for ${table}:`, docId);

    const client = await pool.connect();
    try {
      await client.query(
        "DELETE FROM knowledge_vectors WHERE metadata->'metadata'::jsonb->>'source_id' = $1",
        [docId.toString()],
      );
      console.log(`[Processor] 🗑️ Deleted vectors for ${docId}`);
    } finally {
      client.release();
    }
    return;
  }

  console.log(`[Processor] Processing ${operation} for ${table}:`, doc._id);

  try {
    const chunks = await chunkJson([doc]);

    // Get embeddings from Gemini
    const embeddings = await getEmbeddings(chunks.map((c) => c.text));

    const client = await pool.connect();
    try {
      for (let i = 0; i < chunks.length; i++) {
        await client.query(
          `
          INSERT INTO knowledge_vectors (id, content, metadata, embedding)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (id) DO UPDATE SET 
            content = EXCLUDED.content, 
            metadata = EXCLUDED.metadata,
            embedding = EXCLUDED.embedding,
            updated_at = NOW()
        `,
          [
            chunks[i].id,
            chunks[i].text,
            {
              ...chunks[i].metadata,
              tags: [table],
              source: `mongo_${table}`,
              operation,
              updated_at: new Date().toISOString(),
            },
            JSON.stringify(embeddings[i]),
          ],
        );
      }
      console.log(
        `[Processor] ✓ Upserted ${chunks.length} chunks for ${doc._id}`,
      );
    } finally {
      client.release();
    }
  } catch (error) {
    console.error(`[Processor] ✗ Error processing job:`, error);
    throw error;
  }
}

/**
 * Start the queue worker to process jobs
 */
function startWorker() {
  if (!updateQueue) {
    console.log(
      "[Queue] Redis not configured, skipping worker start (Serverless Mode)",
    );
    return;
  }

  console.log("[Queue] Starting worker...");

  updateQueue.process(async (job) => {
    const { doc, table, operation } = job.data;
    await processDocumentUpdate(doc, table, operation);
  });
}

// Error handlers moved inside initialization block above

module.exports = { updateQueue, startWorker, processDocumentUpdate };
