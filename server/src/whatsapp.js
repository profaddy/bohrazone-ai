const config = require('./config');
const { processChat } = require('./rag');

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
      
      const session_id = `whatsapp_${from}`;
      
      const response = await processChat(session_id, from, query);
      
      // Send WhatsApp reply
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
