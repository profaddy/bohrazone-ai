# Complete Express + pgvector + Mongo + Ollama RAG WhatsApp Bot

## Table of Contents
1. [Project Structure](#project-structure)
2. [Installation & Setup](#installation--setup)
3. [Configuration](#configuration)
4. [Database Schema](#database-schema)
5. [Core Modules](#core-modules)
6. [API Endpoints](#api-endpoints)
7. [Deployment](#deployment)
8. [Monitoring & Troubleshooting](#monitoring--troubleshooting)

---

## Project Structure

```
project/
├── package.json
├── docker-compose.yml
├── .env
├── .gitignore
├── src/
│   ├── index.js
│   ├── queue.js
│   ├── sync.js
│   ├── whatsapp.js
│   ├── utils.js
│   └── config.js
├── sql/
│   └── schema.sql
└── README.md
```

---

## Installation & Setup

### 1. Clone & Initialize Project

```bash
mkdir whatsapp-rag-bot
cd whatsapp-rag-bot
git init
npm init -y
```

### 2. Install Dependencies

```bash
npm install express pg mongodb bull node-cron crypto puppeteer pdf-parse ollama dotenv
npm install --save-dev nodemon
```

### 3. Start Infrastructure

```bash
docker-compose up -d postgres redis mongodb
```

### 4. Initialize Database

```bash
# Wait for postgres to start (30 seconds)
sleep 30

# Create schema
docker exec -i $(docker ps -q -f "name=postgres") psql -U user -d ragbot < sql/schema.sql
```

---

## Configuration

### .env File

```env
# Server
PORT=3000
NODE_ENV=development

# Database
POSTGRES_URL=postgresql://user:pass@localhost:5432/ragbot
MONGODB_URL=mongodb://localhost:27017
MONGODB_DB=ragbot
REDIS_URL=redis://localhost:6379

# Ollama Cloud
OLLAMA_URL=https://your-ollama-instance.com/api
OLLAMA_MODEL=llama3.2

# WhatsApp
WHATSAPP_TOKEN=your_access_token_here
WHATSAPP_PHONE_ID=your_phone_id_here
WHATSAPP_VERIFY_TOKEN=your_verify_token_here

# Logging
LOG_LEVEL=debug
```

### .gitignore

```
node_modules/
.env
.env.local
*.log
.DS_Store
dist/
```

---

## Database Schema

### sql/schema.sql

```sql
-- Enable pgvector extension
CREATE EXTENSION IF NOT EXISTS vector;

-- Knowledge vectors table for RAG
CREATE TABLE knowledge_vectors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  content TEXT NOT NULL,
  metadata JSONB NOT NULL,
  embedding VECTOR(3072),
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Chat context table for conversation history
CREATE TABLE chat_context (
  session_id VARCHAR PRIMARY KEY,
  user_phone VARCHAR NOT NULL UNIQUE,
  messages JSONB[] NOT NULL DEFAULT '[]'::jsonb[],
  embedding VECTOR(3072),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Sync checksums for drift detection
CREATE TABLE sync_checksums (
  table_name VARCHAR PRIMARY KEY,
  checksum VARCHAR(64) NOT NULL,
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Performance indexes
CREATE INDEX idx_knowledge_embedding 
  ON knowledge_vectors USING ivfflat (embedding vector_cosine_ops) 
  WITH (lists = 100);

CREATE INDEX idx_knowledge_metadata 
  ON knowledge_vectors USING gin (metadata);

CREATE INDEX idx_chat_embedding 
  ON chat_context USING ivfflat (embedding vector_cosine_ops);

CREATE INDEX idx_sync_checksums 
  ON sync_checksums (table_name);

CREATE INDEX idx_chat_updated 
  ON chat_context (updated_at DESC);

-- Grant permissions (if using different user)
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO user;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO user;
```

---

## Core Modules

### package.json

```json
{
  "name": "whatsapp-rag-bot",
  "version": "1.0.0",
  "description": "WhatsApp RAG bot using Express, pgvector, MongoDB, and Ollama",
  "main": "src/index.js",
  "scripts": {
    "start": "node src/index.js",
    "dev": "nodemon src/index.js",
    "sync": "node src/sync.js",
    "test": "echo \"Error: no test specified\" && exit 1"
  },
  "keywords": [
    "whatsapp",
    "rag",
    "pgvector",
    "ollama",
    "express"
  ],
  "author": "",
  "license": "ISC",
  "dependencies": {
    "bull": "^4.12.2",
    "crypto": "^1.0.1",
    "dotenv": "^16.4.5",
    "express": "^4.19.2",
    "mongodb": "^6.8.0",
    "node-cron": "^3.0.3",
    "ollama": "^0.5.13",
    "pdf-parse": "^1.1.1",
    "pg": "^8.13.0",
    "puppeteer": "^23.0.2"
  },
  "devDependencies": {
    "nodemon": "^3.1.2"
  }
}
```

### docker-compose.yml

```yaml
version: '3.8'

services:
  postgres:
    image: ankane/pgvector:latest
    container_name: pgvector_db
    environment:
      POSTGRES_DB: ragbot
      POSTGRES_USER: user
      POSTGRES_PASSWORD: pass
    ports:
      - "5432:5432"
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U user"]
      interval: 10s
      timeout: 5s
      retries: 5

  redis:
    image: redis:alpine
    container_name: redis_queue
    ports:
      - "6379:6379"
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

  mongodb:
    image: mongo:7
    container_name: mongo_db
    ports:
      - "27017:27017"
    environment:
      MONGO_INITDB_DATABASE: ragbot
    volumes:
      - mongo_data:/data/db
    healthcheck:
      test: ["CMD", "mongosh", "--eval", "db.adminCommand('ping')"]
      interval: 10s
      timeout: 5s
      retries: 5

volumes:
  postgres_data:
  redis_data:
  mongo_data:

networks:
  default:
    name: ragbot-network
```

### src/config.js

```javascript
require('dotenv').config();

module.exports = {
  server: {
    port: process.env.PORT || 3000,
    env: process.env.NODE_ENV || 'development'
  },
  database: {
    postgres: {
      url: process.env.POSTGRES_URL,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 2000
    },
    mongodb: {
      url: process.env.MONGODB_URL,
      db: process.env.MONGODB_DB || 'ragbot'
    },
    redis: process.env.REDIS_URL || 'redis://localhost:6379'
  },
  ollama: {
    url: process.env.OLLAMA_URL,
    model: process.env.OLLAMA_MODEL || 'llama3.2'
  },
  whatsapp: {
    token: process.env.WHATSAPP_TOKEN,
    phoneId: process.env.WHATSAPP_PHONE_ID,
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || 'your_verify_token'
  },
  tables: {
    toSync: ['products', 'orders', 'influencers', 'stores']
  }
};
```

### src/utils.js

```javascript
const crypto = require('crypto');
const Ollama = require('ollama').default;
const config = require('./config');

const ollama = new Ollama({ host: config.ollama.url });

/**
 * Chunk JSON documents into manageable text chunks
 * @param {Array} docs - MongoDB documents
 * @param {Number} maxTokens - Target tokens per chunk
 * @returns {Promise<Array>} Chunked documents with metadata
 */
async function chunkJson(docs, maxTokens = 512) {
  const chunks = [];
  
  for (const doc of docs) {
    const text = JSON.stringify(doc, null, 2);
    
    // Rough token estimate: 1 token ≈ 4 characters
    if (text.length > maxTokens * 4) {
      // Split by sentences
      const sentences = text.split(/(?<=[.?!])\s+/);
      let currentChunk = '';
      
      for (const sentence of sentences) {
        if ((currentChunk + sentence).length > maxTokens * 4) {
          if (currentChunk) {
            chunks.push({
              id: crypto.randomUUID(),
              text: currentChunk.trim(),
              metadata: {
                source_id: doc._id?.toString() || 'unknown',
                chunk_created_at: new Date().toISOString()
              }
            });
          }
          currentChunk = sentence;
        } else {
          currentChunk += ' ' + sentence;
        }
      }
      
      if (currentChunk) {
        chunks.push({
          id: crypto.randomUUID(),
          text: currentChunk.trim(),
          metadata: {
            source_id: doc._id?.toString() || 'unknown',
            chunk_created_at: new Date().toISOString()
          }
        });
      }
    } else {
      chunks.push({
        id: doc._id?.toString() || crypto.randomUUID(),
        text,
        metadata: {
          source_id: doc._id?.toString() || 'unknown',
          chunk_created_at: new Date().toISOString()
        }
      });
    }
  }
  
  return chunks;
}

/**
 * Calculate checksums for drift detection
 */
async function calculateTableChecksums(db, tables) {
  const checksums = {};
  
  for (const table of tables) {
    const docs = await db.collection(table).find().toArray();
    const sortedJson = JSON.stringify(docs.sort((a, b) => 
      a._id?.toString()?.localeCompare(b._id?.toString() || '')
    ));
    checksums[table] = crypto.createHash('sha256').update(sortedJson).digest('hex');
  }
  
  return checksums;
}

/**
 * Convert PDF buffer to text chunks
 */
async function pdfToChunks(pdfBuffer) {
  const pdfParse = require('pdf-parse');
  const data = await pdfParse(pdfBuffer);
  
  // Simple chunking - improve with unstructured.io for production
  const sentences = data.text.split(/(?<=[.?!])\s+/);
  const chunks = [];
  let current = '';
  
  for (const sentence of sentences) {
    if ((current + sentence).length > 2000) {
      if (current) {
        chunks.push({
          id: crypto.randomUUID(),
          text: current.trim(),
          metadata: { chunk_created_at: new Date().toISOString() }
        });
      }
      current = sentence;
    } else {
      current += ' ' + sentence;
    }
  }
  
  if (current) {
    chunks.push({
      id: crypto.randomUUID(),
      text: current.trim(),
      metadata: { chunk_created_at: new Date().toISOString() }
    });
  }
  
  return chunks;
}

/**
 * Get relevant tags based on query intent
 */
function getRelevantTags(query) {
  const queryLower = query.toLowerCase();
  const tags = [];
  
  if (queryLower.match(/order|status|track|shipping|delivery/)) tags.push('orders');
  if (queryLower.match(/price|cost|product|item|buy|available/)) tags.push('products');
  if (queryLower.match(/influencer|creator|commission|payout/)) tags.push('influencers');
  if (queryLower.match(/store|location|address|hours|open|close/)) tags.push('stores');
  
  return tags.length > 0 ? tags : ['products', 'orders', 'influencers', 'stores'];
}

module.exports = {
  chunkJson,
  calculateTableChecksums,
  pdfToChunks,
  getRelevantTags
};
```

### src/queue.js

```javascript
const Queue = require('bull');
const { Pool } = require('pg');
const config = require('./config');
const { chunkJson } = require('./utils');
require('dotenv').config();

const Ollama = require('ollama').default;
const ollama = new Ollama({ host: config.ollama.url });

const pool = new Pool(config.database.postgres);
const updateQueue = new Queue('pgvector updates', config.database.redis);

/**
 * Process queue jobs - upsert documents to pgvector
 */
updateQueue.process(async (job) => {
  const { doc, table, operation } = job.data;
  console.log(`[Queue] Processing ${operation} for ${table}:`, doc._id);
  
  try {
    const chunks = await chunkJson([doc]);
    
    // Get embeddings from Ollama
    const embeddingsRes = await ollama.embeddings({
      model: config.ollama.model,
      prompt: chunks.map(c => c.text)
    });
    
    const client = await pool.connect();
    try {
      for (let i = 0; i < chunks.length; i++) {
        await client.query(`
          INSERT INTO knowledge_vectors (id, content, metadata, embedding)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (id) DO UPDATE SET 
            content = EXCLUDED.content, 
            metadata = EXCLUDED.metadata,
            embedding = EXCLUDED.embedding,
            updated_at = NOW()
        `, [
          chunks[i].id,
          chunks[i].text,
          {
            ...chunks[i].metadata,
            tags: [table],
            source: `mongo_${table}`,
            operation,
            updated_at: new Date().toISOString()
          },
          JSON.stringify(embeddingsRes.embedding[i])
        ]);
      }
      console.log(`[Queue] ✓ Upserted ${chunks.length} chunks for ${doc._id}`);
    } finally {
      client.release();
    }
  } catch (error) {
    console.error(`[Queue] ✗ Error processing job:`, error);
    throw error;
  }
});

// Error handlers
updateQueue.on('error', err => {
  console.error('[Queue] Error:', err);
});

updateQueue.on('failed', (job, err) => {
  console.error(`[Queue] Job ${job.id} failed:`, err.message);
});

updateQueue.on('completed', (job) => {
  console.log(`[Queue] Job ${job.id} completed`);
});

module.exports = updateQueue;
```

### src/sync.js

```javascript
const cron = require('node-cron');
const { Pool } = require('pg');
const { MongoClient } = require('mongodb');
const Ollama = require('ollama').default;
require('dotenv').config();

const config = require('./config');
const { chunkJson, calculateTableChecksums } = require('./utils');

const pool = new Pool(config.database.postgres);
const mongoClient = new MongoClient(config.database.mongodb.url);
const ollama = new Ollama({ host: config.ollama.url });

/**
 * Perform initial one-time sync of all tables
 */
async function initialSync() {
  try {
    await mongoClient.connect();
    const db = mongoClient.db(config.database.mongodb.db);
    const tables = config.tables.toSync;
    
    console.log('🔄 Starting initial sync...');
    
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
        [table, checksum]
      );
    }
    
    console.log('✅ Initial sync complete!');
  } catch (error) {
    console.error('❌ Sync error:', error);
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
    'DELETE FROM knowledge_vectors WHERE metadata->>\'source\' = $1',
    [`mongo_${tableName}`]
  );
  
  // Get embeddings
  const texts = chunks.map(c => c.text);
  const embeddingsRes = await ollama.embeddings({
    model: config.ollama.model,
    prompt: texts
  });
  
  // Bulk upsert
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    for (let i = 0; i < chunks.length; i++) {
      await client.query(`
        INSERT INTO knowledge_vectors (id, content, metadata, embedding)
        VALUES ($1, $2, $3, $4)
      `, [
        chunks[i].id,
        chunks[i].text,
        {
          ...chunks[i].metadata,
          tags: [tableName],
          source: `mongo_${tableName}`
        },
        JSON.stringify(embeddingsRes.embedding[i])
      ]);
    }
    
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Weekly drift detection and resync
 */
cron.schedule('0 3 * * 0', async () => {
  console.log('🔍 Running weekly drift detection...');
  
  try {
    await mongoClient.connect();
    const db = mongoClient.db(config.database.mongodb.db);
    const tables = config.tables.toSync;
    
    const currentChecksums = await calculateTableChecksums(db, tables);
    const stored = await pool.query('SELECT * FROM sync_checksums');
    
    const storedMap = {};
    stored.rows.forEach(row => storedMap[row.table_name] = row.checksum);
    
    for (const table of tables) {
      if (currentChecksums[table] !== storedMap[table]) {
        console.log(`⚠️  Drift detected in ${table}, resyncing...`);
        const docs = await db.collection(table).find().toArray();
        await processAndUpsert(docs, table);
        
        await pool.query(
          'UPDATE sync_checksums SET checksum = $1 WHERE table_name = $2',
          [currentChecksums[table], table]
        );
      }
    }
    
    console.log('✅ Drift detection complete');
  } catch (error) {
    console.error('❌ Drift detection error:', error);
  } finally {
    await mongoClient.close();
  }
});

// Run if called directly
if (require.main === module) {
  initialSync();
}

module.exports = { initialSync, processAndUpsert };
```

### src/whatsapp.js

```javascript
const express = require('express');
const { Pool } = require('pg');
const Ollama = require('ollama').default;
const config = require('./config');
const { getRelevantTags } = require('./utils');

const pool = new Pool(config.database.postgres);
const ollama = new Ollama({ host: config.ollama.url });

/**
 * Setup WhatsApp webhook routes
 */
async function setupWhatsAppRoutes(app) {
  
  /**
   * POST /whatsapp - Handle incoming WhatsApp messages
   */
  app.post('/whatsapp', async (req, res) => {
    try {
      // Parse webhook payload
      const entry = req.body.entry?.[0];
      if (!entry?.changes?.[0]?.value?.messages?.[0]) {
        return res.status(200).send('OK');
      }
      
      const message = entry.changes[0].value.messages[0];
      const from = message.from;
      const query = message.text?.body?.toLowerCase();
      
      if (!query) return res.status(200).send('OK');
      
      console.log(`📨 Message from ${from}: ${query}`);
      
      const session_id = `whatsapp_${from}`;
      
      // 1. Get chat context (20ms)
      const contextRes = await pool.query(
        'SELECT messages FROM chat_context WHERE session_id = $1',
        [session_id]
      );
      const chatHistory = contextRes.rows[0]?.messages || [];
      
      // 2. Get query embedding (50ms)
      const queryEmbeddingRes = await ollama.embeddings({
        model: config.ollama.model,
        prompt: query
      });
      
      // 3. RAG search (30ms)
      const relevantTags = getRelevantTags(query);
      const ragResults = await pool.query(`
        SELECT content, metadata, 1 - (embedding <=> $1::vector) AS similarity
        FROM knowledge_vectors 
        WHERE 1 - (embedding <=> $1::vector) > 0.7
        ORDER BY similarity DESC 
        LIMIT 3
      `, [JSON.stringify(queryEmbeddingRes.embedding)]);
      
      const ragContext = ragResults.rows
        .map(r => r.content)
        .join('\n\n');
      
      console.log(`🔍 Found ${ragResults.rows.length} relevant documents`);
      
      // 4. Build prompt (200 tokens max)
      const fullPrompt = `Customer: ${query}

Previous conversation (last 3):
${JSON.stringify(chatHistory.slice(-3).map(m => `${m.role}: ${m.content}`)).slice(0, 500)}

Knowledge Base:
${ragContext.slice(0, 1000)}

Instructions:
- Use ONLY the knowledge base provided
- Orders: Show status only, no changes
- Products: Show price + stock from knowledge base
- Influencers: Show commission policy only
- Stores: Show hours + address
- For refunds/escalations: "Contact support@company.com"
- Keep response under 100 words
- Respond in the customer's language preference

Response:`;
      
      // 5. Call Ollama for chat (200ms)
      const chatRes = await ollama.chat({
        model: config.ollama.model,
        messages: [
          { role: 'system', content: 'You are a helpful customer support assistant.' },
          { role: 'user', content: fullPrompt }
        ],
        stream: false
      });
      
      const response = chatRes.message?.content || 'Sorry, I could not process your request.';
      
      // 6. Update chat context (10ms)
      const updatedHistory = [
        ...chatHistory.slice(-8),
        { role: 'user', content: query, timestamp: new Date().toISOString() },
        { role: 'assistant', content: response, timestamp: new Date().toISOString() }
      ];
      
      const contextEmbeddingRes = await ollama.embeddings({
        model: config.ollama.model,
        prompt: query
      });
      
      await pool.query(`
        INSERT INTO chat_context (session_id, user_phone, messages, embedding)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (session_id) DO UPDATE SET 
          messages = $3, embedding = $4, updated_at = NOW()
      `, [
        session_id,
        from,
        updatedHistory,
        JSON.stringify(contextEmbeddingRes.embedding)
      ]);
      
      // 7. Send WhatsApp reply
      const replyRes = await fetch(
        `https://graph.facebook.com/v19.0/${config.whatsapp.phoneId}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${config.whatsapp.token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: from,
            type: 'text',
            text: { body: response }
          })
        }
      );
      
      if (!replyRes.ok) {
        console.error('❌ Failed to send WhatsApp reply:', await replyRes.text());
      } else {
        console.log(`✅ Reply sent to ${from}`);
      }
      
      res.status(200).send('OK');
    } catch (error) {
      console.error('❌ WhatsApp handler error:', error);
      res.status(500).send('Error');
    }
  });
  
  /**
   * GET /whatsapp - Webhook verification
   */
  app.get('/whatsapp', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    
    if (mode === 'subscribe' && token === config.whatsapp.verifyToken) {
      console.log('✅ WhatsApp webhook verified');
      res.status(200).send(challenge);
    } else {
      console.error('❌ WhatsApp webhook verification failed');
      res.sendStatus(403);
    }
  });
}

