# Deploy to Vercel (Fully Serverless)

This guide explains how to deploy the **Hybrid BohraZone AI** to Vercel using MongoDB Atlas Triggers for background sync. This eliminates the need for a separate "Worker" server.

## 1. Deploy API (Vercel)

1.  **Push code to GitHub**:

    ```bash
    git push origin main
    ```

2.  **Import to Vercel**:
    - Project Settings -> Environment Variables:
      - `POSTGRES_URL`: Your Postgres Connection String.
      - `MONGODB_URL`: Your MongoDB Connection String.
      - `GEMINI_API_KEY`: Google AI Studio Key.
      - `SYNC_API_KEY`: **Create a random secret string** (e.g., `my-secret-key-123`). You will use this in MongoDB Atlas.

3.  **Deploy**.

## 2. Setup MongoDB Atlas Triggers (The "Serverless Worker")

**Note:** You must do this on the **MongoDB Atlas Website** (cloud.mongodb.com). This feature is **NOT** available in the MongoDB Compass desktop app.

Instead of running a server to watch for changes, we will ask MongoDB to **call your API** when data changes.

1.  Log in to **[MongoDB Atlas Dashboard](https://cloud.mongodb.com)**.
2.  In the left sidebar, click **Triggers** (under "Services").
3.  Click **Add Trigger**.
4.  **Trigger Source**:
    - Cluster: Your Cluster.
    - Database: `bohrazone`.
    - Collection: `products` (Repeat this process for `driveitems`).
    - Operation Type: Insert, Update, Replace, Delete.
    - Full Document: **Enabled**.
5.  **Function**:
    - Select **Function**.
    - Paste this code:

      ```javascript
      exports = async function (changeEvent) {
        // A Database Trigger will always call a function with a changeEvent.
        // Documentation on ChangeEvents: https://www.mongodb.com/docs/manual/reference/change-events

        // Get the "FullDocument" present in the Insert/Replace/Update ChangeEvents
        const doc = changeEvent.fullDocument;
        const operation = changeEvent.operationType;
        const table = changeEvent.ns.coll; // Automatically gets "driveitems" or "products"

        // Access the _id of the changed document:
        const docId = changeEvent.documentKey._id;

        // Prepare the payload for your Vercel API
        const payload = {
          doc: doc, // Will be null for delete
          table: table,
          operation: operation,
          docId: docId, // Send ID for deletes
        };

        // Call your Vercel API
        // NOTE: context.http.post is the specific Atlas function to make HTTP requests
        try {
          const response = await context.http.post({
            url: "https://YOUR-VERCEL-APP.vercel.app/api/sync-webhook",
            headers: {
              "Content-Type": ["application/json"],
              "x-api-key": ["YOUR_SYNC_API_KEY"], // Must match the SYNC_API_KEY in Vercel
            },
            body: payload,
            encodeBodyAsJSON: true,
          });
          console.log("Sync response:", response.body.text());
        } catch (err) {
          console.error("Error calling Vercel webhook:", err.message);
        }
      };
      ```

      > **IMPORTANT**: You must replace `YOUR-VERCEL-APP` with your actual Vercel project domain. You cannot use `localhost`. You must deploy to Vercel first to get this URL.

6.  **Save**.

## Troubleshooting

### "Failed to fetch (services.cloud.mongodb.com)"

This error means MongoDB Atlas cannot reach your API URL.

1.  **Check the URL**: Did you replace `YOUR-VERCEL-APP` with your actual Vercel domain?
2.  **No Localhost**: You cannot use `http://localhost:3000` inside MongoDB Atlas. Atlas runs in the cloud and cannot see your computer.
3.  **Deploy First**: You must deploy your app to Vercel _before_ setting up this trigger, so you have a live URL to paste.

Now, whenever you add a product to MongoDB, Atlas will trigger your Vercel function to update the Vector Database. Zero idle servers!
