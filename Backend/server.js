const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
// Neon writes the hosted database URLs here. Existing variables in Backend/.env win.
require("dotenv").config({ path: path.join(__dirname, "..", ".env.local") });
const express = require("express");
const cors = require("cors");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const { Pool } = require("pg");
const nodemailer = require("nodemailer");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const BCRYPT_ROUNDS = 12;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;
const NAME_MAX_LENGTH = 100;
const NOTE_TITLE_MAX = 200;
const NOTE_CONTENT_MAX = 100000;
const ACCOUNT_NOTES_MAX = 500;
const GUEST_MAX_NOTES = 50;
const GUEST_MAX_BYTES = 256 * 1024;
const GUEST_SESSION_MS = 24 * 60 * 60 * 1000;
const ACCOUNT_SESSION_MS = 3 * 24 * 60 * 60 * 1000;
const EMAIL_CHANGE_AUTH_MS = 15 * 60 * 1000;
const isProduction = process.env.NODE_ENV === "production";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const COMMON_PASSWORDS = new Set([
  "password",
  "password1",
  "password12",
  "password123",
  "password1234",
  "123456789012",
  "1234567890123",
  "qwertyuiop",
  "qwertyuiopas",
  "letmein1234",
  "welcome1234",
  "iloveyou123",
  "admin123456",
  "charcoal1234",
]);

function passwordPolicyError(password, { email = "", name = "" } = {}) {
  if (typeof password !== "string" || password.length === 0) {
    return "Password is required";
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    return "Password must be at least 8 characters";
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return "Password is too long";
  }

  const lower = password.toLowerCase();
  const emailLocal = email.trim().toLowerCase().split("@")[0];
  if (emailLocal && emailLocal.length >= 3 && lower.includes(emailLocal)) {
    return "Password must not contain your email";
  }

  const nameParts = name
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((part) => part.length >= 3);
  if (nameParts.some((part) => lower.includes(part))) {
    return "Password must not contain your name";
  }

  if (COMMON_PASSWORDS.has(lower)) {
    return "This password is too common. Choose a stronger one";
  }

  return null;
}

function emailDeliveryEnabled() {
  // Mail is paused. Gmail settings on the host are ignored until a sender is available.
  return false;
}

let gmailTransport = null;
function getGmailTransport() {
  if (!emailDeliveryEnabled()) return null;
  if (!gmailTransport) {
    gmailTransport = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD,
      },
    });
  }
  return gmailTransport;
}

const mail = {
  async send(payload) {
    const transport = getGmailTransport();
    if (!transport) {
      const err = new Error("Email delivery is not configured");
      err.code = "EMAIL_DISABLED";
      throw err;
    }
    return transport.sendMail({
      from: `Charcoalnotes <${process.env.GMAIL_USER}>`,
      to: payload.to,
      subject: payload.subject,
      html: payload.html,
    });
  },
};

function appBaseUrl() {
  const configured = (process.env.APP_BASE_URL || process.env.RENDER_EXTERNAL_URL || "")
    .trim()
    .replace(/\/$/, "");
  return configured || `http://localhost:${PORT}`;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isValidEmail(email) {
  return typeof email === "string" && email.length <= 254 && EMAIL_PATTERN.test(email);
}

function isHexToken(token) {
  return typeof token === "string" && /^[a-f0-9]{64}$/.test(token);
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save((err) => (err ? reject(err) : resolve()));
  });
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

let dummyHashPromise;
function dummyPasswordHash() {
  if (!dummyHashPromise) {
    dummyHashPromise = bcrypt.hash(crypto.randomBytes(16).toString("hex"), BCRYPT_ROUNDS);
  }
  return dummyHashPromise;
}

// Per-address send cap so one inbox cannot be mailed in a loop.
const emailSends = new Map();
function claimEmailSend(address) {
  const key = String(address).toLowerCase();
  const now = Date.now();
  const recent = (emailSends.get(key) || []).filter((t) => now - t < 60 * 60 * 1000);
  if (recent.length >= 5) return false;
  recent.push(now);
  emailSends.set(key, recent);
  return true;
}

async function sendHtmlEmail({ to, subject, html, alreadyClaimed = false }) {
  if (!emailDeliveryEnabled()) {
    const err = new Error("Email delivery is not configured");
    err.code = "EMAIL_DISABLED";
    throw err;
  }
  if (!alreadyClaimed && !claimEmailSend(to)) {
    const err = new Error("Too many emails to this address");
    err.code = "EMAIL_RATE_LIMIT";
    throw err;
  }
  return mail.send({ to, subject, html });
}

function rateLimit(max, windowMs) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || "unknown";
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      return res.status(429).json({ error: "Too many requests. Please try again later." });
    }
    recent.push(now);
    hits.set(key, recent);
    next();
  };
}

const authWriteLimit = rateLimit(20, 15 * 60 * 1000);
const authResetLimit = rateLimit(8, 15 * 60 * 1000);
const authPasswordLimit = rateLimit(8, 15 * 60 * 1000);

// -------------------- MIDDLEWARE --------------------

app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  // Marks responses from this app. The loading page treats anything else as Render still waking the service.
  res.setHeader("X-Charcoalnotes", "app");
  next();
});

function isAllowedOrigin(origin) {
  if (!origin) return true;
  const allowed = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);
  for (const value of [process.env.APP_BASE_URL, process.env.RENDER_EXTERNAL_URL]) {
    const trimmed = (value || "").trim().replace(/\/$/, "");
    if (trimmed) allowed.add(trimmed);
  }
  return allowed.has(origin);
}

