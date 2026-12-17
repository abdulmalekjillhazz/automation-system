import "dotenv/config";
import crypto from "node:crypto";
import express from "express";
import mongoose from "mongoose";
import { AccessKey } from "./models/AccessKey.js";

const app = express();
app.use(express.json({ limit: "16kb" }));

const PORT = process.env.PORT || 4000;
const MONGODB_URI = process.env.MONGODB_URI;
const ADMIN_SECRET = process.env.ADMIN_SECRET;

if (!MONGODB_URI) {
  console.error("ERROR: MONGODB_URI is missing in .env");
  process.exit(1);
}

if (!ADMIN_SECRET) {
  console.error("ERROR: ADMIN_SECRET is missing in .env");
  process.exit(1);
}

function safeCompare(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf-8");
  const bufB = Buffer.from(String(b || ""), "utf-8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseOptionalDate(val) {
  if (val === null || val === undefined || val === "") return { ok: true, date: null };
  const parsed = new Date(val);
  if (Number.isNaN(parsed.getTime())) return { ok: false, date: null };
  return { ok: true, date: parsed };
}

function requireAdmin(req, res, next) {
  const token = req.headers["x-admin-secret"];
  if (!token || !safeCompare(token, ADMIN_SECRET)) {
    return res.status(401).json({ error: "Unauthorized admin request" });
  }
  return next();
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "bd-booking-access-server" });
});

// Called by bot-client on startup and during periodic heartbeats
app.post("/api/access/verify", async (req, res) => {
  try {
    const { accessKey } = req.body || {};
    if (!accessKey || typeof accessKey !== "string") {
      return res.status(400).json({ valid: false, message: "Missing accessKey." });
    }

    const record = await AccessKey.findOne({ accessKey: accessKey.trim() });
    if (!record) {
      return res.status(403).json({ valid: false, message: "Invalid access key." });
    }

    if (!record.isActive) {
      return res.status(403).json({
        valid: false,
        message: record.blockMessage || "Access has been disabled by the administrator.",
      });
    }

    if (record.expiresAt && new Date() > new Date(record.expiresAt)) {
      return res.status(403).json({
        valid: false,
        message: "Access key has expired. Please contact the developer.",
      });
    }

    record.lastSeenAt = new Date();
    await record.save();

    return res.json({
      valid: true,
      clientName: record.clientName,
      maxWorkers: record.maxWorkers,
      sessionLimitHours: record.sessionLimitHours,
      expiresAt: record.expiresAt,
    });
  } catch (err) {
    console.error("Verify error:", err.message);
    return res.status(500).json({ valid: false, message: "Internal verification error." });
  }
});

// Admin: Create a new client access key
app.post("/api/admin/keys", requireAdmin, async (req, res) => {
  try {
    const { accessKey, clientName, maxWorkers = 2, sessionLimitHours = 2, expiresAt = null } =
      req.body || {};

    if (!accessKey || !clientName) {
      return res.status(400).json({ error: "accessKey and clientName are required." });
    }

    const dateCheck = parseOptionalDate(expiresAt);
    if (!dateCheck.ok) {
      return res.status(400).json({ error: "Invalid expiresAt date format." });
    }

    const created = await AccessKey.create({
      accessKey: String(accessKey).trim(),
      clientName: String(clientName).trim(),
      isActive: true,
      maxWorkers: Math.max(1, Math.min(Number(maxWorkers) || 2, 10)),
      sessionLimitHours: Math.max(0.1, Number(sessionLimitHours) || 2),
      expiresAt: dateCheck.date,
    });

    return res.status(201).json({ ok: true, data: created });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: "This accessKey already exists." });
    }
    return res.status(500).json({ error: err.message });
  }
});

// Admin: List all keys
app.get("/api/admin/keys", requireAdmin, async (_req, res) => {
  try {
    const keys = await AccessKey.find().sort({ createdAt: -1 });
    return res.json({ ok: true, count: keys.length, data: keys });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Admin: Instant Kill-Switch (block or reactivate a client)
app.patch("/api/admin/keys/:key/toggle", requireAdmin, async (req, res) => {
  try {
    const { isActive, blockMessage, maxWorkers, expiresAt } = req.body || {};
    const record = await AccessKey.findOne({ accessKey: req.params.key.trim() });

    if (!record) {
      return res.status(404).json({ error: "Access key not found." });
    }

    if (typeof isActive === "boolean") {
      record.isActive = isActive;
    } else {
      record.isActive = !record.isActive;
    }

    if (typeof blockMessage === "string" && blockMessage.trim()) {
      record.blockMessage = blockMessage.trim();
    }
    if (typeof maxWorkers === "number" && maxWorkers >= 1) {
      record.maxWorkers = Math.min(maxWorkers, 10);
    }
    if (expiresAt !== undefined) {
      const dateCheck = parseOptionalDate(expiresAt);
      if (!dateCheck.ok) {
        return res.status(400).json({ error: "Invalid expiresAt date format." });
      }
      record.expiresAt = dateCheck.date;
    }

    await record.save();
    return res.json({
      ok: true,
      message: record.isActive ? "Client access ENABLED." : "Client access BLOCKED.",
      data: record,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

async function startServer() {
  try {
    await mongoose.connect(MONGODB_URI);
    console.log("Connected to MongoDB.");
    app.listen(PORT, () => {
      console.log(`Access control server running on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error("Failed to connect to MongoDB:", err.message);
    process.exit(1);
  }
}

startServer();
