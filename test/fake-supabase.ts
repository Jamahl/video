// Minimal in-memory fake of the supabase-js table builder surface that the
// repo modules exercise. Shared by every lib/repo/*.test.ts so we don't
// re-invent the builder per table.
//
// Supports: from("table").{select,insert,update,delete}
//           .eq(col, val)   (multiple filters AND-combined)
//           .in(col, vals)
//           .order(col, { ascending? })
//           .limit(n)
//           .single() / .maybeSingle() / .then(...)
//
// Each insert autogenerates an id if the payload omits one. Each table has
// its own row map so a single fake can back multiple-table queries.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db";

type Row = Record<string, unknown>;
type ExecResult = { data: unknown; error: { message: string } | null };

export type TableStore = {
  rows: Map<string, Row>;
  seed: (row: Row) => void;
};

type BuilderState = {
  op: "select" | "insert" | "update" | "delete" | null;
  payload: Row | null;
  filters: Array<{ col: string; op: "eq" | "in" | "is"; val: unknown }>;
  orderBy: string | null;
  orderAsc: boolean;
  limit: number | null;
  single: "one" | "maybe" | null;
};

type Builder = {
  select: (cols?: string) => Builder;
  insert: (payload: Row) => Builder;
  update: (payload: Row) => Builder;
  delete: () => Builder;
  eq: (col: string, val: unknown) => Builder;
  in: (col: string, vals: unknown[]) => Builder;
  is: (col: string, val: null | boolean) => Builder;
  order: (col: string, o?: { ascending?: boolean }) => Builder;
  limit: (n: number) => Builder;
  single: () => Promise<ExecResult>;
  maybeSingle: () => Promise<ExecResult>;
  then: <T = ExecResult, U = never>(
    resolve: (v: ExecResult) => T | PromiseLike<T>,
    reject?: (e: unknown) => U | PromiseLike<U>,
  ) => Promise<T | U>;
};

export type FakeSupabase = {
  client: SupabaseClient<Database>;
  /** Get (creating if missing) the store for a given table name. */
  table: (name: string) => TableStore;
};

function matches(
  row: Row,
  filters: BuilderState["filters"],
): boolean {
  for (const f of filters) {
    const v = row[f.col];
    if (f.op === "eq") {
      if (v !== f.val) return false;
    } else if (f.op === "in") {
      const list = f.val as unknown[];
      if (!list.includes(v)) return false;
    } else if (f.op === "is") {
      // Postgres semantics: IS NULL / IS TRUE / IS FALSE.
      if (f.val === null) {
        if (v !== null && v !== undefined) return false;
      } else if (v !== f.val) {
        return false;
      }
    }
  }
  return true;
}

export function makeFakeSupabase(): FakeSupabase {
  const stores = new Map<string, Map<string, Row>>();

  function storeFor(table: string): Map<string, Row> {
    let s = stores.get(table);
    if (!s) {
      s = new Map();
      stores.set(table, s);
    }
    return s;
  }

  function makeBuilder(table: string): Builder {
    const state: BuilderState = {
      op: null,
      payload: null,
      filters: [],
      orderBy: null,
      orderAsc: false,
      limit: null,
      single: null,
    };
    const rows = storeFor(table);

    const exec = async (): Promise<ExecResult> => {
      let result: Row[] = [];
      if (state.op === "insert" && state.payload) {
        const payload = state.payload;
        const id =
          (payload.id as string | undefined) ??
          `${table}-${rows.size + 1}`;
        const row: Row = {
          created_at: new Date().toISOString(),
          ...payload,
          id,
        };
        rows.set(id, row);
        result = [row];
      } else if (state.op === "update" && state.payload) {
        const patch = state.payload;
        const matched = [...rows.values()].filter((r) => matches(r, state.filters));
        for (const r of matched) {
          const next = { ...r, ...patch };
          rows.set(next.id as string, next);
        }
        result = [...rows.values()].filter((r) => matches(r, state.filters));
      } else if (state.op === "delete") {
        const matched = [...rows.values()].filter((r) => matches(r, state.filters));
        for (const r of matched) rows.delete(r.id as string);
        result = matched;
      } else if (state.op === "select") {
        result = [...rows.values()].filter((r) => matches(r, state.filters));
        if (state.orderBy) {
          const key = state.orderBy;
          result.sort((a, b) => {
            const av = a[key] as string | number | null;
            const bv = b[key] as string | number | null;
            if (av === bv) return 0;
            const cmp = (av ?? "") < (bv ?? "") ? -1 : 1;
            return state.orderAsc ? cmp : -cmp;
          });
        }
        if (state.limit !== null) result = result.slice(0, state.limit);
      }

      if (state.single === "one") {
        if (result.length !== 1) {
          return { data: null, error: { message: "expected exactly one row" } };
        }
        return { data: result[0], error: null };
      }
      if (state.single === "maybe") {
        if (result.length === 0) return { data: null, error: null };
        if (result.length === 1) return { data: result[0], error: null };
        return {
          data: null,
          error: { message: "multiple rows for maybeSingle" },
        };
      }
      return { data: result, error: null };
    };

    const builder: Builder = {
      select: () => {
        if (state.op === null) state.op = "select";
        return builder;
      },
      insert: (payload) => {
        state.op = "insert";
        state.payload = payload;
        return builder;
      },
      update: (payload) => {
        state.op = "update";
        state.payload = payload;
        return builder;
      },
      delete: () => {
        state.op = "delete";
        return builder;
      },
      eq: (col, val) => {
        state.filters.push({ col, op: "eq", val });
        return builder;
      },
      in: (col, vals) => {
        state.filters.push({ col, op: "in", val: vals });
        return builder;
      },
      is: (col, val) => {
        state.filters.push({ col, op: "is", val });
        return builder;
      },
      order: (col, o) => {
        state.orderBy = col;
        state.orderAsc = !!o?.ascending;
        return builder;
      },
      limit: (n) => {
        state.limit = n;
        return builder;
      },
      single: () => {
        state.single = "one";
        return exec();
      },
      maybeSingle: () => {
        state.single = "maybe";
        return exec();
      },
      then: (resolve, reject) => exec().then(resolve, reject),
    };
    return builder;
  }

  const client = {
    from: (table: string) => makeBuilder(table),
  } as unknown as SupabaseClient<Database>;

  return {
    client,
    table: (name) => {
      const rows = storeFor(name);
      return {
        rows,
        seed: (row) => {
          if (typeof row.id !== "string") {
            throw new Error("seed row must have a string id");
          }
          rows.set(row.id, row);
        },
      };
    },
  };
}
