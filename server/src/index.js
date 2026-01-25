require("dotenv").config();
const express = require("express");
const { Pool } = require("pg");
const { MongoClient } = require("mongodb");
const cors = require("cors");

const config = require("./config");
const { updateQueue, startWorker, processDocumentUpdate } = require("./queue");
const setupWhatsAppRoutes = require("./whatsapp");
const { chunkJson, getEmbeddings } = require("./utils");
const { processChat } = require("./rag");

const app = express();
app.use(cors()); // Allow CORS for the client
app.use(express.json({ limit: "10mb" }));
app.use(express.raw({ type: "application/json", limit: "10mb" }));

const pool = new Pool(config.database.postgres);
const mongoClient = new MongoClient(config.database.mongodb.url);

let db = null;

async function connectMongo() {
  if (db) return db;
  try {
    if (!mongoClient.topology || !mongoClient.topology.isConnected()) {
      await mongoClient.connect();
    }
    db = mongoClient.db(config.database.mongodb.db);
    return db;
  } catch (error) {
    console.error("MongoDB Connection Error:", error);
    throw error;
  }
}

/**
 * Setup MongoDB change streams for real-time sync
 */
async function setupChangeStreams() {
  try {
    await connectMongo();

    const collections = config.tables.toSync;

    for (const collection of collections) {
      const changeStream = db.collection(collection).watch([
        {
          $match: {
            operationType: { $in: ["insert", "update", "replace", "delete"] },
          },
        },
      ]);

      changeStream.on("change", async (change) => {
        try {
          const docId = change.documentKey._id;

          if (change.operationType === "delete") {
            // Delete from pgvector
            await pool.query(
              "DELETE FROM knowledge_vectors WHERE metadata->'metadata'::jsonb->>'source_id' = $1",
              [docId.toString()],
            );
            console.log(`🗑️  Deleted ${collection} ${docId}`);
          } else {
            // Get updated document
            const doc = await db.collection(collection).findOne({ _id: docId });
            if (doc) {
              updateQueue.add("upsert-document", {
                doc,
                table: collection,
                operation: change.operationType,
              });
            }
          }
        } catch (error) {
          console.error("Change stream error:", error);
        }
      });

      console.log(`👁️  Watching ${collection} for changes...`);
    }
  } catch (error) {
    console.error("Failed to setup change streams:", error);
    // Don't exit process here, allow server to run even if mongo connects fail initially
  }
}

/**
 * API Routes
 */

