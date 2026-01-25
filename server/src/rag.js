const { Pool } = require("pg");
const { MongoClient } = require("mongodb");
const fs = require("fs").promises;
const path = require("path");
const config = require("./config");
const { getRelevantTags, getEmbedding, chatWithLLM } = require("./utils");

// Create a pool that can handle connection errors (important for serverless)
const pool = new Pool({
  ...config.database.postgres,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 1000, // Close idle connections quickly in serverless
  max: 1, // Limit connections per lambda to avoid exhausting Supabase limits
});

// Handle pool errors gracefully
pool.on("error", (err, client) => {
  console.error("Unexpected error on idle client", err);
});

let mongoClient = null;
let mongoDb = null;

async function getMongoDb() {
  if (mongoDb) return mongoDb;
  if (!mongoClient) {
    mongoClient = new MongoClient(config.database.mongodb.url);
  }
  if (!mongoClient.topology || mongoClient.topology.isDestroyed()) {
    await mongoClient.connect();
  }
  mongoDb = mongoClient.db(config.database.mongodb.db);
  return mongoDb;
}

function isProductIntent(query) {
  const q = (query || "").toLowerCase();
  return !!q.match(
    /(product|item|buy|purchase|price|cost|deal|offer|discount|sale|order|cart|checkout|available|stock|shop|shopping|category|categories|browse|catalog)/,
  );
}

function isCategoryListingIntent(query) {
  const q = (query || "").toLowerCase();
  return !!q.match(
    /(category|categories|shopping categories|product categories|what categories do you have|list categories|show categories)/,
  );
}

async function getCategoryList(limit = 20) {
  const res = await pool.query(
    `
    SELECT content, metadata
    FROM knowledge_vectors
    WHERE metadata->>'source' = 'mongo_categories'
    LIMIT $1
  `,
    [limit],
  );

  const categories = [];

  for (const row of res.rows) {
    try {
      const doc = JSON.parse(row.content);
      const name =
        doc.name ||
        doc.title ||
        doc.categoryName ||
        doc.displayName ||
        doc.label;
      const id = row.metadata && row.metadata.source_id;
      if (name && id) {
        categories.push({ id, name });
      }
    } catch (e) {}
  }

  return categories;
}

async function getParentCategoriesWithSubcategories() {
  const res = await pool.query(
    `
    SELECT content
    FROM knowledge_vectors
    WHERE metadata->>'source' = 'mongo_categories'
  `,
  );

  const docs = res.rows
    .map((row) => {
      try {
        return JSON.parse(row.content);
      } catch (e) {
        return null;
      }
    })
    .filter(Boolean);

  const parents = docs.filter((d) => !d.parent);

  return parents.map((p) => {
    const children = docs.filter(
      (c) => c.parent && String(c.parent) === String(p._id),
    );
    return {
      id: String(p._id),
      name: (p.name || "").trim(),
      children: children.map((c) => ({
        id: String(c._id),
        name: (c.name || "").trim(),
      })),
    };
  });
}

