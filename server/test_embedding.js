require('dotenv').config();
const { GoogleGenerativeAI } = require("@google/generative-ai");
const config = require("./src/config");

async function testEmbedding() {
  try {
    console.log("Testing Embedding Model:", config.gemini.embeddingModel);
    const genAI = new GoogleGenerativeAI(config.gemini.apiKey);
    const model = genAI.getGenerativeModel({ model: config.gemini.embeddingModel });

    const text = "Hello world";
    console.log("Generating embedding for:", text);
    const result = await model.embedContent(text);
    const embedding = result.embedding;
    
    console.log("✅ Embedding generated successfully!");
    console.log("Length:", embedding.values.length);
    console.log("First 5 values:", embedding.values.slice(0, 5));
  } catch (error) {
    console.error("❌ Embedding test failed:", error);
    if (error.response) {
       console.error("Response status:", error.response.status);
       console.error("Response body:", await error.response.text());
    }
  }
}

testEmbedding();