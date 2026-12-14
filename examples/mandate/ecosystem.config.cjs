// PM2: runs the five services on one machine. Each reads .env from this folder and keeps
// its state in DATA_DIR (default .data). Only the gateway is meant to be reachable from outside.
//
//   npm start                  start all (pm2 start ecosystem.config.cjs)
//   npx pm2 start ecosystem.config.cjs --only mal     one service
//   npm run logs | status | restart | stop

const services = ["mal", "mandate", "orchard", "tessera", "gateway"];

module.exports = {
  apps: services.map((name) => ({
    name,
    script: `${name}/main.ts`,
    cwd: __dirname,
    interpreter: "node",
    node_args: "--import tsx --env-file-if-exists=.env",
    env: { NODE_ENV: "production" },
    autorestart: true,
    max_restarts: 50,
    exp_backoff_restart_delay: 1000,
    time: true,
  })),
};
