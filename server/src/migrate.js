const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const config = require('./config');

async function migrate() {
  console.log('Starting database migration...');
  
  // Create a pool using the config which now includes SSL
  const pool = new Pool(config.database.postgres);
  
  try {
    // Read the schema file
    const schemaPath = path.join(__dirname, '..', 'sql', 'schema.sql');
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    
    console.log('Connecting to database...');
    const client = await pool.connect();
    
    try {
      console.log('Applying schema...');
      await client.query(schemaSql);
      console.log('Schema applied successfully!');
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

migrate();
