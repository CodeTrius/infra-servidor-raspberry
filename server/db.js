import pg from 'pg';
pg.types.setTypeParser(1082, value => value);
pg.types.setTypeParser(20, value => { const n = Number(value); return Number.isSafeInteger(n) ? n : value; });
export function makePools(env) {
  return {
    api: new pg.Pool({ connectionString: env.DATABASE_URL, max: 4, connectionTimeoutMillis: 5000 }),
    auth: new pg.Pool({ connectionString: env.AUTH_DATABASE_URL, max: 2, connectionTimeoutMillis: 5000 }),
  };
}
export async function withActor(pool, user, work) {
  const conn = await pool.connect();
  try {
    await conn.query('BEGIN');
    await conn.query("SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', $2, true)",
      [user?.id || '', user ? 'authenticated' : 'anon']);
    await conn.query(user ? 'SET LOCAL ROLE localserver_user' : 'SET LOCAL ROLE localserver_anon');
    await conn.query("SET LOCAL statement_timeout = '8s'");
    const result = await work(conn);
    await conn.query('COMMIT');
    return result;
  } catch (error) {
    await conn.query('ROLLBACK');
    throw error;
  } finally { conn.release(); }
}

