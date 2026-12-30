import test from 'node:test'
import path from 'node:path'
import assert from 'node:assert/strict'
import { validateDropFiles } from '../desktop/file-drop.mjs'
import { verifySavedFile } from '../desktop/native-file-ops.mjs'

const UNC_AND_DEVICE_PATHS = [
  '/\\server/share/report.csv',
  '\\\\attacker.example\\share\\doc.txt',
  '  \\\\attacker.example\\share\\doc.txt',
  '//attacker.example/share/doc.txt',
  '\\\\?\\C:\\temp\\doc.txt',
  '\\\\.\\pipe\\doc.txt',
  '\\\\?\\UNC\\attacker.example\\share\\doc.txt',
]

test('validateDropFiles rejects Windows UNC/device paths before any lstat/stat call and handles Windows casing and drive roots', () => {
  let fsCalls = 0
  const spyFs = {
    platform: 'win32',
    lstat: () => {
      fsCalls++
      throw Error('lstat must not be called')
    },
    stat: () => {
      fsCalls++
      throw Error('stat must not be called')
    },
    realpath: (p) => p,
  }

  for (const badPath of UNC_AND_DEVICE_PATHS) {
    const res = validateDropFiles([badPath], spyFs)
    assert.equal(res.ok, false, badPath)
    assert.equal(res.reason, 'invalid_file_path', badPath)
  }
  assert.equal(fsCalls, 0, 'blocked UNC/device paths must never touch the filesystem')

  const fileStat = { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, size: 12 }
  // Windows case-insensitive allowedRoots match.
  const caseOk = validateDropFiles(['C:\\Users\\Alice\\Docs\\report.txt'], {
    platform: 'win32',
    lstat: () => fileStat,
    stat: () => fileStat,
    realpath: (p) => p,
    allowedRoots: ['c:\\users\\alice\\docs'],
  })
  assert.equal(caseOk.ok, true)

  // Windows drive root allowedRoots (C:\) must not break on double backslash.
  const driveRootOk = validateDropFiles(['C:\\report.txt'], {
    platform: 'win32',
    lstat: () => fileStat,
    stat: () => fileStat,
    realpath: (p) => p,
    allowedRoots: ['C:\\'],
  })
  assert.equal(driveRootOk.ok, true)

  // Sibling prefix directory (C:\Users\Alice2) must still be rejected.
  const siblingBlocked = validateDropFiles(['C:\\Users\\Alice2\\report.txt'], {
    platform: 'win32',
    lstat: () => fileStat,
    stat: () => fileStat,
    realpath: (p) => p,
    allowedRoots: ['C:\\Users\\Alice'],
  })
  assert.equal(siblingBlocked.ok, false)
  assert.equal(siblingBlocked.reason, 'file_outside_allowed_roots')

  // Cross-drive path must be rejected.
  const otherDrive = validateDropFiles(['D:\\report.txt'], {
    platform: 'win32',
    lstat: () => fileStat,
    stat: () => fileStat,
    realpath: (p) => p,
    allowedRoots: ['C:\\'],
  })
  assert.equal(otherDrive.ok, false)
  assert.equal(otherDrive.reason, 'file_outside_allowed_roots')
})

test('verifySavedFile rejects Windows UNC/device paths before stat and rejects symlink targets', () => {
  let fsCalls = 0
  const spyFs = {
    lstatSync: () => {
      fsCalls++
      throw Error('lstatSync must not be called')
    },
    statSync: () => {
      fsCalls++
      throw Error('statSync must not be called')
    },
  }

  for (const badPath of UNC_AND_DEVICE_PATHS) {
    const res = verifySavedFile(badPath, { platform: 'win32', fsOps: spyFs })
    assert.equal(res.ok, false, badPath)
    assert.equal(res.reason, 'invalid_path', badPath)
  }
  assert.equal(fsCalls, 0, 'blocked UNC/device paths must never invoke lstatSync/statSync')

  // Symlink target must be rejected when lstatSync is available.
  const symlinkRes = verifySavedFile('C:\\Users\\Alice\\out.txt', {
    platform: 'win32',
    fsOps: {
      lstatSync: () => ({ isSymbolicLink: () => true, isFile: () => false, size: 10, mtimeMs: Date.now() }),
      statSync: () => {
        throw Error('statSync must not follow symlink')
      },
    },
  })
  assert.equal(symlinkRes.ok, false)
  assert.equal(symlinkRes.reason, 'saved_target_symlink')
})

test('drop and verification preserve significant spaces in local filenames', () => {
  const requested = path.resolve('report.csv ')
  const stat = { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, size: 1 }
  const inspect = file => {
    assert.equal(file, requested)
    return stat
  }
  const drop = validateDropFiles([requested], { lstat: inspect, realpath: file => file, platform: 'darwin' })
  assert.equal(drop.files[0].path, requested)
  const saved = verifySavedFile(requested, { fsOps: { lstatSync: inspect }, platform: 'darwin' })
  assert.equal(saved.ok, true)
  assert.equal(saved.path, requested)
})