app.use(
  cors({
    origin(origin, callback) {
      callback(null, isAllowedOrigin(origin));
    },
    credentials: true,
  })
);
app.use(express.json({ limit: "512kb" }));
app.use((req, res, next) => {
  if (req.body == null || typeof req.body !== "object" || Array.isArray(req.body)) {
    req.body = {};
  }
  next();
});

if (!process.env.SESSION_SECRET) {
  console.error("SESSION_SECRET must be set. Add it to Backend/.env before starting the server.");
  process.exit(1);
}

// -------------------- DATABASE --------------------
// Local Docker uses the PG* variables. Neon application traffic uses the pooled
// DATABASE_URL. Schema changes use the direct DATABASE_URL_UNPOOLED string.
function connectionOptions(connectionString, max = 10) {
  const url = new URL(connectionString);
  url.searchParams.delete("channel_binding");
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (!local) {
    const mode = (url.searchParams.get("sslmode") || "").toLowerCase();
    if (!mode || mode === "require" || mode === "prefer" || mode === "verify-ca") {
      url.searchParams.set("sslmode", "verify-full");
    }
  }
  return {
    connectionString: url.toString(),
    max,
  };
}

function createPool() {
  const connectionString = (process.env.DATABASE_URL || "").trim();
  if (connectionString) return new Pool(connectionOptions(connectionString));
  return new Pool({
    user: process.env.PGUSER,
    host: process.env.PGHOST,
    database: process.env.PGDATABASE,
    password: process.env.PGPASSWORD,
    port: Number(process.env.PGPORT) || 5432,
  });
}

const pool = createPool();

pool
  .query("SELECT 1")
  .then(() => console.log("✅ PostgreSQL connected"))
  .catch((err) => console.error("❌ PostgreSQL connection error:", err.message));

// Guest cookies have no expiry date, so their rows fall back to this TTL (seconds).
const sessionStore = new PgSession({
  pool,
  tableName: "session",
  ttl: GUEST_SESSION_MS / 1000,
});
const cookieBase = {
  httpOnly: true,
  sameSite: "lax",
  secure: isProduction,
  path: "/",
};

// Render is the only proxy in front of this process. Trust that one hop so
// secure cookies and the rate-limit address come from Render, not from a
// client-supplied forwarding header. Anywhere else the process is reached directly.
app.set("trust proxy", process.env.RENDER === "true" ? 1 : false);

// robots.txt and sitemap must answer before the session store touches Postgres.
// A cold Render wake that stalls on the database otherwise makes Google treat
// the whole site as blocked by robots.txt during a live inspection.
app.get("/robots.txt", (req, res) => {
  const origin = appBaseUrl();
  res.type("text/plain");
  res.set("Cache-Control", "public, max-age=300");
  res.send(
    [
      "User-agent: *",
      "Allow: /",
      "Allow: /landingpage/home",
      "Allow: /landingpage/about",
      "Allow: /privacy",
      "Allow: /terms",
      "Allow: /legal",
      "Disallow: /notes",
      "Disallow: /auth",
      "Disallow: /forgotpassword",
      "Disallow: /resetpassword",
      "Disallow: /landingpage/account",
      "Disallow: /loading.html",
      "",
      `Sitemap: ${origin}/sitemap.xml`,
      "",
    ].join("\n")
  );
});

app.get("/sitemap.xml", (req, res) => {
  const origin = appBaseUrl();
  const urls = ["/landingpage/home", "/privacy", "/terms", "/legal"];
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map((pagePath) => `  <url><loc>${escapeHtml(origin + pagePath)}</loc></url>`),
    "</urlset>",
    "",
  ].join("\n");
  res.type("application/xml");
  res.set("Cache-Control", "public, max-age=300");
  res.send(body);
});

app.use(
  session({
    store: sessionStore,
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      ...cookieBase,
      maxAge: ACCOUNT_SESSION_MS,
    },
  })
);

// The store's TTL is refreshed by any request, so also enforce the guest
// deadline that only note activity extends.
setInterval(() => {
  pool
    .query(
      `DELETE FROM "session" WHERE (sess->>'guestExpiresAt')::bigint <= $1`,
      [Date.now()]
    )
    .catch((err) => console.error("Guest session cleanup failed:", err.message));
}, 15 * 60 * 1000).unref();

async function destroySessionsForUser(userId, exceptSid) {
  try {
    await pool.query(
      `DELETE FROM "session" WHERE sess->>'userId' = $1 AND sid IS DISTINCT FROM $2`,
      [String(userId), exceptSid ?? null]
    );
  } catch (err) {
    console.error("Failed to destroy user sessions:", err.message);
  }
}

function isLoggedIn(req) {
  return !!req.session.userId;
}

function ensureGuestSession(req) {
  if (!req.session.guestNotes) {
    req.session.guestNotes = [];
  }
  if (req.session.guestNextId === undefined) {
    req.session.guestNextId = -1;
  }
  // The browser drops this cookie when it closes. guestExpiresAt lets the server
  // delete the copy even if the browser never comes back.
  req.session.cookie.maxAge = null;
  req.session.guestExpiresAt = Date.now() + GUEST_SESSION_MS;
}

function guestLimitError(notes) {
  if (notes.length > GUEST_MAX_NOTES) {
    return "Guest note limit reached. Create an account to save more notes.";
  }
  if (Buffer.byteLength(JSON.stringify(notes)) > GUEST_MAX_BYTES) {
    return "Guest note storage limit reached. Create an account to save more notes.";
  }
  return null;
}

