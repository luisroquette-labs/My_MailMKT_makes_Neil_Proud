import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('7.4: migracao limpa HTML historico somente de linhas encerradas', () => {
  const migration = readFileSync(new URL('../adapters/src/supabase/migrations/20261228_outbox_payload.sql', import.meta.url), 'utf8');
  const statements = migration
    .replace(/\$\$[\s\S]*?\$\$/g, '')
    .split(';')
    .map((statement) => statement.trim().replace(/\s+/g, ' ').toLowerCase());
  const cleanup = statements.filter((statement) =>
    statement.startsWith('update public.nurture_email_outbox '),
  );

  assert.deepEqual(cleanup, [
    "update public.nurture_email_outbox set email_args = email_args - 'html' where (sent_at is not null or dead_letter_at is not null) and email_args ? 'html'",
  ]);
  const cleanupIndex = statements.indexOf(cleanup[0]);
  const lastFunctionIndex = statements.findLastIndex((statement) =>
    statement.startsWith('create or replace function '),
  );
  assert.ok(cleanupIndex > lastFunctionIndex);
  assert.ok(cleanupIndex < statements.indexOf('commit'));
});
