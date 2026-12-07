/**
 * pm2 ecosystem for the weekly gdgame crawler.
 *
 *   pm2 start ecosystem.config.cjs        # production, every Monday 02:00
 *   CRAWL_ARGS="--pages=2" pm2 start ecosystem.config.cjs --no-autorestart
 *
 * `cron_restart` + `autorestart:false` makes pm2 start the one-shot crawler
 * on schedule, let it exit, and wait for the next schedule.
 *
 * If HTTPS_PROXY is set when pm2 starts, the child gets it together with
 * Node's --use-env-proxy, so fetch() actually goes through the proxy:
 *
 *   HTTPS_PROXY=http://127.0.0.1:7890 pm2 start ecosystem.config.cjs
 *
 * Node >= 24 is required for --use-env-proxy.
 */
const httpsProxy = process.env.HTTPS_PROXY || process.env.https_proxy || "";
const httpProxy = process.env.HTTP_PROXY || process.env.http_proxy || httpsProxy;
const noProxy = process.env.NO_PROXY || process.env.no_proxy || "";
const nodeOptions = [process.env.NODE_OPTIONS, httpsProxy ? "--use-env-proxy" : ""]
  .filter(Boolean)
  .join(" ");

module.exports = {
  apps: [
    {
      name: "gdgame-crawler",
      script: "src/crawl.js",
      cwd: __dirname,
      interpreter: "node",
      args: process.env.CRAWL_ARGS || "--pages=50 --push",

      // One-shot job: never loop on exit; cron_restart wakes it up.
      autorestart: false,
      watch: false,
      cron_restart: process.env.CRAWL_CRON || "0 2 * * 1",

      time: true,
      merge_logs: true,
      out_file: "./logs/crawl.out.log",
      error_file: "./logs/crawl.err.log",
      max_memory_restart: "512M",

      env: {
        NODE_ENV: "production",
        ...(httpsProxy
          ? {
              HTTPS_PROXY: httpsProxy,
              HTTP_PROXY: httpProxy,
              NODE_OPTIONS: nodeOptions,
              ...(noProxy ? { NO_PROXY: noProxy } : {}),
            }
          : {}),
      },
    },
  ],
};