// Chat Endpoint for Testing Client
app.post("/api/chat", async (req, res) => {
  try {
    const { message, sessionId = "test_session", userIdentifier } = req.body;

    if (!message) {
      return res.status(400).json({ error: "Message is required" });
    }

    let effectiveUserIdentifier = userIdentifier;

    if (!effectiveUserIdentifier && sessionId) {
      const digits = String(sessionId).replace(/\D/g, "");
      if (digits.length >= 7) {
        effectiveUserIdentifier = digits;
      }
    }

    const response = await processChat(
      sessionId,
      effectiveUserIdentifier,
      message,
    );

    res.json({
      response,
      sessionId,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Chat API error:", error);
    res.status(500).json({ error: "Failed to process chat message" });
  }
});

// Get products (Read-only test endpoint)
app.get("/api/products", async (req, res) => {
  try {
    const database = await connectMongo();
    const products = await database
      .collection("products")
      .find()
      .limit(10)
      .toArray();
    res.json(products);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Scrape and embed website
app.post("/api/scrape-site", async (req, res) => {
  const puppeteer = require("puppeteer");
  const { pdfToChunks } = require("./utils");
  // const Ollama = require("ollama").default; // Removed Ollama

  // const ollamaConfig = { host: config.ollama.url };
  // if (config.ollama.apiKey) {
  //   ollamaConfig.headers = { Authorization: "Bearer " + config.ollama.apiKey };
  // }
  // const ollama = new Ollama(ollamaConfig);

  try {
    const { url } = req.body;

    if (!url) {
      return res.status(400).json({ error: "URL required" });
    }

    console.log(`🌐 Scraping ${url}...`);

    const browser = await puppeteer.launch({
      headless: true,
      args: ["--no-sandbox"],
    });

    const page = await browser.newPage();
    await page.goto(url, {
      waitUntil: "networkidle0",
      timeout: 30000,
    });

    const pdfBuffer = await page.pdf({
      format: "A4",
      printBackground: true,
      margin: { top: "20px", bottom: "20px" },
    });

    await browser.close();

    const chunks = await pdfToChunks(pdfBuffer);
    console.log(`📄 Generated ${chunks.length} chunks from PDF`);

    // Get embeddings
    const embeddings = await getEmbeddings(chunks.map((c) => c.text));

    // Upsert to pgvector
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
              tags: ["website"],
              domain: url,
              chunk_id: i,
              source: "scraped_website",
            },
            JSON.stringify(embeddings[i]),
          ],
        );
      }

      await client.query("COMMIT");

      res.json({
        success: true,
        url,
        chunks_created: chunks.length,
        message: `Successfully embedded ${chunks.length} chunks from ${url}`,
      });
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Scrape error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Health check
app.get("/health", async (req, res) => {
  try {
    const pgRes = await pool.query("SELECT 1");
    let mongoStatus = "disconnected";
    try {
      const database = await connectMongo();
      await database.admin().ping();
      mongoStatus = "connected";
    } catch (e) {
      mongoStatus = "error";
    }

    res.json({
      status: "OK",
      postgres: pgRes.rows.length > 0 ? "connected" : "error",
      mongodb: mongoStatus,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    res.status(500).json({
      status: "ERROR",
      error: error.message,
    });
  }
});

// Webhook for MongoDB Atlas Triggers (Serverless Sync)
app.post("/api/sync-webhook", async (req, res) => {
  const apiKey = req.headers["x-api-key"];
  if (apiKey !== process.env.SYNC_API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const { doc, table, operation, docId } = req.body;

  if ((!doc && !docId) || !table || !operation) {
    return res
      .status(400)
      .json({ error: "Missing required fields: doc/docId, table, operation" });
  }

  try {
    const targetId = docId || (doc ? doc._id : "unknown");
    console.log(
      `📥 Webhook: Received ${operation} for ${table} (ID: ${targetId})`,
    );

    // For delete, pass docId if doc is null
    const payloadDoc = operation === "delete" ? { _id: docId } : doc;

    await processDocumentUpdate(payloadDoc, table, operation);
    res.json({ success: true, message: `Processed ${operation} for ${table}` });
  } catch (error) {
    console.error("Webhook Error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Setup WhatsApp routes
setupWhatsAppRoutes(app);

// Start server if main module
if (require.main === module) {
  const PORT = config.server.port;

  app.listen(PORT, async () => {
    console.log(`\n🚀 Server running on port ${PORT}`);
    console.log(`📝 Environment: ${config.server.env}`);
    console.log(`🔗 Gemini: ${config.gemini.model}`);

    // Setup change streams
    await setupChangeStreams();

    // Start Queue Worker
    startWorker();

    // Check if initial sync needed
    try {
      const syncCheck = await pool.query("SELECT COUNT(*) FROM sync_checksums");
      if (syncCheck.rows[0].count === "0") {
        console.log("\n⚠️  No sync checksums found. Run: npm run sync");
      } else {
        console.log(
          `\n✅ Database synced with ${syncCheck.rows[0].count} tables`,
        );
      }
    } catch (error) {
      console.error("Sync check error:", error);
    }
  });
}

// Graceful shutdown
process.on("SIGINT", async () => {
  console.log("\n👋 Shutting down gracefully...");
  await mongoClient.close();
  pool.end();
  process.exit(0);
});

module.exports = app;
