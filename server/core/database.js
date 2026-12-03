import mysql from 'mysql2/promise';

export const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'rkx_app', password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'rkx_consulting', waitForConnections: true,
  connectionLimit: 10, charset: 'utf8mb4'
});

export async function logAccess(req, action, targetType, targetId = null) {
  await pool.execute('INSERT INTO access_logs (actor_user_id,action,target_type,target_id,ip_address) VALUES (?,?,?,?,?)', [req.user.id, action, targetType, targetId, req.ip]);
}
