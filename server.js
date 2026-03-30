import crypto from "crypto";
import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import pg from "pg";

dotenv.config();

const app = express();
const port = Number(process.env.PORT || 3000);

if (!process.env.DATABASE_URL) {
  throw new Error("Missing DATABASE_URL in environment");
}

if (!process.env.PARTICIPANT_HASH_SALT) {
  throw new Error("Missing PARTICIPANT_HASH_SALT in environment");
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL
});

app.use(
  cors({
    origin: process.env.CORS_ORIGIN || true
  })
);
app.use(express.json());

function hashParticipantKey(rawKey) {
  return crypto
    .createHash("sha256")
    .update(`${rawKey}:${process.env.PARTICIPANT_HASH_SALT}`)
    .digest("hex");
}

function isValidCompletionType(value) {
  return value === "part1" || value === "full";
}

function isValidQuestionCount(value) {
  return value === 20 || value === 40;
}

function toInt(value) {
  return Number.parseInt(String(value), 10);
}

function safeCountry(value) {
  if (typeof value !== "string") return "Unknown";
  const trimmed = value.trim();
  return trimmed || "Unknown";
}

function validateScores(body) {
  const scores = {
    blaming_score: toInt(body.blaming_score),
    super_reasonable_score: toInt(body.super_reasonable_score),
    irrelevant_score: toInt(body.irrelevant_score),
    placating_score: toInt(body.placating_score),
    congruent_score: toInt(body.congruent_score)
  };

  for (const [key, value] of Object.entries(scores)) {
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`Invalid ${key}`);
    }
  }

  return scores;
}

function expectedTotalForCompletionType(completionType) {
  return completionType === "part1" ? 20 : 40;
}

app.get("/api/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ ok: false });
  }
});

