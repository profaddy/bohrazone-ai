require("dotenv").config();

module.exports = {
  server: {
    port: process.env.PORT || 3000,
    env: process.env.NODE_ENV || "development",
  },
  database: {
    postgres: {
      host: process.env.POSTGRES_HOST,
      port: process.env.POSTGRES_PORT
        ? parseInt(process.env.POSTGRES_PORT)
        : 5432,
      database: process.env.POSTGRES_DB,
      user: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      // Fallback to connection string if provided
      connectionString: process.env.POSTGRES_URL,
      ssl: { rejectUnauthorized: false }, // Required for Supabase/Cloud
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    },
    mongodb: {
      url: process.env.MONGODB_URL,
      db: process.env.MONGODB_DB || "ragbot",
    },
    redis: process.env.REDIS_URL || "redis://localhost:6379",
  },
  llm: {
    provider: process.env.LLM_PROVIDER || "gemini",
  },
  ollama: {
    url: process.env.OLLAMA_URL || "https://ollama.com",
    apiKey: process.env.OLLAMA_API_KEY,
    model: process.env.OLLAMA_MODEL || "llama3-chatqa",
  },
  gemini: {
    apiKey: process.env.GEMINI_API_KEY,
    model: "gemini-2.0-flash-exp", // Updated to a valid model version
    embeddingModel: process.env.GEMINI_EMBEDDING_MODEL || "text-embedding-004",
  },
  whatsapp: {
    token: process.env.WHATSAPP_TOKEN,
    phoneId: process.env.WHATSAPP_PHONE_ID,
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || "your_verify_token",
  },
  tables: {
    toSync: ["driveitems"],
  },
};
