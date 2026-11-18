import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";

const { Client } = pg;

test("la edición manual se conserva al volver a abrir el editor", async ({ page }) => {
  test.skip(process.env.E2E_LOCAL_MODE !== "true", "Requiere la base de datos y el modo local.");
  test.setTimeout(90_000);

  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5_000 });
  const clipId = randomUUID();
  await client.connect();
  try {
    const inserted = await client.query<{ project_id: string }>(`
      INSERT INTO clips (
        id, project_id, asset_id, owner_id, generation_job_id, transcript_job_id,
        rank, start_seconds, end_seconds, title, hook, reason, score, hashtags,
        excerpt, provider, model, render_state, render_options
      )
      SELECT $1, c.project_id, c.asset_id, c.owner_id, c.generation_job_id, c.transcript_job_id,
        (SELECT COALESCE(MAX(other.rank), 0) + 1 FROM clips other WHERE other.generation_job_id = c.generation_job_id),
        c.start_seconds, c.end_seconds, $2, c.hook, c.reason, c.score, c.hashtags,
        c.excerpt, c.provider, c.model, 'none', $3::jsonb
      FROM clips c
      JOIN media_assets a ON a.id = c.asset_id
      JOIN projects p ON p.id = c.project_id
      WHERE p.owner_id = (SELECT id FROM "user" WHERE role = 'owner' LIMIT 1)
        AND a.state = 'uploaded'
        AND a.has_video IS TRUE
      ORDER BY c.updated_at DESC
      LIMIT 1
      RETURNING project_id
    `, [clipId, `Prueba temporal ${clipId.slice(0, 8)}`, JSON.stringify({ layout: "blur", captions: true, captionStyle: "bold" })]);

    if (!inserted.rowCount) {
      test.skip(true, "No hay un video local para probar el guardado del editor.");
      return;
    }

    await page.goto(`/dashboard/projects/${inserted.rows[0].project_id}/clips/${clipId}/edit`);
    await page.getByRole("button", { name: "Edición manual" }).click();
    const format = page.getByLabel("Formato");
    await expect(format).toBeVisible();
    await format.selectOption("square");
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(page.locator(".clip-editor-footer [role=status]")).toContainText("Cambios guardados.");

    const stored = await client.query<{ format: string | null }>(
      "SELECT render_options->'manualEdit'->>'format' AS format FROM clips WHERE id = $1",
      [clipId],
    );
    expect(stored.rows[0]?.format).toBe("square");

    await page.reload();
    await expect(page.getByLabel("Formato")).toHaveValue("square");
  } finally {
    await client.query("DELETE FROM clips WHERE id = $1", [clipId]).catch(() => undefined);
    await client.end().catch(() => undefined);
  }
});
