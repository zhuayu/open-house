import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

/** Initialize only the embedded profile's discovery marker, leaving existing profiles intact. */
export async function initializeProfile(home) {
  if (!isAbsolute(home)) throw new Error('Set DSH_HOME to an absolute directory.')
  const directory = join(home, 'profiles', 'open-design')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const manifest = { name: 'open-house-embedded-profile', private: true, version: '0.3.0-rc.4' }
  try {
    await writeFile(join(directory, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
}
