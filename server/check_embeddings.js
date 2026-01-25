require('dotenv').config();
const { Pool } = require('pg');
const config = require('./src/config');

async function checkEmbeddings() {
  const pool = new Pool(config.database.postgres);
  
  try {
    console.log('🔌 Connecting to Postgres...');
    const client = await pool.connect();
    
    console.log('📊 Checking knowledge_vectors table...');
    
    // Count total vectors
    const countRes = await client.query('SELECT COUNT(*) FROM knowledge_vectors');
    console.log(`\n✅ Total Embeddings: ${countRes.rows[0].count}`);
    
    // Group by source (table)
    const sourceRes = await client.query(`
      SELECT metadata->>'source' as source, COUNT(*) as count 
      FROM knowledge_vectors 
      GROUP BY metadata->>'source'
    `);
    
    if (sourceRes.rows.length > 0) {
      console.log('\n📈 Breakdown by Source:');
      sourceRes.rows.forEach(row => {
        console.log(`  - ${row.source}: ${row.count} vectors`);
      });
    } else {
      console.log('\n⚠️ No embeddings found yet.');
    }

    // Show a sample
    const sampleRes = await client.query('SELECT content, metadata FROM knowledge_vectors LIMIT 1');
    if (sampleRes.rows.length > 0) {
        console.log('\n📝 Sample Entry:');
        console.log('Content:', sampleRes.rows[0].content.substring(0, 100) + '...');
        console.log('Metadata:', sampleRes.rows[0].metadata);
    }

    client.release();
  } catch (error) {
    console.error('❌ Error checking embeddings:', error);
  } finally {
    await pool.end();
  }
}

checkEmbeddings();