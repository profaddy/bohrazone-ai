require("dotenv").config();
const express = require("express");
const { Pool } = require("pg");
const { MongoClient } = require("mongodb");
const cors = require("cors");
const multer = require("multer");
const pdfParse = require("pdf-parse");
const mammoth = require("mammoth");

const config = require("./config");
const { updateQueue, startWorker, processDocumentUpdate } = require("./queue");
const setupWhatsAppRoutes = require("./whatsapp");
const { chunkJson, chunkText, getEmbeddings } = require("./utils");
const { processChat } = require("./rag");

const app = express();
app.use(cors()); // Allow CORS for the client
app.use(express.json({ limit: "10mb" }));
app.use(express.raw({ type: "application/json", limit: "10mb" }));

// Serve static client files for local development
if (process.env.NODE_ENV !== "production") {
  const path = require("path");
  app.use(express.static(path.join(__dirname, "../../client")));
  console.log("📂 Serving static client files from ../../client");
}

// Configure Multer for file uploads (Memory storage for Serverless)
const upload = multer({ storage: multer.memoryStorage() });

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
 * Initialize Chat History Table and Migrate Data
 */
async function initChatHistory() {
  const client = await pool.connect();
  try {
    // 1. Create table
    await client.query(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id SERIAL PRIMARY KEY,
        session_id TEXT NOT NULL,
        user_phone TEXT,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_chat_messages_session_id ON chat_messages(session_id);
      CREATE INDEX IF NOT EXISTS idx_chat_messages_timestamp ON chat_messages(timestamp);
    `);

    // 2. Check if empty
    const countRes = await client.query("SELECT COUNT(*) FROM chat_messages");
    if (countRes.rows[0].count === "0") {
      console.log(
        "🔄 Migrating chat history from chat_context to chat_messages...",
      );

      // 3. Migrate from chat_context
      const ctxRes = await client.query(
        "SELECT session_id, user_phone, messages FROM chat_context",
      );

      for (const row of ctxRes.rows) {
        if (!row.messages || !Array.isArray(row.messages)) continue;

        for (const msg of row.messages) {
          await client.query(
            `
            INSERT INTO chat_messages (session_id, user_phone, role, content, timestamp)
            VALUES ($1, $2, $3, $4, $5)
          `,
            [
              row.session_id,
              row.user_phone,
              msg.role,
              msg.content,
              msg.timestamp || new Date().toISOString(),
            ],
          );
        }
      }
      console.log(
        `✅ Migrated ${ctxRes.rows.length} sessions to chat_messages.`,
      );
    }
  } catch (error) {
    console.error("Failed to init chat history:", error);
  } finally {
    client.release();
  }
}

/**
 * API Routes
 */

// Endpoint to upload knowledge files (High Priority)
app.post("/api/upload-knowledge", upload.single("file"), async (req, res) => {
  const apiKey = req.headers["x-api-key"];
  if (apiKey !== process.env.SYNC_API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (!req.file) {
    return res.status(400).json({ error: "No file uploaded" });
  }

  const { originalname, mimetype, buffer } = req.file;
  console.log(`📥 Processing upload: ${originalname} (${mimetype})`);

  try {
    let text = "";

    // Extract text based on file type
    if (mimetype === "application/pdf") {
      const pdfData = await pdfParse(buffer);
      text = pdfData.text;
    } else if (
      mimetype ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ) {
      const result = await mammoth.extractRawText({ buffer });
      text = result.value;
    } else if (mimetype === "text/plain" || mimetype === "text/markdown") {
      text = buffer.toString("utf-8");
    } else {
      return res
        .status(400)
        .json({ error: "Unsupported file type. Use PDF, DOCX, TXT, or MD." });
    }

    if (!text || text.trim().length === 0) {
      return res
        .status(400)
        .json({ error: "Could not extract text from file" });
    }

    // Chunk text with high priority metadata
    const chunks = chunkText(text, {
      source: "uploaded_file",
      source_id: originalname,
      priority: "high", // Marker for RAG to prioritize
      filename: originalname,
      uploaded_at: new Date().toISOString(),
      tags: ["uploaded_knowledge"],
    });

    console.log(`📄 Extracted ${chunks.length} chunks from ${originalname}`);

    // Generate embeddings
    const embeddings = await getEmbeddings(chunks.map((c) => c.text));

    // Save to Postgres
    const client = await pool.connect();
    try {
      // First, delete old chunks for this file to avoid duplicates/stale data
      await client.query(
        "DELETE FROM knowledge_vectors WHERE metadata->>'filename' = $1",
        [originalname],
      );

      for (let i = 0; i < chunks.length; i++) {
        // Add chunk index to metadata for reconstruction
        const metadataWithIndex = {
          ...chunks[i].metadata,
          chunk_index: i,
        };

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
            metadataWithIndex,
            JSON.stringify(embeddings[i]),
          ],
        );
      }
    } finally {
      client.release();
    }

    res.json({
      success: true,
      message: `Successfully processed ${originalname}`,
      chunks: chunks.length,
    });
  } catch (error) {
    console.error("Upload processing error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Endpoint to list uploaded knowledge files
app.get("/api/knowledge-files", async (req, res) => {
  const apiKey = req.headers["x-api-key"];
  if (apiKey !== process.env.SYNC_API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const client = await pool.connect();
    try {
      const result = await client.query(`
        SELECT DISTINCT 
          metadata->>'filename' as filename,
          metadata->>'uploaded_at' as uploaded_at,
          COUNT(*) as chunk_count
        FROM knowledge_vectors 
        WHERE metadata->>'source' = 'uploaded_file'
        GROUP BY metadata->>'filename', metadata->>'uploaded_at'
        ORDER BY uploaded_at DESC
      `);

      res.json({ files: result.rows });
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("List files error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Endpoint to delete a knowledge file
app.delete("/api/knowledge-files/:filename", async (req, res) => {
  const apiKey = req.headers["x-api-key"];
  if (apiKey !== process.env.SYNC_API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const { filename } = req.params;

  try {
    const client = await pool.connect();
    try {
      await client.query(
        "DELETE FROM knowledge_vectors WHERE metadata->>'source' = 'uploaded_file' AND metadata->>'filename' = $1",
        [filename],
      );

      res.json({ success: true, message: `Deleted ${filename}` });
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Delete file error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Endpoint to get content of a knowledge file
app.get("/api/knowledge-files/:filename/content", async (req, res) => {
  const apiKey = req.headers["x-api-key"];
  if (apiKey !== process.env.SYNC_API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const { filename } = req.params;

  try {
    const client = await pool.connect();
    try {
      const result = await client.query(
        `
        SELECT content, metadata
        FROM knowledge_vectors 
        WHERE metadata->>'source' = 'uploaded_file' 
          AND metadata->>'filename' = $1
        ORDER BY (metadata->>'chunk_index')::int ASC, id ASC
      `,
        [filename],
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: "File not found" });
      }

      // Reconstruct content
      const fullContent = result.rows.map((row) => row.content).join("\n\n");
      res.json({ content: fullContent });
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Get file content error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Endpoint to get all chat sessions (Admin/Debug)
app.get("/api/chat-sessions", async (req, res) => {
  const apiKey = req.headers["x-api-key"];
  if (apiKey !== process.env.SYNC_API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const client = await pool.connect();
    try {
      const result = await client.query(`
        SELECT 
          session_id, 
          MAX(user_phone) as user_phone, 
          MAX(timestamp) as updated_at,
          COUNT(*) as message_count
        FROM chat_messages 
        GROUP BY session_id
        ORDER BY updated_at DESC
        LIMIT 100
      `);

      res.json({ sessions: result.rows });
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("List sessions error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Endpoint to get chat history for a session
app.get("/api/chat-sessions/:sessionId", async (req, res) => {
  const apiKey = req.headers["x-api-key"];
  if (apiKey !== process.env.SYNC_API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const { sessionId } = req.params;

  try {
    const client = await pool.connect();
    try {
      const result = await client.query(
        `
        SELECT role, content, timestamp
        FROM chat_messages 
        WHERE session_id = $1
        ORDER BY timestamp ASC
      `,
        [sessionId],
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: "Session not found" });
      }

      res.json({
        session: {
          session_id: sessionId,
          messages: result.rows,
        },
      });
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Get session error:", error);
    res.status(500).json({ error: error.message });
  }
});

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
  const apiKey = req.headers["x-api-key"];
  if (apiKey !== process.env.SYNC_API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const { url } = req.body;

    if (!url) {
      return res.status(400).json({ error: "URL required" });
    }

    console.log(`🌐 Scraping ${url}...`);

    // Use Mozilla Readability + JSDOM for cleaner text extraction (better for RAG)
    const { JSDOM } = require("jsdom");
    const { Readability } = require("@mozilla/readability");
    const axios = require("axios");

    // Use puppeteer-extra with stealth plugin to bypass anti-bot protections
    const puppeteer = require("puppeteer-extra");
    const StealthPlugin = require("puppeteer-extra-plugin-stealth");
    puppeteer.use(StealthPlugin());

    let html = "";
    let finalUrl = url;

    try {
      // 1. Try Axios first (faster)
      console.log("Attempting to scrape with Axios...");
      const response = await axios.get(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          Referer: "https://www.google.com/",
          "Upgrade-Insecure-Requests": "1",
        },
        timeout: 15000, // 15s timeout for axios
        maxRedirects: 5,
      });
      html = response.data;
      finalUrl = response.request.res.responseUrl || url;
    } catch (axiosError) {
      console.log(
        `⚠️ Axios failed (${axiosError.message}). Switching to Puppeteer...`,
      );

      // 2. Fallback to Puppeteer (heavier but handles JS/403s better)
      const browser = await puppeteer.launch({
        headless: true,
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--disable-accelerated-2d-canvas",
          "--disable-gpu",
        ],
      });

      try {
        const page = await browser.newPage();
        await page.setUserAgent(
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        );
        await page.setViewport({ width: 1280, height: 720 });

        // Go to URL and wait for network idle
        await page.goto(url, {
          waitUntil: "networkidle2",
          timeout: 60000, // 60s timeout for puppeteer
        });

        html = await page.content();
        finalUrl = page.url();
      } finally {
        await browser.close();
      }
    }

    const dom = new JSDOM(html, { url: finalUrl });
    const reader = new Readability(dom.window.document);
    const article = reader.parse();

    if (!article || !article.textContent) {
      throw new Error("Could not extract content from this URL");
    }

    const cleanText = article.textContent;
    const title = article.title || url;

    // Check for common error titles
    const errorTitles = [
      "403 - Forbidden",
      "Access Denied",
      "Just a moment...",
      "Attention Required! | Cloudflare",
    ];
    if (errorTitles.some((t) => title.includes(t))) {
      throw new Error(
        `Scraping blocked by website protection (Cloudflare/403). Title: ${title}`,
      );
    }

    // Reuse chunkText from utils (make sure it's imported)
    const { chunkText, getEmbeddings } = require("./utils");

    // Chunk text with high priority metadata
    const chunks = chunkText(cleanText, {
      source: "uploaded_file", // Treat as uploaded file for high priority
      source_id: url,
      priority: "high",
      filename: title + " (Web Scrape)",
      uploaded_at: new Date().toISOString(),
      tags: ["uploaded_knowledge", "web_scrape"],
      url: url,
    });

    console.log(`📄 Extracted ${chunks.length} chunks from ${url}`);

    // Generate embeddings
    const embeddings = await getEmbeddings(chunks.map((c) => c.text));

    // Save to Postgres
    const client = await pool.connect();
    try {
      // First, delete old chunks for this URL to avoid duplicates
      await client.query(
        "DELETE FROM knowledge_vectors WHERE metadata->>'source_id' = $1",
        [url],
      );

      for (let i = 0; i < chunks.length; i++) {
        // Add chunk index to metadata for reconstruction
        const metadataWithIndex = {
          ...chunks[i].metadata,
          chunk_index: i,
        };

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
            metadataWithIndex,
            JSON.stringify(embeddings[i]),
          ],
        );
      }
    } finally {
      client.release();
    }

    res.json({
      success: true,
      message: `Successfully scraped ${title}`,
      chunks: chunks.length,
      title: title,
    });
  } catch (error) {
    console.error("Scrape error:", error.message);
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

    // Initialize/Migrate Chat History
    await initChatHistory();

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