function readNoteFields(body) {
  const title = body.title ?? "";
  const content = body.content ?? "";
  if (typeof title !== "string" || typeof content !== "string") {
    return { error: "Title and content must be text" };
  }
  if (title.length > NOTE_TITLE_MAX) return { error: "Title is too long" };
  if (content.length > NOTE_CONTENT_MAX) return { error: "Note is too long" };
  return { title, content };
}

function nextGuestId(req) {
  const id = req.session.guestNextId;
  req.session.guestNextId -= 1;
  return id;
}

function sortGuestNotesNewestFirst(notes) {
  return [...notes].sort((a, b) => a.id - b.id);
}

async function migrate() {
  const directUrl = (process.env.DATABASE_URL_UNPOOLED || "").trim();
  const db = directUrl ? new Pool(connectionOptions(directUrl, 1)) : pool;
  try {
  await db.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      email_verified BOOLEAN NOT NULL DEFAULT FALSE
    )
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS notes (
      id SERIAL PRIMARY KEY,
      title TEXT,
      content TEXT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS "session" (
      sid VARCHAR PRIMARY KEY,
      sess JSON NOT NULL,
      expire TIMESTAMP(6) NOT NULL
    )
  `);
  await db.query(`CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" (expire)`);
  await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN");
  await db.query("UPDATE users SET email_verified = TRUE WHERE email_verified IS NULL");
  await db.query("ALTER TABLE users ALTER COLUMN email_verified SET DEFAULT FALSE");
  await db.query("ALTER TABLE users ALTER COLUMN email_verified SET NOT NULL");
  await db.query(`
    CREATE TABLE IF NOT EXISTS email_verification_tokens (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      pending_email TEXT,
      expires_at TIMESTAMPTZ NOT NULL
    )
  `);
  } finally {
    if (db !== pool) await db.end();
  }
}

