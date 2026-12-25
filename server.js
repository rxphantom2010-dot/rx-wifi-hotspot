const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const admin = require("firebase-admin");

const root = path.join(__dirname, "public");
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml"
};

const defaultPackages = [
  { name: "দৈনিক", days: 1, price: 10 },
  { name: "সাপ্তাহিক", days: 7, price: 50 },
  { name: "১৫ দিনের", days: 15, price: 70 },
  { name: "মাসিক", days: 30, price: 100 }
];
let packages = defaultPackages.map(item => ({ ...item }));
let db = null;
let firestoreSetupError = null;

const firestoreInit = (async () => {
  const rawCredentials = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!rawCredentials) return;
  try {
    const serviceAccount = JSON.parse(rawCredentials);
    if (!serviceAccount.project_id || !serviceAccount.private_key || !serviceAccount.client_email) {
      throw new Error("Service account JSON is missing required fields");
    }
    if (!admin.apps.length) {
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    }
    db = admin.firestore();
    const docRef = db.collection("rxWifiConfig").doc("packages");
    const snapshot = await docRef.get();
    if (snapshot.exists && validPackages(snapshot.data().packages)) {
      packages = snapshot.data().packages.map(item => ({
        name: item.name.trim(),
        days: Number(item.days),
        price: Number(item.price)
      }));
    } else {
      await docRef.set({ packages, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    }
    console.log("Firestore package storage is ready.");
  } catch (error) {
    firestoreSetupError = error;
    console.error("Firestore setup failed:", error.message);
  }
})();

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 20000) {
        reject(new Error("Request too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); }
      catch { reject(new Error("Invalid JSON")); }
    });
    req.on("error", reject);
  });
}

function validPackages(value) {
  return Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 20 &&
    value.every(item =>
      item &&
      typeof item.name === "string" &&
      item.name.trim().length > 0 &&
      item.name.trim().length <= 28 &&
      Number.isInteger(Number(item.days)) &&
      Number(item.days) >= 1 &&
      Number(item.days) <= 3650 &&
      Number.isFinite(Number(item.price)) &&
      Number(item.price) >= 0 &&
      Number(item.price) <= 100000
    );
}

function adminAuthorized(req) {
  const expected = process.env.ADMIN_KEY || "";
  const supplied = req.headers["x-admin-key"] || "";
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function storageStatus() {
  await firestoreInit;
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON && firestoreSetupError) {
    return { error: "Persistent storage is not ready. Check Firebase configuration." };
  }
  return { mode: db ? "firestore" : "temporary-memory-demo" };
}

const server = http.createServer(async (req, res) => {
  const pathname = (req.url || "/").split("?")[0];

  if (pathname === "/api/packages" && (req.method === "GET" || req.method === "PUT")) {
    const storage = await storageStatus();
    if (storage.error) return sendJson(res, 503, { error: storage.error });

    if (req.method === "GET") {
      try {
        if (db) {
          const snapshot = await db.collection("rxWifiConfig").doc("packages").get();
          if (snapshot.exists && validPackages(snapshot.data().packages)) {
            packages = snapshot.data().packages;
          }
        }
        return sendJson(res, 200, { packages, mode: storage.mode });
      } catch (error) {
        console.error("Package read failed:", error.message);
        return sendJson(res, 503, { error: "Could not read packages from storage." });
      }
    }

    if (!adminAuthorized(req)) {
      return sendJson(res, process.env.ADMIN_KEY ? 401 : 503, {
        error: process.env.ADMIN_KEY ? "Unauthorized" : "Admin key is not configured"
      });
    }
    try {
      const body = await readBody(req);
      if (!validPackages(body.packages)) {
        return sendJson(res, 400, { error: "Invalid package list" });
      }
      const updated = body.packages.map(item => ({
        name: item.name.trim(),
        days: Number(item.days),
        price: Number(item.price)
      }));
      if (db) {
        await db.collection("rxWifiConfig").doc("packages").set({
          packages: updated,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
      packages = updated;
      return sendJson(res, 200, { ok: true, packages, mode: storage.mode });
    } catch (error) {
      console.error("Package save failed:", error.message);
      return sendJson(res, 503, { error: "Could not save packages. Please try again." });
    }
  }

  let requested;
  try {
    requested = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    return res.end("Bad request");
  }
  const relative = requested === "/" ? "/index.html" : requested;
  const filePath = path.resolve(root, "." + relative);

  if (!filePath.startsWith(root + path.sep) && filePath !== path.join(root, "index.html")) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Not found");
    }
    res.writeHead(200, {
      "Content-Type": types[path.extname(filePath)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff"
    });
    res.end(data);
  });
});

const port = process.env.PORT || 3000;
server.listen(port, "0.0.0.0", () => {
  console.log("RX WiFi Hotspot server running on port " + port);
});
