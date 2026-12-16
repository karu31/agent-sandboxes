import { afterAll, beforeAll, expect, test } from 'vitest';
import { addNote, connect } from './db.js';

let client;

beforeAll(async () => {
  client = await connect();
  // A temporary table goes away with the connection: the test leaves nothing behind.
  await client.query('CREATE TEMP TABLE notes (id serial PRIMARY KEY, text text NOT NULL)');
});

afterAll(() => client?.end());

test('stores notes in Postgres and reads them back in order', async () => {
  await addNote(client, 'first');

  expect(await addNote(client, 'second')).toEqual(['first', 'second']);
});
