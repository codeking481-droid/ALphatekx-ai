module.exports = {
  apps: [{
    name: 'biz-computer',
    script: 'server/biz-computer.js',
    cwd: __dirname,
    instances: 1,
    exec_mode: 'fork',
    autorestart: true,
    max_restarts: 20,
    restart_delay: 1000,
    watch: false,
    env: {
      NODE_ENV: 'production',
      BIZ_COMPUTER_PORT: '3020',
      BIZ_COMPUTER_HOST: '127.0.0.1',
      BIZ_COMPUTER_DISPLAY: ':99',
      BIZ_COMPUTER_CHROMIUM_PATH: '/usr/bin/chromium-browser',
    },
  }],
}
