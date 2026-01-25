-- Enable pgvector extension
CREATE EXTENSION IF NOT EXISTS vector;

-- Knowledge vectors table for RAG
CREATE TABLE IF NOT EXISTS knowledge_vectors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  content TEXT NOT NULL,
  metadata JSONB NOT NULL,
  embedding VECTOR(768),
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Chat context table for conversation history
CREATE TABLE IF NOT EXISTS chat_context (
  session_id VARCHAR PRIMARY KEY,
  user_phone VARCHAR NOT NULL,
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  embedding VECTOR(768),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Sync checksums for drift detection
CREATE TABLE IF NOT EXISTS sync_checksums (
  table_name VARCHAR PRIMARY KEY,
  checksum VARCHAR(64) NOT NULL,
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Performance indexes
CREATE INDEX IF NOT EXISTS idx_knowledge_embedding 
  ON knowledge_vectors USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_knowledge_metadata 
  ON knowledge_vectors USING gin (metadata);

CREATE INDEX IF NOT EXISTS idx_chat_embedding 
  ON chat_context USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_sync_checksums 
  ON sync_checksums (table_name);

CREATE INDEX IF NOT EXISTS idx_chat_updated 
  ON chat_context (updated_at DESC);
