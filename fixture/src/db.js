import pg from 'pg';

/** The compose.yaml Postgres unless DATABASE_URL says otherwise. */
export const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://fixture:fixture@127.0.0.1:5432/fixture';

/** Stores a note in the `notes` table and returns every note, oldest first. */
export async function addNote(client, text) {
  await client.query('INSERT INTO notes (text) VALUES ($1)', [text]);
  const { rows } = await client.query('SELECT text FROM notes ORDER BY id');
  return rows.map((row) => row.text);
}

export function connect() {
  const client = new pg.Client({ connectionString: databaseUrl });
  return client.connect().then(() => client);
}
