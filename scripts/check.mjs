/**
 * Parse-check every shipped JavaScript entry point.
 *
 * A Node script instead of a shell `&&` chain keeps the command identical on
 * Windows shells and POSIX CI.
 */

import { spawnSync } from 'node:child_process'

const files = [
  'index.js',
  'client.js',
  'src/adapter.js',
  'src/config.js',
  'src/discovery.js',
  'src/errors.js',
  'src/stream.js',
  'src/wire.js',
  'src/thinking-caps.js',
]

for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' })
  if (result.error !== undefined) {
    console.error(result.error.message)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}
