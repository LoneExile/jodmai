/** What the statements of a database really read, from the plans PostgreSQL sends back. */
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DB } from '../src/db/schema.ts';

export type Node = {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number;
  Plans?: Node[];
};
export type Plan = { 'Query Text': string; Plan: Node };

/** A database that adds the plan of every statement it runs to `plans`. */
export function watched(url: string, plans: Plan[]): Kysely<DB> {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  pool.on('connect', (client) => {
    client.on('notice', (notice) => {
      const text = notice.message ?? '';
      const at = text.indexOf('{');
      if (text.startsWith('duration:') && at >= 0) plans.push(JSON.parse(text.slice(at)));
    });
    void client.query(`
      load 'auto_explain';
      set auto_explain.log_min_duration = 0;
      set auto_explain.log_analyze = on;
      set auto_explain.log_format = 'json';
      set auto_explain.log_nested_statements = on;
      set auto_explain.log_level = 'notice';
    `);
  });
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}

/** The rows of a table a step of a plan looked at, over all its turns. */
export const looked = (node: Node) =>
  node['Relation Name'] === undefined
    ? 0
    : (node['Actual Rows'] +
        (node['Rows Removed by Filter'] ?? 0) +
        (node['Rows Removed by Index Recheck'] ?? 0)) *
      node['Actual Loops'];

/** Every step of these plans. */
export const steps = (plans: Plan[]): Node[] => {
  const under = (node: Node): Node[] => [node, ...(node.Plans ?? []).flatMap(under)];
  return plans.flatMap((plan) => under(plan.Plan));
};
