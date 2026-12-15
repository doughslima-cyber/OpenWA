import { DataSource } from 'typeorm';
import { AddAutomationRuleAiPrompt1791500000000 } from '../1791500000000-AddAutomationRuleAiPrompt';

describe('AddAutomationRuleAiPrompt migration', () => {
  let ds: DataSource;
  const migration = new AddAutomationRuleAiPrompt1791500000000();

  type ColumnInfo = { name: string; type: string; notnull: number; dflt_value: string | null };
  const columns = async (): Promise<ColumnInfo[]> => ds.query(`PRAGMA table_info("automation_rules")`);
  const rows = async (): Promise<Array<Record<string, unknown>>> =>
    ds.query(`SELECT "id", "replyText", "aiPrompt" FROM "automation_rules" ORDER BY "id"`);

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:' });
    await ds.initialize();
    await ds.query(`CREATE TABLE "sessions" ("id" varchar PRIMARY KEY NOT NULL)`);
    await ds.query(
      `CREATE TABLE "automation_rules" ("id" varchar PRIMARY KEY NOT NULL, "sessionId" varchar NOT NULL, ` +
        `"name" varchar(100) NOT NULL, "enabled" boolean NOT NULL DEFAULT (1), "conditions" text, ` +
        `"replyText" text NOT NULL, "cooldownSeconds" integer NOT NULL DEFAULT (60), ` +
        `CONSTRAINT "FK_automation_rules_sessionId" FOREIGN KEY ("sessionId") REFERENCES "sessions" ("id") ON DELETE CASCADE)`,
    );
    await ds.query(`INSERT INTO "sessions" ("id") VALUES ('s1')`);
    await ds.query(
      `INSERT INTO "automation_rules" ("id", "sessionId", "name", "replyText") VALUES ('r1', 's1', 'hello', 'Hi!')`,
    );
  });

  afterEach(async () => {
    if (ds.isInitialized) await ds.destroy();
  });

  it('adds a nullable text aiPrompt column with no default and leaves existing rules on their fixed reply', async () => {
    await migration.up(ds.createQueryRunner());

    const aiPrompt = (await columns()).find(c => c.name === 'aiPrompt');
    expect(aiPrompt).toEqual(expect.objectContaining({ notnull: 0, dflt_value: null }));
    expect(aiPrompt?.type.toLowerCase()).toBe('text');
    expect(await rows()).toEqual([{ id: 'r1', replyText: 'Hi!', aiPrompt: null }]);
  });

  it('down removes the column and keeps the rules', async () => {
    await migration.up(ds.createQueryRunner());
    await migration.down(ds.createQueryRunner());

    expect((await columns()).map(c => c.name)).not.toContain('aiPrompt');
    expect(await ds.query(`SELECT "id", "replyText" FROM "automation_rules"`)).toEqual([
      { id: 'r1', replyText: 'Hi!' },
    ]);
  });

  it('is idempotent in both directions', async () => {
    await migration.up(ds.createQueryRunner());
    await expect(migration.up(ds.createQueryRunner())).resolves.toBeUndefined();
    await migration.down(ds.createQueryRunner());
    await expect(migration.down(ds.createQueryRunner())).resolves.toBeUndefined();
  });
});
