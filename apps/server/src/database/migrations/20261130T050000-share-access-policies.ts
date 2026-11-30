import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  // A missing policy preserves existing public shares. Password verifiers and
  // audience lists live separately from the share metadata returned to viewers.
  await db.schema
    .createTable('share_access_policies')
    .addColumn('share_id', 'uuid', (c) =>
      c.primaryKey().references('shares.id').onDelete('cascade'),
    )
    .addColumn('mode', 'varchar', (c) => c.notNull())
    .addColumn('version', 'uuid', (c) => c.notNull())
    .addColumn('password_hash', 'varchar')
    .addColumn('user_ids', sql`uuid[]`, (c) =>
      c.notNull().defaultTo(sql`'{}'::uuid[]`),
    )
    .addColumn('group_ids', sql`uuid[]`, (c) =>
      c.notNull().defaultTo(sql`'{}'::uuid[]`),
    )
    .addColumn('discord_guild_ids', sql`varchar[]`, (c) =>
      c.notNull().defaultTo(sql`'{}'::varchar[]`),
    )
    .addColumn('discord_user_ids', sql`varchar[]`, (c) =>
      c.notNull().defaultTo(sql`'{}'::varchar[]`),
    )
    .addCheckConstraint(
      'share_access_policies_mode_check',
      sql`
      (mode = 'password' AND password_hash IS NOT NULL AND cardinality(user_ids) = 0
       AND cardinality(group_ids) = 0 AND cardinality(discord_guild_ids) = 0 AND cardinality(discord_user_ids) = 0)
      OR
      (mode = 'members' AND password_hash IS NULL AND cardinality(user_ids) + cardinality(group_ids) BETWEEN 1 AND 100
       AND cardinality(discord_guild_ids) = 0 AND cardinality(discord_user_ids) = 0)
      OR
      (mode = 'discord' AND password_hash IS NULL AND cardinality(user_ids) = 0 AND cardinality(group_ids) = 0
       AND cardinality(discord_guild_ids) + cardinality(discord_user_ids) BETWEEN 1 AND 10)
    `,
    )
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  // Downgrading to software that ignores policies would make them public.
  // Refuse to discard restrictions while any protected share remains.
  const result = await db
    .selectFrom('share_access_policies')
    .select('share_id')
    .limit(1)
    .executeTakeFirst();
  if (result) throw new Error('Remove protected shares before downgrading');
  await db.schema.dropTable('share_access_policies').execute();
}