app.post("/api/parenting-eq/submit", async (req, res) => {
  try {
    const {
      quiz_id,
      submitted_at,
      country,
      participant_key,
      completion_type,
      answered_questions,
      total_questions
    } = req.body ?? {};

    if (!quiz_id || typeof quiz_id !== "string") {
      return res.status(400).json({ error: "Invalid quiz_id" });
    }

    if (!participant_key || typeof participant_key !== "string") {
      return res.status(400).json({ error: "Invalid participant_key" });
    }

    if (!isValidCompletionType(completion_type)) {
      return res.status(400).json({ error: "completion_type must be part1 or full" });
    }

    const answeredQuestions = toInt(answered_questions);
    const totalQuestions = toInt(total_questions);

    if (!isValidQuestionCount(answeredQuestions)) {
      return res.status(400).json({ error: "answered_questions must be 20 or 40" });
    }

    if (!isValidQuestionCount(totalQuestions)) {
      return res.status(400).json({ error: "total_questions must be 20 or 40" });
    }

    const expectedTotal = expectedTotalForCompletionType(completion_type);

    if (answeredQuestions !== expectedTotal || totalQuestions !== expectedTotal) {
      return res.status(400).json({
        error: `${completion_type} must have ${expectedTotal} questions`
      });
    }

    const scores = validateScores(req.body);
    const scoreSum =
      scores.blaming_score +
      scores.super_reasonable_score +
      scores.irrelevant_score +
      scores.placating_score +
      scores.congruent_score;

    if (scoreSum !== expectedTotal) {
      return res.status(400).json({
        error: `Scores must sum to ${expectedTotal}`
      });
    }

    const participantKeyHash = hashParticipantKey(participant_key);
    const resolvedCountry = safeCountry(country);
    const submittedAt = submitted_at ? new Date(submitted_at) : new Date();

    if (Number.isNaN(submittedAt.getTime())) {
      return res.status(400).json({ error: "Invalid submitted_at" });
    }

    const duplicateCheck = await pool.query(
      `
      SELECT id
      FROM quiz_results
      WHERE participant_key_hash = $1
        AND completion_type = $2
        AND created_at >= NOW() - INTERVAL '10 minutes'
      LIMIT 1
      `,
      [participantKeyHash, completion_type]
    );

    const isDuplicateWindow = duplicateCheck.rowCount > 0;

    const insertResult = await pool.query(
      `
      INSERT INTO quiz_results (
        quiz_id,
        submitted_at,
        participant_key_hash,
        country,
        completion_type,
        answered_questions,
        total_questions,
        blaming_score,
        super_reasonable_score,
        irrelevant_score,
        placating_score,
        congruent_score,
        is_duplicate_window
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12, $13
      )
      RETURNING id
      `,
      [
        quiz_id,
        submittedAt,
        participantKeyHash,
        resolvedCountry,
        completion_type,
        answeredQuestions,
        totalQuestions,
        scores.blaming_score,
        scores.super_reasonable_score,
        scores.irrelevant_score,
        scores.placating_score,
        scores.congruent_score,
        isDuplicateWindow
      ]
    );

    return res.status(201).json({
      ok: true,
      id: insertResult.rows[0].id,
      is_duplicate_window: isDuplicateWindow
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Server error" });
  }
});

app.get("/api/parenting-eq/summary", async (req, res) => {
  try {
    const completionType = String(req.query.completion_type || "");

    if (!isValidCompletionType(completionType)) {
      return res.status(400).json({ error: "completion_type must be part1 or full" });
    }

    const result = await pool.query(
      `
      SELECT
        COUNT(*)::int AS submissions,
        COUNT(DISTINCT participant_key_hash)::int AS unique_participants,
        ROUND(AVG(blaming_score)::numeric, 2) AS avg_blaming_score,
        ROUND(AVG(super_reasonable_score)::numeric, 2) AS avg_super_reasonable_score,
        ROUND(AVG(irrelevant_score)::numeric, 2) AS avg_irrelevant_score,
        ROUND(AVG(placating_score)::numeric, 2) AS avg_placating_score,
        ROUND(AVG(congruent_score)::numeric, 2) AS avg_congruent_score
      FROM quiz_results
      WHERE completion_type = $1
        AND is_duplicate_window = FALSE
      `,
      [completionType]
    );

    return res.json({
      completion_type: completionType,
      ...result.rows[0],
      updated_at: new Date().toISOString()
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Server error" });
  }
});

app.get("/api/parenting-eq/trend", async (req, res) => {
  try {
    const completionType = String(req.query.completion_type || "");

    if (!isValidCompletionType(completionType)) {
      return res.status(400).json({ error: "completion_type must be part1 or full" });
    }

    const result = await pool.query(
      `
      SELECT
        to_char(
          date_trunc('hour', submitted_at) +
          floor(date_part('minute', submitted_at) / 10) * interval '10 min',
          'YYYY-MM-DD HH24:MI'
        ) AS bucket,
        COUNT(*)::int AS submissions,
        ROUND(AVG(congruent_score)::numeric, 2) AS avg_congruent_score,
        ROUND(AVG(blaming_score)::numeric, 2) AS avg_blaming_score
      FROM quiz_results
      WHERE completion_type = $1
        AND is_duplicate_window = FALSE
        AND submitted_at >= NOW() - INTERVAL '24 hours'
      GROUP BY 1
      ORDER BY 1
      `,
      [completionType]
    );

    return res.json({
      completion_type: completionType,
      points: result.rows
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Server error" });
  }
});

app.get("/api/parenting-eq/by-country", async (req, res) => {
  try {
    const completionType = String(req.query.completion_type || "");
    const minCount = Math.max(toInt(req.query.min_count || 20), 1);

    if (!isValidCompletionType(completionType)) {
      return res.status(400).json({ error: "completion_type must be part1 or full" });
    }

    const result = await pool.query(
      `
      SELECT
        country,
        COUNT(*)::int AS submissions,
        COUNT(DISTINCT participant_key_hash)::int AS unique_participants,
        ROUND(AVG(blaming_score)::numeric, 2) AS avg_blaming_score,
        ROUND(AVG(super_reasonable_score)::numeric, 2) AS avg_super_reasonable_score,
        ROUND(AVG(irrelevant_score)::numeric, 2) AS avg_irrelevant_score,
        ROUND(AVG(placating_score)::numeric, 2) AS avg_placating_score,
        ROUND(AVG(congruent_score)::numeric, 2) AS avg_congruent_score
      FROM quiz_results
      WHERE completion_type = $1
        AND is_duplicate_window = FALSE
      GROUP BY country
      HAVING COUNT(*) >= $2
      ORDER BY submissions DESC, country ASC
      `,
      [completionType, minCount]
    );

    return res.json({
      completion_type: completionType,
      minimum_count_rule: minCount,
      countries: result.rows
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Server error" });
  }
});

app.get("/api/parenting-eq/community-compare", async (req, res) => {
  try {
    const completionType = String(req.query.completion_type || "");
    const country = safeCountry(req.query.country);
    const minCountryCount = 20;

    if (!isValidCompletionType(completionType)) {
      return res.status(400).json({ error: "completion_type must be part1 or full" });
    }

    const globalResult = await pool.query(
      `
      SELECT
        ROUND(AVG(blaming_score)::numeric, 2) AS blaming,
        ROUND(AVG(super_reasonable_score)::numeric, 2) AS super_reasonable,
        ROUND(AVG(irrelevant_score)::numeric, 2) AS irrelevant,
        ROUND(AVG(placating_score)::numeric, 2) AS placating,
        ROUND(AVG(congruent_score)::numeric, 2) AS congruent
      FROM quiz_results
      WHERE completion_type = $1
        AND is_duplicate_window = FALSE
      `,
      [completionType]
    );

    let countryData = null;

    if (country !== "Unknown") {
      const countryResult = await pool.query(
        `
        SELECT
          COUNT(*)::int AS submissions,
          ROUND(AVG(blaming_score)::numeric, 2) AS blaming,
          ROUND(AVG(super_reasonable_score)::numeric, 2) AS super_reasonable,
          ROUND(AVG(irrelevant_score)::numeric, 2) AS irrelevant,
          ROUND(AVG(placating_score)::numeric, 2) AS placating,
          ROUND(AVG(congruent_score)::numeric, 2) AS congruent
        FROM quiz_results
        WHERE completion_type = $1
          AND country = $2
          AND is_duplicate_window = FALSE
        `,
        [completionType, country]
      );

      const row = countryResult.rows[0];
      if ((row?.submissions ?? 0) >= minCountryCount) {
        countryData = row;
      }
    }

    return res.json({
      completion_type: completionType,
      global_average: globalResult.rows[0],
      country_average: countryData
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Server error" });
  }
});

app.listen(port, () => {
  console.log(`Parenting EQ backend running on port ${port}`);
});