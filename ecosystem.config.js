module.exports = {
  apps: [
    {
      name: 'controlid-backend',
      script: './backend/server.js',
      env: {
        NODE_ENV: 'production',
        PORT: 3001,
        DB_DRIVER: 'pg',
      },
      env_production: {
        NODE_ENV: 'production',
      }
    }
  ]
};
