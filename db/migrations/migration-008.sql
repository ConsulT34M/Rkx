USE rkx_consulting;

CREATE TABLE IF NOT EXISTS demo_wallets (
  user_id BIGINT UNSIGNED PRIMARY KEY,
  krw BIGINT UNSIGNED NOT NULL DEFAULT 100000000,
  satoshis BIGINT UNSIGNED NOT NULL DEFAULT 0,
  cost_krw BIGINT UNSIGNED NOT NULL DEFAULT 0,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS demo_orders (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  request_id CHAR(36) NOT NULL,
  side ENUM('buy','sell') NOT NULL,
  kind ENUM('market','limit') NOT NULL,
  satoshis BIGINT UNSIGNED NOT NULL,
  limit_price BIGINT UNSIGNED NULL,
  fill_price BIGINT UNSIGNED NULL,
  status ENUM('open','filled','cancelled') NOT NULL DEFAULT 'open',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY (user_id, request_id),
  INDEX (user_id, status, id),
  FOREIGN KEY (user_id) REFERENCES demo_wallets(user_id) ON DELETE CASCADE
);
