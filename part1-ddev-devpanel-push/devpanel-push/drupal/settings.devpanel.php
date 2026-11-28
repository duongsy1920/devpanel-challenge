<?php

// #ddev-generated
// Drupal settings on DevPanel: DevPanel passes the database and hostname as environment variables.
$databases['default']['default'] = [
  'database' => getenv('DB_NAME'),
  'username' => getenv('DB_USER'),
  'password' => getenv('DB_PASSWORD'),
  'host' => getenv('DB_HOST'),
  'port' => getenv('DB_PORT') ?: '3306',
  'driver' => getenv('DB_DRIVER') ?: 'mysql',
  'prefix' => '',
];
$settings['hash_salt'] = trim((string) @file_get_contents(__DIR__ . '/salt.txt'));
$settings['trusted_host_patterns'] = ['^' . preg_quote((string) getenv('DP_HOSTNAME')) . '$'];
$config['system.logging']['error_level'] = 'hide';