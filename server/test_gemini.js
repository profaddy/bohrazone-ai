const { GoogleGenerativeAI } = require("@google/generative-ai");
require("dotenv").config();

async function testConnection() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "your_gemini_api_key_here") {
    console.error("❌ Please set a valid GEMINI_API_KEY in .env file");
    return;
  }

  console.log("Testing connection to Google Gemini...");
  
  const genAI = new GoogleGenerativeAI(apiKey);
  const modelName = process.env.GEMINI_MODEL || "gemini-1.5-flash";

  try {
    // Test Chat Model
    console.log(`\nTesting Chat Model (${modelName})...`);
    const model = genAI.getGenerativeModel({ model: modelName });
    const result = await model.generateContent("Hello, are you working?");
    const response = await result.response;
    const text = response.text();
    console.log("✅ Chat Model Response:", text);

    // Test Embedding Model
    const embeddingModelName = process.env.GEMINI_EMBEDDING_MODEL || "text-embedding-004";
    console.log(`\nTesting Embedding Model (${embeddingModelName})...`);
    const embeddingModel = genAI.getGenerativeModel({ model: embeddingModelName });
    const embeddingResult = await embeddingModel.embedContent("Hello world");
    const embedding = embeddingResult.embedding;
    console.log(`✅ Embedding Generated! Dimension: ${embedding.values.length}`);

  } catch (error) {
    console.error("❌ Connection Failed:", error.message);
  }
}

testConnection();