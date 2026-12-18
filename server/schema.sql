-- Stratega: повна схема бази даних (MySQL 5.7+ / MariaDB 10.3+).
-- Імпорт: phpMyAdmin → виберіть свою базу → вкладка «Імпорт» → цей файл → «Виконати».
-- Можна імпортувати повторно: існуючі таблиці не перезаписуються.
--
-- Прокачка (покращення юнітів, герой, закляття) зберігається в JSON разом з юнітами
-- у player1_objects / player2_objects (ключі _upgrades і _hero), окремих таблиць не треба.

SET NAMES utf8mb4;

-- Гравці (server/auth/register.php, auth.php)
CREATE TABLE IF NOT EXISTS `users` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `email` VARCHAR(255) NOT NULL,
  `username` VARCHAR(100) NOT NULL,
  `password` VARCHAR(255) NOT NULL COMMENT 'password_hash()',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`),
  UNIQUE KEY `uq_users_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Кімнати й стан гри (server/room.php)
CREATE TABLE IF NOT EXISTS `game_rooms` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `creator_id` INT UNSIGNED NOT NULL,
  `second_player_id` INT UNSIGNED NULL DEFAULT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

  -- Лобі
  `room_type` VARCHAR(10) NOT NULL DEFAULT 'public' COMMENT 'public | private',
  `password` VARCHAR(255) NULL DEFAULT NULL COMMENT 'password_hash() для приватних кімнат',
  `game_status` VARCHAR(20) NOT NULL DEFAULT 'waiting' COMMENT 'waiting | in_progress',
  `game_mode` VARCHAR(20) NULL DEFAULT NULL COMMENT 'classic | ...',
  `player1_race` VARCHAR(50) NULL DEFAULT NULL,
  `player2_race` VARCHAR(50) NULL DEFAULT NULL,
  `host_ready` TINYINT(1) NOT NULL DEFAULT 0,
  `guest_ready` TINYINT(1) NOT NULL DEFAULT 0,

  -- Налаштування кімнати
  `round_time` INT NULL DEFAULT NULL COMMENT 'секунди на розстановку',
  `round_income` INT NULL DEFAULT NULL,
  `max_unit_limit` INT NULL DEFAULT NULL,

  -- Раунди і таймер
  `current_round` INT NOT NULL DEFAULT 0,
  `round_state` VARCHAR(20) NULL DEFAULT NULL,
  `round_start_time` DATETIME NULL DEFAULT NULL,
  `round_paused_time` INT NULL DEFAULT NULL COMMENT 'залишок секунд на паузі (migrations/add_round_paused_time.sql)',
  `winner_id` INT UNSIGNED NULL DEFAULT NULL,

  -- Стан гравців
  `player1_objects` MEDIUMTEXT NULL COMMENT 'JSON: юніти, _groups, _upgrades, _hero',
  `player2_objects` MEDIUMTEXT NULL COMMENT 'JSON: юніти, _groups, _upgrades, _hero',
  `player1_ready` TINYINT(1) NOT NULL DEFAULT 0,
  `player2_ready` TINYINT(1) NOT NULL DEFAULT 0,
  `player1_money` INT NULL DEFAULT NULL,
  `player2_money` INT NULL DEFAULT NULL,
  `player1_unit_limit` INT NOT NULL DEFAULT 0,
  `player2_unit_limit` INT NOT NULL DEFAULT 0,

  -- Бій і підключення
  `battle_started` TINYINT(1) NOT NULL DEFAULT 0,
  `player1_in_battle` TINYINT(1) NOT NULL DEFAULT 0,
  `player2_in_battle` TINYINT(1) NOT NULL DEFAULT 0,
  `player1_last_active` DATETIME NULL DEFAULT NULL,
  `player2_last_active` DATETIME NULL DEFAULT NULL,

  PRIMARY KEY (`id`),
  KEY `idx_rooms_creator_status` (`creator_id`, `game_status`),
  KEY `idx_rooms_second_status` (`second_player_id`, `game_status`),
  KEY `idx_rooms_status_created` (`game_status`, `created_at`),
  KEY `idx_rooms_winner` (`winner_id`),
  CONSTRAINT `fk_rooms_creator` FOREIGN KEY (`creator_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_rooms_second` FOREIGN KEY (`second_player_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_rooms_winner` FOREIGN KEY (`winner_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
