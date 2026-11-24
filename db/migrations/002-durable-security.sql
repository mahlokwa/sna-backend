-- Additive migration for MySQL 8.0+ / InnoDB. No customer or booking data is changed.
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  principal VARCHAR(16) NOT NULL,
  subject_id BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  INDEX session_expiry (expires_at)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  counter_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  hits INT UNSIGNED NOT NULL,
  expires_at BIGINT NOT NULL,
  INDEX rate_expiry (expires_at)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS recovery_email_jobs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(254) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  available_at BIGINT NOT NULL,
  locked_until BIGINT NULL,
  lock_token CHAR(36) NULL,
  created_at BIGINT NOT NULL,
  finished_at BIGINT NULL,
  last_error VARCHAR(100) NULL,
  INDEX due_jobs (status, available_at),
  INDEX expired_leases (status, locked_until)
) ENGINE=InnoDB;