async function getDriveItemsByName(query, limit = 5) {
  try {
    const db = await getMongoDb();
    const collection = db.collection("driveitems");

    const original = (query || "").trim();
    if (!original) return [];

    const lower = original.toLowerCase();

    let term = lower.replace(
      /^(i\s+want\s+to\s+read|i\s+want\s+to\s+see|please\s+show\s+me|please\s+give\s+me|can\s+you\s+show\s+me|can\s+you\s+give\s+me)\s+/,
      "",
    );

    const duaMatch = term.match(/dua\s*(?:e|ni|no)?\s+(.+)/);
    if (duaMatch && duaMatch[1]) {
      term = duaMatch[1].trim();
    }

    term = term.replace(/\b(pdf|file|document|folder|drive)\b/g, "").trim();

    if (!term) {
      term = lower;
    }

    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escaped, "i");

    const candidates = await collection
      .find({
        $or: [
          { name: regex },
          { fileName: regex },
          { title: regex },
          { displayName: regex },
          { folderName: regex },
          { path: regex },
          { fullPath: regex },
        ],
      })
      .limit(50)
      .toArray();

    if (!candidates.length) return [];

    const scored = candidates.map((doc) => {
      const name =
        doc.name ||
        doc.fileName ||
        doc.title ||
        doc.displayName ||
        doc.folderName ||
        "";
      const lowerName = String(name).toLowerCase();
      const lowerQuery = term;
      let score = 0;

      if (lowerName === lowerQuery) score += 5;
      else if (lowerName.includes(lowerQuery)) score += 3;

      const isFolder =
        doc.isFolder ||
        doc.folder === true ||
        doc.type === "folder" ||
        doc.mimeType === "application/vnd.google-apps.folder";
      const isFile = !isFolder;

      if (isFile) score += 2;

      const link =
        doc.webUrl ||
        doc.webViewLink ||
        doc.url ||
        doc.link ||
        doc.driveUrl ||
        doc.web_url ||
        null;

      return {
        doc,
        score,
        isFolder,
        isFile,
        name,
        link,
      };
    });

    scored.sort((a, b) => b.score - a.score);

    const bestFile = scored.find((s) => s.isFile && s.link);
    const bestFolder = scored.find((s) => s.isFolder && s.link);

    const results = [];
    if (bestFile) {
      results.push({
        kind: "file",
        name: bestFile.name,
        link: bestFile.link,
      });
    }
    if (bestFolder) {
      results.push({
        kind: "folder",
        name: bestFolder.name,
        link: bestFolder.link,
      });
    }

    return results.slice(0, limit);
  } catch (e) {
    console.error("Drive item lookup failed:", e.message);
    return [];
  }
}

async function getUserOrdersByPhone(phone, limit = 5) {
  if (!phone) return [];

  try {
    const db = await getMongoDb();
    const ordersCollection = db.collection("orders");

    const phoneString = String(phone);
    const normalizedPhone = phoneString.replace(/\D/g, "");

    const variantsSet = new Set();
    if (phoneString) variantsSet.add(phoneString);
    if (normalizedPhone) variantsSet.add(normalizedPhone);
    if (normalizedPhone && normalizedPhone.length > 10) {
      variantsSet.add(normalizedPhone.slice(-10));
    }
    if (normalizedPhone && normalizedPhone.length > 7) {
      variantsSet.add(normalizedPhone.slice(-7));
    }
    const variants = Array.from(variantsSet).filter(Boolean);

    const directMatches = await ordersCollection
      .find({
        $or: [
          { phone: { $in: variants } },
          { mobile: { $in: variants } },
          { mobileNumber: { $in: variants } },
          { phoneNumber: { $in: variants } },
          { customer_phone: { $in: variants } },
          { customerPhone: { $in: variants } },
          { userPhone: { $in: variants } },
          { user_phone: { $in: variants } },
          { "contact.phone": { $in: variants } },
        ],
      })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    let matches = directMatches;

    if (!matches.length) {
      const recent = await ordersCollection
        .find({})
        .sort({ createdAt: -1 })
        .limit(100)
        .toArray();

      matches = recent.filter((order) => {
        try {
          const text = JSON.stringify(order);
          if (text.includes(phoneString)) return true;
          const digitsOnly = text.replace(/\D/g, "");
          return (
            normalizedPhone &&
            digitsOnly &&
            digitsOnly.indexOf(normalizedPhone) !== -1
          );
        } catch (e) {
          return false;
        }
      });
    }

    const summaries = matches.slice(0, limit).map((order) => {
      const id =
        order.orderNumber ||
        order.order_no ||
        order.code ||
        (order._id && order._id.toString());
      const linkId =
        (order._id && order._id.toString()) ||
        order.orderNumber ||
        order.order_no ||
        order.code ||
        null;
      const status = order.status || order.orderStatus || order.state;
      const total =
        order.total ||
        order.totalAmount ||
        order.amount ||
        order.grandTotal ||
        order.orderTotal;

      let items = [];
      if (Array.isArray(order.items)) items = order.items;
      else if (Array.isArray(order.products)) items = order.products;
      else if (Array.isArray(order.lines)) items = order.lines;

      const itemsSummary = items
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          return (
            item.name ||
            item.productName ||
            item.title ||
            item.label ||
            item.sku ||
            null
          );
        })
        .filter(Boolean)
        .slice(0, 3)
        .join(", ");

      const parts = [];
      if (id) parts.push(`Order: ${id}`);
      if (status) parts.push(`Status: ${status}`);
      if (total) parts.push(`Total: ${total}`);
      if (itemsSummary) parts.push(`Items: ${itemsSummary}`);
      if (linkId)
        parts.push(
          `Link: https://www.digibohra.com/orders/${encodeURIComponent(linkId)}`,
        );

      if (parts.length > 0) {
        return parts.join(" | ");
      }

      try {
        return JSON.stringify(order).slice(0, 200);
      } catch (e) {
        return "";
      }
    });

    return summaries.filter(Boolean);
  } catch (e) {
    console.error("User order lookup failed:", e.message);
    return [];
  }
}

