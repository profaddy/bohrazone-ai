const crypto = require("crypto");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const { Ollama } = require("ollama");
const config = require("./config");

const genAI = new GoogleGenerativeAI(config.gemini.apiKey);
const embeddingModel = genAI.getGenerativeModel({
  model: config.gemini.embeddingModel,
});
const chatModel = genAI.getGenerativeModel({
  model: config.gemini.model,
});

let ollamaClient = null;
if (config.ollama && config.ollama.url) {
  const ollamaConfig = { host: config.ollama.url };
  if (config.ollama.apiKey) {
    ollamaConfig.headers = { Authorization: "Bearer " + config.ollama.apiKey };
  }
  ollamaClient = new Ollama(ollamaConfig);
}

/**
 * Get embedding for a text string
 * @param {string} text
 * @returns {Promise<number[]>}
 */
async function getEmbedding(text) {
  try {
    const result = await embeddingModel.embedContent(text);
    const embedding = result.embedding;
    return embedding.values;
  } catch (error) {
    console.error("Error generating embedding:", error);
    // Add more context to error
    if (error.response) {
      console.error("Response status:", error.response.status);
      console.error("Response body:", await error.response.text());
    }
    throw error;
  }
}

/**
 * Get embeddings for multiple texts with rate limiting
 * @param {string[]} texts
 * @returns {Promise<number[][]>}
 */
async function getEmbeddings(texts) {
  try {
    const results = [];
    // Process in batches of 5 to avoid rate limits
    const BATCH_SIZE = 5;

    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      console.log(
        `    Processing embedding batch ${
          Math.floor(i / BATCH_SIZE) + 1
        }/${Math.ceil(texts.length / BATCH_SIZE)}`,
      );
      const batch = texts.slice(i, i + BATCH_SIZE);
      const promises = batch.map((t) => getEmbedding(t));
      const batchResults = await Promise.all(promises);
      results.push(...batchResults);

      // Small delay between batches
      if (i + BATCH_SIZE < texts.length) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }

    return results;
  } catch (error) {
    console.error("Error generating embeddings:", error);
    throw error;
  }
}

/**
 * Chunk text into manageable chunks
 * @param {string} text - Raw text content
 * @param {Object} metadata - Metadata to attach to each chunk
 * @param {Number} maxTokens - Target tokens per chunk (approx)
 * @returns {Array} Array of chunk objects {id, text, metadata}
 */
function chunkText(text, metadata = {}, maxTokens = 512) {
  const chunks = [];

  if (!text || text.trim().length === 0) return chunks;

  // Simple splitting by paragraphs first
  const paragraphs = text.split(/\n\s*\n/);

  let currentChunk = "";

  for (const paragraph of paragraphs) {
    // If adding this paragraph exceeds limit, push current chunk
    if ((currentChunk + paragraph).length > maxTokens * 4) {
      // approx 4 chars per token
      if (currentChunk) {
        chunks.push({
          id: crypto.randomUUID(),
          text: currentChunk.trim(),
          metadata: { ...metadata },
        });
        currentChunk = "";
      }

      // If paragraph itself is too long, split by sentences
      if (paragraph.length > maxTokens * 4) {
        const sentences = paragraph.split(/(?<=[.?!])\s+/);
        for (const sentence of sentences) {
          if ((currentChunk + sentence).length > maxTokens * 4) {
            if (currentChunk) {
              chunks.push({
                id: crypto.randomUUID(),
                text: currentChunk.trim(),
                metadata: { ...metadata },
              });
              currentChunk = "";
            }
          }
          currentChunk += sentence + " ";
        }
      } else {
        currentChunk = paragraph + "\n\n";
      }
    } else {
      currentChunk += paragraph + "\n\n";
    }
  }

  if (currentChunk.trim()) {
    chunks.push({
      id: crypto.randomUUID(),
      text: currentChunk.trim(),
      metadata: { ...metadata },
    });
  }

  return chunks;
}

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

    if (text.length > maxTokens * 4) {
      // Split by sentences
      const sentences = text.split(/(?<=[.?!])\s+/);
      let currentChunk = "";

      for (const sentence of sentences) {
        if ((currentChunk + sentence).length > maxTokens * 4) {
          if (currentChunk) {
            chunks.push({
              id: crypto.randomUUID(),
              text: currentChunk.trim(),
              metadata: {
                source_id: doc._id?.toString() || "unknown",
                chunk_created_at: new Date().toISOString(),
              },
            });
          }
          currentChunk = sentence;
        } else {
          currentChunk += " " + sentence;
        }
      }

      if (currentChunk) {
        chunks.push({
          id: crypto.randomUUID(),
          text: currentChunk.trim(),
          metadata: {
            source_id: doc._id?.toString() || "unknown",
            chunk_created_at: new Date().toISOString(),
          },
        });
      }
    } else {
      chunks.push({
        id: crypto.randomUUID(), // Always generate a new UUID for pgvector
        text,
        metadata: {
          source_id: doc._id?.toString() || "unknown",
          chunk_created_at: new Date().toISOString(),
        },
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
    const sortedJson = JSON.stringify(
      docs.sort((a, b) =>
        a._id?.toString()?.localeCompare(b._id?.toString() || ""),
      ),
    );
    checksums[table] = crypto
      .createHash("sha256")
      .update(sortedJson)
      .digest("hex");
  }

  return checksums;
}

/**
 * Convert PDF buffer to text chunks
 */
async function pdfToChunks(pdfBuffer) {
  const pdfParse = require("pdf-parse");
  const data = await pdfParse(pdfBuffer);

  // Simple chunking - improve with unstructured.io for production
  const sentences = data.text.split(/(?<=[.?!])\s+/);
  const chunks = [];
  let current = "";

  for (const sentence of sentences) {
    if ((current + sentence).length > 2000) {
      if (current) {
        chunks.push({
          id: crypto.randomUUID(),
          text: current.trim(),
          metadata: { chunk_created_at: new Date().toISOString() },
        });
      }
      current = sentence;
    } else {
      current += " " + sentence;
    }
  }

  if (current) {
    chunks.push({
      id: crypto.randomUUID(),
      text: current.trim(),
      metadata: { chunk_created_at: new Date().toISOString() },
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

  if (queryLower.match(/order|status|track|shipping|delivery/))
    tags.push("orders");
  if (queryLower.match(/price|cost|product|item|buy|available/))
    tags.push("products");
  if (
    queryLower.match(
      /influencer|creator|commission|payout|marketing|promot|advertis|campaign/,
    )
  )
    tags.push("influencers");
  if (queryLower.match(/store|location|address|hours|open|close/))
    tags.push("stores");
  if (
    queryLower.match(
      /deeni|deen|dua|madeh|madih|risalah|rasail|sabaq|class|pdf|document|file|folder|drive/,
    )
  )
    tags.push("driveitems");

  return tags.length > 0
    ? tags
    : ["products", "orders", "influencers", "stores", "driveitems"];
}

async function chatWithLLM(fullPrompt) {
  const chat = chatModel.startChat({
    history: [
      {
        role: "user",
        parts: [{ text: "You are a helpful customer support assistant." }],
      },
      {
        role: "model",
        parts: [{ text: "Understood. I am ready to help." }],
      },
    ],
  });

  const result = await chat.sendMessage(fullPrompt);
  return result.response.text();
}

module.exports = {
  chunkJson,
  chunkText,
  calculateTableChecksums,
  pdfToChunks,
  getRelevantTags,
  getEmbedding,
  getEmbeddings,
  genAI,
  chatWithLLM,
};
