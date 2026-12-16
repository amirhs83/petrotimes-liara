import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const standaloneDir = path.join(root, ".next", "standalone");
const publicSrc = path.join(root, "public");
const publicDest = path.join(standaloneDir, "public");
const staticSrc = path.join(root, ".next", "static");
const staticDest = path.join(standaloneDir, ".next", "static");

if (fs.existsSync(standaloneDir)) {
  if (fs.existsSync(publicSrc)) {
    fs.cpSync(publicSrc, publicDest, { recursive: true });
    console.log("[standalone] Copied public/ -> .next/standalone/public/");
  }
  if (fs.existsSync(staticSrc)) {
    fs.cpSync(staticSrc, staticDest, { recursive: true });
    console.log("[standalone] Copied .next/static/ -> .next/standalone/.next/static/");
  }
  const imgSrc = path.join(root, "node_modules", "@img");
  const imgDest = path.join(standaloneDir, "node_modules", "@img");
  if (fs.existsSync(imgSrc)) {
    fs.cpSync(imgSrc, imgDest, { recursive: true });
    console.log("[standalone] Synced node_modules/@img -> .next/standalone/node_modules/@img/");
  }
}
