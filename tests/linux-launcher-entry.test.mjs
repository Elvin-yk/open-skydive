import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('portable launcher escapes literal desktop-entry field codes in absolute and relative paths', { skip: process.platform !== 'linux' || process.arch !== 'x64' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-desktop-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const source = join(dir, 'open-skydive-linux-x64')
  const fake = join(dir, 'fake-bin')
  const tar = join(dir, 'fixture.tar.gz')
  const sum = join(dir, 'fixture.sha256')
  mkdirSync(source)
  mkdirSync(fake)
  writeFileSync(join(source, 'open-skydive'), '#!/bin/sh\nprintf launched > "$HOME/launched"\n', { mode: 0o755 })
  assert.equal(spawnSync('tar', ['-czf', tar, '-C', dir, 'open-skydive-linux-x64']).status, 0)
  writeFileSync(sum, createHash('sha256').update(readFileSync(tar)).digest('hex') + '\n')
  writeFileSync(join(fake, 'curl'), '#!/bin/sh\ncase "$*" in *".sha256"*) f="$SIDE";; *) f="$TAR";; esac\nwhile [ "$1" != "-o" ]; do shift; done\ncp "$f" "$2"\n', { mode: 0o755 })
  const gioAvailable = spawnSync('/usr/bin/python3', ['-B', '-c', 'from gi.repository import Gio; assert hasattr(Gio.DesktopAppInfo, "new_from_filename")']).status === 0
  const cases = [
    [false, 'ordinary folder'], [false, '100% Photos'], [true, 'build %f %% local'],
    [false, '100%=done'], [true, '100%"quoted"'], [false, '100%\\backslash'],
    [false, '50%$dollar`tick'], [true, 'no percent "quote"\\backslash'],
    [false, 'line with\nnewline'], [false, 'tab\there'],
  ]
  for (const [index, [relative, folder]] of cases.entries()) {
    await t.test(folder, async () => {
      const home = join(dir, 'case-' + index)
      mkdirSync(home)
      const dest = join(home, folder)
      const data = join(home, 'data')
      const bin = join(home, 'bin')
      const desktopPath = join(data, 'applications/open-skydive.desktop')
      const marker = join(home, 'launched')
      const env = { HOME: home, PATH: fake + ':' + process.env.PATH, XDG_DATA_HOME: data, TMPDIR: home,
        TAR: tar, SIDE: sum, DBUS_SESSION_BUS_ADDRESS: 'unix:path=' + join(home, 'no-bus'), XDG_RUNTIME_DIR: home,
      }
      const script = fileURLToPath(new URL('../scripts/install.sh', import.meta.url))
      const installed = spawnSync('/bin/sh', [script, '--version', '0.6.7', '--install-dir', relative ? folder : dest, '--bin-dir', bin], {
        cwd: home, env, encoding: 'utf8',
      })
      assert.equal(installed.status, 0, installed.stderr)
      const desktopLines = readFileSync(desktopPath, 'utf8').split('\n')
      if (gioAvailable) {
        const launch = spawnSync('/usr/bin/python3', ['-B', '-c', 'from gi.repository import Gio; import sys; assert Gio.DesktopAppInfo.new_from_filename(sys.argv[1]).launch([],None)', desktopPath], { env, encoding: 'utf8' })
        assert.equal(launch.status, 0, launch.stderr)
        for (let i = 0; i < 100 && !existsSync(marker); i++) await new Promise(resolve => setTimeout(resolve, 10))
        assert.ok(existsSync(marker), 'GIO reported success but the executable did not launch')
        rmSync(marker)
      }
      assert.equal(spawnSync(join(bin, 'open-skydive'), [], { cwd: dir, env }).status, 0)
      assert.ok(existsSync(marker))
      // Verify both keyfile escapes and Exec argument escapes, even if GIO is
      // not installed in CI. The static shell program must receive the path
      // as a separate argument, never evaluate its contents.
      const keyEscape = s => s.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t')
      const execEscape = s => keyEscape(s.replace(/[\\"$`]/g, ch => '\\' + ch).replaceAll('%', '%%'))
      const target = dest + '/open-skydive'
      const escaped = execEscape(target)
      const expected = escaped === target ? `"${escaped}"` : `/bin/sh -c "${execEscape('exec "$1"')}" open-skydive "${escaped}"`
      assert.ok(desktopLines.includes(`Exec=${expected}`))
      assert.ok(desktopLines.includes(`Icon=${keyEscape(dest)}/resources/app/assets/icon.png`))
    })
  }
})
