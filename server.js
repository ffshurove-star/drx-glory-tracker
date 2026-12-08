
const express = require("express");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === "true"
    ? { rejectUnauthorized: false }
    : undefined
});

app.use(express.json({ limit: "20kb" }));

app.use(session({
  store: new PgSession({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true
  }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: 8 * 60 * 60 * 1000
  }
}));

app.use(express.static(path.join(__dirname, "public")));

function getWeek() {
  const d = new Date();
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const year = d.getUTCFullYear();
  const start = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil(
    (((d - start) / 86400000) + 1) / 7
  );
  return `${year}-W${String(week).padStart(2, "0")}`;
}

async function setupDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS players (
      id SERIAL PRIMARY KEY,
      uid VARCHAR(30) UNIQUE NOT NULL,
      name VARCHAR(50) NOT NULL,
      weekly_glory INTEGER DEFAULT 0,
      week_key VARCHAR(12) NOT NULL
    );

    CREATE TABLE IF NOT EXISTS glory_history (
      id SERIAL PRIMARY KEY,
      player_id INTEGER REFERENCES players(id) ON DELETE CASCADE,
      amount INTEGER NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
}

async function resetWeek() {
  await pool.query(
    `UPDATE players
     SET weekly_glory=0, week_key=$1
     WHERE week_key<>$1`,
    [getWeek()]
  );
}

function adminOnly(req, res, next) {
  if (!req.session.admin) {
    return res.status(401).json({
      error: "Admin login required"
    });
  }
  next();
}

app.use("/api/login", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5
}));

// Admin login
app.post("/api/login", async (req, res) => {
  const { username, password } = req.body || {};

  if (
    username !== process.env.ADMIN_USERNAME ||
    typeof password !== "string" ||
    !process.env.ADMIN_PASSWORD_HASH
  ) {
    return res.status(401).json({
      error: "Invalid login"
    });
  }

  const valid = await bcrypt.compare(
    password,
    process.env.ADMIN_PASSWORD_HASH
  );

  if (!valid) {
    return res.status(401).json({
      error: "Invalid login"
    });
  }

  req.session.regenerate(err => {
    if (err) {
      return res.status(500).json({
        error: "Session error"
      });
    }

    req.session.admin = true;
    res.json({ success: true });
  });
});

// Check login
app.get("/api/me", (req, res) => {
  res.json({
    admin: !!req.session.admin
  });
});

// Logout
app.post("/api/logout", adminOnly, (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("connect.sid");
    res.json({ success: true });
  });
});

// Player list and leaderboard
app.get("/api/players", async (req, res) => {
  try {
    await resetWeek();

    const result = await pool.query(`
      SELECT id, uid, name, weekly_glory
      FROM players
      ORDER BY weekly_glory DESC
    `);

    res.json(result.rows);
  } catch {
    res.status(500).json({
      error: "Database error"
    });
  }
});

// Add player
app.post("/api/players", adminOnly, async (req, res) => {
  const { uid, name } = req.body || {};

  if (
    typeof uid !== "string" ||
    !/^[0-9]{5,25}$/.test(uid.trim()) ||
    typeof name !== "string" ||
    name.trim().length < 2 ||
    name.trim().length > 50
  ) {
    return res.status(400).json({
      error: "Invalid details"
    });
  }

  try {
    const result = await pool.query(
      `INSERT INTO players (uid,name,week_key)
       VALUES ($1,$2,$3) RETURNING *`,
      [uid.trim(), name.trim(), getWeek()]
    );

    res.json(result.rows[0]);
  } catch {
    res.status(409).json({
      error: "UID already exists"
    });
  }
});

// Update Glory
app.post(
  "/api/players/:id/glory",
  adminOnly,
  async (req, res) => {
    const id = Number(req.params.id);
    const amount = Number(req.body?.amount);

    if (
      !Number.isInteger(id) ||
      !Number.isInteger(amount) ||
      amount < 1 ||
      amount > 100000
    ) {
      return res.status(400).json({
        error: "Invalid amount"
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      await client.query(
        `UPDATE players
         SET weekly_glory=0, week_key=$1
         WHERE id=$2 AND week_key<>$1`,
        [getWeek(), id]
      );

      const result = await client.query(
        `UPDATE players
         SET weekly_glory=weekly_glory+$1
         WHERE id=$2 RETURNING *`,
        [amount, id]
      );

      if (!result.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).json({
          error: "Player not found"
        });
      }

      await client.query(
        `INSERT INTO glory_history (player_id,amount)
         VALUES ($1,$2)`,
        [id, amount]
      );

      await client.query("COMMIT");
      res.json(result.rows[0]);

    } catch {
      await client.query("ROLLBACK");
      res.status(500).json({
        error: "Update failed"
      });
    } finally {
      client.release();
    }
  }
);

// Glory history
app.get("/api/history", adminOnly, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT h.id, p.name, p.uid,
      h.amount, h.created_at
      FROM glory_history h
      JOIN players p ON p.id=h.player_id
      ORDER BY h.created_at DESC
      LIMIT 100
    `);

    res.json(result.rows);
  } catch {
    res.status(500).json({
      error: "History error"
    });
  }
});

// Delete player
app.delete(
  "/api/players/:id",
  adminOnly,
  async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isInteger(id)) {
      return res.status(400).json({
        error: "Invalid ID"
      });
    }

    try {
      await pool.query(
        "DELETE FROM players WHERE id=$1",
        [id]
      );

      res.json({ success: true });
    } catch {
      res.status(500).json({
        error: "Delete failed"
      });
    }
  }
);

// Start server
async function start() {
  if (
    !process.env.DATABASE_URL ||
    !process.env.SESSION_SECRET ||
    !process.env.ADMIN_USERNAME ||
    !process.env.ADMIN_PASSWORD_HASH
  ) {
    throw new Error("Missing environment variables");
  }

  await setupDatabase();

  app.listen(PORT, "0.0.0.0", () => {
    console.log("DRX GLORY TRACKER RUNNING");
  });
}

start().catch(error => {
  console.error(error);
  process.exit(1);
});