module.exports = setupWhatsAppRoutes;
```

### src/index.js

```javascript
require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const { MongoClient } = require('mongodb');

const config = require('./config');
const updateQueue = require('./queue');
const setupWhatsAppRoutes = require('./whatsapp');
const { chunkJson } = require('./utils');

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.raw({ type: 'application/json', limit: '10mb' }));

const pool = new Pool(config.database.postgres);
const mongoClient = new MongoClient(config.database.mongodb.url);

let db = null;

/**
 * Setup MongoDB change streams for real-time sync
 */
async function setupChangeStreams() {
  try {
    await mongoClient.connect();
    db = mongoClient.db(config.database.mongodb.db);
    
    const collections = config.tables.toSync;
    
    for (const collection of collections) {
      const changeStream = db.collection(collection).watch([
        {
          $match: {
            operationType: { $in: ['insert', 'update', 'replace', 'delete'] }
          }
        }
      ]);
      
      changeStream.on('change', async (change) => {
        try {
          const docId = change.documentKey._id;
          
          if (change.operationType === 'delete') {
            // Delete from pgvector
            await pool.query(
              'DELETE FROM knowledge_vectors WHERE metadata->\'metadata\'::jsonb->>\'source_id\' = $1',
              [docId.toString()]
            );
            console.log(`🗑️  Deleted ${collection} ${docId}`);
          } else {
            // Get updated document
            const doc = await db.collection(collection).findOne({ _id: docId });
            if (doc) {
              updateQueue.add('upsert-document', {
                doc,
                table: collection,
                operation: change.operationType
              });
            }
          }
        } catch (error) {
          console.error('Change stream error:', error);
        }
      });
      
      console.log(`👁️  Watching ${collection} for changes...`);
    }
  } catch (error) {
    console.error('Failed to setup change streams:', error);
    process.exit(1);
  }
}

