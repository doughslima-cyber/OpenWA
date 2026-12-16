import { MigrationInterface, QueryRunner } from 'typeorm';
import { ensurePostgresUuidGenerator } from '../pgcrypto-search-path';
import { dropIndexIfExists, dropTableIfExists } from '../pg-schema-ddl';

/**
 * Creates the `users` and `user_sessions` tables on the **main** connection for email/password
 * sign-in. `IF NOT EXISTS` keeps it idempotent. The main DB is SQLite unless `MAIN_DATABASE_TYPE=postgres`
 * (upstream 0.39), which gets the PostgreSQL types of the upstream main tables; the SQLite DDL is the one
 * this migration has always run.
 */
export class CreateUserTables1791000000000 implements MigrationInterface {
  name = 'CreateUserTables1791000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPostgres = (queryRunner.dataSource ?? queryRunner.connection).options.type === 'postgres';
    if (isPostgres) {
      await ensurePostgresUuidGenerator(queryRunner);
      await queryRunner.query(
        `CREATE TABLE IF NOT EXISTS "users" (` +
          `"id" varchar PRIMARY KEY NOT NULL DEFAULT gen_random_uuid()::varchar, ` +
          `"email" varchar(254) NOT NULL, ` +
          `"name" varchar(100) NOT NULL, ` +
          `"passwordHash" varchar(255) NOT NULL, ` +
          `"role" varchar(20) NOT NULL DEFAULT 'operator', ` +
          `"isActive" boolean NOT NULL DEFAULT true, ` +
          `"mustChangePassword" boolean NOT NULL DEFAULT false, ` +
          `"lastLoginAt" timestamp, ` +
          `"createdAt" timestamp NOT NULL DEFAULT now(), ` +
          `"updatedAt" timestamp NOT NULL DEFAULT now()` +
          `)`,
      );
    } else {
      await queryRunner.query(
        `CREATE TABLE IF NOT EXISTS "users" (` +
          `"id" varchar PRIMARY KEY NOT NULL, ` +
          `"email" varchar(254) NOT NULL, ` +
          `"name" varchar(100) NOT NULL, ` +
          `"passwordHash" varchar(255) NOT NULL, ` +
          `"role" varchar(20) NOT NULL DEFAULT ('operator'), ` +
          `"isActive" boolean NOT NULL DEFAULT (1), ` +
          `"mustChangePassword" boolean NOT NULL DEFAULT (0), ` +
          `"lastLoginAt" datetime, ` +
          `"createdAt" datetime NOT NULL DEFAULT (datetime('now')), ` +
          `"updatedAt" datetime NOT NULL DEFAULT (datetime('now'))` +
          `)`,
      );
    }
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_users_email" ON "users" ("email")`);

    const createdAt = isPostgres ? `timestamp NOT NULL DEFAULT now()` : `datetime NOT NULL DEFAULT (datetime('now'))`;
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "user_sessions" (` +
        `"apiKeyId" varchar(36) PRIMARY KEY NOT NULL, ` +
        `"userId" varchar(36) NOT NULL, ` +
        `"createdAt" ${createdAt}` +
        `)`,
    );
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_user_sessions_userId" ON "user_sessions" ("userId")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await dropIndexIfExists(queryRunner, 'IDX_user_sessions_userId');
    await dropTableIfExists(queryRunner, 'user_sessions');
    await dropIndexIfExists(queryRunner, 'IDX_users_email');
    await dropTableIfExists(queryRunner, 'users');
  }
}
