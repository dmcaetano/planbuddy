// Read-only report. Averages use observed operations with cost on every recorded call
// in that feature; operations with missing provider cost are excluded, not treated as free.
import pg from "pg";

const schema = process.env.DB_SCHEMA ?? "planbuddy";
if (!/^[a-z0-9_]+$/.test(schema)) throw new Error("Invalid DB_SCHEMA");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  await client.query("BEGIN READ ONLY");
  const result = await client.query(`WITH per_operation AS (
    SELECT user_id, date_trunc('month', created_at AT TIME ZONE 'UTC') AS utc_month, feature,
      COALESCE(operation_id, 'row:' || id::text) AS operation,
      count(*) AS calls, sum(prompt_tokens) AS prompt_tokens, sum(cached_tokens) AS cached_tokens,
      sum(completion_tokens) AS completion_tokens, sum(cost_usd) AS cost_usd,
      bool_and(cost_usd IS NOT NULL) AS complete_cost
    FROM "${schema}".ai_usage GROUP BY 1, 2, 3, 4
  ) SELECT user_id, utc_month, feature, sum(calls) AS calls, count(*) AS observed_operations,
    sum(prompt_tokens) AS prompt_tokens, sum(cached_tokens) AS cached_tokens,
    sum(completion_tokens) AS completion_tokens, sum(cost_usd) AS reported_cost_usd,
    count(*) FILTER (WHERE complete_cost) AS operations_with_complete_cost,
    avg(cost_usd) FILTER (WHERE complete_cost) AS avg_cost_per_observed_operation_usd
    FROM per_operation GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`);
  console.log("Operations are observed scoped actions, not all jobs or messages. Feature averages include only operations whose recorded calls all have provider costs; web search is reported separately. Missing or failed telemetry is not counted.");
  console.table(result.rows);
  const operations = await client.query(`WITH totals AS (
    SELECT user_id, date_trunc('month', created_at AT TIME ZONE 'UTC') AS utc_month,
      operation_feature, COALESCE(operation_id, 'row:' || id::text) AS operation,
      sum(cost_usd) AS cost_usd, bool_and(cost_usd IS NOT NULL) AS complete_cost
    FROM "${schema}".ai_usage WHERE operation_feature IN ('plan', 'chat', 'plan_chat')
    GROUP BY 1, 2, 3, 4
  ) SELECT user_id, utc_month, operation_feature, count(*) AS observed_operations,
    count(*) FILTER (WHERE complete_cost) AS operations_with_complete_cost,
    avg(cost_usd) FILTER (WHERE complete_cost) AS avg_cost_usd
    FROM totals GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`);
  console.log("Operation averages include all recorded features, including web search, within each observed operation.");
  console.table(operations.rows);
  await client.query("COMMIT");
} finally { await client.end(); }