/**
 * API Routes
 */

// Create product
app.post('/api/products', async (req, res) => {
  try {
    const result = await db.collection('products').insertOne(req.body);
    
    // Queue async pgvector update
    updateQueue.add('upsert-document', {
      doc: { ...req.body, _id: result.insertedId },
      table: 'products',
      operation: 'insert'
    });
    
    res.json({
      success: true,
      id: result.insertedId,
      message: 'Product created and queued for embedding'
    });
  } catch (error) {
    console.error('Error creating product:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update product
app.put('/api/products/:id', async (req, res) => {
  try {
    const { ObjectId } = require('mongodb');
    const id = new ObjectId(req.params.id);
    
    const result = await db.collection('products').findOneAndUpdate(
      { _id: id },
      { $set: req.body },
      { returnDocument: 'after' }
    );
    
    // Queue async pgvector update
    updateQueue.add('upsert-document', {
      doc: result.value,
      table: 'products',
      operation: 'update'
    });
    
    res.json({
      success: true,
      product: result.value
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get products
app.get('/api/products', async (req, res) => {
  try {
    const products = await db.collection('products').find().toArray();
    res.json(products);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Scrape and embed website
app.post('/api/scrape-site', async (req, res) => {
  const puppeteer = require('puppeteer');
  const { pdfToChunks } = require('./utils');
  const Ollama = require('ollama').default;
  const ollama = new Ollama({ host: config.ollama.url });
  
  try {
    const { url } = req.body;
    
    if (!url) {
      return res.status(400).json({ error: 'URL required' });
    }
    
    console.log(`🌐 Scraping ${url}...`);
    
    const browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox']
    });
    
    const page = await browser.newPage();
    await page.goto(url, {
      waitUntil: 'networkidle0',
      timeout: 30000
    });
    
    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '20px', bottom: '20px' }
    });
    
    await browser.close();
    
    const chunks = await pdfToChunks(pdfBuffer);
    console.log(`📄 Generated ${chunks.length} chunks from PDF`);
    
    // Get embeddings
    const embeddingsRes = await ollama.embeddings({
      model: config.ollama.model,
      prompt: chunks.map(c => c.text)
    });
    
    // Upsert to pgvector
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      
      for (let i = 0; i < chunks.length; i++) {
        await client.query(`
          INSERT INTO knowledge_vectors (id, content, metadata, embedding)
          VALUES ($1, $2, $3, $4)
        `, [
          chunks[i].id,
          chunks[i].text,
          {
            tags: ['website'],
            domain: url,
            chunk_id: i,
            source: 'scraped_website'
          },
          JSON.stringify(embeddingsRes.embedding[i])
        ]);
      }
      
      await client.query('COMMIT');
      
      res.json({
        success: true,
        url,
        chunks_created: chunks.length,
        message: `Successfully embedded ${chunks.length} chunks from ${url}`
      });
    } finally {
      client.release();
    }
  } catch (error) {
    console.error('Scrape error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Health check
app.get('/health', async (req, res) => {
  try {
    const pgRes = await pool.query('SELECT 1');
    const mongoRes = await db.admin().ping();
    
    res.json({
      status: 'OK',
      postgres: pgRes.rows.length > 0 ? 'connected' : 'error',
      mongodb: mongoRes ? 'connected' : 'error',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({
      status: 'ERROR',
      error: error.message
    });
  }
});

// Setup routes
setupWhatsAppRoutes(app);

// Start server
const PORT = config.server.port;

app.listen(PORT, async () => {
  console.log(`\n🚀 Server running on port ${PORT}`);
  console.log(`📝 Environment: ${config.server.env}`);
  console.log(`🔗 Ollama: ${config.ollama.url}`);
  
  // Setup change streams
  await setupChangeStreams();
  
  // Check if initial sync needed
  try {
    const syncCheck = await pool.query('SELECT COUNT(*) FROM sync_checksums');
    if (syncCheck.rows[0].count === '0') {
      console.log('\n⚠️  No sync checksums found. Run: npm run sync');
    } else {
      console.log(`\n✅ Database synced with ${syncCheck.rows[0].count} tables`);
    }
  } catch (error) {
    console.error('Sync check error:', error);
  }
});

// Graceful shutdown
process.on('SIGINT', async () => {
  console.log('\n👋 Shutting down gracefully...');
  await mongoClient.close();
  pool.end();
  process.exit(0);
});
```

---

## API Endpoints

### WhatsApp Webhook

**Verify Webhook (GET)**
```
GET /whatsapp?hub.mode=subscribe&hub.verify_token=your_token&hub.challenge=xxx
```

**Receive Messages (POST)**
```
POST /whatsapp
Content-Type: application/json

{
  "entry": [{
    "changes": [{
      "value": {
        "messages": [{
          "from": "1234567890",
          "text": { "body": "What's the price of iPhone 16?" }
        }]
      }
    }]
  }]
}
```

### Product Management

**Create Product**
```bash
curl -X POST http://localhost:3000/api/products \
  -H "Content-Type: application/json" \
  -d '{
    "name": "iPhone 16",
    "price": 79900,
    "stock": 50,
    "description": "Latest Apple flagship"
  }'
```

**Update Product**
```bash
curl -X PUT http://localhost:3000/api/products/{id} \
  -H "Content-Type: application/json" \
  -d '{"price": 75000, "stock": 30}'
```

**Get All Products**
```bash
curl http://localhost:3000/api/products
```

### Website Scraping

**Scrape & Embed Website**
```bash
curl -X POST http://localhost:3000/api/scrape-site \
  -H "Content-Type: application/json" \
  -d '{"url": "https://your-store.com"}'
```

### Health Check

```bash
curl http://localhost:3000/health
```

---

## Deployment

### Local Development

```bash
# 1. Start infrastructure
docker-compose up -d

# 2. Wait for services (30s)
sleep 30

# 3. Setup database
docker exec -i postgres_container psql -U user -d ragbot < sql/schema.sql

# 4. Install dependencies
npm install

# 5. Initial sync
npm run sync

# 6. Start development server
npm run dev
```

### Production (Cloud Run)

**Dockerfile**
```dockerfile
FROM node:20-alpine

WORKDIR /app

# Install dependencies
COPY package*.json ./
RUN npm ci --only=production

# Copy source
COPY src/ ./src/
COPY sql/ ./sql/

# Create non-root user
RUN addgroup -g 1001 -S nodejs
RUN adduser -S nodejs -u 1001
USER nodejs

# Expose port
EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=3s --start-period=40s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/health', (r) => {if (r.statusCode !== 200) throw new Error(r.statusCode)})"

# Start app
CMD ["node", "src/index.js"]
```

**Deploy to Cloud Run**
```bash
# Build image
docker build -t gcr.io/your-project/whatsapp-bot .

# Push to registry
docker push gcr.io/your-project/whatsapp-bot

# Deploy
gcloud run deploy whatsapp-bot \
  --image gcr.io/your-project/whatsapp-bot \
  --platform managed \
  --region us-central1 \
  --set-env-vars="POSTGRES_URL=xxx,MONGODB_URL=xxx,..." \
  --memory 512Mi \
  --cpu 0.5 \
  --max-instances 10 \
  --allow-unauthenticated
```

### Using Docker Compose for Production

```yaml
version: '3.8'

services:
  app:
    build: .
    ports:
      - "3000:3000"
    environment:
      - POSTGRES_URL=postgresql://user:pass@postgres:5432/ragbot
      - MONGODB_URL=mongodb://mongodb:27017
      - REDIS_URL=redis://redis:6379
      - OLLAMA_URL=https://your-ollama.com/api
      - WHATSAPP_TOKEN=${WHATSAPP_TOKEN}
      - WHATSAPP_PHONE_ID=${WHATSAPP_PHONE_ID}
    depends_on:
      postgres:
        condition: service_healthy
      mongodb:
        condition: service_healthy
      redis:
        condition: service_healthy
    restart: always

  postgres:
    image: ankane/pgvector:latest
    # ... (same as above)

  mongodb:
    image: mongo:7
    # ... (same as above)

  redis:
    image: redis:alpine
    # ... (same as above)
```

---

## Monitoring & Troubleshooting

### Check Logs

```bash
# Express logs
docker-compose logs -f app

# Database logs
docker-compose logs -f postgres

# Queue jobs
docker-compose exec redis redis-cli

# MongoDB
docker-compose exec mongodb mongosh
```

### Common Issues

**1. Slow RAG Queries**
```sql
-- Check index size
SELECT schemaname, tablename, pg_size_pretty(pg_total_relation_size(schemaname||'.'||tablename)) 
FROM pg_tables 
WHERE tablename = 'knowledge_vectors';

-- Rebuild index
REINDEX INDEX idx_knowledge_embedding;
```

**2. Queue Backlog**
```javascript
// Check queue in Redis
redis-cli
> KEYS bull:pgvector*
> LLEN bull:pgvector updates:
```

**3. Memory Leak**
```bash
# Monitor process
top -p $(pgrep -f "node src/index.js")

# Heap snapshot
node --inspect src/index.js
```

### Performance Tuning

**Postgres Connection Pool**
```javascript
// Adjust in config.js
postgres: {
  max: 50,  // Increase for high concurrency
  idleTimeoutMillis: 10000
}
```

**Ollama Caching**
```bash
# Pre-warm model
ollama pull llama3.2

# Monitor inference speed
time curl -X POST http://localhost:11434/api/embeddings \
  -d '{"model":"llama3.2","prompt":"test"}'
```

**pgvector Search Optimization**
```sql
-- Adjust IVF lists based on data size
-- For >1M vectors, increase lists
DROP INDEX idx_knowledge_embedding;
CREATE INDEX idx_knowledge_embedding 
  ON knowledge_vectors USING ivfflat (embedding vector_cosine_ops) 
  WITH (lists = 500);
```

---

## Environment Variables Reference

| Variable | Description | Example |
|----------|-------------|---------|
| `PORT` | Server port | `3000` |
| `POSTGRES_URL` | Postgres connection string | `postgresql://user:pass@localhost:5432/ragbot` |
| `MONGODB_URL` | MongoDB connection string | `mongodb://localhost:27017` |
| `MONGODB_DB` | MongoDB database name | `ragbot` |
| `REDIS_URL` | Redis connection string | `redis://localhost:6379` |
| `OLLAMA_URL` | Ollama API endpoint | `https://your-ollama.com/api` |
| `OLLAMA_MODEL` | Model to use | `llama3.2` |
| `WHATSAPP_TOKEN` | WhatsApp Business API token | `EAXXXXXXXX...` |
| `WHATSAPP_PHONE_ID` | Phone number ID | `1234567890` |
| `WHATSAPP_VERIFY_TOKEN` | Webhook verification token | `your_secret_token` |
| `LOG_LEVEL` | Logging level | `debug`, `info`, `error` |

---

## Performance Metrics

**Expected Performance for 1,000 messages/day:**

| Metric | Value |
|--------|-------|
| Response Time | 200-400ms |
| CPU Usage | <10% (0.5 vCPU) |
| Memory | 400-600MB |
| Postgres Queries | <50ms |
| Ollama Inference | 100-200ms |
| WhatsApp Latency | 50-100ms |
| **Daily Cost** | ₹1-2 |

**Scaling:** Add horizontal scaling with load balancer. Each instance handles 1k concurrent connections with `concurrency=100`.

---

## Support & Debugging

**Enable Debug Logging**
```bash
DEBUG=* npm run dev
```

**Test Components Individually**
```bash
# Test Ollama
curl -X POST http://localhost:11434/api/embeddings \
  -d '{"model":"llama3.2","prompt":"test"}'

# Test Postgres
docker exec postgres_container psql -U user -d ragbot -c "SELECT 1"

# Test MongoDB
docker exec mongodb_container mongosh --eval "db.adminCommand('ping')"

# Test Redis
docker exec redis_container redis-cli ping
```

**Export Metrics to Monitoring**
```javascript
// Add Prometheus metrics (optional)
const promClient = require('prom-client');

const httpRequestDuration = new promClient.Histogram({
  name: 'http_request_duration_ms',
  help: 'Duration of HTTP requests in ms',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.1, 5, 15, 50, 100, 500]
});

app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    httpRequestDuration
      .labels(req.method, req.route.path, res.statusCode)
      .observe(duration);
  });
  next();
});

app.get('/metrics', (req, res) => {
  res.set('Content-Type', promClient.register.contentType);
  res.end(promClient.register.metrics());
});
```

---

## FAQ

**Q: Can I use a different LLM model?**
A: Yes, any model supported by Ollama Cloud works. Update `OLLAMA_MODEL` in `.env`.

**Q: How do I change pgvector embedding dimension?**
A: Change the vector dimension in schema.sql (3072 for llama3.2, adjust for other models).

**Q: Can I use Pinecone instead of pgvector?**
A: Yes, but modify `src/sync.js` and `src/whatsapp.js` to use Pinecone SDK instead of Postgres.

**Q: How do I scale this to 10k messages/day?**
A: Use Cloud Run with `--concurrency=100 --max-instances=50`, use Postgres read replicas, and implement caching (Redis).

**Q: Is data encrypted?**
A: Add TLS to Postgres connection: `?sslmode=require` in `POSTGRES_URL`.

---

**Created:** December 2025  
**Version:** 1.0.0  
**License:** MIT
