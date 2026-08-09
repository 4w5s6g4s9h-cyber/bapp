import indexHtml from "../index.html?raw";
import manifest from "../manifest.webmanifest?raw";
import icon from "../icon.svg?raw";
import serviceWorker from "../sw.js?raw";
import style from "../css/style.css?raw";
import theme from "../js/theme.js?raw";
import data from "../js/data.js?raw";
import ml from "../js/ml.js?raw";
import charts from "../js/charts.js?raw";
import portfolioMath from "../js/portfolio-math.js?raw";
import backtest from "../js/backtest.js?raw";
import catalog from "../js/catalog.js?raw";
import dca from "../js/dca.js?raw";
import importer from "../js/importer.js?raw";
import alerts from "../js/alerts.js?raw";
import backup from "../js/backup.js?raw";
import cloudSync from "../js/cloud-sync.js?raw";
import app from "../js/app.js?raw";

interface TrackerAsset {
  body: string;
  contentType: string;
}

const htmlType = "text/html; charset=utf-8";
const javascriptType = "text/javascript; charset=utf-8";

const TRACKER_ASSETS: Readonly<Record<string, TrackerAsset>> = Object.freeze({
  "index.html": { body: indexHtml, contentType: htmlType },
  "manifest.webmanifest": { body: manifest, contentType: "application/manifest+json; charset=utf-8" },
  "icon.svg": { body: icon, contentType: "image/svg+xml; charset=utf-8" },
  "sw.js": { body: serviceWorker, contentType: javascriptType },
  "css/style.css": { body: style, contentType: "text/css; charset=utf-8" },
  "js/theme.js": { body: theme, contentType: javascriptType },
  "js/data.js": { body: data, contentType: javascriptType },
  "js/ml.js": { body: ml, contentType: javascriptType },
  "js/charts.js": { body: charts, contentType: javascriptType },
  "js/portfolio-math.js": { body: portfolioMath, contentType: javascriptType },
  "js/backtest.js": { body: backtest, contentType: javascriptType },
  "js/catalog.js": { body: catalog, contentType: javascriptType },
  "js/dca.js": { body: dca, contentType: javascriptType },
  "js/importer.js": { body: importer, contentType: javascriptType },
  "js/alerts.js": { body: alerts, contentType: javascriptType },
  "js/backup.js": { body: backup, contentType: javascriptType },
  "js/cloud-sync.js": { body: cloudSync, contentType: javascriptType },
  "js/app.js": { body: app, contentType: javascriptType },
});

export function getTrackerAssetResponse(pathname: string, method: string): Response {
  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const relativePath = pathname.slice("/tracker/".length) || "index.html";
  const asset = TRACKER_ASSETS[relativePath];
  if (!asset) return new Response("Not Found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });

  return new Response(method === "HEAD" ? null : asset.body, {
    headers: { "Content-Type": asset.contentType },
  });
}
