<?php

// #ddev-generated
// Drupal settings on DevPanel. Included from sites/default/settings.php only when DevPanel's
// environment is present, so DDEV keeps using settings.ddev.php. DevPanel injects the database
// credentials and the hostname as environment variables; nothing secret lives in git.

$databases['default']['default'] = [
  'database' => getenv('DB_NAME'),
  'username' => getenv('DB_USER'),
  'password' => getenv('DB_PASSWORD'),
  'host' => getenv('DB_HOST'),
  'port' => getenv('DB_PORT') ?: '3306',
  'driver' => getenv('DB_DRIVER') ?: 'mysql',
  'prefix' => '',
  'isolation_level' => 'READ COMMITTED',
];

// Generated on the server by re-config.sh.
$salt_file = __DIR__ . '/salt.txt';
if (is_readable($salt_file)) {
  $settings['hash_salt'] = trim(file_get_contents($salt_file));
}

if ($hostname = getenv('DP_HOSTNAME')) {
  $settings['trusted_host_patterns'] = ['^' . preg_quote($hostname) . '$'];
}

// A public site must not show PHP errors and stack traces to visitors.
$config['system.logging']['error_level'] = 'hide';