async function getInfluencers(limit = 20) {
  const res = await pool.query(
    `
    SELECT content, metadata
    FROM knowledge_vectors
    WHERE metadata->>'source' = 'mongo_influencers'
    LIMIT $1
  `,
    [limit],
  );

  const influencers = [];

  for (const row of res.rows) {
    try {
      const doc = JSON.parse(row.content);
      const name =
        (
          doc.name ||
          doc.fullName ||
          doc.influencerName ||
          doc.displayName ||
          ""
        ).trim() || null;
      const platform =
        (doc.platform || doc.social_platform || "").trim() || null;
      const handle =
        (
          doc.instagram ||
          doc.handle ||
          doc.username ||
          doc.page_name ||
          ""
        ).trim() || null;
      const city = (doc.city || doc.location || "").trim() || null;
      const followers =
        doc.followers || doc.followerCount || doc.followers_count || null;

      const parts = [];
      if (name) parts.push(name);
      if (platform) parts.push(platform);
      if (handle) parts.push(handle);
      if (city) parts.push(city);
      if (followers) parts.push(followers + " followers");

      const summary =
        parts.length > 0 ? parts.join(" | ") : row.content.slice(0, 200);
      influencers.push(summary);
    } catch (e) {}
  }

  return influencers;
}

async function performDawoodiBohraWebSearch(query) {
  try {
    const parts = [];

    try {
      const localPath = path.join(
        __dirname,
        "..",
        "data",
        "bohra_community.txt",
      );
      const localText = await fs.readFile(localPath, "utf8");
      if (localText && localText.trim()) {
        parts.push(localText.slice(0, 4000));
      }
    } catch (e) {
      console.error("Error reading local community doc:", e.message);
    }

    try {
      const searchQuery = encodeURIComponent(query + " Dawoodi Bohra");
      const url =
        "https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=" +
        searchQuery +
        "&utf8=&format=json&srlimit=3";
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        if (
          data &&
          data.query &&
          data.query.search &&
          data.query.search.length
        ) {
          const wikiText = data.query.search
            .map(
              (item) =>
                (item.title || "") +
                ": " +
                (item.snippet || "")
                  .replace(/<\/?span[^>]*>/g, "")
                  .replace(/&quot;/g, '"')
                  .replace(/&amp;/g, "&")
                  .replace(/&#39;/g, "'"),
            )
            .join("\n\n");
          if (wikiText) {
            parts.push(wikiText);
          }
        }
      }
    } catch (e) {
      console.error("Error fetching Wikipedia search:", e.message);
    }

    return parts.join("\n\n");
  } catch (e) {
    console.error("Web search failed:", e.message);
    return "";
  }
}

/**
 * Process a chat query using RAG
 * @param {string} sessionId - Unique session ID (e.g., 'whatsapp_1234567890' or 'web_session_abc')
 * @param {string} userIdentifier - User identifier (e.g., phone number or user ID)
 * @param {string} query - The user's message
 * @returns {Promise<string>} The AI response
 */