async function issueEmailToken(userId, pendingEmail, db = pool) {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db.query("DELETE FROM email_verification_tokens WHERE user_id = $1", [userId]);
  await db.query(
    `INSERT INTO email_verification_tokens (user_id, token_hash, pending_email, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [userId, hashToken(token), pendingEmail, expiresAt]
  );
  return token;
}

function verificationEmailHtml(name, link, intro) {
  return `
    <h2>${escapeHtml(intro)}</h2>
    <p>Hello ${escapeHtml(name)},</p>
    <p><a href="${link}">${escapeHtml(intro)}</a></p>
    <p>This link expires in 24 hours. If you did not ask for this, you can ignore this email.</p>
  `;
}

async function establishLogin(req, user) {
  await regenerateSession(req);
  req.session.userId = user.id;
  req.session.passwordAuthenticatedAt = Date.now();
  req.session.cookie.maxAge = ACCOUNT_SESSION_MS;
  await saveSession(req);
}

// -------------------- AUTH ROUTES --------------------

app.post("/auth/register", authWriteLimit, async (req, res) => {
  try {
    const name = String(req.body.name ?? "").trim();
    const email = String(req.body.email ?? "").trim().toLowerCase();
    const password = req.body.password ?? "";

    if (!name || !email || typeof password !== "string" || !password) {
      return res.status(400).json({ error: "Name, email, and password are required" });
    }
    if (name.length > NAME_MAX_LENGTH) {
      return res.status(400).json({ error: "Name is too long" });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: "Please enter a valid email address" });
    }

    const policyError = passwordPolicyError(password, { email, name });
    if (policyError) {
      return res.status(400).json({ error: policyError });
    }

    const verify = emailDeliveryEnabled();
    const existing = await pool.query(
      "SELECT id, name, email_verified FROM users WHERE email = $1",
      [email]
    );

    // A verified address cannot be registered again. An unverified address keeps
    // the name and password already stored. With delivery on, the mailbox owner
    // chooses the password when they open the confirmation link.
    if (existing.rows.length > 0) {
      const row = existing.rows[0];
      if (row.email_verified) {
        return res.status(409).json({ error: "Email already registered" });
      }
      if (!verify) {
        const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
        await pool.query(
          "UPDATE users SET name = $1, password_hash = $2, email_verified = TRUE WHERE id = $3",
          [name, passwordHash, row.id]
        );
        await establishLogin(req, { id: row.id });
        return res.json({ id: row.id, name, email });
      }
      if (!claimEmailSend(email)) {
        return res.status(429).json({ error: "Too many emails to this address. Try again later." });
      }
      const token = await issueEmailToken(row.id, null);
      const link = `${appBaseUrl()}/verify-email?token=${token}`;
      await sendHtmlEmail({
        to: email,
        subject: "Choose your Charcoalnotes password",
        html: verificationEmailHtml(row.name, link, "Choose your password"),
        alreadyClaimed: true,
      });
      return res.json({ needsVerification: true });
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const result = await pool.query(
      "INSERT INTO users (name, email, password_hash, email_verified) VALUES ($1, $2, $3, $4) RETURNING id, name, email",
      [name, email, passwordHash, !verify]
    );
    const user = result.rows[0];

    if (verify) {
      if (!claimEmailSend(user.email)) {
        return res.status(429).json({ error: "Too many emails to this address. Try again later." });
      }
      const token = await issueEmailToken(user.id, null);
      const link = `${appBaseUrl()}/verify-email?token=${token}`;
      await sendHtmlEmail({
        to: user.email,
        subject: "Choose your Charcoalnotes password",
        html: verificationEmailHtml(name, link, "Choose your password"),
        alreadyClaimed: true,
      });
      return res.json({ needsVerification: true });
    }

    await establishLogin(req, user);
    res.json(user);

    if (emailDeliveryEnabled()) {
      try {
        const emailResult = await sendHtmlEmail({
          to: user.email,
          subject: "Welcome to Charcoalnotes — your account is ready",
          html: `
          <h2>Welcome, ${escapeHtml(user.name)}!</h2>
          <p>Your Charcoalnotes account (<strong>${escapeHtml(user.email)}</strong>) has been created successfully.</p>
        `,
        });
        console.log("Registration email sent:", emailResult);
      } catch (err) {
        console.error("Registration email failed:", err.message);
      }
    }
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Email already registered" });
    }
    if (err.code === "EMAIL_RATE_LIMIT") {
      return res.status(429).json({ error: "Too many emails to this address. Try again later." });
    }
    console.error("POST /auth/register error:", err.message);
    res.status(500).json({ error: "Failed to register" });
  }
});

app.post("/auth/login", authWriteLimit, async (req, res) => {
  try {
    const email = String(req.body.email ?? "").trim().toLowerCase();
    const password = typeof req.body.password === "string" ? req.body.password : "";

    if (!email || !password) {
      return res.status(400).json({ error: "Email and password are required" });
    }

    const result = await pool.query(
      "SELECT id, name, email, password_hash, email_verified FROM users WHERE email = $1",
      [email]
    );
    const user = result.rows[0];
    const passwordOk = await bcrypt.compare(password, user ? user.password_hash : await dummyPasswordHash());
    if (!user || !passwordOk) {
      return res.status(401).json({ error: "Invalid email or password" });
    }
    if (emailDeliveryEnabled() && !user.email_verified) {
      return res.status(403).json({
        error: "Confirm your email before signing in. Check your inbox for the confirmation link.",
      });
    }

    await establishLogin(req, user);
    res.json({
      id: user.id,
      name: user.name,
      email: user.email,
    });
  } catch (err) {
    console.error("POST /auth/login error:", err.message);
    res.status(500).json({ error: "Failed to login" });
  }
});

app.post("/auth/logout", (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      console.error("POST /auth/logout error:", err.message);
      return res.status(500).json({ error: "Failed to logout" });
    }
    res.clearCookie("connect.sid", cookieBase);
    res.status(204).send();
  });
});

app.get("/auth/me", async (req, res) => {
  if (!req.session.userId) {
    return res.status(401).json({ error: "Not logged in" });
  }

  try {
    const result = await pool.query(
      "SELECT id, name, email FROM users WHERE id = $1",
      [req.session.userId]
    );

    if (result.rows.length === 0) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: "Not logged in" });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error("GET /auth/me error:", err.message);
    res.status(500).json({ error: "Failed to fetch user" });
  }
});

// -------------------- NOTES ROUTES --------------------

app.get("/llms.txt", (req, res) => {
  const origin = appBaseUrl();
  res.type("text/plain");
  res.send(
    [
      "# Charcoalnotes",
      "",
      "> Charcoalnotes is a free browser markdown notes app. Write with headings, lists, tables, and code, save automatically, and export a .md file.",
      "",
      `Charcoalnotes runs at ${origin}. Guest notes stay in the browser session until it ends. An account keeps notes on the server. Export downloads a markdown file in the browser and does not upload it. Charcoalnotes does not send email.`,
      "Contact: contact.charcoalnotes@gmail.com.",
      "",
      "## Public pages",
      "",
      `- [Home](${origin}/landingpage/home): what Charcoalnotes is, and answers to common questions`,
      `- [About](${origin}/landingpage/about): writing, organising notes, guest mode, accounts, and export`,
      `- [Privacy Policy](${origin}/privacy): what is stored and how to ask about it`,
      `- [Terms of Service](${origin}/terms): rules for using the app`,
      `- [Legal Notice](${origin}/legal): provider and contact details`,
      "",
      "## Private pages",
      "",
      "The notes editor, login, account, and password pages are private tools. They are not for indexing.",
      "",
    ].join("\n")
  );
});

app.get("/", (req, res) => {
  res.redirect("/landingpage/home");
});

app.get(["/landingpage", "/landingpage.html"], (req, res) => {
  res.redirect("/landingpage/home");
});

app.get("/landingpage/:section", (req, res, next) => {
  const allowed = new Set(["home", "about", "account"]);
  if (!allowed.has(req.params.section)) return next();
  if (req.params.section === "account") {
    res.set("X-Robots-Tag", "noindex, nofollow");
  }
  res.sendFile(path.resolve(__dirname, "..", "public", "landingpage.html"));
});

const NOINDEX_PAGES = new Set([
  "notespage.html",
  "auth.html",
  "forgotpassword.html",
  "resetpassword.html",
  "confirmemail.html",
]);

function sendPublicPage(res, filename) {
  if (NOINDEX_PAGES.has(filename)) {
    res.set("X-Robots-Tag", "noindex, nofollow");
  }
  res.sendFile(path.resolve(__dirname, "..", "public", filename));
}

app.get("/notespage.html", (req, res) => res.redirect("/notespage"));
app.get("/notespage", (req, res) => sendPublicPage(res, "notespage.html"));

app.get(["/auth", "/auth.html"], (req, res) => res.redirect("/auth/login"));
app.get(["/auth/login", "/auth/register"], (req, res) => sendPublicPage(res, "auth.html"));

app.get("/forgotpassword.html", (req, res) => res.redirect("/forgotpassword"));
app.get("/forgotpassword", (req, res) => sendPublicPage(res, "forgotpassword.html"));

app.get("/resetpassword.html", (req, res) => {
  const query = req.originalUrl.includes("?")
    ? req.originalUrl.slice(req.originalUrl.indexOf("?"))
    : "";
  res.redirect("/resetpassword" + query);
});
app.get("/resetpassword", (req, res) => sendPublicPage(res, "resetpassword.html"));

app.get("/auth/confirm.html", (req, res) => {
  const query = req.originalUrl.includes("?")
    ? req.originalUrl.slice(req.originalUrl.indexOf("?"))
    : "";
  res.redirect("/auth/confirm" + query);
});
app.get("/auth/confirm", (req, res) => sendPublicPage(res, "confirmemail.html"));

app.get("/privacy.html", (req, res) => res.redirect("/privacy"));
app.get("/privacy", (req, res) => sendPublicPage(res, "privacy.html"));

app.get("/terms.html", (req, res) => res.redirect("/terms"));
app.get("/terms", (req, res) => sendPublicPage(res, "terms.html"));

app.get("/legal.html", (req, res) => res.redirect("/legal"));
app.get("/legal", (req, res) => sendPublicPage(res, "legal.html"));

app.get("/notes/mode", (req, res) => {
  res.json({ mode: isLoggedIn(req) ? "account" : "guest" });
});

app.get("/notes", async (req, res) => {
  try {
    if (isLoggedIn(req)) {
      const result = await pool.query(
        "SELECT id, title, content, user_id FROM notes WHERE user_id = $1 ORDER BY id ASC",
        [req.session.userId]
      );
      return res.json(result.rows);
    }

    ensureGuestSession(req);
    res.json(sortGuestNotesNewestFirst(req.session.guestNotes));
  } catch (err) {
    console.error("GET /notes error:", err.message);
    res.status(500).json({ error: "Failed to fetch notes" });
  }
});

app.post("/notes", async (req, res) => {
  try {
    const fields = readNoteFields(req.body);
    if (fields.error) return res.status(400).json({ error: fields.error });
    const { title, content } = fields;

    if (isLoggedIn(req)) {
      const count = await pool.query(
        "SELECT COUNT(*)::int AS n FROM notes WHERE user_id = $1",
        [req.session.userId]
      );
      if (count.rows[0].n >= ACCOUNT_NOTES_MAX) {
        return res.status(413).json({ error: "Note limit reached" });
      }
      const result = await pool.query(
        "INSERT INTO notes (title, content, user_id) VALUES ($1, $2, $3) RETURNING *",
        [title, content, req.session.userId]
      );
      return res.json(result.rows[0]);
    }

    ensureGuestSession(req);
    const note = {
      id: nextGuestId(req),
      title,
      content,
      guest: true,
    };
    const limitError = guestLimitError([...req.session.guestNotes, note]);
    if (limitError) return res.status(413).json({ error: limitError });
    req.session.guestNotes.push(note);
    res.json(note);
  } catch (err) {
    console.error("POST /notes error:", err.message);
    res.status(500).json({ error: "Failed to create note" });
  }
});

app.put("/notes/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const fields = readNoteFields(req.body);
    if (fields.error) return res.status(400).json({ error: fields.error });
    const { title, content } = fields;

    if (isLoggedIn(req)) {
      if (!/^\d+$/.test(id)) return res.status(404).json({ error: "Note not found" });
      const result = await pool.query(
        "UPDATE notes SET title = $1, content = $2 WHERE id = $3 AND user_id = $4 RETURNING *",
        [title, content, Number(id), req.session.userId]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: "Note not found" });
      }

      return res.json(result.rows[0]);
    }

    ensureGuestSession(req);
    const noteId = Number(id);
    const note = req.session.guestNotes.find((n) => n.id === noteId);
    if (!note) {
      return res.status(404).json({ error: "Note not found" });
    }

    const updated = req.session.guestNotes.map((n) =>
      n.id === noteId ? { ...n, title, content } : n
    );
    const limitError = guestLimitError(updated);
    if (limitError) return res.status(413).json({ error: limitError });
    note.title = title;
    note.content = content;
    res.json(note);
  } catch (err) {
    console.error("PUT /notes error:", err.message);
    res.status(500).json({ error: "Failed to update note" });
  }
});

app.delete("/notes/:id", async (req, res) => {
  try {
    const { id } = req.params;

    if (isLoggedIn(req)) {
      if (!/^\d+$/.test(id)) return res.status(404).json({ error: "Note not found" });
      const result = await pool.query(
        "DELETE FROM notes WHERE id = $1 AND user_id = $2 RETURNING id",
        [Number(id), req.session.userId]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: "Note not found" });
      }

      return res.status(204).send();
    }

    ensureGuestSession(req);
    const noteId = Number(id);
    const before = req.session.guestNotes.length;
    req.session.guestNotes = req.session.guestNotes.filter((n) => n.id !== noteId);

    if (req.session.guestNotes.length === before) {
      return res.status(404).json({ error: "Note not found" });
    }

    res.status(204).send();
  } catch (err) {
    console.error("DELETE /notes error:", err.message);
    res.status(500).json({ error: "Failed to delete note" });
  }
});

// Serve frontend files from public/ only (never Backend/, .env, or node_modules)
const publicRoot = path.resolve(__dirname, "..", "public");
app.use(express.static(publicRoot));

// -------------------- Account Routes --------------------

app.route("/auth/me").put(updateAccount).patch(updateAccount);

async function stageEmailChange(userId, email, name, updatesName, sendConfirmation = sendHtmlEmail) {
  const client = await pool.connect();
  let rollbackError;
  try {
    await client.query("BEGIN");
    if (updatesName) {
      await client.query("UPDATE users SET name = $1 WHERE id = $2", [name, userId]);
    }

    const token = await issueEmailToken(userId, email, client);
    const link = `${appBaseUrl()}/verify-email?token=${token}`;
    await sendConfirmation({
      to: email,
      subject: "Confirm your new Charcoalnotes email",
      html: verificationEmailHtml(name, link, "Confirm your new email"),
    });
    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackErr) {
      rollbackError = rollbackErr;
      console.error("Email-change rollback failed:", rollbackErr.message);
    }
    throw err;
  } finally {
    client.release(rollbackError);
  }
}

async function updateAccount(req, res) {
  if (!req.session.userId) {
    return res.status(401).json({ error: "Not logged in" });
  }

  try {
    const partial = req.method === "PATCH";
    const updatesName = !partial || Object.hasOwn(req.body, "name");
    const updatesEmail = !partial || Object.hasOwn(req.body, "email");
    if (partial) {
      if (updatesName === updatesEmail) {
        return res.status(400).json({ error: "Change either your username or your email." });
      }
      if (req.body.confirmation !== "MAKE CHANGES") {
        return res.status(400).json({ error: "Type MAKE CHANGES in capital letters." });
      }
    }

    const submittedName = String(req.body.name ?? "").trim();
    const submittedEmail = String(req.body.email ?? "").trim().toLowerCase();

    if (!partial && (!submittedName || !submittedEmail)) {
      return res.status(400).json({ error: "Name and email are required" });
    }
    if (updatesName && (!submittedName || (partial && typeof req.body.name !== "string"))) {
      return res.status(400).json({ error: "Username is required" });
    }
    if (updatesName && submittedName.length > NAME_MAX_LENGTH) {
      return res.status(400).json({ error: "Name is too long" });
    }
    if (updatesEmail && (!isValidEmail(submittedEmail) || (partial && typeof req.body.email !== "string"))) {
      return res.status(400).json({ error: "Please enter a valid email address" });
    }

    const current = await pool.query(
      "SELECT id, name, email, password_hash FROM users WHERE id = $1",
      [req.session.userId]
    );
    if (current.rows.length === 0) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: "Not logged in" });
    }
    const user = current.rows[0];
    const email = updatesEmail ? submittedEmail : user.email;
    const name = updatesName ? submittedName : user.name;

    if (email === user.email) {
      if (!updatesName) return res.json({ id: user.id, name, email });
      const result = await pool.query(
        "UPDATE users SET name = $1 WHERE id = $2 RETURNING id, name, email",
        [name, user.id]
      );
      return res.json(result.rows[0]);
    }

    if (partial) {
      const authenticatedAt = req.session.passwordAuthenticatedAt;
      if (!authenticatedAt || Date.now() - authenticatedAt > EMAIL_CHANGE_AUTH_MS) {
        return res.status(403).json({ error: "Sign out and sign back in before changing your email." });
      }
    } else {
      const currentPassword = req.body.currentPassword;
      if (typeof currentPassword !== "string" || !currentPassword) {
        return res.status(400).json({ error: "Current password is required to change your email" });
      }
      const passwordOk = await bcrypt.compare(currentPassword, user.password_hash);
      if (!passwordOk) {
        return res.status(403).json({ error: "Current password is incorrect" });
      }
    }

    const taken = await pool.query("SELECT id FROM users WHERE email = $1", [email]);
    if (taken.rows.length > 0) {
      return res.status(409).json({ error: "Email already in use" });
    }

    if (emailDeliveryEnabled()) {
      await stageEmailChange(user.id, email, name, updatesName);
      try {
        await sendHtmlEmail({
          to: user.email,
          subject: "Your Charcoalnotes email is changing",
          html: `<p>Hello ${escapeHtml(user.name)},</p><p>A request was made to change the email on your Charcoalnotes account to <strong>${escapeHtml(email)}</strong>. If this was not you, reset your password.</p>`,
        });
      } catch (err) {
        console.error("Email-change notice failed:", err.message);
      }
      return res.json({ id: user.id, name, email: user.email, pendingEmail: email });
    }

    const updated = await pool.query(
      `WITH updated_user AS (
        UPDATE users SET email = $1, name = COALESCE($2, name)
        WHERE id = $3 RETURNING id, name, email
      ), cleared_tokens AS (
        DELETE FROM password_reset_tokens USING updated_user
        WHERE user_id = updated_user.id
      )
      SELECT id, name, email FROM updated_user`,
      [email, updatesName ? name : null, user.id]
    );
    if (!updated.rows.length) return res.status(401).json({ error: "Not logged in" });
    await destroySessionsForUser(user.id, req.sessionID);
    res.json(updated.rows[0]);
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Email already in use" });
    }
    if (err.code === "EMAIL_RATE_LIMIT") {
      return res.status(429).json({ error: "Too many emails to this address. Try again later." });
    }
    console.error(`${req.method} /auth/me error:`, err.message);
    res.status(500).json({ error: "Failed to update account" });
  }
}

app.post("/auth/change-password", authPasswordLimit, async (req, res) => {
  if (!req.session.userId) {
    return res.status(401).json({ error: "Not logged in" });
  }

  try {
    const currentPassword = req.body.currentPassword;
    const newPassword = req.body.newPassword;
    if (typeof currentPassword !== "string" || !currentPassword || typeof newPassword !== "string" || !newPassword) {
      return res.status(400).json({ error: "Current password and new password are required" });
    }

    const current = await pool.query(
      "SELECT id, name, email, password_hash FROM users WHERE id = $1",
      [req.session.userId]
    );
    if (current.rows.length === 0) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: "Not logged in" });
    }
    const user = current.rows[0];

    const passwordOk = await bcrypt.compare(currentPassword, user.password_hash);
    if (!passwordOk) {
      return res.status(403).json({ error: "Current password is incorrect" });
    }

    const policyError = passwordPolicyError(newPassword, { email: user.email, name: user.name });
    if (policyError) {
      return res.status(400).json({ error: policyError });
    }

    const reused = await bcrypt.compare(newPassword, user.password_hash);
    if (reused) {
      return res.status(400).json({ error: "New password must be different from your current password" });
    }

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [passwordHash, user.id]);
    await pool.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [user.id]);
    await destroySessionsForUser(user.id, req.sessionID);
    res.json({ message: "Password changed" });
  } catch (err) {
    console.error("POST /auth/change-password error:", err.message);
    res.status(500).json({ error: "Failed to change password" });
  }
});

app.delete("/auth/me", async (req, res) => {
  if (!req.session.userId) {
    return res.status(401).json({ error: "Not logged in" });
  }

  try {
    // Get the user's details before deleting the account
    const userResult = await pool.query(
      "SELECT id, name, email, password_hash, email_verified FROM users WHERE id = $1",
      [req.session.userId]
    );

    if (userResult.rows.length === 0) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: "Not logged in" });
    }

    const user = userResult.rows[0];
    const currentPassword = req.body.currentPassword;
    if (typeof currentPassword !== "string" || !currentPassword) {
      return res.status(400).json({ error: "Current password is required to delete your account" });
    }
    const passwordOk = await bcrypt.compare(currentPassword, user.password_hash);
    if (!passwordOk) {
      return res.status(403).json({ error: "Current password is incorrect" });
    }

    if (user.email_verified && emailDeliveryEnabled()) {
      try {
        await sendHtmlEmail({
          to: user.email,
          subject: "Your Charcoalnotes account has been deleted",
          html: `
            <h2>Goodbye, ${escapeHtml(user.name)}!</h2>
            <p>Your Charcoalnotes account (<strong>${escapeHtml(user.email)}</strong>) has been deleted successfully.</p>
            <p>We're sorry to see you go.</p>
          `,
        });
      } catch (err) {
        console.error("Failed to send confirmation email:", err.message);
      }
    }

    const userId = req.session.userId;
    await pool.query("DELETE FROM notes WHERE user_id = $1", [userId]);
    await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    await destroySessionsForUser(userId);

    req.session.destroy((err) => {
      if (err) {
        console.error("Session destroy error:", err.message);
        return res.status(500).json({ error: "Failed to clear session" });
      }

      res.clearCookie("connect.sid", cookieBase);
      res.status(204).send();
    });

  } catch (err) {
    console.error("DELETE /auth/me error:", err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: "Failed to delete account" });
    }
  }
});

app.post("/auth/forgot-password", authResetLimit, async (req, res) => {
  const generic = {
    message: "If an account exists, a password reset link has been sent.",
  };
  const mailOff = {
    message: "Password reset by email is turned off. Email contact.charcoalnotes@gmail.com from the address on your account.",
  };
  try {
    const email = String(req.body.email ?? "").trim().toLowerCase();

    if (!email) {
      return res.status(400).json({ error: "Email is required" });
    }
    if (!emailDeliveryEnabled()) {
      return res.json(mailOff);
    }
    if (!isValidEmail(email)) {
      return res.json(generic);
    }

    const userResult = await pool.query(
      "SELECT id, name, email FROM users WHERE email = $1",
      [email]
    );

    if (userResult.rows.length === 0) {
      return res.json(generic);
    }

    const user = userResult.rows[0];
    if (!claimEmailSend(user.email)) {
      return res.json(generic);
    }

    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const resetLink = `${appBaseUrl()}/resetpassword?token=${token}`;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [user.id]);
      await client.query(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, $3)`,
        [user.id, hashToken(token), expiresAt]
      );
      await sendHtmlEmail({
        to: user.email,
        subject: "Reset your Charcoalnotes password",
        html: `
          <h2>Password Reset</h2>
          <p>Hello ${escapeHtml(user.name)},</p>
          <p>We received a request to reset your password.</p>
          <p><a href="${resetLink}">Reset Password</a></p>
          <p>This link expires in 15 minutes.</p>
          <p>If you didn't request this, simply ignore this email.</p>
        `,
        alreadyClaimed: true,
      });
      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackErr) {
        console.error("password reset rollback failed:", rollbackErr.message);
      }
      throw err;
    } finally {
      client.release();
    }

    res.json(generic);
  } catch (err) {
    console.error("POST /auth/forgot-password error:", err.message);
    res.status(500).json({
      error: "Failed to process password reset request",
    });
  }
});

