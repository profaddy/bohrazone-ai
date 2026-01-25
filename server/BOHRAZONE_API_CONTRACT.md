# BohraZone AI API Contract

## Overview

- **Base URL (examples)**
  - Development: `http://localhost:3000`
  - Production: `https://<your-domain>`

- **Protocol:** HTTP/HTTPS  
- **Format:** JSON request/response  
- **CORS:** Enabled (can call from web or mobile apps)

The backend provides a main chat endpoint plus a health endpoint. The chat endpoint:

- Uses pgvector (Postgres) embeddings for semantic search.
- Uses MongoDB collections (`products`, `stores`, `orders`, `driveitems`, etc.).
- Supports:
  - General Dawoodi Bohra community questions.
  - Product and shopping queries.
  - Per-user order lookup by phone number.
  - Deeni document lookup from `driveitems` (files/folders).

---

## 1. Chat API

### 1.1 Endpoint

`POST /api/chat`

### 1.2 Purpose

Send a user message and receive an AI-generated reply that:

- Uses vector DB (`knowledge_vectors`) with tag-based filtering (`products`, `orders`, `driveitems`, etc.).
- Uses MongoDB for real-time data (orders, driveitems, etc.).
- Supports per-user order history using the user’s phone number.
- Returns direct links for:
  - Products/categories (from configuration).
  - Orders: `https://www.digibohra.com/orders/{order_id}`
  - Deeni drive files/folders (links from `driveitems` collection).

### 1.3 Request

**Headers**

```http
Content-Type: application/json
```

**Body**

```json
{
  "message": "string, required",
  "sessionId": "string, optional",
  "userIdentifier": "string, optional"
}
```

Fields:

- `message` (required)
  - The user’s message text.
- `sessionId` (optional but recommended)
  - Conversation/session identifier for context.
  - Use a stable string per conversation or per user.
- `userIdentifier` (optional but recommended for order-related queries)
  - External user identifier, typically the user’s phone number.
  - Used to look up this user’s orders in MongoDB.

### 1.4 Response

**Success: `200 OK`**

```json
{
  "response": "string",
  "sessionId": "string",
  "timestamp": "2025-01-01T12:34:56.789Z"
}
```

- `response`: AI answer text to show in UI.
- `sessionId`: Echo of the session id used (or default).
- `timestamp`: ISO-8601 timestamp of the response.

**Example behavior**

- If `message` contains order-related words (`order`, `status`, `track`, `shipping`, `delivery`, etc.) and `userIdentifier` is provided:
  - The backend queries MongoDB `orders` collection for that phone.
  - It builds order summaries including:
    - Order ID, status, total, items, and a link:

      `https://www.digibohra.com/orders/{order_id}`

- If `message` looks like a deeni question (e.g. contains `dua`, `risalah`, `sabaq`, etc.):
  - The system uses semantic search on `knowledge_vectors`.
  - It also queries MongoDB `driveitems` to find the best matching file and folder, and includes those links.

### 1.5 Error Responses

- **400 Bad Request**

  ```json
  {
    "error": "Message is required"
  }
  ```

- **500 Internal Server Error**

  ```json
  {
    "error": "Failed to process chat message"
  }
  ```

Clients should treat non-2xx responses as errors and read the `error` field.

### 1.6 Example Client Call (JavaScript)

```js
async function sendChatMessage({ baseUrl, message, sessionId, userIdentifier }) {
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      message,
      sessionId,
      userIdentifier
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Chat API error (${res.status})`);
  }

  const data = await res.json();
  return data.response;
}
```

---

## 2. Health API

### 2.1 Endpoint

`GET /health`

### 2.2 Purpose

Check if the backend and its core dependencies (Postgres, MongoDB) are healthy.

### 2.3 Response

**Success: `200 OK`**

```json
{
  "status": "OK",
  "postgres": "connected",
  "mongodb": "connected",
  "timestamp": "2025-01-01T12:34:56.789Z"
}
```

**Error: `500 Internal Server Error`**

```json
{
  "status": "ERROR",
  "error": "string"
}
```

---

## 3. Behavior Summary

- `sessionId` controls which previous messages are used for context.
- `userIdentifier` should usually be the user’s phone number and is used to fetch that user’s orders.
- Vector DB (`knowledge_vectors`) is used with tags (`products`, `orders`, `driveitems`, etc.) for semantic search.
- Order answers include order links when possible:
  - `https://www.digibohra.com/orders/{order_id}`

