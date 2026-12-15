import { DataSource, QueryRunner } from 'typeorm';
import type * as UserModule from '../../../modules/auth/entities/user.entity';
import { CreateUserTables1791000000000 } from '../1791000000000-CreateUserTables';

describe('CreateUserTables migration', () => {
  let ds: DataSource;

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [], synchronize: false });
    await ds.initialize();
  });

  afterEach(async () => {
    await ds.destroy();
  });

  const tables = async () =>
    (await ds.query<Array<{ name: string }>>("SELECT name FROM sqlite_master WHERE type='table'")).map(t => t.name);

  it('creates users (unique email) and user_sessions, idempotently', async () => {
    const qr = ds.createQueryRunner();
    const migration = new CreateUserTables1791000000000();
    await migration.up(qr);
    await migration.up(qr);
    expect(await tables()).toEqual(expect.arrayContaining(['users', 'user_sessions']));

    await qr.query(`INSERT INTO users (id, email, name, passwordHash) VALUES ('1', 'a@x.com', 'A', 'h')`);
    const [row] = (await qr.query(`SELECT role, isActive FROM users WHERE id = '1'`)) as Array<{
      role: string;
      isActive: number;
    }>;
    expect(row).toEqual({ role: 'operator', isActive: 1 });
    await expect(
      qr.query(`INSERT INTO users (id, email, name, passwordHash) VALUES ('2', 'a@x.com', 'B', 'h')`),
    ).rejects.toThrow(/UNIQUE/);

    await qr.release();
  });

  it('down drops both tables', async () => {
    const qr = ds.createQueryRunner();
    const migration = new CreateUserTables1791000000000();
    await migration.up(qr);
    await migration.down(qr);
    expect(await tables()).not.toEqual(expect.arrayContaining(['users']));
    expect(await tables()).not.toEqual(expect.arrayContaining(['user_sessions']));
    await qr.release();
  });
});

describe('CreateUserTables migration on a PostgreSQL main database', () => {
  // MAIN_DATABASE_TYPE=postgres (upstream 0.39): the DDL must be PostgreSQL's, with nothing SQLite-only left.
  const run = async (step: 'up' | 'down'): Promise<string[]> => {
    const sql: string[] = [];
    const runner = {
      connection: { options: { type: 'postgres' } },
      query: (q: string) => {
        sql.push(q);
        if (q.includes('server_version_num')) return Promise.resolve([{ num: 160000 }]);
        if (q.includes('current_schema()')) return Promise.resolve([{ schema: 'public' }]);
        return Promise.resolve([]);
      },
    } as unknown as QueryRunner;
    await new CreateUserTables1791000000000()[step](runner);
    return sql;
  };

  it('creates both tables with PostgreSQL types and defaults', async () => {
    const ddl = (await run('up')).join('\n');
    expect(ddl).toContain('"id" varchar PRIMARY KEY NOT NULL DEFAULT gen_random_uuid()::varchar');
    expect(ddl).toContain('"isActive" boolean NOT NULL DEFAULT true');
    expect(ddl).toContain('"mustChangePassword" boolean NOT NULL DEFAULT false');
    expect(ddl).toContain('"lastLoginAt" timestamp,');
    expect(ddl).toContain('"createdAt" timestamp NOT NULL DEFAULT now()');
    expect(ddl).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "IDX_users_email"');
    expect(ddl).toContain('CREATE INDEX IF NOT EXISTS "IDX_user_sessions_userId"');
    expect(ddl).not.toMatch(/datetime|DEFAULT \([01]\)/);
  });

  it('drops the tables in the connection schema', async () => {
    const sql = await run('down');
    expect(sql).toContain('DROP TABLE IF EXISTS "public"."users"');
    expect(sql).toContain('DROP TABLE IF EXISTS "public"."user_sessions"');
  });

  it('matches the entity: lastLoginAt is a timestamp when the main database is PostgreSQL', () => {
    const prev = process.env.MAIN_DATABASE_TYPE;
    process.env.MAIN_DATABASE_TYPE = 'postgres';
    try {
      let types: unknown[] = [];
      jest.isolateModules(() => {
        // The column type is read when the entity class is decorated, so it loads after the variable is set.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { User } = require('../../../modules/auth/entities/user.entity') as typeof UserModule;
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { getMetadataArgsStorage } = require('typeorm') as typeof import('typeorm');
        types = getMetadataArgsStorage()
          .columns.filter(c => c.target === User && c.propertyName === 'lastLoginAt')
          .map(c => c.options.type);
      });
      expect(types).toEqual(['timestamp']);
    } finally {
      if (prev === undefined) delete process.env.MAIN_DATABASE_TYPE;
      else process.env.MAIN_DATABASE_TYPE = prev;
    }
  });
});