app.post("/auth/reset-password", async (req, res) => {
  let client = null;
  try {
    client = await pool.connect();
    const token = req.body.token ?? "";
    const password = req.body.password ?? "";

    if (!isHexToken(token) || typeof password !== "string" || !password) {
      return res.status(400).json({
        error: "Token and password are required"
      });
    }

    const tokenHash = hashToken(token);
    await client.query("BEGIN");

    const tokenResult = await client.query(
      `SELECT user_id
       FROM password_reset_tokens
       WHERE token_hash = $1
       AND expires_at > NOW()
       FOR UPDATE`,
      [tokenHash]
    );

    if (tokenResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Invalid or expired reset link" });
    }

    const userId = tokenResult.rows[0].user_id;
    const userResult = await client.query(
      "SELECT name, email, password_hash FROM users WHERE id = $1",
      [userId]
    );
    if (userResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Invalid or expired reset link" });
    }

    const user = userResult.rows[0];
    const policyError = passwordPolicyError(password, {
      email: user.email,
      name: user.name,
    });
    if (policyError) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: policyError });
    }

    const reused = await bcrypt.compare(password, user.password_hash);
    if (reused) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: "New password must be different from your current password",
      });
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await client.query(
      "UPDATE users SET password_hash = $1, email_verified = TRUE WHERE id = $2",
      [passwordHash, userId]
    );
    await client.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [userId]);
    await client.query("DELETE FROM email_verification_tokens WHERE user_id = $1", [userId]);
    await client.query("COMMIT");

    await destroySessionsForUser(userId);
    res.json({ message: "Password reset successfully" });

  } catch (err) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackErr) {
        console.error("password reset rollback failed:", rollbackErr.message);
      }
    }
    console.error("POST /auth/reset-password error:", err.message);
    res.status(500).json({
      error: "Failed to reset password"
    });
  } finally {
    if (client) client.release();
  }
});

