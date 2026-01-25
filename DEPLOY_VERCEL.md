# Deploy to Vercel

This guide explains how to deploy the **Hybrid BohraZone AI** to Vercel (Frontend + API) and a separate worker service (Background Tasks).

## Prerequisites
- A GitHub repository with this code.
- A [Vercel](https://vercel.com) account.
- A [PostgreSQL](https://vercel.com/postgres) (or Supabase/Neon) database with `pgvector`.
- A [MongoDB Atlas](https://www.mongodb.com/atlas) database.
- A [Google Gemini API Key](https://aistudio.google.com/).

## 1. Deploy Frontend & API (Vercel)

The `vercel.json` is already configured to serve the `client/` as a static site and `server/src/index.js` as a serverless function.

1.  **Push code to GitHub**:
    ```bash
    git add .
    git commit -m "Prepare for Vercel deployment"
    git push origin main
    ```

2.  **Import to Vercel**:
    - Go to Vercel Dashboard -> Add New -> Project.
    - Select your GitHub repository.
    - **Framework Preset**: Select `Other`.
    - **Root Directory**: Leave as `./`.

3.  **Environment Variables**:
    Add the following variables in Vercel Project Settings:
    - `POSTGRES_URL`: Connection string to your Postgres DB.
    - `MONGODB_URL`: Connection string to your MongoDB.
    - `MONGODB_DB_NAME`: Database name (e.g., `bohrazone`).
    - `GEMINI_API_KEY`: Your Google Gemini API key.
    - `GEMINI_MODEL`: `gemini-1.5-flash` (or your preferred model).

4.  **Deploy**: Click **Deploy**.

**Note**: The `/api/scrape-site` endpoint uses Puppeteer, which is heavy. It might fail on Vercel's standard plan. If you need scraping, consider using a specialized scraping service or deploying the scraper on a container-based platform.

---

## 2. Deploy Background Worker (Render/Railway/Heroku)

The background worker (MongoDB Sync + Queue Processing) must run continuously. Vercel Serverless functions **cannot** do this.

You need to deploy the exact same repo to a platform that supports long-running Node.js processes.

### Example: Render.com
1.  Create a **New Web Service** (or Background Worker).
2.  Connect the same GitHub repo.
3.  **Build Command**: `cd server && npm install`
4.  **Start Command**: `cd server && npm start`
5.  **Environment Variables**: Copy the same variables from Vercel.

This worker will:
- Watch MongoDB for changes (products, drive items).
- Update the Postgres Vector DB automatically.