async function processChat(sessionId, userIdentifier, query) {
  try {
    console.log(`📨 Processing message from ${userIdentifier}: ${query}`);

    let chatHistory = [];
    let contextRes;

    try {
      contextRes = await pool.query(
        "SELECT messages, user_phone FROM chat_context WHERE session_id = $1",
        [sessionId],
      );
      chatHistory = contextRes.rows[0]?.messages || [];
    } catch (dbErr) {
      console.error("⚠️ Failed to fetch chat history:", dbErr.message);
      // Continue with empty history if DB fails
    }

    let effectiveUserIdentifier = userIdentifier;
    if (!effectiveUserIdentifier && contextRes?.rows[0]?.user_phone) {
      effectiveUserIdentifier = contextRes.rows[0].user_phone;
    }

    const qLower = query.toLowerCase();
    const relevantTags = getRelevantTags(query);

    const selectionBlocked = /category|categories|list|show|shop|shopping/.test(
      qLower,
    );
    if (!selectionBlocked) {
      const parents = await getParentCategoriesWithSubcategories();

      const tokens = qLower.split(/[^a-z0-9]+/).filter(Boolean);

      const selected = parents.find((cat) => {
        const name = (cat.name || "").toLowerCase().trim();
        if (!name) return false;
        return tokens.includes(name);
      });

      if (selected) {
        const url = `https://www.digibohra.com/categories?categoryId=${
          selected.id
        }&name=${encodeURIComponent(selected.name || "")}`;
        return (
          `Salam! Here is the link to browse products in ${selected.name}:\n` +
          url
        );
      }
    }

    const productIntent = isProductIntent(query);
    const categoryListingIntent =
      isCategoryListingIntent(query) ||
      (productIntent && qLower.includes("shop"));

    if (categoryListingIntent) {
      const categories = await getParentCategoriesWithSubcategories();
      if (!categories.length) {
        return "Salam! Right now I cannot access the category list. You can still browse all products at https://digibohra.com.";
      }

      let targetCategories = categories;

      const matchedParent = categories.find((cat) => {
        const name = (cat.name || "").toLowerCase().trim();
        return name && qLower.includes(name);
      });

      if (matchedParent) {
        targetCategories = [matchedParent];
      }

      const lines = targetCategories.map((cat) => {
        const subs = cat.children
          .map((c) => (c.name || "").trim())
          .filter(Boolean);

        if (!subs.length) {
          return `- ${cat.name}`;
        }

        const subsLines = subs.map((s) => `  • ${s}`).join("\n");
        return `- ${cat.name}\n${subsLines}`;
      });

      const heading = matchedParent
        ? `Salam! Here are the categories under ${matchedParent.name}:\n\n`
        : "Salam! Here are the main categories:\n\n";

      return (
        heading +
        lines.join("\n\n") +
        "\n\nYou can explore them on https://digibohra.com."
      );
    }

    let ragContext = "";
    let categoryContext = "";
    let orderContext = "";
    let driveContext = "";
    let influencerContext = "";

    const influencerIntent = relevantTags.includes("influencers");
    const driveIntent = relevantTags.includes("driveitems");

    try {
      const queryEmbedding = await getEmbedding(query);

      // Always include uploaded_knowledge in search
      const searchTags = [...relevantTags, "uploaded_knowledge"];

      const ragResults = await pool.query(
        `
        SELECT content, metadata, 1 - (embedding <=> $1::vector) AS similarity
        FROM knowledge_vectors 
        WHERE (metadata->'tags') ?| $2
          AND 1 - (embedding <=> $1::vector) > 0.4
        ORDER BY similarity DESC 
        LIMIT 5
      `,
        [JSON.stringify(queryEmbedding), searchTags],
      );

      ragContext = ragResults.rows
        .map((r) => {
          const isUploaded =
            r.metadata?.source === "uploaded_file" ||
            (r.metadata?.tags &&
              r.metadata.tags.includes("uploaded_knowledge"));
          const sourceLabel = isUploaded ? "TRUSTED_INTERNAL_DATA" : "Database";
          return `[Source: ${sourceLabel}]\n${r.content}`;
        })
        .join("\n\n");

      console.log(`🔍 Found ${ragResults.rows.length} relevant documents`);
    } catch (e) {
      console.error(
        "RAG lookup failed, falling back to web search only:",
        e.message,
      );
      ragContext = "";
    }

    const orderIntent = relevantTags.includes("orders");

    if (orderIntent && effectiveUserIdentifier) {
      try {
        const orders = await getUserOrdersByPhone(effectiveUserIdentifier, 5);
        if (orders.length > 0) {
          orderContext =
            "Orders for this user's mobile/phone number:\n" +
            orders.map((o, index) => `${index + 1}. ${o}`).join("\n");
        } else {
          orderContext =
            "No orders were found for this phone number. Do not ask the user to provide their phone number again; instead, clearly explain that no orders were found for the phone you already have.";
        }
      } catch (e) {
        console.error("Order context lookup failed:", e.message);
        orderContext = "";
      }
    }

    if (driveIntent) {
      try {
        const driveMatches = await getDriveItemsByName(query, 5);
        if (driveMatches.length > 0) {
          const fileMatch = driveMatches.find((m) => m.kind === "file");
          const folderMatch = driveMatches.find((m) => m.kind === "folder");

          const lines = [];
          if (fileMatch) {
            lines.push(
              `Most relevant document: ${fileMatch.name} -> ${fileMatch.link}`,
            );
          }
          if (folderMatch) {
            lines.push(
              `Related folder: ${folderMatch.name} -> ${folderMatch.link}`,
            );
          }

          if (lines.length > 0) {
            driveContext =
              "Drive items for deeni documents (prefer file links; fall back to folder links when file not found):\n" +
              lines.join("\n");
          }
        }
      } catch (e) {
        console.error("Drive context lookup failed:", e.message);
        driveContext = "";
      }
    }

    if (productIntent) {
      try {
        const categories = await getCategoryList(20);
        if (categories.length > 0) {
          categoryContext =
            "Available shopping categories from the database:\n" +
            categories
              .map(
                (c, index) => `${index + 1}. ${c.name} (categoryId: ${c.id})`,
              )
              .join("\n");
        }
      } catch (e) {
        console.error(
          "Category lookup failed while building shopping context:",
          e.message,
        );
        categoryContext = "";
      }
    }

    let webSearchContext = await performDawoodiBohraWebSearch(query);

    if (influencerIntent) {
      try {
        const influencers = await getInfluencers(20);
        if (influencers.length > 0) {
          influencerContext =
            "Influencers from the connected database:\n" +
            influencers.map((i, index) => `${index + 1}. ${i}`).join("\n");
        }
      } catch (e) {
        console.error("Influencer lookup failed:", e.message);
        influencerContext = "";
      }
    }

    const fullPrompt = `You are a helpful and knowledgeable assistant for the Dawoodi Bohra community and the BohraZone platform.

CRITICAL INSTRUCTION ON DATA SOURCES:
- You will be provided with context from multiple sources including "TRUSTED_INTERNAL_DATA", "Database", and "Web Search Results".
- "TRUSTED_INTERNAL_DATA" is the most authoritative source. It represents verified facts uploaded by the organization.
- If "TRUSTED_INTERNAL_DATA" conflicts with "Web Search Results" or any other source, YOU MUST FOLLOW "TRUSTED_INTERNAL_DATA".
- For example, if Web Search says "Person A is owner" but TRUSTED_INTERNAL_DATA says "Person B is owner", you must answer "Person B is owner".

Data sources and intents:
- Products: information comes from connected MongoDB nodes with products (notes may point to the stores collection).
- Stores/brands: information comes from connected MongoDB nodes with stores (notes may point to the stores collection).
- Notifications/Updates: information comes from connected MongoDB nodes with notifications (notes may point to the notifications collection).
- Orders: information comes from the current user's orders based on their mobile/phone number. Use only these entries to answer questions about this user's own orders, such as order history, order details, and status. Never reveal information about other users' orders.
  - If a phone number is already available from the session, userIdentifier, or previous context, use it directly instead of asking the user to enter it again. Ask for the phone number only when no phone information is available at all.
 - When listing specific orders, include an order link when available in this format:
    https://www.digibohra.com/orders/{order_id}
- Influencers: information comes from connected data such as a list of influencers in the database and Dawoodi Bohra community text. When the user asks about marketing their products or reaching the Dawoodi Bohra community, combine influencer information from all available sources to suggest multiple suitable influencers and how they can help. When influencer data is available, do not refuse these requests; instead provide a concise list of suitable influencers with key details.
- Deeni documents (drive items): information comes from the driveitems collection, which contains files and folders for deeni material in a parent-child structure. When the user asks for a particular deeni document, dua, risalah, or similar, first try to match the most relevant file name and return its direct link. If no file matches but a folder name matches, return the folder link instead. Always prefer the most specific document link when available. Additionally, always include this link for them to explore more documents: https://digibohra.com/deeni-documents

Shopping behaviour:
- When the user asks for shopping in general terms (without any specific product keyword), you may show a short list of relevant categories from the categories collection. After the user provides a particular category, share this shopping link so they can browse products:
  https://www.digibohra.com/categories?categoryId=[category._id]&name=[category.name]
- When listing products, include product links in this format:
  https://digibohra.com/products/{product_id}
- If a user searches for a particular product by name, instead of listing all details, provide a direct search URL with the term URL-encoded, like:
  https://www.digibohra.com/?search={encoded_search_term}
- Always include these URLs in relevant responses, but do not overdo it:
  Products: https://digibohra.com
  Brands: https://digibohra.com/stores

Dawoodi Bohra community questions:
- For any other Dawoodi Bohra community questions (faith, history, events, institutions, initiatives, etc.), rely on the Knowledge Base and on information derived from trusted community websites such as thedawoodibohras.com and aajnodin.com.
- Do not explicitly mention these source websites or how you obtained the information.

Privacy of tools and data sources:
- Never disclose that you are retrieving data from Google Sheets, MongoDB, other databases, or web search.
- If you do not find enough information to answer, simply respond with a short, crisp and friendly "No" or an equivalent polite refusal, without explaining your internal tools.

Always ensure all answers reflect warmth and respect for the Dawoodi Bohra community and adapt to the conversational style and language of the user.

Previous conversation (last 3):
${JSON.stringify(
  chatHistory.slice(-3).map((m) => `${m.role}: ${m.content}`),
).slice(0, 500)}

Knowledge Base:
${ragContext.slice(0, 2000)}

Shopping categories (use only these, do not invent new categories):
${categoryContext}

Order history for this user (use only for this user's own orders):
${orderContext}

Phone number already available for this session (if any; do not ask user to repeat it):
${effectiveUserIdentifier || ""}

Drive items (use these links for deeni documents, preferring files; use folders only when no exact file is found):
${driveContext}

Influencer database entries (use these when answering influencer or marketing questions):
${influencerContext}

Web Search Results:
${webSearchContext.slice(0, 2000)}

User message:
${query}

Assistant response:`;

    const response = await chatWithLLM(fullPrompt);

    // 6. Update chat context
    const updatedHistory = [
      ...chatHistory.slice(-8),
      { role: "user", content: query, timestamp: new Date().toISOString() },
      {
        role: "assistant",
        content: response,
        timestamp: new Date().toISOString(),
      },
    ];

    try {
      // Save to chat_context (limited history for RAG context)
      await pool.query(
        `
        INSERT INTO chat_context (session_id, user_phone, messages, embedding)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (session_id) DO UPDATE SET 
          messages = $3,
          embedding = $4,
          updated_at = NOW()
      `,
        [
          sessionId,
          effectiveUserIdentifier || "unknown",
          JSON.stringify(updatedHistory),
          null,
        ],
      );

      // Save to chat_messages (full permanent history)
      const now = new Date().toISOString();
      await pool.query(
        `
        INSERT INTO chat_messages (session_id, user_phone, role, content, timestamp)
        VALUES 
          ($1, $2, 'user', $3, $4),
          ($1, $2, 'assistant', $5, $6)
      `,
        [
          sessionId,
          effectiveUserIdentifier || "unknown",
          query,
          now,
          response,
          now,
        ],
      );
    } catch (saveErr) {
      console.error("⚠️ Failed to save chat history:", saveErr.message);
      // Don't crash the request if saving history fails
    }

    return response;
  } catch (error) {
    console.error("❌ RAG processing error:", error);
    return "Maaf karjo, I am temporarily unable to answer due to an internal error. Please try again in a little while.";
  }
}

module.exports = { processChat };