app.get("/auth/verify-reset-token", async (req, res) => {
  try {
    const token = req.query.token ?? "";
    if (!isHexToken(token)) return res.json({ valid: false });

    const tokenHash = hashToken(token);

    const result = await pool.query(
      "SELECT 1 FROM password_reset_tokens WHERE token_hash = $1 AND expires_at > NOW()",
      [tokenHash]
    );

    res.json({ valid: result.rows.length > 0 });
  } catch (err) {
    console.error("GET /auth/verify-reset-token error:", err.message);
    res.status(500).json({ valid: false });
  }
});

app.get("/verify-email", async (req, res) => {
  try {
    const token = req.query.token;
    if (!isHexToken(token)) return res.redirect("/auth/login?verified=invalid");

    const result = await pool.query(
      `SELECT user_id, pending_email
       FROM email_verification_tokens
       WHERE token_hash = $1 AND expires_at > NOW()`,
      [hashToken(token)]
    );
    if (result.rows.length === 0) return res.redirect("/auth/login?verified=invalid");

    const row = result.rows[0];
    if (!row.pending_email) {
      return res.redirect(`/auth/confirm?token=${token}`);
    }
    await pool.query(
      "UPDATE users SET email = $1, email_verified = TRUE WHERE id = $2",
      [row.pending_email, row.user_id]
    );
    await destroySessionsForUser(row.user_id);
    await pool.query("DELETE FROM email_verification_tokens WHERE user_id = $1", [row.user_id]);
    await pool.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [row.user_id]);
    res.redirect("/auth/login?verified=email");
  } catch (err) {
    if (err.code === "23505") return res.redirect("/auth/login?verified=taken");
    console.error("GET /verify-email error:", err.message);
    res.redirect("/auth/login?verified=invalid");
  }
});

