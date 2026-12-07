"""Portable no-follow/owner/lock primitives on the actual host OS."""

import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import unittest

import ordinary_identity
import platform_files


class PlatformFilesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()

    def test_owned_regular_file_is_opened_in_binary_mode(self):
        path = self.root / 'lock'
        fd = platform_files.open_nofollow(path, os.O_RDWR | os.O_CREAT)
        try:
            self.assertTrue(platform_files.owned(fd))
            os.write(fd, b'a\nb')
            os.lseek(fd, 0, os.SEEK_SET)
            self.assertEqual(os.read(fd, 10), b'a\nb')
        finally:
            os.close(fd)

    @unittest.skipUnless(platform_files.WINDOWS, 'Requires native Windows file permissions')
    def test_path_sidecar_is_replaced_with_a_private_windows_acl(self):
        path = self.root / ordinary_identity.PATH_DETAIL
        path.write_text('stale')
        context = 'a' * 64
        entries = ['b' * 64]
        ordinary_identity.publish_path_detail(
            self.root, {'key': context, 'pathEntryHashes': entries}
        )
        self.assertEqual(ordinary_identity.read_path_detail(path, context), entries)
        powershell = (
            Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
        )
        subprocess.run(
            [
                str(powershell),
                '-NoProfile',
                '-NonInteractive',
                '-Command',
                "$ErrorActionPreference = 'Stop'; "
                '$acl = [System.IO.File]::GetAccessControl($env:OUTBEAT_PATH_DETAIL_TEST); '
                '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User; '
                '$rules = @($acl.GetAccessRules($true, $true, $sid.GetType())); '
                'if (-not $acl.AreAccessRulesProtected -or $rules.Count -ne 1 '
                '-or $rules[0].IdentityReference.Value -ne $sid.Value '
                "-or $rules[0].IsInherited -or $rules[0].AccessControlType -ne 'Allow') "
                "{ throw 'Expected one explicit allow rule for the current user' }",
            ],
            env={**os.environ, 'OUTBEAT_PATH_DETAIL_TEST': str(path)},
            check=True,
            timeout=20,
        )

    def test_links_and_reparse_points_are_refused(self):
        target = self.root / 'target'
        target.write_text('x')
        link = self.root / 'link'
        try:
            link.symlink_to(target)
        except OSError:
            self.skipTest('Symbolic links unavailable to this account')
        with self.assertRaises(OSError):
            platform_files.open_nofollow(link, os.O_RDONLY)
        self.assertTrue(platform_files.is_link(link.lstat()))
        if platform_files.WINDOWS:
            junction = self.root / 'junction'
            directory = self.root / 'directory'
            directory.mkdir()
            subprocess.run(
                ['cmd', '/c', 'mklink', '/J', str(junction), str(directory)],
                check=True,
                capture_output=True,
            )
            self.assertTrue(platform_files.is_link(junction.lstat()))

    def test_exclusive_lock_serializes_owners(self):
        path = self.root / 'native-smoke.lock'
        order = []
        first = platform_files.open_nofollow(path, os.O_RDWR | os.O_CREAT)
        second = platform_files.open_nofollow(path, os.O_RDWR | os.O_CREAT)
        try:
            with platform_files.exclusive(first):

                def contender():
                    with platform_files.exclusive(second):
                        order.append('second')

                thread = threading.Thread(target=contender)
                thread.start()
                time.sleep(0.5)
                order.append('first')
            thread.join(timeout=30)
            self.assertEqual(order, ['first', 'second'])
        finally:
            os.close(first)
            os.close(second)


if __name__ == '__main__':
    unittest.main()