app.get("/auth/verify-email-token", async (req, res) => {
  try {
    const token = req.query.token ?? "";
    if (!isHexToken(token)) return res.json({ valid: false });

    const result = await pool.query(
      `SELECT 1 FROM email_verification_tokens
       WHERE token_hash = $1 AND pending_email IS NULL AND expires_at > NOW()`,
      [hashToken(token)]
    );
    res.json({ valid: result.rows.length > 0 });
  } catch (err) {
    console.error("GET /auth/verify-email-token error:", err.message);
    res.status(500).json({ valid: false });
  }
});

app.post("/auth/confirm-email", authWriteLimit, async (req, res) => {
  try {
    const token = req.body.token ?? "";
    const name = String(req.body.name ?? "").trim();
    const password = req.body.password ?? "";

    if (!isHexToken(token) || !name || typeof password !== "string" || !password) {
      return res.status(400).json({ error: "Name, token, and password are required" });
    }
    if (name.length > NAME_MAX_LENGTH) {
      return res.status(400).json({ error: "Name is too long" });
    }

    const result = await pool.query(
      `SELECT user_id, pending_email
       FROM email_verification_tokens
       WHERE token_hash = $1 AND expires_at > NOW()`,
      [hashToken(token)]
    );
    const row = result.rows[0];
    if (!row || row.pending_email) {
      return res.status(400).json({ error: "Invalid or expired confirmation link" });
    }

    const userResult = await pool.query(
      "SELECT email FROM users WHERE id = $1",
      [row.user_id]
    );
    if (userResult.rows.length === 0) {
      return res.status(400).json({ error: "Invalid or expired confirmation link" });
    }

    const policyError = passwordPolicyError(password, {
      email: userResult.rows[0].email,
      name,
    });
    if (policyError) {
      return res.status(400).json({ error: policyError });
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await pool.query(
      "UPDATE users SET name = $1, password_hash = $2, email_verified = TRUE WHERE id = $3",
      [name, passwordHash, row.user_id]
    );
    await pool.query("DELETE FROM email_verification_tokens WHERE user_id = $1", [row.user_id]);
    await pool.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [row.user_id]);
    res.json({ message: "Email confirmed" });
  } catch (err) {
    console.error("POST /auth/confirm-email error:", err.message);
    res.status(500).json({ error: "Failed to confirm email" });
  }
});

// -------------------- START SERVER --------------------

function start() {
  return migrate()
    .then(() => {
      const server = app.listen(PORT, "0.0.0.0", () => {
        console.log(`Server running at http://localhost:${PORT}`);
        console.log(`   Open http://localhost:${PORT}/ (serves pages from ${publicRoot})`);
      });

      server.on("error", (err) => {
        if (err.code === "EADDRINUSE") {
          console.error(
            `Port ${PORT} is already in use. Another app (or an old node process) is using it.\n` +
              `  Fix: quit that process, or start this server on another port:\n` +
              `  PORT=3010 node server.js`
          );
        } else {
          console.error("Server error:", err);
        }
        process.exit(1);
      });

      return server;
    })
    .catch((err) => {
      console.error("Database migration failed:", err.message);
      process.exitCode = 1;
      return null;
    });
}

if (require.main === module) {
  start();
}

module.exports = { app, migrate, pool, mail, claimEmailSend, stageEmailChange };